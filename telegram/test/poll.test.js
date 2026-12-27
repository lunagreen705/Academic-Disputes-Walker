'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { poll, codeOf } = require('../poll');

const error = (code, description, retry_after) => ({
    code: 'ETELEGRAM', response: { status: code, body: { error_code: code, description, parameters: { retry_after } } }
});

function runner(actions) {
    const stop = new AbortController();
    const health = { state: 'starting' }, processed = [], called = [], waits = [], messages = [];
    let time = 0;
    const bot = {
        getMe: async () => ({ is_bot: true, username: 'ExampleBot' }),
        getUpdates: async options => {
            called.push(options);
            const next = actions.shift();
            if (!next) { stop.abort(); return []; }
            if (Array.isArray(next)) return next.map(update_id => ({ update_id }));
            throw next;
        }
    };
    const run = () => poll({
        output: { log: (...args) => messages.push(args.join(' ')), warn: text => messages.push(text) },
        signal: stop.signal, now: () => time, connect: async () => {}, health, bot,
        sleep: async ms => { waits.push(ms); time += ms; }, log: () => {},
        create: () => ({ handle: async update => { processed.push(update.update_id); }, drain: async () => {} })
    });
    return { stop, health, processed, called, waits, messages, run };
}

test('single receiver keeps offsets across timeouts, respects rate limits, resets retry delays', async () => {
    const timeout = { code: 'EFATAL', cause: { cause: { code: 'ETIMEDOUT' } } };
    assert.equal(codeOf(timeout), 'ETIMEDOUT');
    const r = runner([[22], timeout, timeout, [22, 23], timeout, error(429, 'slow', 70)]);
    await r.run();
    assert.deepEqual(r.processed, [22, 23]);
    assert.deepEqual(r.messages, ['[作品通知] 已連接 Telegram']);
    assert.deepEqual(r.called.map(x => x.offset), [0, 23, 23, 23, 24, 24, 24]);
    assert.deepEqual(r.waits, [5000, 10000, 5000, 70000]);
    assert.ok(r.called.every(x => x.allowed_updates.join(',') === 'message,callback_query'));
});

test('only a competing startup poller gets a one-time grace period', async () => {
    const conflict = error(409, 'Conflict: terminated by other getUpdates request');
    const r = runner([conflict, [23]]);
    await r.run();
    assert.deepEqual(r.waits, [75000]);
    assert.deepEqual(r.processed, [23]);
    for (const actions of [[conflict, conflict], [error(409, 'webhook is active')], [error(401)], [error(403)]]) {
        const t = runner(actions.slice());
        const running = t.run();
        await new Promise(resolve => setImmediate(resolve));
        const state = t.health.state;
        t.stop.abort();
        await running;
        assert.equal(state, 'paused');
        assert.match(t.messages.at(-1), /輪詢暫停/);
        assert.equal(t.called.length, actions.length);
        assert.equal(t.waits.length, actions.length - 1);
    }
});

test('poll telemetry keeps the last safe code across recovery without retaining the error body', async () => {
    const r = runner([error(429, 'private text', 75), [27]]);
    await r.run();
    assert.equal(r.health.lastError, '429');
    assert.equal(r.health.consecutiveFailures, 0);
    assert.equal(r.health.retryAt, null);
    assert.ok(r.health.lastPoll >= r.health.lastErrorAt + 75000);
    assert.doesNotMatch(JSON.stringify(r.health), /private text/);
});
