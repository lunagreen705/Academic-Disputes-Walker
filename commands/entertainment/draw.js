//commands/entertainment/draw.js
const { EmbedBuilder, ApplicationCommandOptionType } = require('discord.js');
const config = require("../../config.js");
const deckManager = require('../../utils/entertainment/deckManager.js'); 

const economy = require('../../utils/entertainment/economy');
const { InventoryError } = require('../../utils/entertainment/inventoryManager');

module.exports = {
    async handleButton(i) {
        const [, owner, id, deck, cost, expires] = i.customId.split('|');
        if (owner !== i.user.id || !(Date.now() < Number(expires)) || !economy.enabled() || process.env.BASE_DRAW_PAUSED === '1' ||
            !economy.decks.has(deck) || String(economy.price()) !== cost) {
            return i.reply({ content: '確認已失效，請本人重新使用 /draw。', ephemeral: true });
        }
        await i.deferUpdate();
        let content;
        try {
            const { reward, balance } = await economy.draw(owner, id, deck, deckManager.drawFromDeck);
            content = `已收進背包 · 【${reward.rarity}】${reward.name}\n消耗 ${cost} 點好感度，剩餘 ${balance} 點。`;
        } catch (error) {
            content = error instanceof InventoryError ? error.message : '無法確認入帳，請先查看背包與好感度。';
        }
        return i.editReply({ content, components: [], allowedMentions: { parse: [] } });
    },
    name: "draw",
    description: "從指定牌堆中抽取。",
    permissions: "0x0000000000000800",

 options: [
    {
        name: 'deck',
        description: '選擇要抽取的牌堆',
        type: ApplicationCommandOptionType.String,
        required: true,
        autocomplete: true 
    }
],

    async autocomplete(interaction) {
        const focusedValue = interaction.options.getFocused();

        const availableDecks = deckManager.getAvailableDeckNames(); 

        
        const choices = availableDecks.map(name => ({
            name: name, 
            value: name  
        }));

        // 模糊匹配
        const filtered = choices.filter(choice =>
            choice.name.toLowerCase().includes(focusedValue.toLowerCase()) 
        );


        await interaction.respond(
            filtered.slice(0, 25) 
        );
    },

    run: async (client, interaction, lang) => {
        try {
            const deckName = interaction.options.getString('deck'); 
            if (economy.enabled() && economy.decks.has(deckName)) {
                if (process.env.BASE_DRAW_PAUSED === '1') {
                    return interaction.reply({ ephemeral: true, content: '基地暫停消耗好感度抽取。' });
                }
                const cost = economy.price();
                const key = ['draw', interaction.user.id, interaction.id, deckName, cost, Date.now() + 60000].join('|');
                return interaction.reply({
                    ephemeral: true, content: `${deckName} · 每次消耗 ${cost} 點好感度，抽到的收藏會存入背包。60 秒內確認，逾時不扣點。`,
                    components: [{ type: 1, components: [
                        { type: 2, style: 1, custom_id: key, label: `消耗 ${cost} 點並抽取` }
                    ] }]
                });
            }
            let drawnItem = deckManager.drawFromDeck(deckName);

            if (!drawnItem) {
                const errorEmbed = new EmbedBuilder()
                    .setColor('#ff0000')
                    .setTitle('❌ 錯誤')
                    .setDescription(`找不到牌堆 "${deckName}" 或它目前是空的。請確認你選擇了正確的牌堆。`);
                return interaction.reply({ embeds: [errorEmbed], ephemeral: true });
            }

            const embedTitle = `✨ ${deckName} 牌堆，經過深淵的探索`;
            const embedDescription = `你抽到了：**${drawnItem}**`;

            const embed = new EmbedBuilder()
                .setColor(config.embedColor || '#0099ff')
                .setTitle(embedTitle)
                .setDescription(embedDescription);

            await interaction.reply({ embeds: [embed] });

        } catch (e) {
            console.error('執行 /draw 指令時發生錯誤:', e);
            const errorEmbed = new EmbedBuilder()
                    .setColor('#ff0000')
                    .setTitle('❌ 抽取錯誤')
                    .setDescription('執行指令時發生未預期的錯誤，請稍後再試。');
            await interaction.reply({ embeds: [errorEmbed], ephemeral: true });
        }
    },
};
