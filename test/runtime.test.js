'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const vm = require('node:vm');
const path = require('node:path');
const { ApplicationCommand } = require('discord.js');

function load(file, imports, globals = {}) {
    const filename = require.resolve(file);
    const local = createRequire(filename);
    if (file.endsWith('/affectionManager')) {
        imports['./legacyBalances'] = { ledger: () => local('./legacyBalances').openLedger(imports.fs, globals.process.env) };
    }
    const mod = {};
    vm.runInNewContext(readFileSync(filename, 'utf8'), {
        require: name => imports[name] ?? local(name), module: mod, __dirname: path.dirname(filename),
        console, process: { env: {}, on() {} }, setInterval, clearInterval, setTimeout, clearTimeout, ...globals
    });
    return mod.exports;
}

test('command definitions retain nested options and unchanged activity sends nothing', async () => {
    const timers = new Set();
    const ready = load('../events/clientReady', {}, {
        setTimeout(fn) { const timer = { fn, unref() {} }; timers.add(timer); return timer; }
    });
    const activities = [], writes = [];
    const client = new EventEmitter();
    const data = { name: 'example', description: 'test', options: [
        { name: 'page', description: 'test', type: 4, required: true, min_value: 1 }
    ] };
    const remote = new ApplicationCommand({}, { ...data, type: 1, id: '100000000000000001',
        application_id: '100000000000000002', contexts: [0, 1, 2], integration_types: [0] });
    client.commands = new Map([[data.name, data]]);
    client.application = { commands: { fetch: async () => new Map([[remote.id, remote]]) } };
    client.rest = { put: async (url, { body }) => writes.push(body) };
    client.riffy = new EventEmitter();
    client.riffy.players = new Map();
    client.user = { id: remote.applicationId, setActivity: a => activities.push(a.name) };
    await ready(client);
    assert.equal(writes.length, 0);
    assert.equal(activities.length, 1);
    data.options[0].min_value = 2;
    await ready(client);
    assert.equal(writes[0][0].options[0].min_value, 2);
    assert.equal(client.riffy.listenerCount('trackStart'), 1);
    const flush = () => {
        assert.equal(timers.size, 1);
        const [timer] = timers;
        timers.clear();
        timer.fn();
    };
    const player = { playing: true, current: { info: { title: 'fixture' } } };
    client.riffy.players.set('a', player);
    client.riffy.emit('trackStart', player);
    flush();
    assert.equal(activities[1], '🎸 fixture');
    for (let i = 0; i < 1000; i++) client.riffy.emit('playerUpdate', player);
    flush();
    assert.equal(activities.length, 2);
    player.playing = false;
    client.riffy.emit('queueEnd', player);
    flush();
    assert.equal(activities[2], activities[0]);
});

test('two guilds playing the same URI receive their own cards and release their controls', async () => {
    const { requesters } = require('../commands/music/play');
    assert.ok(requesters instanceof WeakMap);
    const { initializePlayer, closePlayer } = load('../utils/music/player', {
        './lavalink.js': { MusicRiffy: EventEmitter },
        musicard: { Dynamic: async options => Buffer.from(options.name) }
    });
    const channels = new Map(), sent = new Map(), stopped = [];
    const client = { channels: { cache: channels }, lifecycle: require('../utils/ops/lifecycle').createLifecycle() };
    initializePlayer(client);
    async function run(id) {
        const track = { info: { title: id, uri: 'https://example.org/shared', length: 50000,
            author: 'tester', sourceName: 'test' } };
        requesters.set(track, 'user-' + id);
        const c = new EventEmitter();
        c.stop = reason => { stopped.push(id); c.emit('end', [], reason); };
        const m = { id, createMessageComponentCollector: () => c, delete: async () => {} };
        channels.set(id, { id, guild: { members: {} }, messages: { fetch: async () => m },
            permissionsFor: () => ({ has: () => true }), send: async payload => { sent.set(id, payload); return m; } });
        const player = { guildId: id, textChannel: id, current: track, queue: [] };
        await client.riffy.listeners('trackStart')[0](player, track);
        assert.equal(sent.get(id).files[0].attachment.toString(), id);
        assert.ok(sent.get(id).embeds[0].data.description.includes('user-' + id));
        if (id !== 'third') await client.riffy.listeners('playerDisconnect')[0](player);
    }
    await Promise.all([run('first'), run('second')]);
    assert.deepEqual(stopped.sort(), ['first', 'second']);
    await run('third');
    await client.lifecycle.shutdown();
    await closePlayer(client);
    await closePlayer(client);
    assert.deepEqual(stopped, ['first', 'second', 'third']);
});

