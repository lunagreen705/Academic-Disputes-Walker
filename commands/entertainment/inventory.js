'use strict';
const { EmbedBuilder, ApplicationCommandOptionType: T, MessageFlags, ButtonStyle, ComponentType } = require('discord.js');
const config = require('../../config');
const inventory = require('../../utils/entertainment/inventoryManager');
const decks = require('../../utils/entertainment/deckManager');
const economy = require('../../utils/entertainment/economy');
const PAGE_SIZE = 10;
const label = type => type === 'title' ? '🏅 稱號' : '📦 物品';
const escape = s => String(s).replace(/[\\`*_~|>]/g, '\\$&');
const userOption = (required = false) => ({ name: '對象', description: '選擇玩家', type: T.User, required });
const views = new Map([['查看', undefined], ['物品', 'item'], ['稱號', 'title'], ['圖鑑', null]]);
const idOption = (name = '編號', description = '輸入名稱或完整編號') => ({ name, description, type: T.String, required: true, autocomplete: true });
const sub = (name, description, options = []) => ({ name, description, type: T.Subcommand, options });
function expireReply(interaction) {
    const timer = setTimeout(async () => {
        try {
            await interaction.deleteReply();
        } catch (error) {
            // A moderator or the author may have already deleted the message.
            if (error.code !== 10008) console.warn('[ INVENTORY ] 回覆刪除失敗', error.code);
        }
    }, 60_000);
    timer.unref?.();
}
function embed(title, description) { return new EmbedBuilder().setColor(config.embedColor || '#0099ff').setTitle(title).setDescription(description || '目前沒有資料。'); }
function line(item, equipped) { return `${label(item.type)}${item.rarity ? '【' + item.rarity + '】' : ''} **${escape(item.name)}**${item.id === equipped ? '（已裝備）' : ''}\n編號：\`${item.id}\``; }
function tradeLine(t) { return `\`${t._id}\`\n<@${t.from}> 提供 ${escape(t.give.name)} ⇄ <@${t.to}> 提供 ${escape(t.want.name)}\n截止：<t:${Math.floor(+t.expiresAt / 1000)}:R>`; }
function owners() { const ids = config.ownerID; return Array.isArray(ids) ? ids.map(String) : typeof ids === 'string' ? ids.split(/[\s,]+/).filter(Boolean) : []; }
async function inventoryPage(user, command, requested) {
    const catalog = command === '圖鑑';
    const { items, equippedTitle } = catalog
        ? { items: economy.collection(await inventory.getProfile(user.id)).entries }
        : await inventory.list(user.id, views.get(command));
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE));
    const page = Math.min(pages, Math.max(1, requested));
    const view = items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
    const button = (label, destination) => ({
        type: ComponentType.Button, style: ButtonStyle.Secondary, label,
        custom_id: `背包|${user.id}|${command}|${destination}`,
        disabled: destination < 1 || destination > pages
    });
    return {
        embeds: [embed(`🎒 ${user.username}｜${command}`, view.map(x => catalog ? `${label(x.type)}【${x.rarity}】${escape(x.name)}` : line(x, equippedTitle)).join('\n\n'))
            .setFooter({ text: `第 ${page}/${pages} 頁・${items.length} 件｜僅本人可翻頁` })],
        components: pages > 1 ? [{ type: ComponentType.ActionRow, components: [
            button('上一頁', page - 1), button('下一頁', page + 1)
        ] }] : []
    };
}
module.exports = {
    name: '背包', description: '查詢基地收藏、裝備稱號與交換收藏品。', permissions: '0x0000000000000800',
    options: [
        sub('查看', '查看全部收藏'),
        sub('物品', '查看異常物品'),
        sub('稱號', '查看已取得的稱號'),
        sub('圖鑑', '按名稱、稀有度與類型查看收藏紀錄'),
        sub('成就', '查看收藏成就及回收材料'),
        sub('回收', '將一件物品永久換成材料，須再確認', [idOption()]),
        sub('詳情', '查看收藏品詳細資訊', [idOption()]),
        sub('裝備', '裝備一個持有的稱號', [idOption()]),
        sub('卸下', '卸下目前稱號'),
        sub('交易', '提出一對一收藏品交換', [userOption(true), idOption('提供', '你願意交換的收藏品'), { name: '索取', description: '輸入對方分享的完整收藏品編號', type: T.String, required: true }]),
        sub('交易列表', '查看最近的待處理交換'),
        sub('接受', '接受別人向你提出的交易', [idOption('交易編號')]),
        sub('取消', '取消或拒絕一筆待處理交易', [idOption('交易編號')]),
        sub('測試發放', '僅 Bot 擁有者測試背包', [userOption(true), { name: '種類', description: '要發放的測試收藏品', type: T.String, required: true, choices: [{ name: '異常物品', value: 'item' }, { name: '隨機稱號', value: 'title' }] }])
    ],
    async handleButton(interaction) {
        const [, owner, command, page] = interaction.customId.split('|');
        if (owner === interaction.user.id && command === '回收') {
            const [, , , itemId, expires] = interaction.customId.split('|');
            await interaction.deferUpdate();
            let content;
            try {
                if (!(Date.now() < Number(expires))) throw new inventory.InventoryError('已逾時，物品仍在背包。');
                const item = await inventory.inspect(owner, itemId);
                const { amount, total } = await economy.recycle(owner, item);
                content = `回收完成，取得 ${amount} 份材料，目前共 ${total} 份。`;
            } catch (error) {
                content = error instanceof inventory.InventoryError ? error.message : '回收結果未確認，請先查看背包。';
            }
            return interaction.editReply({ content, components: [] });
        }
        if (owner !== interaction.user.id || !views.has(command) || !/^\d{1,4}$/.test(page)) {
            return interaction.reply({ content: '只能操作自己的背包。', flags: MessageFlags.Ephemeral });
        }
        await interaction.deferUpdate();
        const result = await inventoryPage(interaction.user, command, Number(page));
        await interaction.editReply(result);
    },
    async autocomplete(interaction) {
        try {
            const userId = interaction.user.id;
            const command = interaction.options.getSubcommand();
            const focused = interaction.options.getFocused(true);
            const q = String(focused.value).toLowerCase();
            let choices;
            if (command === '接受' || command === '取消') {
                const records = await inventory.listTrades(userId, command === '接受');
                choices = records.map(x => ({ name: `${x.give.name} ⇄ ${x.want.name} (${x._id.slice(-6)})`.slice(0, 100), value: x._id }));
            } else {
                if (focused.name === '索取') return interaction.respond([]);
                const { items, equippedTitle } = await inventory.list(userId, command === '裝備' ? 'title' : undefined);
                choices = items.filter(x => command !== '回收' || (x.type === 'item' && x.source !== 'test' && x.tradeable !== false))
                    .filter(x => command !== '交易' || (x.tradeable !== false && x.id !== equippedTitle)).map(x => ({ name: `${label(x.type)} ${x.name} (${x.id.slice(-6)})`.slice(0, 100), value: x.id }));
            }
            await interaction.respond(choices.filter(x => x.name.toLowerCase().includes(q) || x.value.includes(q)).slice(0, 25));
        } catch (error) {
            console.error('[ INVENTORY AUTOCOMPLETE ]', error.message);
            if (!interaction.responded) await interaction.respond([]).catch(() => {});
        }
    },
    async run(client, interaction) {
        const command = interaction.options.getSubcommand();
        const userId = interaction.user.id;
        const options = interaction.options;
        await interaction.deferReply(command === '回收' ? { flags: MessageFlags.Ephemeral } : undefined);
        try {
            let result;
            switch (command) {
                case '成就': {
                    const { achievements, scrap } = economy.collection(await inventory.getProfile(userId));
                    result = { embeds: [embed(`基地成就 · 材料 ${scrap} 份`,
                        achievements.map(([name, done]) => (done ? '✅ ' : '🔒 ') + name).join('\n'))] };
                    break;
                }
                case '回收': {
                    const item = await inventory.inspect(userId, options.getString('編號', true));
                    if (item.type !== 'item' || item.tradeable === false || item.source === 'test') {
                        throw new inventory.InventoryError('只能回收可交易的正式物品。');
                    }
                    result = {
                        content: `永久回收「${escape(item.name)}」可換得 ${economy.values[economy.card(item).rarity]} 份材料。無法復原，30 秒後取消。`,
                        components: [{ type: 1, components: [{
                            type: 2, style: 4, label: '確認回收',
                            custom_id: `背包|${userId}|回收|${item.id}|${Date.now()+30000}`
                        }] }]
                    };
                    break;
                }
                case '圖鑑': case '查看': case '物品': case '稱號': {
                    result = await inventoryPage(interaction.user, command, 1);
                    break;
                }
                case '詳情': {
                    const item = await inventory.inspect(userId, options.getString('編號', true));
                    result = { embeds: [embed(escape(item.name), `${label(item.type)}${item.rarity ? '【' + item.rarity + '】' : ''}\n編號：\`${item.id}\`\n取得時間：<t:${Math.floor(+item.createdAt / 1000)}:F>\n可交易：${item.tradeable === false ? '否' : '是'}\n來源：${escape(item.source || '未知')}`)] };
                    break;
                }
                case '裝備': {
                    const id = options.getString('編號', true);
                    await inventory.equip(userId, id);
                    result = { content: '🏅 已裝備稱號。' };
                    break;
                }
                case '卸下': await inventory.unequip(userId); result = { content: '已卸下稱號。' }; break;
                case '交易': {
                    const target = options.getUser('對象', true);
                    if (target.bot) throw new inventory.InventoryError('不能與 Bot 交易。');
                    const t = await inventory.createTrade({ id: interaction.id, from: userId, to: target.id, giveId: options.getString('提供', true), wantId: options.getString('索取', true) });
                    result = { embeds: [embed('🤝 收藏品交換提議', tradeLine(t) + '\n\n請指定收件人使用 `/背包 接受` 或 `/背包 取消`。')] };
                    break;
                }
                case '交易列表': {
                    const records = await inventory.listTrades(userId);
                    // Keep the embed within Discord's description limit.
                    const shown = [];
                    for (const record of records.slice(0, 10)) {
                        const line = tradeLine(record);
                        if ([...shown, line].join('\n\n').length > 3900) break;
                        shown.push(line);
                    }
                    result = { embeds: [embed('🤝 待處理交易', shown.join('\n\n')).setFooter({ text: `顯示最近 ${shown.length} 筆；接受／取消的編號欄可搜尋最近 25 筆` })] };
                    break;
                }
                case '接受': {
                    const t = await inventory.acceptTrade(userId, options.getString('交易編號', true));
                    result = { content: `✅ 交易已完成：${escape(t.give.name)} ⇄ ${escape(t.want.name)}` };
                    break;
                }
                case '取消': await inventory.cancelTrade(userId, options.getString('交易編號', true)); result = { content: '已取消／拒絕交易。' }; break;
                case '測試發放': {
                    if (process.env.INVENTORY_TEST_GRANT !== 'true' || !owners().includes(userId)) throw new inventory.InventoryError('測試發放未啟用，或你不是 Bot 擁有者。');
                    const target = options.getUser('對象', true);
                    if (target.bot) throw new inventory.InventoryError('不能發放給 Bot。');
                    const type = options.getString('種類', true);
                    const deck = type === 'title' ? '隨機稱號' : '異常物品';
                    const name = decks.drawFromDeck(deck);
                    if (typeof name !== 'string' || !name.trim()) throw new inventory.InventoryError('動態牌堆尚未載入或抽取失敗。');
                    const item = await inventory.grantReward(target.id, { id: interaction.id, type, name, source: 'test' });
                    result = { embeds: [embed('🧪 測試發放成功', line(item))] };
                    break;
                }
                default: throw new inventory.InventoryError('未知指令。');
            }
            await interaction.editReply({ ...result, allowedMentions: { parse: [] } });
        } catch (error) {
            if (!(error instanceof inventory.InventoryError)) console.error('[ INVENTORY ]', error);
            const message = error instanceof inventory.InventoryError ? error.message : '背包或交易資料庫操作未確認成功，請先查詢收藏及交易狀態再重試。';
            await interaction.editReply({ content: `⚠️ ${message}`, embeds: [], allowedMentions: { parse: [] } }).catch(console.error);
        } finally {
            expireReply(interaction);
        }
    }
};
