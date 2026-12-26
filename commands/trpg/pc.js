'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const { attributes, resources, limits, targetFor, CardError } = require('../../utils/trpgManager/investigator');
const { forPlayer } = require('../../utils/trpgManager/investigatorStore');

const string = (name, description, max_length = 32) =>
    ({ name, description, type: Type.String, required: true, min_length: 1, max_length });
const integer = (name, description, min_value, max_value, required = false) =>
    ({ name, description, type: Type.Integer, min_value, max_value, required });
const name = string('name', '調查員姓名');
const skill = string('skill', '技能名稱，例如偵查或聆聽');
const profile = [
    { ...string('occupation', '職業', 50), required: false },
    integer('age', '年齡', 1, 150),
    ...Object.entries(attributes).map(([key, title]) => integer(key, title, 1, 100)),
    ...Object.entries(resources).map(([key, title]) => integer(key, title, 0, key === 'san' ? 99 : 100))
];
const options = [
    { name: 'new', description: '建卡並在此頻道選用，未指定的能力自動擲骰', options: [name, ...profile] },
    { name: 'list', description: '列出自己在本伺服器的調查員' },
    { name: 'show', description: '私下查看指定卡或目前的調查員卡', options: [{ ...name, required: false }] },
    { name: 'use', description: '在本頻道切換調查員', options: [name] },
    { name: 'rename', description: '更改目前調查員的姓名', options: [name] },
    { name: 'set', description: '設定目前調查員的基本資料、能力或當前資源', options: profile },
    { name: 'skill', description: '新增或更新目前調查員的技能', options: [skill, integer('value', '技能值', 0, 100, true)] },
    { name: 'forget', description: '移除自訂技能，閃避、母語回復預設算法', options: [skill] },
    { name: 'adjust', description: '增減生命、魔法、理智或幸運', options: [
        { name: 'stat', description: '要調整的數值', type: Type.String, required: true,
            choices: Object.entries(resources).map(([value, name]) => ({ value, name })) },
        integer('change', '變化量，扣除請填負數', -100, 100, true)
    ] },
    { name: 'delete', description: '永久刪除指定調查員和所有頻道的選用關係', options: [
        name, { name: 'confirm', description: '確定刪除這張卡', type: Type.Boolean, required: true }
    ] }
].map(sub => ({ type: Type.Subcommand, ...sub }));

function sheet(card) {
    const max = limits(card);
    const { stats } = card;
    const fields = Object.entries(attributes).map(([key, title]) => `${title} ${stats[key]}`);
    const values = Object.keys(resources).map(key => `${key.toUpperCase()} ${stats[key]}/${max[key]}`);
    const skills = card.skills.map(s => `${s.name} ${s.value}`);
    for (const name of ['閃避', '母語']) {
        if (!card.skills.some(s => s.name === name)) skills.push(`${name} ${targetFor(card, name)}`);
    }
    return {
        title: `📋 ${card.name}`,
        color: 0x306765,
        description: [
            [card.occupation, card.age && `${card.age} 歲`].filter(Boolean).join(' ｜ '),
            values.join('　'),
            '\n**能力**',
            fields.slice(0, 4).join('　'), fields.slice(4).join('　'),
            '\n**技能**', skills.join('　')
        ].filter(Boolean).join('\n'),
        footer: { text: '用 /pc skill 設定技能，/ra 省略目標值會讀取本頻道選用的卡。' }
    };
}

function result(action, data) {
    if (action === 'list') {
        const lines = data.cards.map(card => (card.id === data.activeId ? '▶ ' : '• ') + card.name);
        return { content: lines.length ? '你的調查員（▶ 為本頻道選用）\n' + lines.join('\n') :
            '尚未建立調查員。請用 /pc new 建卡。' };
    }
    if (action === 'delete') return { content: `已刪除調查員「${data.name}」。` };
    const text = { new: '已建卡，本頻道開始使用這張卡。', use: '本頻道已切換調查員。', show: '調查員資料' };
    return { content: text[action] ?? '調查員資料已更新。', embeds: [sheet(data)] };
}

module.exports = {
    name: 'pc', description: '管理自己的調查員卡、能力、資源與技能', options,
    async run(client, interaction) {
        await interaction.deferReply({ ephemeral: true });
        const action = interaction.options.getSubcommand();
        const input = {};
        for (const field of options.find(sub => sub.name === action).options ?? []) {
            const method = field.type === Type.Integer ? 'getInteger' : field.type === Type.Boolean ? 'getBoolean' : 'getString';
            const value = interaction.options[method](field.name);
            if (value != null) input[field.name] = value;
        }
        let payload;
        try {
            payload = result(action, await forPlayer(interaction).run(action, input, interaction.id));
        } catch (error) {
            if (!(error instanceof CardError)) console.error('[TRPG] 操作調查員失敗', error.message);
            payload = { content: error instanceof CardError ? error.message : '無法確認調查員資料，請稍後用 /pc show 檢查。' };
        }
        await interaction.editReply({ ...payload, allowedMentions: { parse: [] } });
    }
};
