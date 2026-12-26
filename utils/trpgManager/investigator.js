'use strict';

const rules = require('./coc/rules');
const { randomUUID } = require('node:crypto');
const { evaluate, percentile } = require('./roll');

class CardError extends Error {}

const attributes = {
    str: '力量', con: '體質', siz: '體型', dex: '敏捷',
    app: '外貌', int: '智力', pow: '意志', edu: '教育'
};
const resources = { hp: '生命', mp: '魔法', san: '理智', luck: '幸運' };
const fields = { ...attributes, ...resources };
const normalize = value => value.normalize('NFKC').trim().toLowerCase();

function label(text, max = 32) {
    if (typeof text !== 'string' || !text.trim() || text.length > max || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(text)) {
        throw new CardError(`請使用 1 到 ${max} 字的單行名稱。`);
    }
    return text.trim();
}

function number(value, min, max) {
    if (!Number.isInteger(value) || value < min || value > max) {
        throw new CardError(`數值必須是 ${min} 到 ${max} 的整數。`);
    }
    return value;
}

function enhanced(card) {
    return card.rules === 'coc15';
}

function keyFor(card, name) {
    return enhanced(card) ? rules.skillKey(name) : skillKey(name);
}

function derived(card) {
    const mythos = enhanced(card) ?
        card.skills.find(s => rules.skillKey(s.name) === '克蘇魯神話')?.value ?? 0 : 0;
    return rules.derive(card.stats, { age: card.age, penalty: card.penalty, mythos });
}

function limits(card) {
    const { hp, mp, san } = derived(card);
    return { hp, mp, san, luck: 100 };
}

