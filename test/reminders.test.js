'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createReminders, nextOccurrence } = require('../utils/normal/reminders');

const start = Date.parse('2026-12-31T23:59:00+08:00');
const reminder = {
    id: 't', userId: 'u', action: 'sendDirectMessage', enabled: true,
    cronExpression: '59 23 31 12 *', occurrence_count: 1, nextAt: start
};

test('daily, weekly and legacy leap-day schedules are resolved in Taipei', () => {
    assert.equal(nextOccurrence('0 0 * * *', start), start + 60000);
    assert.equal(nextOccurrence('0 0 * * 5', start), start + 60000);
    assert.equal(nextOccurrence('30 9 29 2 *', start), Date.parse('2028-02-29T09:30:00+08:00'));
    assert.equal(nextOccurrence('30 9 30 2 *', start), null);
});

test('failed DMs retry after one and five minutes, pause at three and are recoverable', async () => {
    let time = start, saved, attempts = 0;
    const open = rows => createReminders(rows, data => { saved = structuredClone(data); }, async () => {
        if (++attempts <= 3) throw Object.assign(new Error('closed'), { code: 50007 });
    }, () => time);
    let store = open([reminder]);
    await store.tick();
    assert.equal(saved[0].executedCount, undefined);
    assert.match(saved[0].failure, /無法私訊/);
    store = open(saved);
    time += 59000;
    await store.tick();
    assert.equal(attempts, 1);
    time += 1000;
    await store.tick();
    assert.equal(saved[0].retryAt, time + 300000);
    time += 300000;
    await store.tick();
    assert.equal(saved[0].enabled, false);
    time += 86400000;
    await store.tick();
    assert.equal(attempts, 3);
    store.upsert({ ...saved[0], enabled: true, failures: 0, retryAt: null });
    await store.tick();
    assert.equal(attempts, 4);
    assert.deepEqual(saved, []);
});

test('missed reminders catch up once, skip expired tasks and schedule the next future occurrence', async () => {
    const time = start + 3 * 86400000;
    const calls = [];
    let saved;
    const store = createReminders([
        reminder,
        { ...reminder, id: 'repeat', cronExpression: '59 23 * * *', occurrence_count: null },
        { ...reminder, id: 'expired', end_date: new Date(start + 1).toISOString() },
        { ...reminder, id: 'future', nextAt: time + 100 }
    ], data => { saved = data; }, async task => calls.push(task.id), () => time);
    await Promise.all([store.tick(), store.tick()]);
    assert.deepEqual(calls, ['t', 'repeat']);
    assert.deepEqual(saved.map(task => task.id), ['repeat', 'future']);
    assert.equal(saved[0].nextAt, time + 86400000);
    assert.equal(saved[0].executedCount, 1);
});

test('failure writing the receipt never resends an acknowledged DM in the same process', async () => {
    let full = true, calls = 0, saved;
    const store = createReminders([reminder], data => {
        if (full) throw new Error('disk full');
        saved = data;
    }, async () => { calls++; }, () => start);
    assert.throws(() => store.upsert({ ...reminder, id: 'other' }), /disk full/);
    assert.equal(store.list().length, 1);
    await assert.rejects(store.tick(), /disk full/);
    full = false;
    await store.tick();
    assert.deepEqual(saved, []);
    assert.equal(calls, 1);
});

test('a failed checkpoint waits for sibling sends and flush only repairs receipts', async () => {
    let full = true, saved, release, settled = false;
    const sent = [];
    const store = createReminders([reminder, { ...reminder, id: 'second' }], data => {
        if (full) throw Error('disk full');
        saved = data;
    }, async task => {
        sent.push(task.id);
        if (task.id === 'second') await new Promise(resolve => { release = resolve; });
    }, () => start);
    const pending = assert.rejects(store.tick(), /disk full/).then(() => { settled = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(settled, false);
    release();
    await pending;
    full = false;
    await store.flush();
    assert.deepEqual(saved, []);
    assert.deepEqual(sent, ['t', 'second']);
});
