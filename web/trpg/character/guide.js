'use strict';

const paths = require('./paths.json');
const I = require('../../../utils/trpgManager/investigator');
const R = require('../../../utils/trpgManager/coc/rules');
const list = (...names) => names.flatMap(n => R.skills.filter(s => s.name.startsWith(n+'・')).map(s => s.name));
const named = (prefix, values) => values.split(' ').map(s=>prefix+'・'+s);
const europe = named('外語','英語 法語 德語 拉丁語 義大利語 西班牙語 俄語 希臘語 葡萄牙語');
const families = {
    社交: ['說服','話術','取悅','恐嚇'],
    技藝: list('技藝'), 格鬥: list('格鬥'), 射擊: list('射擊'), 科學: list('科學'),
    歐語:europe, 外語:[...europe,...named('外語','漢語 日語 韓語 阿拉伯語 希伯來語 梵語')],
    生存:named('生存','野外 山地 海上 沙漠 叢林 極地 都市'),
    駕駛:named('駕駛','船 飛行器 小艇 熱氣球'), 學問:named('學問','民俗 宗教 傳說 文獻 藝術史'),
};
families.學術 = ['歷史','人類學','考古學','博物學','神秘學','法律','醫學','心理學',...families.科學,...families.學問];
families.任選 = [...new Set([...R.skills.map(s=>s.name).filter(n=>!['克蘇魯神話','信用評級'].includes(n)&&!Object.hasOwn(families,n)),
    ...families.外語,...families.生存,...families.駕駛,...families.學問])];
const styles = {
    vocation:['偵查','聆聽','急救','閃避','心理學','圖書館使用','說服','潛行','攀爬','導航'],
    balanced:['偵查','聆聽','急救','閃避','心理學','圖書館使用','說服','潛行','攀爬','導航'],
    inquiry:['圖書館使用','偵查','心理學','聆聽','說服','歷史','技藝・攝影','考古學','急救','神秘學'],
    action:['閃避','格鬥・鬥毆','急救','潛行','攀爬','跳躍','追蹤','偵查','游泳','投擲']
};
const specialtyBase = {技藝:5,駕駛:1,學問:1,外語:1,生存:10};
function initial(c,n) {
    const family=n.split('・')[0];
    return R.initial(c.stats,n) ?? (Object.hasOwn(specialtyBase,family)?specialtyBase[family]:0);
}

// Each source entry is one slot. A leading ? is optional. | separates alternatives.
function slots(id) {
    return (paths[id]?.slots || []).map((raw,i)=>{
        const label=raw.replace(/^\?/,'');
        const choices=[...new Set(label.split('|').flatMap(n=>Object.hasOwn(families,n)?families[n]:[n]))];
        return {focus:paths[id].focus.indexOf(i)+1,label:label.replaceAll('|',' 或 '),choices,optional:raw.startsWith('?'),fixed:choices.length===1};
    });
}
function options(id) {
    return [...slots(id),...Array.from({length:4},()=>({label:'興趣',choices:families.任選,interest:true,optional:true}))];
}
function recommended(c,style='balanced') {
    const ranked=styles[style];
    const rows=options(c.jobId);
    const picks=Array(rows.length).fill('');
    const taken=new Set();
    // Reserve constrained slots first. A free pick must never steal a mandatory skill.
    const order=rows.map((r,i)=>i).sort((a,b)=>Number(!!rows[a].interest)-Number(!!rows[b].interest)
        || rows[a].choices.length-rows[b].choices.length);
    for(const i of order){
        const row=rows[i];
        if(row.optional&&!row.interest)continue;
        const n=[...ranked,...row.choices].find(k=>row.choices.includes(k)&&!taken.has(k));
        if(n){picks[i]=n;taken.add(n);}
    }
    return picks;
}

