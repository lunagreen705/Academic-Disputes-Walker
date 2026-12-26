//commands/trpg/r.js
const { ApplicationCommandOptionType } = require('discord.js');
const { rollDiceR } = require('../../utils/trpgManager/cocManager/dice.js'); 

module.exports = {
    name: "r",
    description: "通用擲骰，支援多組骰子、括號與四則運算",
    permissions: "0x0000000000000800",

    options: [
        {
            name: 'expression',
            description: '例如 2d6+1d4-3 或 (2d6+6)*5',
            type: ApplicationCommandOptionType.String,
            max_length: 200,
            required: true
        }
    ],

    run: async (client, interaction, lang) => {
        const expression = interaction.options.getString('expression');
        await rollDiceR(interaction, expression); // 呼叫擲骰邏輯
    },
};
