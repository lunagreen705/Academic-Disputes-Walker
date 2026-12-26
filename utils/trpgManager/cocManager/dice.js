'use strict';
const { EmbedBuilder, ApplicationCommandOptionType: Type } = require('discord.js');
const config = require('../../../config.js');
const { rollExpression, percentile, rollSingle, RollError, check, rules } = require('../roll');
const { recordRoll, channelRule } = require('../logManager');
const { CardError, targetFor } = require('../investigator');
const { forPlayer } = require('../investigatorStore');

const hiddenOption = { name: 'hidden', type: Type.Boolean, description: '暗骰，只有你能看到，且不寫入團錄' };
const reasonOption = { name: 'reason', type: Type.String, description: '這次擲骰的用途', max_length: 100 };
const checkOptions = [
    { name: 'bonus', type: Type.Integer, description: '獎勵或懲罰骰，預設不用', choices: [
        { name: '獎勵 1 顆', value: 1 }, { name: '獎勵 2 顆', value: 2 },
        { name: '懲罰 1 顆', value: -1 }, { name: '懲罰 2 顆', value: -2 }
    ] },
    { name: 'rule', type: Type.String, description: '本次檢定的房規，預設沿用頻道房規',
        choices: Object.entries(rules).map(([value, name]) => ({ value, name })) },
    hiddenOption
];

const grades = {
    critical: ['大成功', '#8B0000', '你掌握了超出常理的運勢。局面已定，繼續推進！'],
    fumble: ['大失敗', '#000000', '完全的失控。你浪費了時間，現在局面更糟了。立即修正，否則後果自負。'],
    extreme: ['極限成功', '#6A0DAD', '極致的精確。你的判斷無懈可擊，執行得完美。現在，把這優勢維持下去。'],
    hard: ['艱難成功', '#4B0082', '結果尚可。你克服了挑戰，但仍需提高效率。下次必須做得更好。'],
    success: ['一般成功', '#1E90FF', '完成了任務。這是基本要求，沒有值得誇耀之處。'],
    failure: ['失敗', '#CC0000', '效率低下，未能達成目標。這不是一個可接受的結果。找出問題，重新評估。']
};

function invalid(interaction, error) {
    if (!(error instanceof RollError)) throw error;
    return interaction.reply({ content: '❌ ' + error.message, ephemeral: true });
}

async function sendRoll(interaction, build, hidden, deferred) {
    if (deferred) await interaction.deferReply({ ephemeral: hidden });
    let payload;
    try {
        payload = await build();
    } catch (error) {
        const known = error instanceof CardError || error instanceof RollError;
        if (!known) console.error('[TRPG] 無法取得調查員檢定結果', error.message);
        const content = known ? error.message : '無法確認調查員資料，請用 /pc show 核對後再操作。';
        if (deferred) await interaction.editReply({ content });
        else await interaction.reply({ content, ephemeral: true });
        return null;
    }
    let { title, description, entry, color = config.embedColor || '#0099ff' } = payload;
    const reason = interaction.options.getString('reason')?.trim();
    if (reason) {
        description = `用途：${reason}\n${description}`;
        entry.text = `用途：${reason}\n${entry.text}`;
        entry.reason = reason;
    }
    const embed = new EmbedBuilder().setColor(color).setTitle((hidden ? '🔒 ' : '') + title).setDescription(description);
    if (deferred) await interaction.editReply({ embeds: [embed] });
    else await interaction.reply({ embeds: [embed], ephemeral: hidden });
    return entry;
}

async function publish(interaction, build, deferred = false) {
    const hidden = interaction.options.getBoolean('hidden') === true;
    const sent = sendRoll(interaction, build, hidden, deferred);
    if (hidden) {
        await sent;
        return;
    }
    await Promise.all([sent, recordRoll(interaction, sent)]);
}

