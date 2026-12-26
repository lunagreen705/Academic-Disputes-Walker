'use strict';
const { PermissionFlagsBits } = require('discord.js');
const { clearMemory } = require('../../utils/ai/aiManager');
const config = require('../../config');

module.exports = {
    name: '清除記憶',
    description: '清除本頻道或討論串的 AI 對話記憶，保留每日事件與人格設定',
    async run(client, interaction) {
        const owner = [config.ownerID].flat().map(String).includes(interaction.user.id);
        if (!owner && !interaction.memberPermissions?.has(PermissionFlagsBits.ManageMessages)) {
            return interaction.reply({ content: '需要本頻道的管理訊息權限。', ephemeral: true });
        }
        clearMemory(interaction.guildId, interaction.channelId);
        await interaction.reply({ content: '已清除本頻道的 AI 對話記憶。', ephemeral: true });
    }
};
