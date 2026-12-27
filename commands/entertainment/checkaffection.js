'use strict';
const { EmbedBuilder } = require('discord.js');
const config = require('../../config');
const affection = require('../../utils/entertainment/affectionManager');

module.exports = {
    name: 'checkaffection',
    description: '查看機器人對你的好感度。',
    permissions: '0x0000000000000800',
    options: [],
    async run(client, interaction) {
        await interaction.deferReply();
        let points;
        try {
            points = await affection.getAffection(interaction.user.id);
            client.ops?.mark('好感度查詢', '正常');
        } catch (error) {
            client.ops?.fail('好感度查詢', error);
            return interaction.editReply('目前無法核對好感度，請稍後再試。');
        }
        const embed = new EmbedBuilder()
            .setColor(config.embedColor || '#0099ff')
            .setTitle(`💖 好感度查詢：${interaction.user.username}`)
            .setDescription(`學術糾紛對你的好感度目前為 **${points} 點**。`);
        return interaction.editReply({ embeds: [embed] });
    }
};
