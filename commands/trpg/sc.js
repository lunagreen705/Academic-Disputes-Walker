'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const { sanityCheck, hiddenOption } = require('../../utils/trpgManager/cocManager/dice');

module.exports = {
    name: 'sc',
    description: '使用目前調查員的 SAN 進行理智檢定，立即扣除對應損失',
    options: [
        { name: 'success', type: Type.String, required: true, max_length: 12, description: '成功損失，例如 0 或 1' },
        { name: 'failure', type: Type.String, required: true, max_length: 12, description: '失敗損失，例如 1d6 或 1d4+1' },
        hiddenOption
    ],
    async run(client, interaction) {
        return sanityCheck(interaction, interaction.options.getString('success'), interaction.options.getString('failure'));
    }
};
