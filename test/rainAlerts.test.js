'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { parseWarnings, destinations, createMonitor, bulletin } = require('../utils/normal/rainAlerts');

const stamp = Date.parse('2026-12-27T12:00:00+08:00');
function record(phenomena = '大雨', place = '花蓮縣山區') {
    return {
        datasetInfo: { datasetDescription: phenomena + '特報',
            validTime: { startTime: '2026-12-27 11:00:00', endTime: '2026-12-27T17:00:00+08:00' } },
        contents: { content: { contentText: '測試資料，請留意降雨。' } },
        hazardConditions: { hazards: { hazard: [{ info: { phenomena,
            affectedAreas: { location: [{ locationName: place }] } } }] } }
    };
}
const response = (...entries) => ({ success: 'true', records: { record: entries } });

test('CWA event feed filters non-rain hazards, preserves area, intensity and Taipei time', () => {
    const input = response(record('陸上強風'), record('大雨'), record('超大豪雨', '高雄市山區'));
    const alerts = parseWarnings(input, stamp);
    assert.equal(alerts.length, 2);
    assert.equal(alerts[0].start, stamp - 3600000);
    const text = bulletin(alerts).content;
    assert.match(text, /超大豪雨/);
    assert.match(text, /高雄市山區/);
    assert.match(text, /花蓮縣山區/);
    assert.match(text, /17:00/);
    assert.doesNotMatch(text, /強風/);
    assert.deepEqual(parseWarnings(input, stamp + 6 * 3600000), []);
    assert.deepEqual(parseWarnings(response(record('解除豪雨')), stamp), []);
    for (const bad of [null, { success: false }, response({}), { records: { location: [] } }]) {
        assert.throws(() => parseWarnings(bad, stamp));
    }
});

test('deduplicates across restarts, retries a failed channel, and confirms disappearance twice', async () => {
    let saved = {}, alerts = parseWarnings(response(record()), stamp);
    const delivered = [], storage = {
        read() { return structuredClone(saved); }, write(file, data) { saved = structuredClone(data); }
    };
    let fail = true;
    function restart() {
        return createMonitor(['A', 'B'], async () => {
            if (!alerts) throw Error('offline');
            return alerts;
        }, async (id, payload) => {
            if (id === 'B' && fail) throw Error('forbidden');
            delivered.push([id, payload.content]);
        }, storage);
    }
    let poll = restart();
    await Promise.all([poll(), poll()]);
    fail = false;
    poll = restart();
    await poll();
    await poll();
    assert.deepEqual(delivered.map(row => row[0]), ['A', 'B']);
    alerts = parseWarnings(response(record('豪雨')), stamp);
    await poll();
    assert.match(delivered[2][1], /更新/);
    alerts = null;
    await assert.rejects(poll(), /offline/);
    alerts = [];
    await poll();
    assert.equal(delivered.length, 4);
    await restart()();
    await poll();
    assert.equal(delivered.length, 6);
    assert.match(delivered.at(-1)[1], /到期或解除/);
});

test('rain notifications default to enabled weather destinations, with override and opt-out', () => {
    const task = { action: 'weatherAirQualityPush', enabled: true, args: { channelId: '123456789012345678' } };
    assert.deepEqual(destinations([task, task]), [task.args.channelId]);
    assert.deepEqual(destinations([{ ...task, enabled: false }]), []);
    assert.deepEqual(destinations([task], 'off'), []);
    assert.deepEqual(destinations([task], '222222222222222222,333333333333333333'), ['222222222222222222', '333333333333333333']);
});

test('weather adapter requests the warning dataset and distinguishes an HTTP error from an empty report', async () => {
    let ok = true;
    const module = {};
    const fetch = async (url, options) => {
        assert.match(url, /datastore\/W-C0033-002/);
        assert.equal(new URL(url).searchParams.get('Authorization'), 'example');
        assert.ok(options.signal);
        return { ok, json: async () => response() };
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../utils/normal/weatherManager'), 'utf8'), {
        module, URL, AbortSignal, process: { env: { WEATHER_API: 'example' } },
        require: id => id === 'node-fetch' ? fetch : { parseWarnings }
    });
    assert.deepEqual(await module.exports.getHeavyRain(), []);
    ok = false;
    await assert.rejects(module.exports.getHeavyRain(), /查詢失敗/);
});

test('scheduler starts monitoring the existing weather destination on boot and every five minutes', async () => {
    const id = '123456789012345678';
    const jobs = {}, sent = [];
    let reads = 0, saved = {};
    const module = {};
    const state = { read: (key, fallback) => saved[key] ?? fallback, write: (key, value) => { saved[key] = value; } };
    const dependencies = {
        path: require('node:path'), './reminders': require('../utils/normal/reminders'), '../runtimeState': state,
        './weatherManager': { getHeavyRain: async () => {
            reads++;
            return parseWarnings(response(record()), stamp);
        } },
        './rainAlerts': { destinations, createMonitor: (...args) => createMonitor(...args, state) },
        'node-cron': { schedule(expr, cb) { jobs[expr] = cb; return { stop() {} }; } },
        fs: { existsSync: file => file.endsWith('autotasks.json'), readFileSync: () => JSON.stringify([
            { action: 'weatherAirQualityPush', enabled: true, args: { channelId: id }, cronExpression: '0 7 * * *' }
        ]) }
    };
    vm.runInNewContext(fs.readFileSync(require.resolve('../utils/normal/schedulerManager'), 'utf8'), {
        __dirname, module, process: { env: { WEATHER_API: 'mock' } }, require: name => dependencies[name] ?? {}, console
    });
    const client = { channels: { fetch: async channelId => ({
        guild: {}, isTextBased: () => true, async send(payload) { sent.push([channelId, payload]); }
    }) } };
    await module.exports.initializeScheduler(client, {});
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(reads, 1);
    assert.equal(sent[0][0], id);
    assert.equal(typeof jobs['0 7 * * *'], 'function');
    await jobs['*/5 * * * *']();
    assert.equal(reads, 2);
    assert.equal(sent.length, 1);
});
