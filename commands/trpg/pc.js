'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const rules = require('../../utils/trpgManager/coc/rules');
const { enhanced, derived, attributes, resources, limits, targetFor, CardError } = require('../../utils/trpgManager/investigator');
const { getEditorURL, getEditorAuth } = require('../../utils/trpgManager/logManager');
const { forPlayer } = require('../../utils/trpgManager/investigatorStore');

const string = (name, description, max_length = 32) =>
    ({ name, description, type: Type.String, required: true, min_length: 1, max_length });
const integer = (name, description, min_value, max_value, required = false) =>
    ({ name, description, type: Type.Integer, min_value, max_value, required });
const name = string('name', '調查員姓名');
const skill = { ...string('skill', '技能名稱，例如偵查或聆聽'), autocomplete: true };
const profile = [
    { ...string('occupation', '用清單選職業，或輸入自訂名稱', 50), required: false, autocomplete: true },
    integer('age', '年齡', 1, 150),
    integer('penalty', '護甲的移動力減值，不穿填 0', 0, 9),
    ...Object.entries(attributes).map(([key, title]) => integer(key, title, 1, 100)),
    ...Object.entries(resources).map(([key, title]) => integer(key, title, 0, key === 'san' ? 99 : 100))
];
const options = [
    { name: 'editor', description: '取得私人登入連結，配對本頻道並同步自己的角色' },
    { name: 'logout', description: '撤銷自己在本伺服器的所有手冊登入與未使用的配對連結' },
    { name: 'new', description: '建卡並在此頻道選用，未指定的能力自動擲骰', options: [name, ...profile] },
    { name: 'list', description: '列出自己在本伺服器的調查員' },
    { name: 'show', description: '私下查看指定卡或目前的調查員卡', options: [{ ...name, required: false }] },
    { name: 'use', description: '在本頻道切換調查員', options: [name] },
    { name: 'rename', description: '更改目前調查員的姓名', options: [name] },
    { name: 'set', description: '設定目前調查員的基本資料、能力或當前資源', options: [
        ...profile, { name: 'upgrade', type: Type.Boolean, description: '舊卡填 true 套用 V1.5 規則，保留原有技能值' }
    ] },
    { name: 'inspect', description: '私下查詢普通、困難和極限門檻，不擲骰', options: [skill] },
    { name: 'train', description: '調整技能配點。輸入各欄總點數，未填的欄位保留', options: [
        skill, integer('career', '投入的職業點總數', 0, 100), integer('interest', '投入的興趣點總數', 0, 100),
        integer('growth', '累積成長點數', 0, 100), integer('base', '僅自訂技能可填初始值', 0, 100)
    ] },
    { name: 'skill', description: '新增或更新目前調查員的技能', options: [skill, integer('value', '技能值', 0, 100, true)] },
    { name: 'forget', description: '移除自訂值或配點，回復原有基礎值', options: [skill] },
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
    const detail = [];
    if (enhanced(card)) {
        const d = derived(card);
        const { career, used, interest, credit } = rules.budget(card);
        detail.push('移動 ' + d.move + '　體格 ' + d.build + '　DB ' + d.db + '　重傷 ' + d.wound);
        detail.push('剩餘職業點 ' + (career == null ? '未指定' : (career - used.career) + '/' + career) +
            '　興趣點 ' + (interest - used.interest) + '/' + interest);
        if (credit) {
            const score = targetFor(card, '信用評級');
            detail.push('信用 ' + score + '（建議 ' + credit.join('–') + '）' +
                (score < credit[0] || score > credit[1] ? '　待核對' : ''));
        }
    }
    return {
        title: `📋 ${card.name}`,
        color: 0x306765,
        description: [
            [card.occupation, card.jobId && '#' + card.jobId, card.age && `${card.age} 歲`].filter(Boolean).join(' ｜ '),
            values.join('　'), ...detail,
            '\n**能力**',
            fields.slice(0, 4).join('　'), fields.slice(4).join('　'),
            '\n**技能**', skills.join('　')
        ].filter(Boolean).join('\n'),
        footer: { text: enhanced(card)
            ? 'V1.5 ｜ /pc train 配點 · /pc inspect 查門檻 · /ra 直接檢定。手動值不計入配點。'
            : '舊卡 ｜ /pc set upgrade:true 可啟用新版規則。' }
    };
}

function result(action, data) {
    if (action === 'inspect') {
        const { regular, hard, extreme } = rules.thresholds(data.value);
        return { content: data.name + ' ｜ ' + data.skill + '\n普通 ' + regular + '　困難 ' + hard + '　極限 ' + extreme };
    }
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
    async autocomplete(interaction) {
        const field = interaction.options.getFocused(true);
        const q = String(field.value).normalize('NFKC').toLowerCase().trim();
        const choices = field.name === 'occupation'
            ? rules.occupations.map(j => ({ name: j.name + ' #' + j.id + ' ｜ 信用 ' + j.credit.join('–'), value: '#' + j.id }))
            : rules.skills.map(s => ({ name: s.name, value: s.name }));
        await interaction.respond(choices.filter(c => c.name.normalize('NFKC').toLowerCase().includes(q)).slice(0, 25));
    },
    async run(client, interaction) {
        await interaction.deferReply({ ephemeral: true });
        const action = interaction.options.getSubcommand();
        if (action === 'editor' || action === 'logout') {
            const service = getEditorAuth();
            const url = getEditorURL();
            let content;
            try {
                if (action === 'logout') {
                    if (!service) content = '尚未連接角色資料庫，無法確認登出。';
                    else {
                        await service.revoke(interaction);
                        content = '已撤銷你在本伺服器的手冊登入與配對連結。角色與裝置上的檔案均保留。';
                    }
                } else if (service) content = await service.issue(interaction);
                else content = url ? '調查員手冊　<' + url + '>\n尚未連接角色資料庫，請先使用本機存檔。'
                    : '此 Bot 尚未啟用網頁手冊。可使用離線 HTML，或直接用 /pc new 建卡。';
            } catch {
                content = '無法處理登入或登出。請確認你在伺服器頻道中，稍後再試。';
            }
            return interaction.editReply({ content, allowedMentions: { parse: [] } });
        }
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
