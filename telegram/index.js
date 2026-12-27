'use strict';

const path = require('node:path');
const http = require('node:http');
const { MongoClient } = require('mongodb');
const { createNotices } = require('./notices');
const { createReaders, isReader } = require('./readers');
const { createPublications } = require('./publications');
const { poll, report } = require('./poll');

function settings(env) {
    const token = env.TG_TOKEN?.trim();
    const uri = env.TG_MONGODB_URI || env.mongodbUri;
    const admin = Number(env.TG_ADMIN_ID);
    const port = Number(env.PORT || 0);
    if (!token || !uri || !/^[1-9]\d*$/.test(env.TG_ADMIN_ID || '') || !isReader(admin)) {
        throw Error('請設定 TG_TOKEN、TG_ADMIN_ID 與 TG_MONGODB_URI（或 mongodbUri）。');
    }
    if (!Number.isInteger(port) || port < 0 || port > 65535) throw Error('PORT 格式錯誤。');
    return { admin, token, uri, port, feed: env.TG_PIXIV_FEED_URL?.trim() };
}

async function main({ admin, token, uri, port, feed }) {
    const stop = new AbortController();
    const { signal } = stop;
    const health = { state: 'starting' };
    const mongo = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 });
    const db = mongo.db('Telegram-Bot');
    const readers = createReaders(db.collection('Subscribers'));
    const { TelegramBot } = require('node-telegram-bot-api');
    const bot = new TelegramBot(token, {
        polling: false, filepath: false,
        request: {
            timeoutMs: 35000,
            maxRetriesOn429: 1,
            fetch(url, init) {
                const signals = [init.signal, AbortSignal.timeout(35000)];
                if (url.endsWith('/getUpdates') || url.endsWith('/getMe')) signals.push(signal);
                return fetch(url, { ...init, signal: AbortSignal.any(signals) });
            }
        }
    });
    const server = port ? http.createServer((req, res) => {
        if (!['/', '/health'].includes(req.url)) return res.writeHead(404).end();
        res.writeHead(health.state === 'ready' ? 200 : 503, {
            'Content-Type': 'application/json', 'Cache-Control': 'no-store'
        }).end(JSON.stringify({
            polling: health.state, lastPoll: health.lastPoll, pollMs: health.pollMs,
            consecutiveFailures: health.consecutiveFailures, lastError: health.lastError,
            lastErrorAt: health.lastErrorAt, retryAt: health.retryAt
        }));
    }) : null;
    const shutdown = () => {
        health.state = 'stopping';
        stop.abort();
    };
    process.on('SIGTERM', shutdown);
    process.on('SIGINT', shutdown);
    try {
        if (server) await new Promise((resolve, reject) => {
            server.once('error', reject);
            server.listen(port, '0.0.0.0', resolve);
        });
        await poll({
            bot, signal, health,
            connect: async () => {
                await mongo.connect();
                if (!signal.aborted) await db.command({ ping: 1 });
            },
            create: async (username, botId) => {
                const store = createPublications(db, botId, admin);
                await Promise.all([store.prepare(), readers.prepare()]);
                return createNotices({
                    admin, username, bot, readers, store, feed, report,
                    active: () => !signal.aborted && health.state === 'ready'
                });
            }
        });
    } finally {
        try {
            const closed = server && new Promise(resolve => server.close(resolve));
            await Promise.all([closed, mongo.close()]);
        } finally {
            process.off('SIGINT', shutdown);
            process.off('SIGTERM', shutdown);
        }
    }
}

if (require.main === module) {
    require('dotenv').config({ path: path.join(__dirname, '.env'), quiet: true });
    try {
        main(settings(process.env)).catch(error => { report(error); process.exitCode = 1; });
    } catch (error) {
        console.error(error.message);
        process.exitCode = 1;
    }
}
module.exports = { main, settings };
