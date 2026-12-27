'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotices } = require('../notices');
const { createPublications } = require('../publications');
const { createClock } = require('../clock');

test('a full idle day performs 288 projected reads, no atomic claims or Pixiv calls', async () => {
    let now = 0, reads = 0, claims = 0;
    const db = { collection: () => ({
        async findOne() { reads++; return null; },
        async findOneAndUpdate() { claims++; return null; }
    }) };
    const service = createNotices({ bot: {}, readers: {}, admin: 7, store: createPublications(db, 11, 7),
        now: () => now, request: assert.fail, report: assert.fail });
    for (; now < 86400000; now += 15000) await service.tick();
    await service.drain();
    assert.equal(reads, 288);
    assert.equal(claims, 0);
});

test('an earlier deadline interrupts sleep, cancellation wins, and a changed deadline survives a pending read', async () => {
    let now = 0, due = Infinity, runs = 0, pending;
    const timers = new Set();
    const clock = createClock({
        now: () => now, online: () => true, report: assert.fail,
        deadline: async () => pending || due, work() { runs++; due = Infinity; },
        schedule: (fn, ms) => { const t = { fn, ms }; timers.add(t); return t; },
        cancel: timer => timers.delete(timer)
    });
    const next = async () => {
        assert.equal(timers.size, 1);
        const [timer] = timers;
        timers.delete(timer);
        now += timer.ms;
        await timer.fn();
    };
    clock.start();
    await next();
    assert.equal([...timers][0].ms, 900000);
    due = 35000;
    clock.changed();
    await next();
    assert.equal([...timers][0].ms, 35000);
    due = Infinity;
    clock.changed();
    await next();
    assert.equal(runs, 0);
    let release;
    pending = new Promise(resolve => { release = resolve; });
    clock.changed();
    const inflight = next();
    due = 500;
    clock.changed();
    pending = null;
    release(Infinity);
    await inflight;
    await next();
    await next();
    assert.equal(now, 500);
    assert.equal(runs, 1);
    await clock.stop();
    assert.equal(timers.size, 0);
});
