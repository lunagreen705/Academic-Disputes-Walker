'use strict';
const { EmbedBuilder } = require('discord.js');
const config = require('../../../config.js');
const { evaluate, rollSingle, RollError, check } = require('../roll');
const { recordRoll } = require('../logManager');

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

async function publish(interaction, title, description, entry, color = config.embedColor || '#0099ff') {
    const embed = new EmbedBuilder().setColor(color).setTitle(title).setDescription(description);
    // Queue in channel order immediately, but only persist a successfully posted roll.
    const sent = interaction.reply({ embeds: [embed] });
    await Promise.all([sent, recordRoll(interaction, entry, sent)]);
}

async function rollDiceRd(interaction, input) {
    let roll;
    try { roll = rollSingle(input); } catch (error) { return invalid(interaction, error); }
    const text = `D${roll.faces} = ${roll.total}`;
    return publish(interaction, `🎲 擲骰結果 (d${roll.faces})`, `你擲出了：**${roll.total}**`,
        { type: 'roll', command: 'rd', ...roll, text });
}

async function rollDiceR(interaction, input) {
    let roll;
    try { roll = evaluate(input); } catch (error) { return invalid(interaction, error); }
    const details = roll.groups.map(({ rolls, faces, total }) =>
        `${rolls.length}D${faces} [${rolls.join(', ')}] = ${total}`).join('\n');
    const description = `**計算過程**\n${details}\n\n**最終結果：${roll.total}**`;
    return publish(interaction, `🎲 通用擲骰：${roll.expression.toUpperCase()}`, description,
        { type: 'roll', command: 'r', ...roll, text: `${roll.expression} = ${roll.total}\n${details}` });
}

async function rollAbilityRa(interaction, skillName, target) {
    const skill = skillName.trim();
    if (!skill || skill.length > 200) return invalid(interaction, new RollError('技能名稱限 1 到 200 字。'));
    const roll = rollSingle(100).total;
    let result;
    try { result = check(roll, target); } catch (error) { return invalid(interaction, error); }
    const [label, color, reaction] = grades[result];
    const description = `擲骰結果：**${roll}** / 目標數值：**${target}**\n\n**${label}**　${reaction}`;
    return publish(interaction, `📊 ${skill} 檢定 (d100)`, description,
        { type: 'check', command: 'ra', skill, target, roll, result,
            text: `${skill} 檢定　${roll} / ${target}　${label}` }, color);
}

module.exports = { rollDiceRd, rollDiceR, rollAbilityRa };
