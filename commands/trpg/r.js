//commands/trpg/r.js
const { ApplicationCommandOptionType } = require('discord.js');
const { rollDiceR, hiddenOption, reasonOption } = require('../../utils/trpgManager/cocManager/dice.js');

module.exports = {
    name: "r",
    description: "通用擲骰，可重複擲骰、取高低、加減獎懲骰或暗骰",
    permissions: "0x0000000000000800",

    options: [
        {
            name: 'expression',
            description: '例如 2d6+1d4-3、3#d20、4d6k3、2d20kl1、b2、p',
            type: ApplicationCommandOptionType.String,
            max_length: 200,
            required: true
        },
        reasonOption, hiddenOption
    ],

    run: async (client, interaction, lang) => {
        const expression = interaction.options.getString('expression');
        await rollDiceR(interaction, expression); // 呼叫擲骰邏輯
    },
};
