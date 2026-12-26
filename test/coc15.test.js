'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../utils/trpgManager/coc/rules');
const { generate, limits, derived, edit, adjust, setSkill, targetFor, train, CardError } = require('../utils/trpgManager/investigator');

const attrs = {str:50,con:50,siz:80,dex:80,app:50,int:50,pow:50,edu:50,luck:50};
const create = extra => generate('測試卡', { ...attrs,occupation:'#223',upgrade:true,...extra });

test('workbook values and all DB / Build boundaries', () => {
    assert.deepEqual(derived(create()), {hp:13,mp:10,san:99,startSan:50,wound:7,mpPerHour:1,move:8,build:1,db:'+1D4'});
    for (const [sum,build,db] of [[2,-2,'-2'],[64,-2,'-2'],[65,-1,'-1'],[84,-1,'-1'],[85,0,'0'],
        [124,0,'0'],[125,1,'+1D4'],[164,1,'+1D4'],[165,2,'+1D6'],[204,2,'+1D6'],[205,3,'+2D6'],
        [284,3,'+2D6'],[285,4,'+3D6'],[364,4,'+3D6'],[365,5,'+4D6']]) assert.deepEqual(R.combat(sum),{build,db});
    assert.equal(limits(create({con:1,siz:1})).hp,1);
});

test('movement uses strict comparisons, decade thresholds and actual armor penalty', () => {
    assert.equal(derived(create({age:39,dex:79})).move,7);
    assert.equal(derived(create({age:40})).move,7);
    assert.equal(derived(create({age:49,siz:40})).move,8);
    assert.equal(derived(create({age:50,siz:40,penalty:2})).move,5);
    assert.equal(derived(create({age:150})).move,0);
    assert.throws(()=>create({penalty:-1}),CardError);
});

