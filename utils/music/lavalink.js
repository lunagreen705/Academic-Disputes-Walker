'use strict';

const { Riffy, Rest } = require('riffy');

const OFFLINE = '🎧 音樂節點正在重連，請稍後再試。';
const MAX_RETRY_MS = 120_000;
const AUTH_RETRY_MS = 15 * 60_000;

// Riffy 1.0.12 makes some PATCH/DELETE calls without awaiting them. Bound the
// actual HTTP request, including the response body, and never log voice tokens.
class NodeRest extends Rest {
    constructor(riffy, node) {
        super(riffy, node);
        this.node = node;
    }

    async makeRequest(method, endpoint, body, includeHeaders = false) {
        // Lavalink v4 defaults to non-resuming sessions. Keep it that way so
        // an old node cannot replay events for a guild after a handoff.
        if (method === 'PATCH' && body?.resuming === true) return null;
        if (endpoint.startsWith('/v4/sessions/') && !this.sessionId) return null;
        const socket = this.node.ws;
        const search = endpoint.startsWith('/v4/loadtracks?');
        this.calls++;
        try {
            const response = await fetch(this.url + endpoint, {
                method, redirect: 'error', signal: AbortSignal.timeout(10_000),
                headers: { Authorization: this.password, 'Content-Type': 'application/json' },
                body: body ? JSON.stringify(body) : undefined
            });
            if (!response.ok) {
                await response.body?.cancel();
                throw Object.assign(new Error('Lavalink HTTP ' + response.status), { status: response.status });
            }
            const data = response.status === 204 ? null : await response.json();
            return includeHeaders ? { data, headers: response.headers } : data;
        } catch (error) {
            const { status } = error;
            // A rejected query should not disconnect everyone on this node.
            if (socket === this.node.ws && method !== 'DELETE' &&
                (!status || [401, 403].includes(status) || (!search && status === 429) || status >= 500 ||
                 (method === 'PATCH' && status === 404))) {
                this.riffy.drop(this.node, status || error.name);
            }
            if (search) throw error;
            return null;
        }
    }
}

class MusicRiffy extends Riffy {
    constructor(client, nodes, options) {
        super(client, nodes, {
            ...options,
            restVersion: 'v4',
            reconnectTries: Infinity,
            reconnectTimeout: 5000,
            // Riffy sets connected on WS open, before the server sends ready.
            bypassChecks: { nodeFetchInfo: true },
            // A single recovery path handles both disconnect and total outage.
            migrateOnDisconnect: false, migrateOnFailure: false, autoResume: false
        });
        this.readyNodes = new Set();
        this.pending = new Set();
        this.transfers = new Map();

        this.on('nodeCreate', node => {
            node.rest = new NodeRest(this, node);
            this.watchHandshake(node);
        });
        this.on('nodeReconnect', node => this.watchHandshake(node));
        this.on('nodeDestroy', node => {
            clearTimeout(node.handshakeTimer);
            this.readyNodes.delete(node);
        });
        this.on('nodeError', (node, error) => {
            // ws exposes rejected handshakes as an Error, not a close code.
            if (/^Unexpected server response: (401|403)$/.test(error?.message)
                || [401, 403].includes(error?.status)) node.denied = true;
        });
        this.on('nodeConnect', node => {
            if (this.closedTask) return;
            node.denied = false;
            clearTimeout(node.handshakeTimer);
            node.lastStats = node.readySince = Date.now();
            this.readyNodes.add(node);
            this.recover();
        });
        this.on('nodeDisconnect', node => {
            clearTimeout(node.handshakeTimer);
            this.readyNodes.delete(node);
            // Emitted just before Riffy schedules its own single reconnect timer.
            if (node.readySince && Date.now() - node.readySince >= 60_000) node.failures = 0;
            node.readySince = null;
            node.failures = (node.failures || 0) + 1;
            node.reconnectTimeout = node.denied ? AUTH_RETRY_MS
                : Math.min(MAX_RETRY_MS, 5000 * 2 ** Math.min(5, node.failures - 1));
            node.denied = false;
            node.sessionId = null;
            node.rest.setSessionId(null);
            for (const player of this.players.values()) {
                if (player.node === node) this.pending.add(player);
            }
            this.recover();
        });
        this.on('playerCreate', player => {
            // Riffy also calls play() internally without awaiting on trackEnd.
            // Observe the rejection while returning the original promise to commands.
            const play = player.play.bind(player);
            let starting;
            player.play = () => {
                if (starting) return starting;
                starting = play().finally(() => { starting = null; });
                starting.catch(error => console.warn('[ LAVALINK ] 播放失敗', error.name));
                return starting;
            };
        });
        this.on('playerDisconnect', player => this.pending.delete(player));

        // Lavalink emits stats once per minute, even with an idle queue.
        this.healthTimer = setInterval(() => this.checkHealth(), 15_000);
        this.healthTimer.unref();
    }

