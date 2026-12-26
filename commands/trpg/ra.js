//commands/trpg/ra.js
const { ApplicationCommandOptionType } = require('discord.js');
const { rollAbilityRa, checkOptions } = require('../../utils/trpgManager/cocManager/dice.js');

module.exports = {
    name: "ra",
    description: "技能或能力檢定，省略目標值時使用本頻道的調查員卡",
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
            description: '手動目標值 0–100，可省略以讀取調查員卡',
            type: ApplicationCommandOptionType.Integer,
            min_value: 0,
            max_value: 100,
            required: false,
        },
        ...checkOptions
    ],

    run: async (client, interaction, lang) => {
        const skillName = interaction.options.getString('skill');
        const targetValue = interaction.options.getInteger('target');
        await rollAbilityRa(interaction, skillName, targetValue);
    },
};
