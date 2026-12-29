'use strict';

const { getAIResponse, generateEvent, isGeminiEnabled } = require('../utils/ai/aiManager');
const { trigger } = require('../utils/ai/dailyEvents');

let resumeAt = 0;
async function monitored(client, operation) {
    if (!isGeminiEnabled()) return operation();
    if (Date.now() < resumeAt) throw Error('請稍後再試');
    try {
        const result = await operation();
        client.ops?.mark('Gemini', '正常');
        return result;
    } catch (error) {
        if (Number(error.status || error.code) === 429) resumeAt = Date.now() + 60000;
        client.ops?.fail('Gemini', error);
        throw error;
    }
}

module.exports = {
    name: 'messageCreate',
    async execute(client, message) {
        if (message.author.bot || !message.content) return;
        const daily = message.content.includes('晚上好基地');
        if (!daily && !message.mentions.has(client.user)) return;
        const send = content => message.channel.send({ content, allowedMentions: { parse: [] } });
        try {
            if (daily) {
                const outcome = await trigger(message, (...args) => monitored(client, () => generateEvent(...args)));
                if (outcome === 'done' && message.mentions.has(client.user)) {
                    await send('今天已完成調查，可以在原頻道使用 /事件紀錄 查閱。');
                }
                return;
            }
            const raw = message.content.replace(new RegExp(`<@!?${client.user.id}>`, 'g'), '').trim();
            if (!raw) return;
            await message.channel.sendTyping().catch(() => {});
            const reply = await monitored(client, () => getAIResponse(raw, message.guild?.id, message.channel.id));
            await send(reply);
        } catch (error) {
            console.error('[AI] 回覆失敗', error.code || error.name);
            await send(daily ? '事件尚未確認送達，請稍後再說「晚上好基地」。' : '目前無法回應，請稍後再試。')
                .catch(() => {});
        }
    }
};
