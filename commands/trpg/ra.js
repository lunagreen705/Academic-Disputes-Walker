//commands/trpg/ra.js
const { ApplicationCommandOptionType } = require('discord.js');
const { rollAbilityRa, checkOptions } = require('../../utils/trpgManager/cocManager/dice.js');

module.exports = {
    name: "ra",
    description: "技能檢定 (d100擲骰與目標值比較)",
    permissions: "0x0000000000000800",

    options: [
        {
            name: 'skill',
            description: '技能名稱',
            type: ApplicationCommandOptionType.String,
            max_length: 200,
            required: true,
        },
        {
            name: 'target',
            description: '目標數值 (0-100)',
            type: ApplicationCommandOptionType.Integer,
            min_value: 0,
            max_value: 100,
            required: true,
        },
        ...checkOptions
    ],

    run: async (client, interaction, lang) => {
        const skillName = interaction.options.getString('skill');
        const targetValue = interaction.options.getInteger('target');
        await rollAbilityRa(interaction, skillName, targetValue);
    },
};
