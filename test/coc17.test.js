'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const I=require('../utils/trpgManager/investigator');
const R=require('../utils/trpgManager/coc/rules');
const G=require('../web/trpg/character/guide');
const B=require('../web/trpg/character/inventory');
const F=require('../web/trpg/character/file');
const paths=require('../web/trpg/character/paths.json');
const base={str:50,dex:80,pow:50,con:50,app:50,edu:50,siz:80,int:50,luck:50,upgrade:true};
function card(n=223,extra={}) { return I.generate('曉月',{...base,occupation:'#'+n,...extra}); }
function suggest(c,style='vocation') {
    const picks=G.recommended(c,style);
    return {picks,...G.suggest(c,picks,style)};
}
const round=c=>F.input(JSON.parse(JSON.stringify(F.output(c))));

test('229 job profiles across four styles all fit the budgets and survive a file round trip',()=>{
    assert.equal(Object.keys(paths).length,229);
    for(const j of R.occupations) {
        const c=card(j.id,{edu:75,app:67,str:64,int:72});
        const slots=G.slots(c.jobId);
        assert.equal(slots.filter(x=>x.focus).length,2,j.name);
        assert(slots.every(x=>x.choices.length&&x.choices.every(n=>n&&Number.isInteger(G.initial(c,n)))));
        for(const mode of ['vocation','balanced','inquiry','action']){
            const plan=suggest(c,mode);
            const result=G.review(c,plan);
            assert.deepEqual(result.errors,[],j.name);
            const checked=round(G.apply(c,plan)), b=R.budget(checked);
            assert.equal(b.used.career,b.career,j.name);
            assert.equal(b.used.interest,b.interest,j.name);
            assert.equal(I.targetFor(checked,'信用評級'),j.credit[0]);
            assert.equal(checked.skills.filter(s=>s.points.career&&!G.eligible(checked,s.name)).length,0);
            assert.equal(c.skills.length,0);
        }
    }
});

test('doctor focuses on medicine and first aid, detective IDs use distinct slot lists',()=>{
    const c=card(),plan=suggest(c);
    const trained=G.apply(c,plan);
    assert.equal(R.budget(trained).career,200);
    assert.equal(I.targetFor(trained,'信用評級'),30);
    assert(I.targetFor(trained,'醫學')>I.targetFor(G.apply(c,suggest(c,'balanced')),'醫學'));
    assert(I.targetFor(trained,'急救')>I.targetFor(trained,'科學・藥學'));
    assert(trained.training.includes('外語・拉丁語'));
    assert.equal(G.slots(91).filter(x=>x.label==='社交').length,1);
    assert.equal(G.slots(219).filter(x=>x.label==='社交').length,2);
    assert.equal(G.slots(225).filter(x=>x.optional).length,6);
    assert.equal(G.slots(104).filter(x=>x.label.includes('機械維修')).length,2);
    assert.equal(G.slots(229).filter(x=>x.label==='潛行').length,1);
});

test('invalid training cannot silently overrun, double spend or override existing sheets',()=>{
    const c=card();
    for(const invalid of [p=>p.credit=29,p=>p.credit=71,p=>p.picks[0]='醫學',p=>p.picks[7]='',
        p=>p.picks[7]='醫學',p=>p.amounts[5]+=1,p=>p.amounts[1]=-1,p=>p.amounts[10]=100,
        p=>p.picks[7]='克蘇魯神話',p=>p.amounts[2]=1.5]){
        const plan=suggest(c);invalid(plan);
        assert.throws(()=>G.apply(c,plan),I.CardError);
        assert.deepEqual(c.skills,[]);
    }
    const old=G.apply(c,suggest(c));
    assert.throws(()=>G.apply(old,suggest(c)),I.CardError);
    assert.throws(()=>G.apply(card(145,{edu:1,str:1,app:1,dex:1}),suggest(card(145,{edu:1,str:1,app:1,dex:1}))),I.CardError);
});

