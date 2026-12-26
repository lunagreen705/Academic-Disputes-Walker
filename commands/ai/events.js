'use strict';
const { history } = require('../../utils/ai/dailyEvents');

module.exports = {
    name: '事件紀錄',
    description: '私下查閱自己在本頻道的每日異常事件',
    options: [{ name: '日期', description: '台北日期 YYYY-MM-DD，留空顯示本頻道最近一次', type: 3, max_length: 10 }],
    async run(client, interaction) {
        const date = interaction.options.getString('日期');
        const rows = history(interaction.guildId, interaction.user.id, interaction.channelId);
        const entry = date ? rows.find(row => row.day === date) : rows[0];
        return interaction.reply({ content: entry?.content || '本頻道沒有符合的事件紀錄。', ephemeral: true,
            allowedMentions: { parse: [] } });
    }
};