test('concurrent legacy writes use one file snapshot and publish the latest complete state', async () => {
    const changes = [];
    const manager = load('../utils/entertainment/affectionManager', {
        fs: { existsSync: () => true, readFileSync: () => '{}', promises: {
            async writeFile(file, text) { changes.push({ tmp: file, data: JSON.parse(text) }); },
            async rename(tmp, file) { assert.equal(tmp, file + '.tmp'); }
        } }
    }, { process: { env: { BASE_AFFECTION_FILE: '/test/affection.json' } } });
    await Promise.all(Array.from({ length: 100 }, (_, index) => manager.addAffection(String(index), 1, '2026-12-27')));
    assert.equal(changes.length, 1);
    assert.equal(Object.keys(changes[0].data).length, 100);
    assert.equal(changes[0].data['0'].affection, 1);
});

test('bounded leaderboard merges legacy and current balances with stable ties', async () => {
    const legacy = { old: { affection: 10000 }, sticky: { affection: 8 } };
    const profiles = Array.from({ length: 1000 }, (_, i) => ({ _id: 'new' + i, affection: i % 9 }));
    profiles.push({ _id: 'old', affection: 0 });
    const manager = load('../utils/entertainment/affectionManager', {
        fs: { existsSync: () => true, readFileSync: () => JSON.stringify(legacy) },
        '../db/mongodb': { getBaseStorage: () => ({ profiles: { find: () => profiles } }) }
    }, { process: { env: { BASE_ECONOMY: '1' } } });
    const rows = await manager.getAffectionLeaderboard(4);
    assert.equal(rows.map(t => t.userId).join(','), 'sticky,new8,new17,new26');
});

test('library streams same-name uploads to isolated files and cleans failed attempts', async t => {
    const fs = require('node:fs/promises');
    const { Readable } = require('node:stream');
    const tmp = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'library-'));
    t.after(() => fs.rm(tmp, { recursive: true, force: true }));
    const opened = [], messages = [];
    const cmd = load('../commands/normal/library', {
        os: { tmpdir: () => tmp },
        'node-fetch': async url => ({ ok: true, body: Readable.from([Buffer.from(url)]) }),
        '../../utils/normal/libraryManager': {
            async uploadBook(file, name) {
                const text = await fs.readFile(file, 'utf8');
                opened.push(file);
                if (text === 'two') throw Error('offline');
                return { name, webViewLink: 'https://example.org/book' };
            }
        }
    }, { console: { error() {} } });
    await Promise.all(['one', 'two'].map(url => cmd.run({}, {
        options: { getSubcommand: () => 'upload', getAttachment: () => ({ name: 'book.txt', url }) },
        deferred: true, async deferReply() {}, async editReply(data) { messages.push(data.content); }
    })));
    assert.equal(new Set(opened).size, 2);
    assert.ok(messages.some(text => text.includes('成功上傳檔案：book.txt')));
    assert.ok(messages.some(text => text.includes('上傳失敗：offline')));
    assert.deepEqual(await fs.readdir(tmp), []);
});

