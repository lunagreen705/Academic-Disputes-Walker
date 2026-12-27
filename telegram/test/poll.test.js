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

test('shutdown during startup or long polling never starts another request or dispatch', async () => {
    for (const stage of ['connect', 'identity', 'create', 'poll']) {
        const stop = new AbortController(), health = {}, steps = [];
        function enter(key) {
            steps.push(key);
            if (stage === key) stop.abort();
        }
        await poll({
            signal: stop.signal, health, output: { log() {} },
            connect: async () => enter('connect'),
            bot: {
                async getMe() { enter('identity'); return { is_bot: true, username: 'ExampleBot' }; },
                async getUpdates() { enter('poll'); return [{ update_id: 7 }]; }
            },
            create: async () => {
                enter('create');
                return { handle: () => enter('handled'), drain: () => enter('drain') };
            }
        });
        const order = ['connect', 'identity', 'create', 'poll'];
        const expected = order.slice(0, order.indexOf(stage) + 1);
        if (expected.includes('create')) expected.push('drain');
        assert.deepEqual(steps, expected);
        assert.equal(health.state, 'stopping');
    }
});

test('an accepted reader update finishes before drain and later updates stay unacknowledged', async () => {
    const stop = new AbortController(), steps = [];
    await poll({
        signal: stop.signal, health: {}, output: { log() {} }, connect: async () => {},
        bot: {
            async getMe() { return { is_bot: true, username: 'ExampleBot' }; },
            async getUpdates() { return [{ update_id: 7 }, { update_id: 8 }]; }
        },
        create: async () => ({
            async handle(row) {
                stop.abort();
                await new Promise(resolve => setImmediate(resolve));
                steps.push(row.update_id);
            },
            drain: () => steps.push('drain')
        })
    });
    assert.deepEqual(steps, [7, 'drain']);
});
