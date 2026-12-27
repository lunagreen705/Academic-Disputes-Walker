'use strict';
const { performance, monitorEventLoopDelay } = require('node:perf_hooks');

// No payloads or user-derived keys. A bounded ring per internal operation keeps
// the cost of reporting independent of process uptime.
function createTimings() {
    const rows = new Map();
    const round = n => Math.round(n * 100) / 100;
    function record(name, ms, failed = false) {
        if (!Number.isFinite(ms) || ms < 0) return;
        if (!rows.has(name)) {
            if (rows.size === 64) return;
            rows.set(name, { count: 0, errors: 0, values: [] });
        }
        const row = rows.get(name);
        row.values[row.count++ % 256] = ms;
        if (failed) row.errors++;
    }
    function list() {
        return Array.from(rows, ([operation, { count, errors, values }]) => {
            const ordered = values.slice().sort((a, b) => a - b);
            const percentile = p => round(ordered[Math.ceil(ordered.length * p) - 1]);
            return { operation, count, errors, samples: ordered.length,
                medianMs: percentile(0.5), p95Ms: percentile(0.95), maxMs: round(ordered.at(-1)) };
        });
    }
    return { record, list };
}

// Only fixed service labels and recognized error codes enter the dashboard.
function errorCode(e) {
    const code = e?.response?.status || e?.cause?.cause?.code || e?.cause?.code || e?.code || e?.status;
    return /^(?:[1-5]\d\d|E[A-Z_]{2,22}|UND_ERR_[A-Z_]{2,24})$/.test(String(code)) ? String(code) : 'ERROR';
}

function createMonitor(client, { now = Date.now, schedule = setTimeout, notify } = {}) {
    const timings = createTimings();
    const loop = monitorEventLoopDelay({ resolution: 50 });
    loop.enable();
    let slow = 0, lastLoopMs = 0;
    const sample = setInterval(() => {
        lastLoopMs = Math.round(loop.percentile(99) / 1e6);
        loop.reset();
        if (lastLoopMs > 250) {
            if (++slow === 2) mark('事件迴圈', '異常', 'ELAG');
        } else {
            if (slow >= 2) mark('事件迴圈', '正常');
            slow = 0;
        }
    }, 60000);
    sample.unref();
    async function measure(name, run) {
        const start = performance.now();
        let failed = true;
        try {
            const value = await run();
            failed = false;
            return value;
        } finally {
            timings.record(name, performance.now() - start, failed);
        }
    }
    const services = new Map();
    const jobs = new Map();
    let closed = false;
    const events = [];
    const alerts = new Map(), notifications = new Set();
    const windowMs = 86400000;
    function mark(name, state, code = '') {
        const before = services.get(name);
        services.set(name, { name, state, code, time: now() });
        if (state === before?.state && code === before.code) return;
        const failed = state === '異常' || state === '暫停';
        const recovered = state === '正常' && ['異常', '暫停'].includes(before?.state);
        if (!(failed || recovered)) return;
        const event = { name, time: now(), state: recovered ? '已恢復' : state, code };
        events.unshift(event);
        events.length = Math.min(events.length, 200);
        if (!notify || closed) return;
        const key = name + state;
        if (now() - (alerts.get(key) ?? -Infinity) >= 600000) {
            alerts.set(key, now());
            const task = Promise.resolve().then(() => notify(event)).catch(() => console.warn('[ OPS ] 通知未送達'));
            notifications.add(task);
            task.then(() => notifications.delete(task));
        }
    }
    function fail(name, error) {
        mark(name, '異常', errorCode(error));
    }

    // Each service has exactly one active check. Handlers must be safe to retry.
    function watch(name, check, interval = 60000) {
        if (closed) return Promise.resolve(false);
        if (jobs.has(name)) return jobs.get(name).run();
        const job = { failures: 0 };
        jobs.set(name, job);
        mark(name, '檢查中');
        job.run = () => {
            if (closed) return Promise.resolve(false);
            if (job.running) return job.running;
            if (job.blockedUntil > now()) return Promise.resolve(false);
            clearTimeout(job.timer);
            job.next = null;
            job.running = Promise.resolve().then(() => measure(name, check)).then(() => {
                job.failures = 0;
                mark(name, '正常');
                return interval;
            }).catch(error => {
                const code = errorCode(error);
                fail(name, error);
                const seconds = Number(error?.response?.body?.parameters?.retry_after);
                if (code === '429' && seconds > 0) job.blockedUntil = now() + seconds * 1000;
                return Math.max((job.blockedUntil || 0) - now(), Math.min(120000, 5000 * 2 ** Math.min(job.failures++, 5)));
            }).then(delay => {
                job.running = null;
                if (delay === null || !jobs.has(name)) return;
                job.next = now() + delay;
                job.timer = schedule(job.run, delay);
                job.timer.unref?.();
            });
            return job.running;
        };
        return job.run();
    }
    function retry(name) {
        const job = jobs.get(name);
        if (!job || job.running || job.blockedUntil > now() || job.manualAfter > now()) return false;
        job.manualAfter = now() + 15000;
        void job.run();
        return true;
    }
    function snapshot() {
        const music = client.riffy?.leastUsedNodes || [];
        const list = [...services.values()].map(s => ({
            ...s, next: jobs.get(s.name)?.next || null, retryable: jobs.has(s.name)
        }));
        list.unshift({ name: 'Discord', state: client.isReady() ? '正常' : '斷線' });
        const recent = events.filter(e => now() - e.time < windowMs);
        return {
            time: now(), uptime: Math.floor(process.uptime()), memory: Math.round(process.memoryUsage().rss / 1048576),
            timings: timings.list(), eventLoopP99Ms: lastLoopMs,
            heapMiB: Math.round(process.memoryUsage().heapUsed / 1048576),
            services: list, music: music.map(n => n.name), totalNodes: client.riffy?.nodes.length || 0,
            failures: recent.filter(e => e.state !== '已恢復').length,
            recovered: recent.filter(e => e.state === '已恢復').length, events: recent.slice(0, 30)
        };
    }
    return { watch, fail, mark, retry, snapshot, measure, close() {
        closed = true;
        clearInterval(sample);
        loop.disable();
        for (const job of jobs.values()) clearTimeout(job.timer);
        const pending = Array.from(jobs.values(), job => job.running);
        jobs.clear();
        return Promise.allSettled([...pending, ...notifications]);
    } };
}

function summary(data) {
    return [`基地運作 ${Math.floor(data.uptime / 60)} 分鐘 · ${data.memory} MB`,
        ...data.services.map(row => `${row.name} · ${row.state} ${row.code || ''}`.trim()),
        `音樂節點 ${data.music.length}/${data.totalNodes}`,
        `最近 24 小時內記錄的異常 ${data.failures} 次，恢復 ${data.recovered} 次`
    ].join('\n');
}
module.exports = { createMonitor, createTimings, summary, errorCode };
