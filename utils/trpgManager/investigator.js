'use strict';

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

function limits(card) {
    const { con, siz, pow } = card.stats;
    return { hp: Math.max(1, Math.floor((con + siz) / 10)), mp: Math.floor(pow / 5), san: 99, luck: 100 };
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
    if (input.age != null) card.age = number(input.age, 1, 150);
    if (input.occupation != null) card.occupation = label(input.occupation, 50);
    for (const key of Object.keys(attributes)) {
        if (input[key] != null) card.stats[key] = number(input[key], 1, 100);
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

function setSkill(card, name, value) {
    name = label(name);
    if (fieldKey(name)) throw new CardError('此名稱是能力或資源，請使用 /pc set。');
    const index = card.skills.findIndex(s => skillKey(s.name) === skillKey(name));
    if (value === null) {
        if (index < 0) throw new CardError('找不到這項自訂技能。');
        card.skills.splice(index, 1);
        return;
    }
    const skill = { name, value: number(value, 0, 100) };
    if (index >= 0) card.skills[index] = skill;
    else {
        if (card.skills.length >= 80) throw new CardError('每張卡最多 80 項自訂技能。');
        card.skills.push(skill);
    }
}

function targetFor(card, name) {
    const key = fieldKey(name);
    if (key) return card.stats[key];
    const skill = card.skills.find(s => skillKey(s.name) === skillKey(name));
    if (skill) return skill.value;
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
    adjust, setSkill, targetFor, sanity };
