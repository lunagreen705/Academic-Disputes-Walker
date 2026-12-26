'use strict';

const I = require('../../../utils/trpgManager/investigator');

const guide = require('./guide');
const bag = require('./inventory');
const format = 'coc-investigator/2';
const storyFields = {era:'年代',home:'居住地',pronoun:'稱謂',languages:'母語與其他語言',appearance:'外貌與特徵',belief:'信念與動機',people:'重要之人',places:'意義非凡之地',treasure:'珍視之物',past:'背景故事',notes:'調查筆記與狀態'};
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
    return { format, profile, skills, story:card.story??{}, portrait:card.portrait??'',
        inventory:structuredClone(card.inventory??[]), basePenalty:card.basePenalty??null,
        training:card.training?.slice()??null };
}

// Rebuild through the same validation as the roster. Never run formulas or trust supplied totals.
function input(doc) {
    verify(record(doc) && [format,'coc-investigator/1'].includes(doc.format) && record(doc.profile) && Array.isArray(doc.skills) && doc.skills.length <= 80);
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
    if(doc.format===format){
        const { story, portrait, training }=doc;
        verify(record(story) && typeof portrait==='string' && (!portrait||
            (portrait.length<=200000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(portrait))));
        card.portrait=portrait;
        card.story={};
        for(const key of Object.keys(storyFields)){
            if(!Object.hasOwn(story,key))continue;
            verify(typeof story[key]==='string'&&story[key].length<=1500);
            card.story[key]=story[key];
        }
        if(training!=null){
            verify(guide.validSelection(card.jobId,training));
            card.training=training.slice();
        }
        bag.restore(card,doc.inventory,doc.basePenalty);
    }
    return card;
}

module.exports = { output, input, storyFields };
