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

test('backup integrity check rejects invalid keys and missing tables', async () => {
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

test('a missing or broken balance on an existing legacy record never seeds zero', async () => {
    for (const old of [null, {}, { affection: -1 }, { affection: 1.5 }, { affection: '5' }]) {
        const econ = createEconomy(() => ({
            findOne: async () => null,
            updateOne: () => assert.fail('invalid balances must not be written')
        }), () => old);
        await assert.rejects(econ.profile('100000000000000001'), /舊餘額/);
    }
});

test('paid draw confirmation checks the caller, price, pause switch and expiry before drawing', async t => {
    const cmd = require('../commands/entertainment/draw');
    const economy = require('../utils/entertainment/economy');
    const original = process.env;
    process.env = { ...original, BASE_ECONOMY: '1', BASE_DRAW_COST: '2', BASE_DRAW_PAUSED: '0' };
    t.after(() => { process.env = original; });
    const draw = t.mock.method(economy, 'draw', async () => ({
        reward: { name: '天文鐘', rarity: 'SR' }, cost: 2, balance: 0
    }));
    const user = { id: '100000000000000001' };
    const id = '200000000000000001';
    const prompt = await cmd.run({}, {
        id, user, options: { getString: () => '異常物品' }, reply: value => value
    });
    assert.ok(prompt.ephemeral);
    const customId = prompt.components[0].components[0].custom_id;
    const click = (by = user, key = customId) => cmd.handleButton({
        user: by, customId: key, deferUpdate: async () => {}, reply: x => x, editReply: x => x
    });
    await click({ id: '100000000000000002' });
    await click(user, customId.replace(/\d+$/, '1'));
    process.env.BASE_DRAW_COST = '3';
    await click();
    process.env.BASE_DRAW_COST = '2';
    process.env.BASE_DRAW_PAUSED = '1';
    await click();
    assert.equal(draw.mock.callCount(), 0);
    process.env.BASE_DRAW_PAUSED = '0';
    assert.match((await click()).content, /剩餘 0 點/);
    assert.equal(draw.mock.callCount(), 1);
    assert.deepEqual(draw.mock.calls[0].arguments.slice(0, 3), [user.id, id, '異常物品']);
});

test('encrypted v2 notes backup accepts exact new collection and remains compatible with legacy v1', async () => {
    const { BSON } = require('mongodb');
    const names = ['Academic-Disputes-base/Profiles','Academic-Disputes-base/Trades','Academic-Disputes-music/SongPlayLists','Academic-Disputes-music/AutoplaySettings','Telegram-Bot/Subscribers','Telegram-Bot/Links','TRPG-CoC-Records/CoCCharacters','TRPG-CoC-Records/TRPGSessions','TRPG-CoC-Records/TRPGLogStates','TRPG-CoC-Records/TRPGLogEntries'];
    const secret = randomBytes(32).toString('hex');
    const tables = Object.fromEntries(names.map(name => [name, []]));
    const legacy = {version:1, files:{}, tables};
    assert.equal((await open(await seal(legacy, secret), secret)).version,1);
    const note = BSON.serialize({_id:'owner', notes:[{title:'fixture'}]}).toString('base64');
    const v2 = {version:2, files:{}, tables:{...tables, 'Academic-Disputes-base/PrivateNotes':[note]}};
    assert.deepEqual((await open(await seal(v2,secret),secret)).tables['Academic-Disputes-base/PrivateNotes'],[note]);
    await assert.rejects(open(await seal({...v2,version:1},secret),secret),/結構/);
    await assert.rejects(open(await seal({...legacy,version:2},secret),secret),/結構/);
});
