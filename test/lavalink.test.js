'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { createServer } = require('node:http');
const { Node } = require('riffy');
const { MusicRiffy, OFFLINE } = require('../utils/music/lavalink');
const { nodes } = require('../config');

function setup(t, config = nodes) {
    const riffy = new MusicRiffy({}, config, { send() {} });
    t.after(() => {
        clearInterval(riffy.healthTimer);
        for (const node of riffy.nodeMap.values()) {
            clearTimeout(node.handshakeTimer);
            clearTimeout(node.reconnectAttempt);
            node.ws?.removeAllListeners();
            if (node.ws?.terminate) node.ws.terminate();
        }
    });
    return riffy;
}

// Use Riffy's actual ready/close/reconnect logic with no external network.
function offline(t) {
    t.mock.method(Node.prototype, 'connect', function () {
        this.ws = {
            readyState: 1,
            terminate: () => this.close(1006),
            removeAllListeners() { this.terminate = null; }
        };
    });
    const riffy = setup(t);
    riffy.init('test-bot');
    return [riffy, ...riffy.nodeMap.values()];
}

function ready(node) {
    clearTimeout(node.reconnectAttempt);
    node.reconnectAttempt = null;
    node.connected = true;
    node.message(JSON.stringify({ op: 'ready', sessionId: 'local-' + node.name }));
}

function playing(riffy) {
    const player = riffy.createConnection({ guildId: 'guild', voiceChannel: 'voice', textChannel: 'text' });
    Object.assign(player.connection.voice, { token: 'fixture', endpoint: 'local.invalid', sessionId: 'voice-id' });
    player.current = { track: 'fixture-id', info: { seekable: true } };
    player.playing = true;
    player.position = 3100;
    player.volume = 43;
    player.queue.add({ track: 'next' });
    return player;
}

test('three independent TLS nodes, selectable only after ready and ranked by load', t => {
    const [riffy, a, b] = offline(t);
    assert.equal(new Set(nodes.map(n => n.host)).size, 3);
    assert.ok(nodes.every(n => n.secure && n.port === 443));
    a.connected = true;
    assert.equal(riffy.leastUsedNodes.length, 0);
    ready(a);
    ready(b);
    a.stats.players = 20;
    assert.equal(playing(riffy).node, b);
});

test('Riffy retries past three failed attempts, caps the delay and resets after a stable minute', async t => {
    const [, a] = offline(t);
    assert.equal(a.reconnectTries, Infinity);
    for (const ms of [5000, 10000, 20000, 40000, 80000, 120000, 120000]) {
        await a.close(1006);
        assert.equal(a.reconnectTimeout, ms);
        const timer = a.reconnectAttempt;
        assert.ok(timer);
        a.reconnect();
        assert.equal(a.reconnectAttempt, timer);
        clearTimeout(timer);
        a.reconnectAttempt = null;
    }
    ready(a);
    a.readySince -= 61000;
    await a.close(1000, Buffer.from('proxy-close:lavalink-error'));
    assert.equal(a.reconnectTimeout, 5000);
});

test('failed first backup falls through once and preserves the same queue and paused state', async t => {
    const [riffy, a, b, c] = offline(t);
    [a,b,c].forEach(ready);
    const player = playing(riffy);
    player.paused = true;
    player.playing = false;
    const queue = player.queue;
    const first = t.mock.method(b.rest, 'updatePlayer', async () => null);
    const second = t.mock.method(c.rest, 'updatePlayer', async () => ({}));
    const moved = once(riffy, 'playerMigrated');
    a.error(new Error('test'));
    await a.close(1006);
    riffy.recover();
    assert.deepEqual(await moved, [player, a, c]);
    assert.equal(first.mock.callCount(), 1);
    assert.equal(second.mock.callCount(), 1);
    const { data } = second.mock.calls[0].arguments[0];
    assert.equal(data.voice.channelId, 'voice');
    assert.equal(data.voice.sessionId, 'voice-id');
    assert.equal(data.track.encoded, player.current.track);
    assert.equal(data.position, 3100);
    assert.equal(data.volume, 43);
    assert.equal(data.paused, true);
    assert.equal(player.queue, queue);
    assert.equal(player.queue[0].track, 'next');
});

test('total outage keeps the queue and restores even on the original node with a new session', async t => {
    const [riffy, a] = offline(t);
    ready(a);
    const player = playing(riffy);
    await a.close(1006);
    assert.equal(a.sessionId, null);
    assert.equal(riffy.pending.size, 1);
    await assert.rejects(riffy.playIfIdle(player), { message: OFFLINE });
    await assert.rejects(riffy.resolve({ query: 'fixture' }), { message: OFFLINE });
    const update = t.mock.method(a.rest, 'updatePlayer', async () => ({}));
    const moved = once(riffy, 'playerMigrated');
    ready(a);
    await moved;
    assert.equal(update.mock.callCount(), 1);
    assert.equal(riffy.pending.size, 0);
    assert.equal(player.queue.length, 1);
});

test('stalled stats trigger reconnection, and a user stop cancels pending recovery', async t => {
    const [riffy, a, b] = offline(t);
    ready(a);
    const player = playing(riffy);
    riffy.checkHealth(a.lastStats + 151000);
    assert.ok(a.reconnectAttempt);
    t.mock.method(a.rest, 'destroyPlayer', async () => null);
    player.destroy();
    const update = t.mock.method(b.rest, 'updatePlayer', async () => ({}));
    ready(b);
    assert.equal(update.mock.callCount(), 0);
    assert.equal(riffy.pending.size, 0);
});

