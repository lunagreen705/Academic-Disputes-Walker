'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const { handleLogCommand } = require('../../utils/trpgManager/logManager');

module.exports = {
    name: 'npc',
    description: '用 NPC 名義發布對話並寫入目前日誌，限主持人。',
    options: [
        { name: 'name', description: 'NPC 姓名', type: Type.String, required: true, max_length: 50 },
        { name: 'text', description: '對話', type: Type.String, required: true, max_length: 1800 }
    ],
    run(client, interaction) {
        return handleLogCommand(interaction, 'npc', null, false, {
            npc: interaction.options.getString('name').trim(), text: interaction.options.getString('text')
        });
    }
};