    shutdown() {
        if (this.closedTask) return this.closedTask;
        this.closedTask = Promise.allSettled([...this.transfers.values()]);
        clearInterval(this.healthTimer);
        this.pending.clear();
        this.readyNodes.clear();
        for (const node of [...this.nodeMap.values()]) {
            clearTimeout(node.handshakeTimer);
            clearTimeout(node.reconnectAttempt);
            // Detach Riffy's close handler before terminating a CONNECTING socket.
            // ws may still emit an asynchronous error during cancellation.
            const socket = node.ws;
            node.ws = null;
            node.connected = false;
            node.destroy(true);
            socket?.removeAllListeners();
            socket?.on?.('error', () => {});
            socket?.terminate?.();
        }
        this.players.clear();
        return this.closedTask;
    }

    watchHandshake(node) {
        if (this.closedTask) return;
        clearTimeout(node.handshakeTimer);
        node.handshakeTimer = setTimeout(() => this.drop(node, 'ready timeout'), 20_000);
        node.handshakeTimer.unref();
    }

    checkHealth(now = Date.now()) {
        for (const node of this.readyNodes) {
            if (now - node.lastStats > 150_000) this.drop(node, 'stats timeout');
        }
        this.recover();
    }

    drop(node, reason) {
        if (!node.ws || node.ws.readyState >= 2) return;
        if ([401, 403].includes(reason)) node.denied = true;
        this.readyNodes.delete(node);
        console.warn('[ LAVALINK ]', node.name, reason);
        node.ws.terminate(); // close -> Riffy reconnect, including a stalled handshake
    }

    get leastUsedNodes() {
        return super.leastUsedNodes.filter(n => this.readyNodes.has(n) && n.sessionId)
            .sort((a, b) => a.penalties - b.penalties);
    }

    // Retry only failures. An empty but valid result needs no extra requests.
    async resolve(options) {
        const nodes = this.leastUsedNodes;
        const preferred = nodes.findIndex(n => n === options.node || n.name === options.node);
        if (preferred > 0) nodes.unshift(nodes.splice(preferred, 1)[0]);
        for (const node of nodes) {
            if (!this.readyNodes.has(node)) continue;
            try {
                const result = await super.resolve({ ...options, node });
                if (result.loadType && result.loadType !== 'error') return result;
            } catch {
                // NodeRest already handles transport errors.
            }
            console.warn('[ LAVALINK ]', node.name, '查詢失敗，嘗試備援');
        }
        throw new Error(this.leastUsedNodes.length ? '所有可用節點都無法解析這次查詢。' : OFFLINE);
    }

    recover() {
        if (this.closedTask) return;
        for (const player of this.pending) {
            if (this.transfers.has(player) || !this.readyNodes.size) continue;
            player.migrating = true;
            const transfer = this.restore(player)
                .catch(() => console.warn('[ LAVALINK ] 播放器切換失敗，稍後重試'))
                .finally(() => {
                    player.migrating = false;
                    this.transfers.delete(player);
                });
            this.transfers.set(player, transfer);
        }
    }

    async restore(player) {
        const oldNode = player.node;
        for (const node of this.leastUsedNodes) {
            if (!this.pending.has(player) || !this.readyNodes.has(node)) continue;
            const session = node.sessionId;
            if (player.connection?.isReady) {
                // Riffy's moveTo omits channelId, required by current v4 nodes.
                // Reuse the guild's Player/Queue. Only commit the target once
                // it accepts voice and playback state together in a single PATCH.
                const { token, endpoint, sessionId } = player.connection.voice;
                const { player: owner, ...filters } = player.filters;
                const data = {
                    voice: { token, endpoint, sessionId, channelId: player.voiceChannel },
                    volume: player.volume, paused: player.paused, filters
                };
                if (player.current?.track && (player.playing || player.paused)) {
                    data.track = { encoded: player.current.track };
                    if (!player.current.info?.stream && player.current.info?.seekable !== false) data.position = player.position;
                }
                const result = await node.rest.updatePlayer({ guildId: player.guildId, data }).catch(() => null);
                if (!result || session !== node.sessionId || !this.readyNodes.has(node)) {
                    console.warn('[ LAVALINK ]', node.name, '未能接手播放器');
                    continue;
                }
                if (!this.pending.has(player)) {
                    if (!this.players.has(player.guildId)) await node.rest.destroyPlayer(player.guildId);
                    return;
                }
            } else if (player.current) {
                return; // Still waiting for fresh Discord voice credentials.
            }
            player.node = node;
            this.pending.delete(player);
            this.emit('playerMigrated', player, oldNode, node);
            return;
        }
    }

    async playIfIdle(player) {
        await this.transfers.get(player);
        if (this.pending.has(player) || !this.readyNodes.has(player.node) ||
            this.players.get(player.guildId) !== player) throw new Error(OFFLINE);
        if (!player.playing && !player.paused && player.queue.length) await player.play();
    }
}

module.exports = { MusicRiffy, OFFLINE };
