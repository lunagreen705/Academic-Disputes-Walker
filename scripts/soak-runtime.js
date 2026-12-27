'use strict';

// Offline soak with a virtual clock. Never loads config, bot tokens or a DB URI.
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { performance } = require('node:perf_hooks');
const { createLogStore } = require('../utils/trpgManager/logStore');
const { createNotices } = require('../telegram/notices');
const { createPublications } = require('../telegram/publications');
const { createTimings } = require('../utils/ops/monitor');

async function main(duration) {
    if (!Number.isSafeInteger(duration) || duration < 1) throw Error('Invalid duration');
    const metrics = createTimings();
    let now = 0, reads = 0, polls = 0, claims = 0, batches = 0, messages = 0;
    const store = createLogStore({ trpgLogStateCollection: {
        async findOne() { reads++; return null; }
    } }, { now: () => new Date(now) });
    const db = { collection: () => ({
        async findOne() { polls++; return null; },
        async findOneAndUpdate() { claims++; return null; }
    }) };
    const notices = createNotices({ readers: {}, bot: {}, admin: 1, now: () => now, report: assert.fail,
        store: createPublications(db, 2, 1), request: assert.fail });
    const scope = Array.from({ length: 32 }, (_, i) => ({ guildId: 'g', channelId: String(i) }));
    const event = { eventId: 'fixture', type: 'message' };
    const start = performance.now();
    const heap = [];
    let sample = 0;
    do {
        const before = performance.now();
        const batch = Array.from({ length: 128 }, (_, i) => store.append(scope[i % scope.length], event));
        await Promise.all([notices.tick(), notices.tick(), ...batch]);
        metrics.record('batch', performance.now() - before);
        messages += batch.length;
        batches++;
        now += 15000;
        if (performance.now() - start >= sample) {
            global.gc?.();
            heap.push(Math.round(process.memoryUsage().heapUsed / 1024));
            sample += 30000;
        }
        await wait(3);
    } while (performance.now() - start < duration);
    await notices.drain();
    store.close();
    assert.equal(reads, Math.ceil(batches / 4) * scope.length);
    assert.equal(polls, Math.ceil(batches / 60) * 3);
    assert.equal(claims, 0);
    assert.equal(metrics.list()[0].samples, Math.min(256, batches));
    console.log(JSON.stringify({ elapsedMs: Math.round(performance.now() - start), simulatedDays: now / 86400000,
        messages, reads, polls, claims, heapKiB: heap, batch: metrics.list()[0] }));
}
main(Number(process.env.SOAK_MS || 60000)).catch(error => { console.error(error); process.exitCode = 1; });
