'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const { handleLogCommand } = require('../../utils/trpgManager/logManager');

module.exports = {
    name: 'narrate',
    description: '發布旁白並寫入目前日誌，限主持人。',
    options: [{ name: 'text', description: '旁白', type: Type.String, required: true, max_length: 1800 }],
    run(client, interaction) {
        return handleLogCommand(interaction, 'narrate', null, false, { text: interaction.options.getString('text') });
    }
};