function occupation(card, text) {
    const title = label(text, 50);
    const matches = rules.candidates(title);
    if (matches.length > 1) {
        throw new CardError('有同名職業。請從選單選擇 ' + matches.map(j => '#' + j.id).join(' 或 ') + '。');
    }
    if (!matches.length && /^#/.test(title)) throw new CardError('找不到對應的職業編號。可直接填入自訂職業名稱。');
    if (matches[0]?.id !== card.jobId && card.skills.some(s => s.points?.career)) {
        throw new CardError('請先撤回原職業的配點，再更換職業。');
    }
    card.occupation = matches[0]?.name ?? title;
    if (matches[0]) card.jobId = matches[0].id;
    else delete card.jobId;
}

function validatePoints(card) {
    const { career, interest, used } = rules.budget(card);
    if (career === null && used.career) throw new CardError('請先用 /pc set 選擇有編號的職業。自訂職業可直接用 /pc skill。');
    if (used.career > (career ?? 0) || used.interest > interest) {
        throw new CardError('配點超出職業或興趣額度，請先調整配點。');
    }
}

function generate(name, input = {}, random = Math.random) {
    const card = { id: randomUUID(), name: label(name), stats: {}, skills: [] };
    for (const key of Object.keys(attributes)) {
        const formula = ['siz', 'int', 'edu'].includes(key) ? '(2d6+6)*5' : '3d6*5';
        card.stats[key] = number(input[key] ?? evaluate(formula, random).total, 1, 100);
    }
    const { hp, mp } = limits(card);
    Object.assign(card.stats, { hp, mp, san: Math.min(99, card.stats.pow),
        luck: number(input.luck ?? evaluate('3d6*5', random).total, 0, 100) });
    edit(card, input);
    return card;
}

function edit(card, input) {
    // Validate a copy so a rejected update cannot partially change a roster.
    const next = structuredClone(card);
    if (input.upgrade === true && !enhanced(next)) {
        const canonical = next.skills.map(s => rules.skillKey(s.name));
        if (new Set(canonical).size !== canonical.length) {
            throw new CardError('舊卡有同義技能，請先確認並合併重複的項目。');
        }
        if (next.skills.some(s => rules.skillKey(s.name) === '克蘇魯神話' && s.value > 99)) {
            throw new CardError('請先將舊卡克蘇魯神話調整至 0–99。');
        }
        next.rules = 'coc15';
        if (!input.occupation && next.occupation && rules.candidates(next.occupation).length === 1) {
            occupation(next, next.occupation);
        }
        if (next.stats.san > limits(next).san && input.san == null) {
            throw new CardError('升級將降低理智上限，請用 /pc set 同時指定新 SAN（最高 ' + limits(next).san + '）。');
        }
    }
    applyEdit(next, input);
    if (next.jobId !== card.jobId) {
        delete next.training;
        delete card.training;
    }
    if (!next.jobId) delete card.jobId;
    Object.assign(card, next);
}

function applyEdit(card, input) {
    if (input.age != null) card.age = number(input.age, 1, 150);
    if (input.occupation != null) {
        if (enhanced(card)) occupation(card, input.occupation);
        else card.occupation = label(input.occupation, 50);
    }
    if (input.penalty != null) {
        if (!enhanced(card)) throw new CardError('請先用 /pc set upgrade:true 啟用新版規則。');
        const worn = card.inventory?.find(it => it.type === 'armor' && it.active);
        if (worn && worn.penalty !== input.penalty) throw new CardError('目前穿戴防具，請先在手冊卸下並同步再調整移動減值。');
        card.penalty = number(input.penalty, 0, 9);
    }
    for (const key of Object.keys(attributes)) {
        if (input[key] != null) card.stats[key] = number(input[key], 1, 100);
    }
    if (enhanced(card)) {
        for (const skill of card.skills) {
            if (skill.points) skill.value = number(rules.total(card.stats, skill.name, skill.points), 0, 100);
        }
        validatePoints(card);
    }
    // A changed maximum must never heal a wounded investigator implicitly.
    for (const [key, max] of Object.entries(limits(card))) {
        card.stats[key] = input[key] == null ? Math.min(card.stats[key], max) : number(input[key], 0, max);
    }
}

function adjust(card, key, delta) {
    if (!Object.hasOwn(resources, key)) throw new CardError('只能增減 HP、MP、SAN 或幸運。');
    const max = limits(card)[key];
    card.stats[key] = Math.min(max, Math.max(0, card.stats[key] + number(delta, -100, 100)));
}

function fieldKey(name) {
    const key = normalize(name);
    return Object.keys(fields).find(id => id === key || fields[id] === key);
}

function skillKey(name) {
    const key = normalize(name);
    return key === '偵察' ? '偵查' : key;
}

function setSkill(card, name, value, points = null) {
    name = label(name);
    if (fieldKey(name)) throw new CardError('此名稱是能力或資源，請使用 /pc set。');
    const key = keyFor(card, name);
    const index = card.skills.findIndex(s => keyFor(card, s.name) === key);
    if (value === null) {
        if (index < 0) throw new CardError('找不到這項自訂技能。');
        card.skills.splice(index, 1);
        return;
    }
    if (card.skills[index]?.points && !points) throw new CardError('這項技能已有配點，請用 /pc train 修改，或先用 /pc forget 退點。');
    const skill = { name: enhanced(card) ? rules.definition(name)?.name ?? name : name,
        value: number(value, 0, enhanced(card) && key === '克蘇魯神話' ? 99 : 100) };
    if (points) skill.points = points;
    if (index >= 0) card.skills[index] = skill;
    else {
        if (card.skills.length >= 80) throw new CardError('每張卡最多 80 項自訂技能。');
        card.skills.push(skill);
    }
    if (enhanced(card) && key === '克蘇魯神話') card.stats.san = Math.min(card.stats.san, limits(card).san);
}

function train(card, input) {
    if (!enhanced(card)) throw new CardError('舊卡保留原規則。如需配點，請用 /pc set upgrade:true。');
    const name = label(input.skill);
    const key = rules.skillKey(name);
    const existing = card.skills.find(s => key === rules.skillKey(s.name));
    if (existing && !existing.points) throw new CardError('此技能已有手動設定。若確定改用配點，請先用 /pc forget 移除原值。');
    if (key === '克蘇魯神話') throw new CardError('神話技能不使用配點，請用 /pc skill 記錄實際數值。');
    if (['base', 'career', 'interest', 'growth'].every(k => input[k] == null)) {
        throw new CardError('請至少指定一欄點數，退回該欄點數請填 0。');
    }
    const points = {};
    for (const source of ['career', 'interest', 'growth']) {
        points[source] = number(input[source] ?? existing?.points?.[source] ?? 0, 0, 100);
    }
    if (key === '信用評級' && (points.interest || points.growth)) {
        throw new CardError('信用評級只接受職業點。');
    }
    if (rules.initial(card.stats, name) == null) {
        points.base = number(input.base ?? existing?.points?.base ?? 0, 0, 100);
    } else if (input.base != null) throw new CardError('內建技能會自動計算初始值，請略過 base。');
    const next = { ...card, skills: [...card.skills] };
    setSkill(next, name, rules.total(card.stats, name, points), points);
    validatePoints(next);
    card.skills = next.skills;
}

function targetFor(card, name) {
    const key = fieldKey(name);
    if (key) return card.stats[key];
    const skill = card.skills.find(s => keyFor(card, s.name) === keyFor(card, name));
    if (skill) return skill.value;
    if (enhanced(card)) {
        const initial = rules.initial(card.stats, name);
        if (initial != null) return initial;
    }
    if (skillKey(name) === '閃避') return Math.floor(card.stats.dex / 2);
    if (skillKey(name) === '母語') return card.stats.edu;
    throw new CardError('查無這項技能。請用 /pc skill 設定，或在 /ra 指定 target。');
}

function sanity(card, success, failure, random = Math.random) {
    const before = card.stats.san;
    if (!before) throw new CardError('目前 SAN 為 0，無法進行理智檢定。');
    const costs = [success, failure].map(expr => {
        const text = String(expr).trim().toLowerCase();
        if (!/^(?:\d{1,2}|(?:[1-9]\d?)?d(?:[2-9]|[1-9]\d{1,2})(?:[+-]\d{1,2})?)$/.test(text)) {
            throw new CardError('損失請填 0 到 99 的整數或單組骰式，例如 1d6、1d4+1。');
        }
        return text;
    });
    const roll = percentile(0, random).total;
    const passed = roll <= before;
    const cost = costs[passed ? 0 : 1];
    const loss = Math.max(0, cost.includes('d') ? evaluate(cost, random).total : Number(cost));
    adjust(card, 'san', -Math.min(before, loss));
    return { roll, before, after: card.stats.san, passed, cost, loss: before - card.stats.san };
}

module.exports = { CardError, attributes, resources, normalize, label, limits, generate, edit,
    adjust, setSkill, targetFor, sanity, train, derived, enhanced };
