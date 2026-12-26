'use strict';

// The same pure calculations power the Discord roster and the local card editor.
// No workbook expressions, free text or user-provided formulas are evaluated.
const occupations = require('./occupations.json');
const skills = require('./skills.json');
const normalize = text => String(text).normalize('NFKC').trim().toLowerCase();
const byId = new Map(occupations.map(job => [job.id, job]));
const byName = new Map();
for (const job of occupations) {
    const key = normalize(job.name);
    if (!byName.has(key)) byName.set(key, []);
    byName.get(key).push(job);
}

const bySkill = new Map();
for (const skill of skills) {
    const key = normalize(skill.name);
    bySkill.set(key, skill);
    if (key.includes('・')) bySkill.set(key.split('・')[1], skill);
}
for (const [alias, canonical] of [['偵察', '偵查'], ['馴獸', '動物馴養'], ['圖書館', '圖書館使用'],
    ['克蘇魯神話知識', '克蘇魯神話'], ['克苏鲁神话', '克蘇魯神話'], ['cthulhu mythos', '克蘇魯神話']]) {
    bySkill.set(normalize(alias), bySkill.get(canonical));
}
function definition(name) {
    return bySkill.get(normalize(name).replace(/\s*Ω$/iu, '').replace(/\s*[:·・]\s*/gu, '・')
        .replace(/^(技藝|格鬥|射擊|科學)\(([^()]+)\)$/u, '$1・$2'));
}

function skillKey(name) {
    return normalize(definition(name)?.name ?? name);
}

function initial(stats, name) {
    const base = definition(name)?.base;
    if (base === 'dexHalf') return Math.floor(stats.dex / 2);
    if (base === 'edu') return stats.edu;
    return base;
}

function thresholds(value) {
    return { regular: value, hard: Math.floor(value / 2), extreme: Math.floor(value / 5) };
}

function candidates(text) {
    const key = normalize(text);
    if (/^#\d+$/.test(key)) {
        const job = byId.get(Number(key.slice(1)));
        return job ? [job] : [];
    }
    return byName.get(key) ?? [];
}

function occupationPoints(job, stats) {
    return 2 * (stats.edu + Math.max(...job.terms.map(code => stats[code.toLowerCase()])));
}

function budget(card) {
    const job = byId.get(card.jobId);
    const career = job ? occupationPoints(job, card.stats) : null;
    const interest = card.stats.int * 2;
    const used = { career: 0, interest: 0 };
    for (const skill of card.skills) {
        if (!skill.points) continue;
        used.career += skill.points.career;
        used.interest += skill.points.interest;
    }
    return { career, interest, used, credit: job?.credit ?? null };
}

function combat(total) {
    const build = total <= 64 ? -2 : total <= 84 ? -1 : total <= 124 ? 0 :
        total <= 164 ? 1 : total <= 204 ? 2 : total <= 284 ? 3 : 4 + Math.floor((total - 285) / 80);
    const db = build <= 0 ? String(build) : build === 1 ? '+1D4' : '+' + (build - 1) + 'D6';
    return { build, db };
}

function derive(stats, { age, penalty = 0, mythos = 0 } = {}) {
    const { str, con, siz, dex, pow } = stats;
    const hp = Math.max(1, Math.floor((con + siz) / 10));
    const san = Math.max(0, 99 - mythos);
    const agePenalty = age >= 40 ? Math.floor(age / 10) - 3 : 0;
    const baseMove = str > siz && dex > siz ? 9 : str < siz && dex < siz ? 7 : 8;
    return { hp, mp: Math.floor(pow / 5), san, startSan: Math.min(pow, san),
        wound: Math.ceil(hp / 2), mpPerHour: 1 + Math.floor(pow / 100),
        move: Math.max(0, baseMove - agePenalty - penalty), ...combat(str + siz) };
}

function total(stats, name, points) {
    const base = initial(stats, name) ?? points.base;
    return base + points.career + points.interest + points.growth;
}

module.exports = { skills, occupations, definition, skillKey, initial, thresholds, candidates,
    occupationPoints, budget, combat, derive, total };