test('occupation lookups use the exact job ID and distinguish duplicates', () => {
    assert.equal(R.occupations.length,229);
    assert.equal(new Set(R.occupations.map(j=>j.id)).size,229);
    assert.equal(new Set(R.occupations.map(j=>j.terms.join(','))).size,10);
    for (const j of R.occupations) {
        assert.equal(R.candidates('#'+j.id)[0],j);
        assert.equal(R.occupationPoints(j,{...attrs,dex:50}),200);
        assert(j.credit[0]<=j.credit[1]);
    }
    assert.throws(()=>create({occupation:'私家偵探'}),/#91.*#219/);
    assert.throws(()=>create({occupation:'#999'}),CardError);
    assert.equal(R.budget(create({occupation:'#91',str:90,dex:45})).career,280);
    assert.equal(R.budget(create({occupation:'#219',str:90,dex:45})).career,200);
    assert.equal(R.budget(create({occupation:'自訂研究員'})).career,null);
});

test('templates supply skill targets without filling the roster, manual zero is preserved', () => {
    const c = create();
    assert.equal(R.skills.length,107);
    for (const s of R.skills) assert(Number.isInteger(targetFor(c,s.name)));
    for (const [k,v] of [['偵察',25],['聆聽',20],['克蘇魯神話',0],['信用評級',0],['鬥毆',25],['格鬥（鬥毆）',25],
        ['射擊：手槍',20],['電腦使用 Ω',5],['科學・數學',10],['馴獸',5]]) assert.equal(targetFor(c,k),v,k);
    assert.equal(c.skills.length,0);
    setSkill(c,'偵察',0);
    assert.equal(targetFor(c,'偵查'),0);
    setSkill(c,'偵查',null);
    assert.equal(targetFor(c,'偵查'),25);
    assert.throws(()=>targetFor(c,'未知技術'),CardError);
});

test('mythos caps SAN, lowering or forgetting it never heals; manual zero remains zero', () => {
    const c=create({san:82});
    setSkill(c,'克蘇魯神話',30);
    assert.equal(c.stats.san,69);
    setSkill(c,'克苏鲁神话',10);
    assert.equal(c.stats.san,69);
    assert.equal(limits(c).san,89);
    assert.throws(()=>edit(c,{san:90}),CardError);
    adjust(c,'san',20);
    assert.equal(c.stats.san,89);
    setSkill(c,'克蘇魯神話',99);
    assert.equal(c.stats.san,0);
    setSkill(c,'克蘇魯神話',null);
    assert.equal(c.stats.san,0);
    assert.equal(limits(c).san,99);
    assert.throws(()=>setSkill(c,'克蘇魯神話',100), CardError);
});

test('old data is untouched, upgrade rejects alias collisions and requires consent to lower SAN', () => {
    const c=generate('舊卡',{...attrs,san:75,hp:3,mp:0,occupation:'醫生'});
    setSkill(c,'克蘇魯神話',50);
    const original=structuredClone(c);
    assert.throws(()=>targetFor(c,'聆聽'),CardError);
    assert.throws(()=>edit(c,{upgrade:true}),/最高 49/);
    assert.deepEqual(c,original);
    edit(c,{upgrade:true,san:49});
    assert.equal(targetFor(c,'聆聽'),20);
    assert.equal(c.jobId,223);
    assert.equal(c.stats.hp,3);
    assert.equal(c.stats.mp,0);
    const old=generate('舊卡2',attrs);
    setSkill(old,'馴獸',8);
    setSkill(old,'動物馴養',12);
    assert.throws(()=>edit(old,{upgrade:true}),/同義/);
    assert.equal(targetFor(old,'動物馴養'),12);
});

test('training replaces individual components, recomputes dynamic bases and refunds spending', () => {
    const c=create();
    train(c,{skill:'閃避',career:30,interest:5,growth:1});
    train(c,{skill:'閃避',interest:7});
    assert.equal(targetFor(c,'閃避'),78);
    edit(c,{dex:63});
    assert.equal(targetFor(c,'閃避'),69);
    assert.deepEqual(R.budget(c).used,{career:30,interest:7});
    assert.throws(()=>setSkill(c,'閃避',30),CardError);
    assert.throws(()=>edit(c,{occupation:'#91'}),CardError);
    setSkill(c,'閃避',null);
    assert.equal(targetFor(c,'閃避'),31);
    assert.deepEqual(R.budget(c).used,{career:0,interest:0});
    train(c,{skill:'自訂研究',base:7,career:1});
    assert.equal(targetFor(c,'自訂研究'),8);
});

test('invalid edits and budget overruns are atomic', () => {
    const c=create({edu:5,int:5});
    train(c,{skill:'心理學',career:15,interest:9});
    const original=structuredClone(c);
    for (const input of [{skill:'醫學',career:6},{skill:'醫學',interest:2},{skill:'聆聽',growth:81},
        {skill:'會計',base:11},{skill:'信用評級',interest:1},{skill:'克蘇魯神話',growth:1},
        {skill:'閃避'},{skill:'自訂',growth:-1}]) assert.throws(()=>train(c,input),CardError);
    assert.throws(()=>edit(c,{edu:1}),CardError);
    assert.deepEqual(c,original);
    const custom=create({occupation:'作夢者'});
    assert.throws(()=>train(custom,{skill:'偵查',career:1}),CardError);
});

const file = require('../web/trpg/character/file');
const { build } = require('../web/trpg/character/build');

test('offline profile round trip preserves resources, trained and manual skills without roster IDs', () => {
    const c = create({ age:52, penalty:2, hp:0, mp:0, san:0, luck:0 });
    train(c, { skill:'閃避', career:30, interest:15, growth:5 });
    train(c, { skill:'配藥', base:7, interest:2 });
    setSkill(c, '克蘇魯神話', 9);
    setSkill(c, '偵察', 0);
    const doc = JSON.parse(JSON.stringify(file.output(c)));
    assert.equal(doc.profile.occupation, '#223');
    assert(!JSON.stringify(doc).includes(c.id));
    const copy = file.input({ ...doc, id:c.id, userId:'ignored' });
    assert.notEqual(copy.id, c.id);
    assert.equal(copy.userId, undefined);
    assert.deepEqual(file.output(copy),doc);
    assert.deepEqual(copy.stats,c.stats);
    assert.deepEqual(copy.skills,c.skills);
    assert.deepEqual(R.budget(copy),R.budget(c));
});

test('invalid offline cards never silently reroll, lower sanity or merge duplicate skills', () => {
    const doc = file.output(create());
    const inject = skills => file.input({...doc,skills});
    assert.throws(()=>file.input({...doc, format:'unsupported'}), CardError);
    assert.throws(()=>file.input({...doc, profile:{...doc.profile,dex:null}}), CardError);
    assert.throws(()=>inject([{skill:'偵查', value:25},{skill:'偵察', value:70}]), CardError);
    assert.throws(()=>inject([{skill:'克蘇魯神話', value:60}]),CardError);
    assert.throws(()=>inject([{skill:'偵查', value:25, career:5}]),CardError);
    assert.throws(()=>inject([{skill:'偵查', career:5}]),CardError);
    assert.throws(()=>inject([{skill:'聆聽', career:0,interest:100,growth:0}]),CardError);
    assert.equal(file.input(doc).stats.san,50);
});

test('standalone editor escapes embedded catalog text and does not include remote scripts', () => {
    const page = build({skills:[{name:'</script><script>test</script>'}]});
    assert.equal((page.match(/<script>/gi)||[]).length, 1);
    assert.equal((page.match(/<\/script>/gi)||[]).length, 1);
    assert(!page.includes('<!-- BUNDLE -->'));
    assert(!/<script[^>]+src=/i.test(page));
    assert(page.includes('\\u003c/script>'));
});
