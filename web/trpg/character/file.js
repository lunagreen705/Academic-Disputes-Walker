'use strict';

const I = require('../../../utils/trpgManager/investigator');

const format = 'coc-investigator/1';
const fields = ['age','penalty',...Object.keys(I.attributes),...Object.keys(I.resources)];
const record = value => value && typeof value === 'object' && !Array.isArray(value);
function verify(condition) {
    if (!condition) throw new I.CardError('格式或數值不符，請使用這個編輯器匯出的調查員 JSON。');
}

// Omit IDs, channel selections, revision counters and other roster metadata.
function output(card) {
    const profile = { name: card.name, occupation: card.jobId ? '#' + card.jobId : card.occupation,
        age: card.age, penalty: card.penalty, ...card.stats };
    const skills = card.skills.map(s => s.points ? { skill: s.name, ...s.points } : { skill: s.name, value: s.value });
    return { format, profile, skills };
}

// Rebuild through the same validation as the roster. Never run formulas or trust supplied totals.
function input(doc) {
    verify(record(doc) && doc.format === format && record(doc.profile) && Array.isArray(doc.skills) && doc.skills.length <= 80);
    const p = doc.profile;
    verify(p.occupation == null || typeof p.occupation === 'string');
    const spec = { upgrade: true, occupation: p.occupation };
    for (const key of fields) {
        verify(['age','penalty'].includes(key) && p[key] == null || Number.isInteger(p[key]));
        spec[key] = p[key];
    }
    const card = I.generate(p.name, spec);
    for (const row of doc.skills) {
        verify(record(row));
        if (Object.hasOwn(row, 'value')) {
            verify(Number.isInteger(row.value) && !['base','career','interest','growth'].some(k=>k in row));
            I.setSkill(card, row.skill, row.value);
        } else {
            verify(['career','interest','growth'].every(k => Number.isInteger(row[k])));
            I.train(card, row);
        }
    }
    verify(card.skills.length === doc.skills.length && card.stats.san === spec.san);
    return card;
}

module.exports = { output, input };