async function rollDiceRd(interaction, input) {
    let roll;
    try { roll = rollSingle(input); } catch (error) { return invalid(interaction, error); }
    const text = `D${roll.faces} = ${roll.total}`;
    return publish(interaction, () => ({
        title: `🎲 擲骰結果 (d${roll.faces})`, description: `你擲出了：**${roll.total}**`,
        entry: { type: 'roll', command: 'rd', ...roll, text }
    }));
}

function describeGroup(group) {
    if (group.candidates) {
        const kind = group.modifier > 0 ? '獎勵' : '懲罰';
        return `${kind}骰 ×${Math.abs(group.modifier)} [${group.candidates.join(', ')}] → ${group.total}`;
    }
    const kept = group.kept ? ` → 保留 [${group.kept.join(', ')}]` : '';
    return `${group.rolls.length}D${group.faces} [${group.rolls.join(', ')}]${kept} = ${group.total}`;
}

async function rollDiceR(interaction, input) {
    let roll;
    try { roll = rollExpression(input); } catch (error) { return invalid(interaction, error); }
    const { expression, results } = roll;
    const details = results.map((row, i) => {
        const prefix = results.length > 1 ? `第 ${i + 1} 次　` : '';
        return prefix + row.groups.map(describeGroup).join('\n') + `\n**最終結果：${row.total}**`;
    }).join('\n\n');
    // Leave space for the optional reason within Discord's description limit.
    const summary = results.map((row, i) => `第 ${i + 1} 次　${row.total}`).join('\n');
    const description = details.length > 3800 ? `**明細過長，列出各次結果**\n${summary}` : `**計算過程**\n${details}`;
    const data = results.length === 1 ? results[0] : roll;
    return publish(interaction, () => ({
        title: `🎲 通用擲骰：${expression.toUpperCase()}`, description,
        entry: { type: 'roll', command: 'r', ...data, text: expression + '\n' + details.replaceAll('**', '') }
    }));
}

async function rollAbilityRa(interaction, skillName, target) {
    const skill = skillName.trim();
    if (!skill || skill.length > 200) return invalid(interaction, new RollError('技能名稱限 1 到 200 字。'));
    const modifier = interaction.options.getInteger('bonus') ?? 0;
    const selectedRule = interaction.options.getString('rule');
    const useCard = target == null;
    return publish(interaction, async () => {
        const rule = selectedRule ?? await channelRule(interaction);
        const card = useCard ? await forPlayer(interaction).run('show') : null;
        const value = card ? targetFor(card, skill) : target;
        const dice = percentile(modifier);
        const roll = dice.total;
        const result = check(roll, value, rule);
        const [label, color, reaction] = grades[result];
        const actor = card ? `調查員：${card.name}\n` : '';
        const detail = actor + (modifier ? describeGroup(dice) + '\n' : '');
        const description = `${detail}擲骰結果：**${roll}** / 目標數值：**${value}**\n${rules[rule]}\n\n**${label}**　${reaction}`;
        return {
            title: `📊 ${skill} 檢定 (d100)`, description, color,
            entry: {
                type: 'check', command: 'ra', skill, target: value, roll, result, rule, modifier,
                candidates: dice.candidates, ...(card && { cardId: card.id, cardName: card.name }),
                text: `${detail}${skill} 檢定　${roll} / ${value}　${label}　${rules[rule]}`
            }
        };
    }, useCard);
}

async function sanityCheck(interaction, success, failure) {
    return publish(interaction, async () => {
        const result = await forPlayer(interaction).run('sc', { success, failure }, interaction.id);
        const { name, passed, roll, before, after, cost, loss } = result;
        const text = `${name}　${roll} / ${before}　${passed ? '成功' : '失敗'}\n損失 ${cost}，實扣 ${loss} 點　SAN ${before} → ${after}`;
        return {
            title: '🧠 理智檢定', description: text, color: passed ? '#306765' : '#AA4444',
            entry: { type: 'sanity', command: 'sc', ...result, text }
        };
    }, true);
}

module.exports = { rollDiceRd, rollDiceR, rollAbilityRa, sanityCheck, hiddenOption, reasonOption, checkOptions };
