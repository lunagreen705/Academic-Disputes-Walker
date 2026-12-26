'use strict';
const Guide=modules['./guide'], Bag=modules['./inventory'];
const I = modules['../../../utils/trpgManager/investigator'];
const rules = modules['./coc/rules'], file = modules['./file'], roll = modules['./roll'];
const $ = id => document.getElementById(id);
const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const option = (key,label) => '<option value="'+esc(key)+'">'+esc(label)+'</option>';
const button = (attr,val,text,style='') => '<button type="button" class="'+style+'" data-'+attr+'="'+esc(val)+'">'+esc(text)+'</button>';
const num = (id,title,value,lo=0,hi=100,optional=false) => '<label>'+esc(title)+'<input type="number" inputmode="numeric" id="'+id+'" value="'+esc(value)+'" min="'+lo+'" max="'+hi+'" '+(optional?'':'required')+'></label>';
const value = id => $(id).valueAsNumber;
const metric = (name,n) => '<div>'+esc(name)+'<b>'+esc(n)+'</b></div>';
const key = name => rules.skillKey(name);
const match = (a,b) => String(a).normalize('NFKC').toLowerCase().includes(String(b).normalize('NFKC').trim().toLowerCase());
const base = {str:50,dex:80,pow:50,con:50,app:50,edu:50,siz:80,int:50,luck:50,upgrade:true};
let card = I.generate('未命名調查員', base), active='home', historyRows=[], undo=[], paid=false, dirty=false;
let callback=null, timer;
let resetLink=()=>{}, refreshLink=()=>{};
function message(text) {
    clearTimeout(timer);
    $('feedback').textContent=text;
    timer=setTimeout(()=>$('feedback').textContent='',4000);
}
function modal(title,body,action,label='套用') {
    callback=action;
    $('dialogtitle').textContent=title;
    $('inside').innerHTML=body;
    $('fail').textContent='';
    $('accept').textContent=label;
    $('accept').hidden=!action;
    if (!$('dialog').open) $('dialog').showModal();
    $('dialog').scrollTop=0;
    $('dialog').querySelector('input:not([type=checkbox]),textarea')?.focus({preventScroll:true});
}
$('close').onclick=()=>$('dialog').close();
$('form').onsubmit=e=>{
    e.preventDefault();
    if(!callback)return;
    try {callback();$('dialog').close();}
    catch(error){$('fail').textContent=error.message;}
};
function change(edit,log) {
    const next=structuredClone(card);
    edit(next);
    undo.push({card, rows:[...historyRows]});
    if(undo.length>30)undo.shift();
    card=next;
    if(log)historyRows.unshift(log());
    dirty=true;
    render();
}
$('undo').onclick=()=>{
    if(!undo.length)return;
    const prev=undo.pop();
    card=prev.card; historyRows=prev.rows; dirty=true;
    render();message('已復原上一次人物卡變更。');
};
function profile() {
    modal('編輯人物', '<p class="dim">調整基本屬性會重算上限及配點。改高上限不會自動補血。建卡時可勾選補滿。</p>'+
        '<div class="form"><label class="span2">姓名<input id="cname" maxlength="32" required value="'+esc(card.name)+'"></label>'+
        num('age','年齡',card.age,1,150,true)+
        '<label class="full">職業<select id="job">'+option('','自訂或尚未選擇')+
        rules.occupations.map(j=>option(j.id,j.name+' #'+j.id+'　信用 '+j.credit.join('–'))).join('')+
        '</select></label><label id="free" class="full">自訂職業名稱<input id="jobtext" maxlength="50" value="'+esc(card.jobId?'':card.occupation)+'"></label>'+
        '<div id="jobdetail" class="full dim"></div>'+
        Object.entries(I.attributes).map(([k,v])=>num(k,v+' '+k.toUpperCase(),card.stats[k],1)).join('')+
        num('luck','幸運',card.stats.luck)+num('penalty','護甲移動減值',card.penalty??0,0,9)+
        num('myth','克蘇魯神話',I.targetFor(card,'克蘇魯神話'),0,99)+
        '<button type="button" id="random">重擲屬性</button></div><label class="group"><input type="checkbox" id="restore">依新屬性補滿 HP、MP 並重設起始 SAN</label>',()=>{
            const name=I.label($('cname').value);
            const job=$('job').value?'#'+$('job').value:$('jobtext').value.trim();
            const spec={occupation:job||undefined,age:value('age')||undefined,penalty:value('penalty'),luck:value('luck')};
            for(const k of Object.keys(I.attributes))spec[k]=value(k);
            change(c=>{
                c.name=name;
                if(!spec.age)delete c.age;
                if(!job){
                    if(rules.budget(c).used.career)throw Error('請先退回已分配的職業點。');
                    delete c.jobId;delete c.occupation;
                }
                const original=card.jobId;
                I.edit(c,spec);
                if(c.jobId!==original)delete c.training;
                if(value('myth')!==I.targetFor(c,'克蘇魯神話'))I.setSkill(c,'克蘇魯神話',value('myth'));
                if($('restore').checked){
                    const d=I.derived(c);
                    I.edit(c,{hp:d.hp,mp:d.mp,san:d.startSan});
                }
            });
        },'儲存變更');
    if(Bag.worn(card,'armor')){
        $('penalty').disabled=true;
        $('penalty').parentNode.append('請先卸下防具再改');
    }
    $('job').value=card.jobId??'';
    $('job').onchange=()=>{
        const j=rules.occupations.find(s=>s.id===Number($('job').value));
        $('free').hidden=!!j;
        const full=catalog.occupations?.find(x=>x.id===j?.id);
        $('jobdetail').textContent=j?'職業點 '+rules.occupationPoints(j,Object.fromEntries(Object.keys(I.attributes).map(k=>[k,value(k)||0])))+
            '　'+(full?.skills??''):'可自由設定技能，也可改選清單中的職業取得配點額度。';
    };
    $('job').onchange();
    for(const k of Object.keys(I.attributes))$(k).oninput=$('job').onchange;
    $('random').onclick=()=>{
        const stats=I.generate('示例',{upgrade:true}).stats;
        for(const k of [...Object.keys(I.attributes),'luck'])$(k).value=stats[k];
        $('job').onchange();
    };
}
$('edit').onclick=profile;
function resources() {
    const max=I.limits(card);
    $('meters').innerHTML=['hp','san','mp','luck'].map(k=>{
        const n=card.stats[k];
        return '<div class="meter"><div class="row"><strong>'+I.resources[k]+' '+k.toUpperCase()+'</strong><span><b>'+n+'</b> <i>／ '+max[k]+'</i></span></div>'+
            '<div class="track"><span style="width:'+(max[k]?n/max[k]*100:0)+'%"></span></div><div class="row">'+
            '<button data-adjust="'+k+'" data-n="-1" aria-label="'+I.resources[k]+'減一">−</button>'+
            '<button data-set="'+k+'" style="font-size:13px">設定</button>'+
            '<button data-adjust="'+k+'" data-n="1" aria-label="'+I.resources[k]+'加一">+</button></div></div>';
    }).join('');
}
function spent(){
    const b=rules.budget(card);
    const credit=I.targetFor(card,'信用評級');
    const job=catalog.occupations?.find(j=>j.id===card.jobId);
    return '<div class="triples">'+metric('剩餘職業點', b.career===null?'—':(b.career-b.used.career)+' / '+b.career)+
        metric('剩餘興趣點',(b.interest-b.used.interest)+' / '+b.interest)+metric('信用評級',credit)+'</div>'+
        (b.credit?'<p class="'+(credit<b.credit[0]||credit>b.credit[1]?'warn':'dim')+'">職業建議信用 '+b.credit.join('–')+'</p>':
            '<p class="dim">在「編輯人物」選擇預設職業，即可計算職業點。</p>')+
        (job?.skills?'<div class="dim">本職參考　'+esc(job.skills)+'</div>':'');
}
function render(){
    $('name').textContent=card.name;
    $('bio').textContent=[card.occupation||'尚未選擇職業',card.jobId?'#'+card.jobId:'',card.age?card.age+' 歲':''].filter(Boolean).join('　·　');
    $('undo').disabled=!undo.length;
    resources();
    const d=I.derived(card);
    $('stats').innerHTML=Object.entries(I.attributes).map(([k,n])=>{
        const v=rules.thresholds(card.stats[k]);
        return '<button data-roll="'+n+'">'+n+'<b>'+v.regular+'</b><small>'+k.toUpperCase()+'　'+v.hard+' / '+v.extreme+'</small></button>';
    }).join('');
    $('physical').innerHTML=metric('移動 MOV',d.move)+metric('體格 Build',d.build)+metric('傷害加值 DB',d.db)+metric('重傷門檻',d.wound)+metric('神話知識',I.targetFor(card,'克蘇魯神話'))+metric('每小時 MP',d.mpPerHour);
    const favorites=Guide.slots(card.jobId).map((r,i)=>r.focus&&card.training?.[i]).filter(n=>n&&card.skills.some(s=>s.name===n));
    const quick=[...new Set([...favorites,'偵查','聆聽','閃避',...card.skills.map(s=>s.name).filter(n=>n!=='信用評級'),'圖書館使用','急救','心理學'])].slice(0,8);
    $('quick').innerHTML=quick.map(n=>button('roll',n,n+' '+I.targetFor(card,n),'act')).join('');
    $('budget').innerHTML=$('spend').innerHTML=spent();
    log();drawStory();drawBag();refreshLink();
    if(active==='skills')skillList();
    if(active==='files')commands();
}
function log(){
    historyRows.length=Math.min(historyRows.length,25);
    $('history').innerHTML=historyRows.length?historyRows.map(r=>'<div class="hist"><span>'+esc(r[0])+'</span><strong>'+esc(r[1])+'</strong></div>').join(''):
        '<p class="dim rule">點選屬性或常用技能即可檢定。這裡的擲骰不會發到 Discord。</p>';
}
function testRoll(name){
    const target=I.targetFor(card,name),n=roll.percentile().total;
    const grade={critical:'大成功',fumble:'大失敗',success:'一般成功',hard:'困難成功',extreme:'極限成功',failure:'失敗'}[roll.check(n,target,$('houserule').value)];
    historyRows.unshift([name+'　'+n+' / '+target,grade]);log();
    message(name+'　'+n+' / '+target+'　'+grade);
}
$('clear').onclick=()=>{historyRows=[];log();};
$('sc').onclick=()=>modal('理智檢定','<p>目前 SAN '+card.stats.san+'。擲骰後立即扣除損失，可復原。</p><div class="form">'+
    '<label>成功時損失<input id="ok" value="0" maxlength="12" required></label><label>失敗時損失<input id="loss" value="1d6" maxlength="12" required></label></div>',()=>{
        let result;
        change(c=>{result=I.sanity(c,$('ok').value,$('loss').value);},
            ()=>['理智 '+result.roll+' / '+result.before+(result.passed?' 成功':' 失敗'),'SAN −'+result.loss]);
        message('擲出 '+result.roll+'，理智 '+result.before+' → '+result.after);
    },'擲骰並扣除');
