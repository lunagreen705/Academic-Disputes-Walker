'use strict';
const { createMonitor } = require('./monitor');
const db = require('../db/mongodb');
const log = require('../trpgManager/logManager');
const decks = require('../entertainment/deckManager');
const config = require('../../config');

function install(client) {
    const alertId = process.env.OPS_ALERT_CHANNEL_ID;
    const ops = createMonitor(client, {
        notify: alertId ? async event => {
            const channel = await client.channels.fetch(alertId);
            await channel.send({ content: `基地通報 · ${event.name} ${event.state} ${event.code}`,
                allowedMentions: { parse: [] } });
        } : undefined
    });
    const music = () => {
        if (client.riffy.leastUsedNodes.length) ops.mark('Lavalink', '正常');
        else ops.fail('Lavalink', { code: 'EOFFLINE' });
    };
    if (client.riffy) {
        ops.mark('Lavalink', '連線中');
        client.riffy.on('nodeConnect', music);
        client.riffy.on('nodeDisconnect', music);
    } else ops.fail('Lavalink', { code: 'EOFFLINE' });
    client.on('error', e => ops.fail('Discord API', e));
    client.on('shardResume', () => ops.mark('Discord API', '正常'));
    ops.mark('Gemini', process.env.GEMINI_API_KEY ? '尚未呼叫' : '未設定');
    return ops;
}

function start(client) {
    const ops = client.ops;
    if (process.env.mongodbUri || config.mongodbUri) {
        let initialized = false;
        void ops.watch('MongoDB', async () => {
            if (!initialized) {
                await db.connectToDatabase();
                if (client.lifecycle?.stopping) return;
                const collections = db.getCollections();
                log.initialize(collections, { discord: client });
                initialized = true;
            }
            await db.ping();
        });
    } else {
        log.initialize(null);
        ops.mark('MongoDB', '未設定');
    }

    void ops.watch('牌堆', () => {
        const complete = () => ['異常物品', '隨機稱號'].every(name => decks.getAvailableDeckNames().includes(name));
        if (!complete()) decks.loadDecks();
        if (!complete()) throw Error('missing deck');
    }, 300000);

    if (process.env.BACKUP_DIR && process.env.BACKUP_KEY_HEX) {
        const { backup } = require('./backup');
        let active = false;
        client.backupJob = require('node-cron').schedule('0 3 * * *', () => client.lifecycle.run(async () => {
            if (active) return;
            active = true;
            try {
                await backup(db.getBaseStorage().client);
                ops.mark('備份', '正常');
            } catch (error) { ops.fail('備份', error); }
            finally { active = false; }
        }), { timezone: 'Asia/Taipei' });
        ops.mark('備份', '待執行');
    } else ops.mark('備份', '未設定');
}
module.exports = { install, start };