test('library coalesces concurrent queries and evicts older distinct searches', async () => {
    let calls = 0;
    const cmd = load('../commands/normal/library', {
        '../../utils/normal/libraryManager': { async searchBooks() { calls++; return []; } }
    });
    const query = keyword => cmd.run({}, {
        options: { getSubcommand: () => 'search', getString: () => keyword },
        deferred: true, async deferReply() {}, async editReply() {}
    });
    await Promise.all(Array.from({ length: 30 }, () => query('same')));
    assert.equal(calls, 1);
    for (let k = 0; k < 128; k++) await query('term-' + k);
    await query('same');
    assert.equal(calls, 130);
});

test('legacy shutdown waits for atomic rename and the queued remote snapshot, exposing a failed sync', async () => {
    let rename, publish, done = false, snapshot;
    const manager = load('../utils/entertainment/affectionManager', {
        fs: { existsSync: () => true, readFileSync: () => '{}', promises: {
            async writeFile() {},
            rename: () => new Promise(resolve => { rename = resolve; })
        } }
    }, {
        process: { env: { GH_TOKEN: 'fixture', GH_USERNAME: 'user', GH_REPO: 'repo' } }, AbortSignal, Buffer,
        fetch: async (_, options) => {
            if (options.method !== 'PUT') return { ok: false, status: 404 };
            snapshot = JSON.parse(Buffer.from(JSON.parse(options.body).content, 'base64'));
            return new Promise(resolve => { publish = resolve; });
        }
    });
    const write = manager.addAffection('alice', 1, '2026-12-27');
    const flushed = manager.flush().finally(() => { done = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(done, false);
    assert.equal(publish, undefined);
    rename();
    await write;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(snapshot.alice.affection, 1);
    assert.equal(done, false);
    publish({ ok: false, status: 503 });
    await assert.rejects(flushed, { code: 'EWRITE' });
});

test('the Discord entry point drains a pending event with an unavailable music module', async () => {
    let client, release;
    const steps = [];
    const { createMonitor } = require('../utils/ops/monitor');
    class Client extends EventEmitter {
        constructor() { super(); client = this; this.user = { id: 'bot' }; }
        login() { steps.push('login'); this.emit('clientReady'); }
        destroy() { steps.push('discord'); }
    }
    const filename = path.join(__dirname, '../events/messageCreate.js');
    const life = load('../bot', {
        'discord.js': { Client, GatewayIntentBits: {}, Collection: Map },
        fs: { readdir(_, done) { done(null, ['messageCreate.js']); }, readdirSync: () => [] },
        [filename]: async () => {
            steps.push('received');
            await new Promise(resolve => { release = resolve; });
            steps.push('written');
        },
        dotenv: { config() {} }, express: () => ({}), googleapis: {},
        './config.js': { commandsDir: 'commands' }, './utils/auth/oauth2.js': {},
        './utils/ops/services': { install: createMonitor, start: () => steps.push('start') },
        './utils/db/mongodb': { close: () => steps.push('db') },
        './utils/music/player.js': { initializePlayer() { throw Error('offline'); }, closePlayer() {} },
        './utils/entertainment/affectionManager': { flush: () => steps.push('balances') },
        './utils/entertainment/morningRewards': { startRetries() {}, stopRetries() {} },
        './utils/trpgManager/logManager.js': { stopRetries() {}, drain: () => steps.push('logs') },
        './utils/normal/schedulerManager': { initializeScheduler() {}, stopScheduler() {}, flushReminders() {} }
    }, { console: { log() {}, error() {}, warn() {} } });
    await new Promise(resolve => setImmediate(resolve));
    client.emit('messageCreate');
    await new Promise(resolve => setImmediate(resolve));
    const stopped = life.shutdown();
    client.emit('messageCreate');
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(steps, ['login', 'start', 'received']);
    release();
    assert.deepEqual(await stopped, []);
    assert.deepEqual(steps.slice(3), ['written', 'balances', 'logs', 'discord', 'db']);
});
