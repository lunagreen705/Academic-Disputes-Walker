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
    ops.mark('Lavalink', '連線中');
    client.riffy.on('nodeConnect', music);
    client.riffy.on('nodeDisconnect', music);
    client.on('error', e => ops.fail('Discord API', e));
    client.on('shardResume', () => ops.mark('Discord API', '正常'));
    ops.mark('Gemini', process.env.AI_MODE === 'gemini' && process.env.GEMINI_API_KEY?.trim() ? '尚未呼叫' : '停用（本機模式）');
    return ops;
}

function start(client) {
    const ops = client.ops;
    if (process.env.mongodbUri || config.mongodbUri) {
        let initialized = false;
        void ops.watch('MongoDB', async () => {
            if (!initialized) {
                await db.connectToDatabase();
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
        require('node-cron').schedule('0 3 * * *', async () => {
            if (active) return;
            active = true;
            try {
                await backup(db.getBaseStorage().client);
                ops.mark('備份', '正常');
            } catch (error) { ops.fail('備份', error); }
            finally { active = false; }
        }, { timezone: 'Asia/Taipei' });
        ops.mark('備份', '待執行');
    } else ops.mark('備份', '未設定');

    if (!process.env.TG_TOKEN) ops.mark('Telegram', '未設定');
    else {
        let bot;
        let offset = 0;
        void ops.watch('Telegram', async () => {
            // A single long-poll loop owns the offset. Never retry outgoing sends
            // or delete a webhook when another process owns the account.
            bot ??= require('../Tg/TrManager').initTelegramBot(client);
            const updates = await bot.getUpdates({ offset, timeout: 20 });
            for (const update of updates) {
                if (update.update_id < offset) continue;
                offset = update.update_id + 1;
                try { bot.processUpdate(update); }
                catch (e) { ops.fail('TG 指令', e); }
            }
        }, 300);
    }
}
module.exports = { install, start };
