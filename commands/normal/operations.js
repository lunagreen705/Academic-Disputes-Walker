'use strict';
const { ApplicationCommandOptionType: T, MessageFlags } = require('discord.js');
const { summary } = require('../../utils/ops/monitor');
const config = require('../../config');
const choices = ['MongoDB', 'Telegram', '牌堆', '排程'].map(name => ({ name, value: name }));
module.exports = {
    name: '系統狀態', description: '基地維運與故障診斷，僅限 Bot 擁有者',
    options: [
        { type: T.Subcommand, name: '診斷', description: '服務近況與資源使用量' },
        { type: T.Subcommand, name: '錯誤紀錄', description: '本次啟動以來最近的異常及復原紀錄' },
        { type: T.Subcommand, name: '重試', description: '要求指定服務提前重新檢查', options: [
            { type: T.String, name: '服務', description: '要檢查的服務', choices, required: true }
        ] }
    ],
    async run(client, i) {
        const reply = content => i.reply({ content, flags: MessageFlags.Ephemeral, allowedMentions: { parse: [] } });
        if (!String(config.ownerID || '').split(/[,\s]+/).includes(i.user.id)) return reply('僅限 Bot 擁有者。');
        const command = i.options.getSubcommand();
        if (command === '重試') {
            return reply(client.ops.retry(i.options.getString('服務')) ? '已安排檢查。' : '檢查中、冷卻中或未啟用。');
        }
        const data = client.ops.snapshot();
        if (command === '錯誤紀錄') return reply(data.events.slice(0, 15).map(e =>
            `<t:${Math.floor(e.time / 1000)}:R>　${e.name} · ${e.state} ${e.code}`).join('\n') || '本次啟動尚無近期異常。');
        return reply(summary(data));
    }
};
