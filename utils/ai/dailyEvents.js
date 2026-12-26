'use strict';
const state = require('../runtimeState');
const { randomUUID } = require('node:crypto');

const active = new Set();
const clock = new Intl.DateTimeFormat('sv-SE', {
    timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
});

function timestamp(now) {
    const parts = Object.fromEntries(clock.formatToParts(now).map(p => [p.type, p.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:${parts.second}+08:00`;
}

function filename(guildId, userId) {
    return `events/${guildId}-${userId}.json`;
}

function history(guildId, userId, channelId) {
    return state.read(filename(guildId, userId), []).filter(row => row.channelId === channelId && row.sent);
}

function prompt() {
    return [
        '你是 M.I.O.（米斯卡托尼克大學異常觀測局）的資深調查員。請用繁體中文產生一則當日異常事件。',
        '以冷靜的科學觀測口吻，融入克蘇魯神話、低語或失落地名，保留詭秘感。100 字以內。',
        '依序分行填寫事件等級（低、中、高、致命）、現象類型、地點、異常偏移、紀錄及備註。',
        '事件編號、調查員與時間由系統提供，請省略。'
    ].join('\n');
}

// Keep the generated report until Discord accepts it. Retrying a failed send
// in the same channel reuses the report without consuming another AI request.
async function trigger(message, generate, now = new Date()) {
    const guildId = message.guild?.id || 'dm';
    const file = filename(guildId, message.author.id);
    const time = timestamp(now);
    const day = time.slice(0, 10);
    const channelId = message.channel.id;
    if (active.has(file)) return 'busy';
    active.add(file);
    try {
        const rows = state.read(file, []);
        const today = rows.find(row => row.day === day);
        if (today?.sent) return 'done';
        let event = today;
        if (!event || event.channelId !== channelId) {
            const report = (await generate(prompt(), guildId))?.trim();
            if (!report || report.length > 1700) throw new Error('事件回覆格式錯誤');
            const id = 'MIO-' + day.replaceAll('-', '') + '-' + randomUUID().slice(0, 8).toUpperCase();
            const content = `📓 **事件紀錄**　${id}\n調查員：${message.author.username}\n時間：${time}\n${report}`;
            event = { day, channelId, id, content, sent: false };
        }
        const next = [event, ...rows.filter(row => row.sent && row.day !== day).slice(0, 30)];
        state.write(file, next);
        const response = await message.channel.send({
            content: event.content, allowedMentions: { parse: [] }, nonce: event.id, enforceNonce: true
        });
        event.sent = true;
        event.messageId = response.id;
        state.write(file, next.slice(0, 30));
        return 'sent';
    } finally {
        active.delete(file);
    }
}

module.exports = { trigger, history };