function skillList(){
    const slots=Guide.slots(card.jobId);
    const selected=card.training??slots.map(r=>r.fixed?r.choices[0]:'');
    const out=card.skills.filter(s=>s.points?.career&&!Guide.eligible(card,s.name)).map(s=>s.name);
    const buttons=selected.filter(Boolean).map(n=>button('skill',n,n,'act')).join('');
    $('professional').innerHTML=slots.length?
        '<div class="guideInfo"><div class="row"><b>本職技能</b>'+(slots.some(r=>!r.fixed)?'<button id="specialize">調整本職選項</button>':'<small>點擊技能即可修改</small>')+'</div><div class="actions tools">'+buttons+'</div>'+
        (out.length?'<p class="warn">請與 KP 核對職業點用途　'+esc(out.join('、'))+'</p>':'')+
        (!card.training?'<p class="dim">自由編輯的角色只列出固定本職技能。其他選項請參照原職業說明。</p>':'')+'</div>':'';

    if($('specialize'))$('specialize').onclick=()=>{
        const defaults=card.training??Guide.recommended(card,'vocation');
        modal('本職選項','<p class="dim">更換選項會退還不再選用的原本職技能的職業點，保留已投入的興趣與成長。新選的技能請另外配點。</p>'+
            '<div class="form">'+slots.map((r,i)=>r.fixed?'':'<label class="full">'+esc(r.label)+'<select id="special'+i+'">'+
                option('',r.optional?'略過':'請選擇')+r.choices.map(n=>option(n,n)).join('')+'</select></label>').join('')+'</div>',()=>{
                const selection=slots.map((r,i)=>r.fixed?r.choices[0]:$('special'+i).value);
                change(c=>Object.assign(c,Guide.specialize(c,selection)));
            },'儲存本職選項');
        slots.forEach((r,i)=>{if(!r.fixed)$('special'+i).value=defaults[i];});
    };
    const rows=[...new Set([...card.skills.map(s=>s.name),...rules.skills.map(s=>s.name)])].filter(n=>
        (!paid||card.skills.some(s=>s.name===n))&&(match(n,$('search').value)||key(n)===key($('search').value)));
    $('skillcount').textContent='顯示 '+rows.length+' 項　／　普通 · 困難 · 極限';
    $('items').innerHTML=rows.map(n=>{
        const v=rules.thresholds(I.targetFor(card,n)),s=card.skills.find(x=>x.name===n);
        const descr=s?.points?'職業 '+s.points.career+'　興趣 '+s.points.interest+'　成長 '+s.points.growth:s?'手動值':'基礎值';
        return '<article class="slot"><div class="row"><h3>'+esc(n)+'</h3><span>'+esc(descr)+'</span></div>'+
            '<div><strong>'+v.regular+'</strong>　 /　'+v.hard+'　 /　'+v.extreme+'</div><div class="actions">'+
            button('roll',n,'檢定','act')+button('skill',n,'設定')+(s?button('forget',n,'移除'):'')+'</div></article>';
    }).join('')||'<p>沒有符合的技能。可嘗試其他關鍵字或新增自訂技能。</p>';
}
$('search').oninput=skillList;
$('paid').onclick=()=>{paid=!paid;$('paid').setAttribute('aria-pressed',String(paid));$('paid').textContent=paid?'顯示全部':'只看已設定';skillList();};
$('addSkill').onclick=()=>modal('新增技能','<label>技能名稱<input id="custom" maxlength="32" required></label>',()=>{
    const name=I.label($('custom').value);
    if(Object.keys({...I.attributes,...I.resources}).some(k=>k===I.normalize(name))||
        Object.values({...I.attributes,...I.resources}).includes(name))throw Error('請直接編輯這項屬性。');
    setTimeout(()=>skillEditor(rules.definition(name)?.name??name),0);
},'下一步');
function skillEditor(n){
    const s=card.skills.find(x=>key(x.name)===key(n)),p=s?.points,baseScore=rules.initial(card.stats,n);
    const myth=key(n)==='克蘇魯神話',credit=key(n)==='信用評級';
    const manual=!!s&&!p||myth;
    modal(n,'<p class="dim">手動值不扣配點。要切換已設定的方式，請先移除原設定。</p>'+
        '<label>設定方式<select id="mode">'+(manual?'':option('points','分配點數'))+(p?'':option('manual','手動填入總值'))+'</select></label>'+
        '<div id="pointGroup" class="form">'+(baseScore==null?num('seed','初始值',p?.base??Guide.initial(card,n)):'<div>初始值<br><b>'+baseScore+'</b></div>')+
        num('career','職業點',p?.career??0)+(credit?'':num('interest','興趣點',p?.interest??0)+num('growth','成長點',p?.growth??0))+'</div>'+
        '<div id="manualGroup" class="form">'+num('score','總值',s?.value??baseScore??0,0,myth?99:100)+'</div>'+
        '<div class="highlight" id="prediction"></div>',()=>{
            change(c=>apply(c));
        });
    function apply(c){
        if($('mode').value==='manual')I.setSkill(c,n,value('score'));
        else I.train(c,{skill:n,base:$('seed')?value('seed'):undefined,career:value('career'),interest:credit?0:value('interest'),growth:credit?0:value('growth')});
    }
    function preview(){
        const manual=$('mode').value==='manual';
        for(const id of ['pointGroup','manualGroup']){
            $(id).hidden=(id==='pointGroup')===manual;
            $(id).querySelectorAll('input').forEach(input=>input.disabled=$(id).hidden);
        }
        try{
            const temp=structuredClone(card);apply(temp);
            const t=rules.thresholds(I.targetFor(temp,n));
            const warn=!manual&&value('career')&&card.jobId&&!Guide.eligible(card,n)?'　此項未列於本職選擇，請與 KP 核對。':'';
            $('prediction').textContent=warn+'普通 '+t.regular+'　困難 '+t.hard+'　極限 '+t.extreme+(myth?'　調整後 SAN '+temp.stats.san+' / '+I.limits(temp).san:'');
        }catch(e){$('prediction').textContent=e.message;}
    }
    $('inside').querySelectorAll('input,select').forEach(el=>el.oninput=preview);preview();
}
const sections={
    occupations:['職業',{id:'職業序號',creditMin:'最低信用',creditMax:'最高信用',formulaText:'配點公式',skills:'本職技能',contacts:'關係人',introduction:'簡介'}],
    skills:['技能',{base:'基礎值',applies:'適用',notes:'技能說明',difficulty:'難度',normal:'普通',hard:'困難',push:'孤注一擲',fail:'孤注一擲失敗',insane:'瘋狂時孤注一擲失敗'}],
    weapons:['武器',{skill:'技能',damage:'遊戲傷害',range:'遊戲射程',impale:'穿刺',attacks:'每輪次數',ammo:'裝彈量',malfunction:'故障值',eras:'年代',price:'遊戲價格',introduced:'發明時間'}],
    armor:['防具',{protection:'護甲值',penalty:'移動減值',location:'位置',species:'適用對象',piercing:'防穿刺',era:'年代',price:'遊戲價格'}],
    vehicles:['載具',{skill:'技能',mov:'移動力',build:'體格',protection:'乘客護甲',passengers:'乘客',driverSize:'駕駛體格',passengerSize:'乘客體格',era:'年代'}],
    insanity:['瘋狂表',{immediate:'即時症狀',summary:'總結症狀'}],
    'wealth-bands':['資產',{credit:'信用評級',cash:'現金',assets:'其他資產',spending:'消費水準'}]
};
const books={occupations:rules.occupations.map(j=>({...j,creditMin:j.credit[0],creditMax:j.credit[1]})),skills:rules.skills,...Bag.kit,...catalog};
$('category').innerHTML=Object.keys(books).map(s=>option(s,sections[s][0]+' · '+books[s].length)).join('');
const displayName=x=>x.name||(x.roll?'擲出 '+x.roll:x.context+' · '+x.level);
let bookPage=0;
function lookup(reset=true){
    if(reset)bookPage=0;
    const type=$('category').value;
    const matches=books[type].map((x,i)=>({x,i})).filter(({x})=>match([displayName(x),...Object.keys(sections[type][1]).map(k=>x[k])].join(' '),$('query').value));
    const last=Math.max(1,Math.ceil(matches.length/15));
    const controls='<div class="row tools"><small>'+matches.length+' 筆　·　第 '+(bookPage+1)+' / '+last+' 頁</small><div class="actions">'+
        (bookPage?button('page',-1,'上一頁'):'')+(bookPage+1<last?button('page',1,'下一頁'):'')+'</div></div>';
    $('listing').innerHTML=controls+'<div class="shelf">'+matches.slice(bookPage*15,bookPage*15+15).map(({x,i})=>{
        const value=[x.id?'#'+x.id:'',x.skill,x.damage,x.applies,x.location,x.era,x.formulaText,x.context?'信用 '+x.credit:''].filter(Boolean).join('　');
        return '<article class="slot"><h3>'+esc(displayName(x))+'</h3><small>'+esc(value)+'</small><div class="actions">'+
            button('record',i,'查看')+(type==='occupations'&&x.id>1?button('pick',x.id,'套用職業','act'):'')+
            (Object.hasOwn(Bag.kit,type)?'<button data-addkit="'+type+'" data-index="'+i+'" class="act">加入背包</button>':'')+
            (type==='armor'&&Number.isInteger(x.penalty)&&!Bag.worn(card,'armor')?button('armor',x.penalty,'僅套用移動減值'):'')+'</div></article>';
    }).join('')+'</div>';
}
$('query').oninput=()=>lookup();$('category').onchange=()=>{$('query').value='';lookup();};
function showRecord(i){
    const type=$('category').value,x=books[type][i];
    const labels={dexHalf:'敏捷的一半，無條件捨去',edu:'教育值'};
    const rows=Object.entries(sections[type][1]).filter(([k])=>x[k]!=null).map(([k,v])=>
        '<div class="dt"><b>'+v+'</b><div class="details">'+esc(k==='base'&&Object.hasOwn(labels,x[k])?labels[x[k]]:x[k])+'</div></div>').join('');
    modal(displayName(x),'<p class="dim">'+esc(x.sheet?x.sheet+' · 第 '+x.row+' 列':'Bot 基礎規則')+'</p>'+rows);
}
function commands(){
    const doc=file.output(card);
    const args=obj=>Object.entries(obj).filter(([,v])=>v!=null).map(([k,v])=>k+':'+v).join(' ');
    $('backupText').textContent=['/pc new '+args(doc.profile),...doc.skills.map(row=>'/pc '+(row.value!=null?'skill ':'train ')+args(row)),'/pc show'].join('\n');
}
$('copy').onclick=async()=>{
    try{await navigator.clipboard.writeText($('backupText').textContent);message('已複製清單。');}
    catch{const r=document.createRange();r.selectNodeContents($('backupText'));window.getSelection().removeAllRanges();window.getSelection().addRange(r);message('已選取指令，請手動複製。');}
};
$('save').onclick=()=>{
    const doc=file.output(card);
    try{ file.input(doc); }catch(e){message(e.message);return;}
    const a=document.createElement('a');
    a.href=URL.createObjectURL(new Blob([JSON.stringify(doc,null,2)],{type:'application/json'}));
    a.download=card.name.replace(/[\\/:*?"<>|]/g,'_')+'.coc.json';a.click();
    setTimeout(()=>URL.revokeObjectURL(a.href),15000);
    dirty=false;message('已要求下載，請確認 JSON 已存至裝置。');
};
$('open').onclick=()=>$('upload').click();
$('upload').onchange=async e=>{
    const f=e.target.files[0];e.target.value='';
    if(!f)return;
    try{
        if(f.size>1024*1024)throw Error('請選擇 1 MB 以內的人物卡 JSON。');
        const next=file.input(JSON.parse(await f.text()));
        modal('讀取人物卡','<p>載入「'+esc(next.name)+'」並取代本頁角色？未存檔內容和擲骰紀錄會清除。</p>',()=>{
            activate(next);
        },'確認載入');
    }catch(err){message(err instanceof SyntaxError?'請讀取從本頁匯出的 JSON。':err.message);}
};
function tab(id){
    active=id;
    for(const section of document.querySelectorAll('main>section'))section.hidden=section.id!==id;
    for(const b of $('tabs').children)b.setAttribute('aria-pressed',String(b.dataset.tab===id));
    if(id==='books')lookup(false);
    if(id==='skills')skillList();
    if(id==='files')commands();
    if(id==='home')window.scrollTo(0,0);else document.querySelector('nav').offsetHeight&&$(id).scrollIntoView({block:'start'});
}
document.addEventListener('click',e=>{
    const b=e.target.closest('button');if(!b)return;
    const d=b.dataset;
    try{
        if(d.tab)tab(d.tab);
        if(d.adjust)change(c=>I.adjust(c,d.adjust,Number(d.n)));
        if(d.set)modal('設定當前'+I.resources[d.set],num('current','目前數值',card.stats[d.set],0,I.limits(card)[d.set]),
            ()=>change(c=>I.edit(c,{[d.set]:value('current')})));
        if(d.roll)testRoll(d.roll);
        if(d.skill)skillEditor(d.skill);
        if(d.forget)modal('移除技能設定','<p>移除「'+esc(d.forget)+'」的配點或手動值，內建技能將恢復初始值。</p>',
            ()=>change(c=>I.setSkill(c,d.forget,null)),'確認移除');
        if(d.record!=null)showRecord(Number(d.record));
        if(d.pick){profile();$('job').value=d.pick;$('job').onchange();}
        if(d.armor!=null){if(Bag.worn(card,'armor'))throw Error('請先在裝備頁卸下防具。');profile();$('penalty').value=d.armor;}
        if(d.page){bookPage+=Number(d.page);lookup(false);$('category').scrollIntoView({block:'start'});}
    }catch(error){message(error.message);}
});
window.addEventListener('beforeunload',e=>{if(dirty||draft?.changed){e.preventDefault();e.returnValue='';}});
