'use strict';
const { PermissionFlagsBits } = require('discord.js');
const config = require('../../config');
const { createLogStore, LogError } = require('./logStore');
const { exportWord, renderLog, statistics, textFile } = require('./logOutput');

let store;
function initialize(collections) {
    store = collections ? createLogStore(collections) : null;
}

function scopeOf(source) {
    return { guildId: source.guildId || source.guild?.id, channelId: source.channelId || source.channel?.id };
}

function canManage(source, legacy) {
    const ownerIds = Array.isArray(config.ownerID) ? config.ownerID.map(String) :
        String(config.ownerID || '').split(/[\s,]+/);
    if (ownerIds.includes((source.user || source.author).id)) return true;
    const permissions = source.memberPermissions || source.member?.permissionsIn?.(source.channel);
    return permissions?.has(legacy ? PermissionFlagsBits.Administrator : PermissionFlagsBits.ManageMessages);
}

const mentions = { parse: [], repliedUser: false };
const notices = {
    new: '開始記錄', on: '繼續記錄', off: '暫停記錄', halt: '結束記錄'
};

async function handleLogCommand(source, action, logName, legacy = false) {
    const slash = typeof source.deferReply === 'function';
    const respond = payload => slash
        ? source.editReply({ ...payload, allowedMentions: mentions })
        : source.reply({ ...payload, allowedMentions: mentions });
    try {
        const allowed = canManage(source, legacy) && (!legacy || slash);
        const acknowledged = slash ? source.deferReply({ ephemeral: true }) : undefined;
        const scope = scopeOf(source);
        if (!allowed || !store || !scope.guildId || !scope.channelId) {
            await acknowledged;
            if (!scope.guildId || !scope.channelId) throw new LogError('請在伺服器頻道中使用日誌。');
            if (allowed) throw new LogError('資料庫尚未連線，無法使用日誌。');
            return await respond({ content: legacy ? '舊版日誌僅限伺服器管理員或 Bot 擁有者透過斜線指令查閱。' :
                '你需要本頻道的「管理訊息」權限或為 Bot 擁有者。' });
        }
        // Reserve the channel queue before Discord acknowledges the command.
        const data = await store.command(scope, action, logName, legacy, acknowledged);
        if (action === 'list') {
            const title = legacy ? '舊版伺服器日誌（唯讀）' : '本頻道日誌';
            const lines = data.logs.map(row => {
                const active = data.state?.currentLogName === row.logName;
                return row.logName + (active ? (data.state.isLogging ? '（記錄中）' : '（暫停）') : '');
            });
            const content = [title, ...lines].join('\n');
            return await respond(content.length > 1900 ? textFile(title, content) :
                { content: lines.length ? content : '目前沒有日誌。' });
        }
        if (action === 'get') return await respond(renderLog(data));
        if (action === 'stat') return await respond({ content: statistics(data) });
        if (action === 'del') return await respond({ content: `已刪除「${data.name}」。` });

        let payload;
        if (action === 'export') {
            payload = await exportWord(data);
            if (legacy) return await respond(payload);
        } else if (action === 'end') {
            payload = renderLog(data);
            payload.content = '🔚 已結束記錄。' + payload.content;
        } else {
            payload = { content: `📖 ${notices[action]}「${data.name}」。` };
        }
        await source.channel.send({ ...payload, allowedMentions: mentions });
        if (slash) await respond({ content: '已完成，結果已傳送到本頻道。' });
    } catch (error) {
        if (!(error instanceof LogError)) console.error('[TRPG] 日誌操作失敗', error.message);
        const content = error instanceof LogError ? error.message : '無法確認操作結果，請使用 /log list 查看狀態。';
        if (!slash || source.deferred) await respond({ content }).catch(() => {});
    }
}

async function record(source, pending) {
    const scope = scopeOf(source);
    if (!store || !scope.guildId || !scope.channelId || !source.id) return;
    const author = source.user || source.author;
    try {
        const metadata = {
            eventId: (source.user ? 'interaction:' : 'message:') + source.id,
            authorId: author.id, authorName: source.member?.displayName || author.username,
            at: source.createdAt || new Date()
        };
        // Queue immediately, including when resolving stats from a character sheet.
        await store.append(scope, Promise.resolve(pending).then(entry => entry && { ...entry, ...metadata }));
    } catch (error) {
        // A database failure must never trigger a second Discord reply or a reroll.
        console.error('[TRPG] 無法記錄事件', error.message);
    }
}

function recordMessage(message) {
    if (message.author.bot || !message.content) return;
    return record(message, { type: 'message', text: message.content });
}

function recordRoll(interaction, published) {
    return record(interaction, published);
}

module.exports = { initialize, handleLogCommand, recordMessage, recordRoll };
