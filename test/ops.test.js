'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { randomBytes } = require('node:crypto');
const { createMonitor } = require('../utils/ops/monitor');
const { install } = require('../utils/ops/admin');
const { seal, open } = require('../utils/ops/backup');
const { collection, createEconomy } = require('../utils/entertainment/economy');
const { createLinks } = require('../utils/Tg/links');
const client = { isReady: () => true, riffy: { leastUsedNodes: [], nodes: [] } };

test('a single probe runs at a time, backs off, then records a recovery without leaking the error', async t => {
    const planned = [];
    const ops = createMonitor(client, { schedule(run, delay) { planned.push({ run, delay }); return {}; } });
    t.after(() => ops.close());
    let count = 0;
    const check = async () => {
        if (++count < 3) throw Object.assign(Error('secret'), { code: 'ETIMEDOUT' });
    };
    const first = ops.watch('MongoDB', check);
    assert.equal(ops.retry('MongoDB'), false);
    await first;
    assert.equal(planned[0].delay, 5000);
    await planned[0].run();
    assert.equal(planned[1].delay, 10000);
    await planned[1].run();
    assert.equal(planned[2].delay, 60000);
    const data = ops.snapshot();
    assert.equal(data.failures, 1);
    assert.equal(data.recovered, 1);
    assert.doesNotMatch(JSON.stringify(data), /secret/);
});

test('Telegram pauses on 409 and manual retry cannot bypass a rate limit', async t => {
    let now = 0;
    let attempts = 0;
    const schedule = t.mock.fn(() => ({}));
    const ops = createMonitor(client, { now: () => now, schedule });
    await ops.watch('Telegram', async () => {
        if (!attempts++) throw { response: { status: 409 } };
        throw { response: { status: 429, body: { parameters: { retry_after: 50 } } } };
    });
    assert.equal(schedule.mock.callCount(), 0);
    assert.equal(ops.retry('Telegram'), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(schedule.mock.calls[0].arguments[1], 50000);
    now += 20000;
    assert.equal(ops.retry('Telegram'), false);
    ops.close();
});

test('admin authentication fails closed and writes are limited to registered checks', async t => {
    const app = require('express')();
    const key = randomBytes(32).toString('base64url');
    const retry = t.mock.fn(name => name === 'MongoDB');
    assert.equal(install(app, {}, 'weak'), false);
    install(app, { snapshot: () => ({ safe: true }), retry }, key);
    const server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });
    const url = 'http://127.0.0.1:' + server.address().port + '/admin/api';
    const headers = { Authorization: 'Bearer ' + key };
    assert.equal((await fetch(url + '/status?token=' + key)).status, 401);
    assert.equal((await fetch(url + '/retry/MongoDB', { method: 'POST' })).status, 401);
    assert.equal(retry.mock.callCount(), 0);
    const status = await fetch(url + '/status', { headers });
    assert.equal(status.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await status.json(), { safe: true });
    assert.equal((await fetch(url + '/retry/MongoDB', { headers, method: 'POST' })).status, 202);
    assert.equal((await fetch(url + '/retry/restore', { headers, method: 'POST' })).status, 409);
});

test('backup integrity check rejects invalid keys, traversal and missing tables', async () => {
    const secret = randomBytes(32).toString('hex');
    const bytes = await seal({ version: 1, tables: {}, files: { '../bad': '{}' } }, secret);
    await assert.rejects(open(bytes, randomBytes(32).toString('hex')));
    await assert.rejects(open(bytes, secret), /結構/);
    await assert.rejects(seal({}, 'short'), /金鑰/);
});

test('zero balance, a full bag and an empty deck cannot charge or grant', async () => {
    const id = '100000000000000001';
    const row = { affection: 0 };
    const write = () => assert.fail('no write allowed');
    const econ = createEconomy(() => ({ findOne: async () => row, findOneAndUpdate: write }));
    await assert.rejects(econ.draw(id, id, '異常物品', write), /不足/);
    row.affection = 1;
    row.inventory = Array(1500);
    await assert.rejects(econ.draw(id, id, '異常物品', write), /已滿/);
    row.inventory = [];
    await assert.rejects(econ.draw(id, id, '隨機稱號', () => null), /牌堆/);
    assert.equal(row.affection, 1);
});

test('catalog deduplicates owned cards, keeps recycled discoveries and distinguishes rarities', () => {
    const base = { name: '試紙', type: 'item', rarity: 'N' };
    const profile = { catalog: [base], inventory: [base, { ...base, rarity: 'R' }], recycled: 1 };
    assert.equal(collection(profile).entries.length, 2);
    assert.equal(collection(profile).achievements.at(-1)[1], true);
});

test('Telegram group messages cannot use personal links and old codes are revoked', async () => {
    const links = createLinks(() => assert.fail('unexpected database access'));
    const key = links.issue('member');
    links.issue('member');
    assert.equal(await links.bind('chat', key), false);
    const cmd = require('../tg-commands/base');
    const result = await cmd.execute({ bot: { sendMessage: (_, text) => text },
        msg: { chat: { type: 'group', id: -1 } }, match: cmd.pattern.exec('/me') });
    assert.match(result, /私訊/);
});