function suggest(c,picks,style='balanced') {
    const budget=R.budget(c);
    const rows=options(c.jobId);
    const credit=Math.min(budget.career,budget.credit[0]);
    const amounts=picks.map(()=>0);
    for(const interest of [false,true]){
        let left=interest?budget.interest:budget.career-credit;
        const indexes=rows.map((r,i)=>i).filter(i=>picks[i] && !!rows[i].interest===interest);
        const cap=i=>100-initial(c,picks[i]);
        const weight=i=>{
            if(style==='vocation')return [1,4,2.5][rows[i].focus??0];
            if(style==='balanced')return 1;
            return styles[style].includes(picks[i])?2:1;
        };
        // Aim for usable totals before exceeding 75. Try to spend both budgets exactly.
        for (const ceiling of [75,100]) {
            while(left>0){
                let best=-1;
                for(const i of indexes) {
                    if(amounts[i]>=cap(i)-(100-ceiling))continue;
                    if(best<0||amounts[i]/weight(i)<amounts[best]/weight(best))best=i;
                }
                if(best<0)break;
                amounts[best]++;left--;
            }
        }
    }
    return {credit,amounts};
}
function review(c,plan) {
    const {picks,amounts,credit}=plan;
    const rows=options(c.jobId);
    const b=R.budget(c);
    const errors=[],warnings=[],seen=new Set();
    const points=n=>Number.isInteger(n)&&n>=0&&n<=100;
    let career=points(credit)?credit:0, interest=0;
    if(!points(credit)||credit<b.credit[0]||credit>b.credit[1])errors.push('信用評級需在 '+b.credit.join('–')+' 之間。');
    rows.forEach((row,i)=>{
        const n=picks[i],p=amounts[i];
        if(!n&&row.optional&&!p)return;
        if(!row.choices.includes(n)) { errors.push('請選擇第 '+(i+1)+' 項（'+row.label+'）。');return; }
        if(seen.has(n))errors.push('重複選擇「'+n+'」，請更換其中一項。');
        seen.add(n);
        if(!points(p)||initial(c,n)+p>100){errors.push(n+' 可投入 0–'+(100-initial(c,n))+' 點。');return;}
        if(row.interest)interest+=p;else career+=p;
        if(!p&&!row.optional)warnings.push(n+' 尚未投入職業點。');
    });
    if(career>b.career) errors.push('職業點超支 '+(career-b.career)+' 點。');
    if(interest>b.interest) errors.push('興趣點超支 '+(interest-b.interest)+' 點。');
    if(career<b.career||interest<b.interest)warnings.push('剩餘點數可在建卡後繼續分配。');
    return {errors,warnings,career,interest};
}
function apply(c,plan) {
    const report=review(c,plan);
    if(report.errors.length)throw new I.CardError(report.errors[0]);
    if(c.skills.length)throw new I.CardError('引導配點只套用於新卡。');
    const next=structuredClone(c);
    const rows=options(c.jobId);
    I.train(next,{skill:'信用評級',career:plan.credit});
    rows.forEach((row,i)=>{
        const skill=plan.picks[i];
        if(!skill)return;
        const input={skill,[row.interest?'interest':'career']:plan.amounts[i]};
        if(R.initial(c.stats,skill)==null)input.base=initial(c,skill);
        I.train(next,input);
    });
    next.training=plan.picks.slice(0,slots(c.jobId).length);
    return next;
}
function validSelection(id,selection) {
    const rows=slots(id);
    return rows.length>0 && Array.isArray(selection) && selection.length===rows.length &&
        rows.every((r,i)=>r.choices.includes(selection[i])||(selection[i]===''&&r.optional)) &&
        new Set(selection.filter(Boolean)).size===selection.filter(Boolean).length;
}
function specialize(c,selection) {
    if(!validSelection(c.jobId,selection))throw new I.CardError('請選滿必填欄位，且不得重複選擇同一項技能。');
    const next=structuredClone(c);
    for(const n of c.training??[]){
        if(!n||selection.includes(n))continue;
        const points=c.skills.find(s=>s.name===n)?.points;
        if(!points?.career)continue;
        if(points.interest||points.growth)I.train(next,{skill:n,career:0});
        else I.setSkill(next,n,null);
    }
    next.training=selection.slice();
    return next;
}
function eligible(card,skill) {
    if(R.skillKey(skill)==='信用評級')return true;
    const key=R.skillKey(skill);
    return slots(card.jobId).some((row,i)=>card.training?card.training[i]===key:row.choices.includes(key));
}
module.exports={slots,options,recommended,suggest,review,apply,initial,eligible,validSelection,specialize};