test('search failure tries the next server, valid empty results do not trigger failover', async t => {
    const [riffy, a, b] = offline(t);
    ready(a);
    ready(b);
    const first = t.mock.method(a.rest, 'makeRequest', async () => ({ loadType: 'error' }));
    const second = t.mock.method(b.rest, 'makeRequest', async () => ({ loadType: 'empty' }));
    const query = 'https://example.invalid/fixture';
    assert.equal((await riffy.resolve({ query, node: a })).loadType, 'empty');
    assert.equal((await riffy.resolve({ query, node: b })).loadType, 'empty');
    assert.equal(first.mock.callCount(), 1);
    assert.equal(second.mock.callCount(), 2);
});

test('a playback rejection reaches the caller without consuming the queue twice', async t => {
    const [riffy, a] = offline(t);
    ready(a);
    const player = playing(riffy);
    player.playing = player.connected = false;
    const first = player.play();
    assert.equal(player.play(), first);
    await assert.rejects(first, /connection is not initiated/);
    await assert.rejects(riffy.playIfIdle(player), /connection is not initiated/);
    assert.equal(player.queue.length, 1);
});

test('a rate-limited lookup fails over without disconnecting an existing player', async t => {
    const [riffy, a, b] = offline(t);
    ready(a);
    ready(b);
    const player = playing(riffy);
    t.mock.method(globalThis, 'fetch', async url => url.includes(a.host)
        ? new Response('', { status: 429 })
        : Response.json({ loadType: 'empty', data: {} }));
    const result = await riffy.resolve({ query: 'https://example.invalid/test', node: a });
    assert.equal(result.loadType, 'empty');
    assert.equal(player.node, a);
    assert.equal(riffy.leastUsedNodes.length, 2);
});

test('status reply is private and does not disclose connection credentials', async t => {
    const [riffy, a] = offline(t);
    ready(a);
    playing(riffy);
    const command = require('../commands/music/musicstatus');
    const { MessageFlags } = require('discord.js');
    let payload;
    await command.run({ riffy }, { guildId: 'guild', reply(data) { payload = data; } });
    assert.equal(payload.flags, MessageFlags.Ephemeral);
    assert.match(payload.content, /1 \/ 3/);
    for (const node of nodes) assert.ok(!payload.content.includes(node.password));
});

test('real Riffy sockets hand over to a loopback v4 server after a transport loss', { timeout: 15000 }, async t => {
    const { WebSocketServer } = createRequire(require.resolve('riffy'))('ws');
    const requests = [];
    const servers = await Promise.all(['primary', 'backup'].map(async name => {
        const server = createServer(async (req, res) => {
            let raw = '';
            for await (const chunk of req) raw += chunk;
            requests.push({ name, path: req.url, body: raw && JSON.parse(raw) });
            res.setHeader('Content-Type', 'application/json');
            res.end(JSON.stringify({ guildId: 'guild' }));
        });
        const wss = new WebSocketServer({ server, path: '/v4/websocket' });
        wss.on('connection', socket => socket.send(JSON.stringify({ op: 'ready', sessionId: name })));
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        t.after(() => {
            for (const socket of wss.clients) socket.terminate();
            wss.close();
            server.close();
            server.closeAllConnections();
        });
        return { name, host: '127.0.0.1', port: server.address().port, password: 'mock', secure: false };
    }));
    const riffy = setup(t, servers);
    const connected = new Promise(resolve => riffy.on('nodeConnect', () => {
        if (riffy.leastUsedNodes.length === 2) resolve();
    }));
    riffy.init('fake-id');
    await connected;
    const player = playing(riffy);
    const source = player.node;
    const moved = once(riffy, 'playerMigrated');
    source.ws.terminate();
    await moved;
    assert.notEqual(player.node, source);
    const patches = requests.filter(r => r.body?.voice);
    assert.equal(patches.length, 1);
    assert.equal(patches[0].name, player.node.name);
    assert.equal(patches[0].path, '/v4/sessions/' + player.node.name + '/players/guild?noReplace=false');
    assert.equal(patches[0].body.voice.channelId, 'voice');
    assert.ok(source.reconnectAttempt);
    // Let the real 5-second timer fire. A returning server must not steal
    // back the active guild or replay an old queue.
    const [returned] = await once(riffy, 'nodeConnect');
    assert.equal(returned, source);
    assert.equal(riffy.leastUsedNodes.length, 2);
    assert.notEqual(player.node, source);
    assert.equal(requests.filter(r => r.body?.voice).length, 1);
});

test('a rejected handshake cools only the affected node and ready clears the penalty', async t => {
    const [riffy, a, b] = offline(t);
    ready(b);
    a.error(new Error('Unexpected server response: 403'));
    await a.close(1006);
    assert.equal(a.reconnectTimeout, 900000);
    assert.deepEqual(riffy.leastUsedNodes, [b]);
    ready(a);
    a.readySince -= 61000;
    await a.close(1006);
    assert.equal(a.reconnectTimeout, 5000);
    riffy.drop(b, 401);
    assert.equal(b.reconnectTimeout, 900000);
});

test('shutdown retires connected and reconnecting nodes without initiating another transfer', async t => {
    const [riffy, a, b] = offline(t);
    ready(a);
    ready(b);
    b.close(1006);
    assert.ok(b.reconnectAttempt);
    let terminated = 0;
    a.ws = { removeAllListeners() {}, terminate() { terminated++; } };
    const done = riffy.shutdown();
    assert.equal(done, riffy.shutdown());
    await done;
    assert.equal(terminated, 1);
    assert.equal(b.reconnectAttempt, null);
    assert.equal(riffy.nodeMap.size, 0);
    assert.equal(riffy.readyNodes.size, 0);
    assert.equal(riffy.players.size, 0);
});