test('all catalog entries support inventory round trips, active gear remains exclusive',()=>{
    assert.deepEqual(Object.values(B.kit).map(x=>x.length),[104,73,63]);
    for(const [type,items] of Object.entries(B.kit)){
        const c=card();
        for(const [i,data] of items.entries()){
            if(i===90)c.inventory=[];
            B.add(c,type,i,{active:true,penalty:1});
            assert.equal(B.worn(c,type).name,data.name);
            assert.equal(c.inventory.filter(x=>x.active).length,1);
            if(type==='weapons')assert(Number.isInteger(I.targetFor(c,data.skill)),data.name);
            const back=round(c);
            assert.deepEqual(back.inventory,c.inventory);
        }
    }
});

test('armor swap and removal restore manual movement, unknown penalties require input',()=>{
    const c=card(91,{penalty:2});
    const shield=B.kit.armor.findIndex(x=>x.name==='圓木盾');
    const other=B.kit.armor.findIndex(x=>typeof x.penalty==='string');
    assert.throws(()=>B.add(c,'armor',other),I.CardError);
    B.add(c,'armor',shield);
    assert.equal(I.derived(c).move,6);
    B.equip(c,0,true);
    assert.equal(I.derived(c).move,7);
    B.add(c,'armor',other,{penalty:3,active:true});
    assert.equal(I.derived(c).move,5);
    assert.equal(c.inventory[0].active,false);
    const back=round(c);
    B.remove(back,1);
    assert.equal(back.penalty,2);
    assert.equal(I.derived(back).move,6);
});

test('JSON v1 migration keeps zeros, v2 saves story and equipment without Discord identities',()=>{
    const c=card(223,{hp:0,mp:0,san:0,luck:0});
    const old={...F.output(c),format:'coc-investigator/1',skills:[{skill:'聆聽',value:0}]};
    const next=F.input(old);
    assert.equal(I.targetFor(next,'聆聽'),0);
    next.story={home:'臺中',notes:'第一行\n第二行'};
    B.add(next,'item',null,{name:'筆記本',quantity:3,note:'線索'});
    const copy=round(next);
    assert.deepEqual(copy.stats,c.stats);
    assert.deepEqual(copy.story,next.story);
    assert.deepEqual(copy.inventory,next.inventory);
    assert.notEqual(next.id,copy.id);
    assert.equal(F.output(copy).format,'coc-investigator/2');
});

test('malformed inventory, portrait and specialty data is rejected',()=>{
    const c=G.apply(card(),suggest(card()));
    B.add(c,'armor',0,{active:true});
    B.add(c,'weapons',0);
    for(const bad of [x=>x.inventory[0].index=9999,x=>x.inventory[0].type='constructor',
        x=>x.inventory[0].name='改名',x=>x.profile.penalty=6,x=>x.inventory[1].ammo=999,
        x=>x.inventory.push(x.inventory[0]),x=>x.training[0]='偵查',x=>x.story={home:1},
        x=>x.portrait='data:image/svg+xml,test',x=>x.training=[]]){
        const doc=F.output(c);bad(doc);
        assert.throws(()=>F.input(doc),I.CardError);
    }
    assert.throws(()=>B.add(c,'item',null,{name:'物品',quantity:1000}),I.CardError);
});

test('changing specialties refunds career points and preserves growth, interest and the original',()=>{
    const c=card(), plan=suggest(c);
    plan.amounts[9]-=5;
    const trained=G.apply(c,plan);
    const next=trained.training.slice(),old=next[7];
    const spent=trained.skills.find(s=>s.name===old).points.career;
    I.train(trained,{skill:old,interest:5,growth:4});
    next[7]='跳躍';
    const switched=G.specialize(trained,next);
    assert.equal(R.budget(trained).used.career-R.budget(switched).used.career,spent);
    assert.equal(I.targetFor(switched,old),R.initial(c.stats,old)+9);
    assert.equal(trained.training[7],old);
    assert.equal(round(switched).training[7],'跳躍');
    next[7]=next[8];
    assert.throws(()=>G.specialize(trained,next),I.CardError);
});
