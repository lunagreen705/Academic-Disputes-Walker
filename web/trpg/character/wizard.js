'use strict';
// Build a separate draft so the current investigator is untouched until confirmation.
let draft=null;
const emblem=$('badge').outerHTML.replace(' id="badge"','');
$('stamp').innerHTML=emblem;
const startingItems=['筆記本','手電筒','地圖','醫療箱','相機','放大鏡','繩索','旅行袋'];
const titles=['建立調查員','分配基礎屬性','選擇專長與配點','確認人物與行裝'];
const labels=['身分','屬性','技能','確認'];
const advance=['下一步　屬性 →','下一步　技能 →','檢查人物卡 →','完成創角'];
const hints=['可輸入職業名稱、編號或技能搜尋。','可手填或重擲。屬性範圍為 1–100，幸運可為 0。','送出前可自由修改，只有完成創角才會建立角色。','完成後可在裝備頁加入武器、防具與載具。'];
const names={...I.attributes,luck:'幸運'};
const getJob=id=>rules.candidates('#'+id)[0];
const jobInfo=id=>catalog.occupations?.find(j=>j.id===id);
const formula=j=>j.terms[0]==='EDU'?'EDU × 4':'EDU × 2 ＋ '+(j.terms.length>1?'max('+j.terms.join(', ')+')':j.terms[0])+' × 2';
const badges=items=>'<div class="badges">'+items.map(x=>'<span class="tag '+(x.open?'open':'')+'">'+esc(x.text)+'</span>').join('')+'</div>';
function begin(fresh){
    draft={fresh,step:0,job:91,name:'',age:28,stats:{...base},style:'vocation',
        gear:new Set(startingItems.slice(0,2)),query:'',changed:false};
    document.body.classList.add('creating');
    drawStep();
}
function baseCard(){
    return I.generate(draft.name||'未命名調查員',{...draft.stats,occupation:'#'+draft.job,age:draft.age,upgrade:true});
}
function drawStep(){
    const k=draft.step;
    $('forward').disabled=false;
    $('steps').innerHTML=labels.map((n,i)=>'<div '+(i===k?'aria-current="step"':i<k?'class="done"':'')+'><b>'+(i<k?'✓':i+1)+'</b>'+n+'</div>').join('');
    document.querySelector('.chapter').textContent='INVESTIGATOR　 /　 0'+(k+1)+' — 04';
    $('stepTitle').textContent=titles[k];
    $('previous').textContent=k?'← 上一步':draft.fresh?'自由編輯':'返回原角色';
    $('forward').textContent=advance[k];
    $('studio').dataset.step=k;
    $('hint').textContent=hints[k];
    $('issues').textContent='';
    [identity,attributesStep,trainingStep,finishStep][k]();
    window.scrollTo(0,0);
}
function leaveStudio(){
    document.body.classList.remove('creating');
    draft=null;
    tab('home');render();
}
function confirmDiscard(action){
    modal('放棄本次草稿？','<p>未完成的創角內容會清除。</p>',action,'確認放棄');
}
$('previous').onclick=()=>{
    if(draft.step){draft.step--;drawStep();return;}
    if(draft.changed)confirmDiscard(leaveStudio);else leaveStudio();
};
$('forward').onclick=()=>{
    try{
        if(!draft.step){
            if(!$('wName').value.trim()){$('wName').focus();throw Error('請先為調查員取名。');}
            draft.name=I.label($('wName').value);
            if(!$('wAge').reportValidity())return;
            if(!$('jobList').children.length)throw Error('請先清除搜尋或選擇有效職業。');
            draft.age=value('wAge');
        }
        if(draft.step===1){
            for(const el of $('stage').querySelectorAll('input'))if(!el.reportValidity())return;
            const next=baseCard();
            if(!draft.plan||draft.c?.jobId!==next.jobId){
                const picks=Guide.recommended(next,draft.style);
                draft.plan={picks,...Guide.suggest(next,picks,draft.style)};
            }else if(!draft.manual)Object.assign(draft.plan,Guide.suggest(next,draft.plan.picks,draft.style));
            draft.c=next;
        }
        if(draft.step===2)draft.complete=Guide.apply(draft.c,draft.plan);
        if(draft.step===3){
            const ready=structuredClone(draft.complete);
            for(const name of draft.gear)Bag.add(ready,'item',null,{name});
            file.input(file.output(ready));
            const commit=()=>{activate(ready,true);message(networkMode==='live'?'已完成創角。可上傳新角色，或另存本機備份。':'已完成創角。離開前請存檔或保存到本機角色。');};
            if(!draft.fresh&&dirty)modal('切換到新角色？','<p>目前角色有未存檔的變更，切換後會失去這些變更。</p>',commit,'確認切換');
            else commit();
            return;
        }
        draft.step++;drawStep();
    }catch(e){$('issues').textContent=e.message;}
};
$('start').onclick=()=>begin(false);
$('wizardOpen').onclick=()=>$('upload').click();
$('wizardShelf').onclick=()=>openShelf();
$('stage').addEventListener('input',()=>{draft.changed=true;$('issues').textContent='';});
function identity(){
    $('stage').innerHTML='<div class="spread"><div class="panel"><div class="twin"><label>調查員姓名<input id="wName" required maxlength="32" placeholder="為角色取個名字" value="'+esc(draft.name)+'"></label>'+
        num('wAge','年齡',draft.age,1,150)+'</div><div class="row"><h2>選擇職業</h2><small id="nJobs"></small></div>'+
        '<input id="jobQuery" type="search" aria-label="搜尋職業" placeholder="搜尋職業、技能或 #編號" style="width:100%" value="'+esc(draft.query)+'">'+
        '<div id="jobList" aria-label="職業清單"></div><small id="jobHint"></small></div><aside id="dossier" class="panel dossier"></aside></div>';
    $('wName').oninput=e=>draft.name=e.target.value;
    $('wAge').oninput=()=>draft.age=value('wAge');
    $('jobQuery').oninput=e=>{draft.query=e.target.value;showJobs();};
    $('jobList').onclick=e=>{
        const b=e.target.closest('[data-job]');if(!b)return;
        draft.changed=true;
        if(draft.job!==Number(b.dataset.job)){draft.plan=null;draft.manual=false;}
        draft.job=Number(b.dataset.job);
        $('forward').disabled=false;
        $('jobHint').className='dim';
        drawDossier();
        for(const el of $('jobList').children){
            el.classList.toggle('selected',el===b);
            el.setAttribute('aria-pressed',String(el===b));
        }
        $('jobHint').textContent='已選擇　'+getJob(draft.job).name+' #'+draft.job;
    };
    showJobs();drawDossier();
}
const featured=[91,223,92,16,104,65,56,102,2,219];
function showJobs(){
    const q=draft.query.normalize('NFKC').toLowerCase().trim();
    const jobs=[...featured.map(getJob),...rules.occupations.filter(j=>!featured.includes(j.id))];
    const found=jobs.filter(j=>/^#?\d+$/.test(q)?j.id===Number(q.replace('#','')):
        match([j.name,jobInfo(j.id)?.skills,...Guide.slots(j.id).map(a=>a.label)].join(' '),q));
    $('nJobs').textContent=found.length+' / 229 種職業';
    $('jobList').innerHTML=found.map(j=>'<button data-job="'+j.id+'" aria-pressed="'+(draft.job===j.id)+'" class="'+(draft.job===j.id?'selected':'')+'">'+
        '<span class="dot"></span><span>'+esc(j.name)+'</span><small>#'+j.id+'</small><span class="pay">信用 '+j.credit.join('–')+'</span></button>').join('');
    $('jobList').scrollTop=0;
    const visible=found.some(j=>j.id===draft.job);
    $('forward').disabled=!visible;
    $('jobHint').textContent=visible?'已選擇　'+getJob(draft.job).name+' #'+draft.job:found.length?'請點選搜尋結果以切換職業。':'找不到職業，請嘗試其他名稱。';
    $('jobHint').className=visible?'dim':'warn';
}
function drawDossier(){
    const j=getJob(draft.job), info=jobInfo(j.id), slots=Guide.slots(j.id);
    const fixed=slots.filter(x=>x.fixed), groups=slots.filter(x=>!x.fixed);
    const grouped=new Map();
    for(const r of groups){const key=(r.optional?'選填 · ':'')+r.label;grouped.set(key,(grouped.get(key)??0)+1);}
    $('dossier').innerHTML='<div class="dossHead">'+emblem+'<div class="kicker">OCCUPATION　 /　 '+String(j.id).padStart(3,'0')+'</div><h2>'+esc(j.name)+'</h2><small>信用評級 '+j.credit.join('–')+'<br>職業點　'+formula(j)+'</small></div>'+
        '<div class="dossBody"><strong>指定本職技能</strong>'+(fixed.length?badges(fixed.map(r=>({text:r.label}))):'<p class="dim">由下列選項決定。</p>')+
        (groups.length?'<strong>可選專長</strong>'+badges(Array.from(grouped,([n,count])=>({text:n+' × '+count,open:true}))):'')+
        '<p class="dim">配點時會先保留最低信用，再依選擇的風格分配職業點與興趣點。</p>'+
        (info?'<details><summary>查閱原卡職業說明</summary><p class="details dim">'+esc(info.skills)+'\n'+esc(info.introduction)+'</p></details>':'')+'</div>';
}
function attributesStep(){
    $('stage').innerHTML='<div class="spread"><div class="panel"><div class="row"><h2>基礎數值</h2><button id="generateStats" class="act">重擲全部屬性</button></div>'+
        '<p class="dim" id="rollHint">'+(draft.rolled?'已擲出屬性，仍可直接編輯。':'起始數值來自原卡範例，可直接編輯或重擲。')+'</p><div id="scores" class="form"></div>'+
        '<p class="dim">體型、智力與教育為 (2D6 + 6) × 5，其餘為 3D6 × 5。年齡只影響移動力，其他調整由團規決定。</p></div>'+
        '<aside id="derivedView" class="panel dossier"></aside></div>';
    function paint(){
        $('scores').innerHTML=Object.entries(names).map(([k,n])=>num('w'+k,n+' '+k.toUpperCase(),draft.stats[k],k==='luck'?0:1).replace('<label>','<label class="stat">')).join('');
        calc();
    }
    function calc(){
        for(const k of Object.keys(names))draft.stats[k]=value('w'+k);
        try{
            const c=baseCard(), d=I.derived(c), b=rules.budget(c);
            $('derivedView').innerHTML='<div class="dossHead">'+emblem+'<div class="kicker">INVESTIGATOR　 /　 '+esc(c.occupation)+'</div><h2>'+esc(c.name)+'</h2><small>'+c.age+' 歲　 ·　 '+formula(getJob(c.jobId))+'</small></div><div class="dossBody">'+
                '<strong>可用點數</strong><div class="triples">'+metric('職業',b.career)+metric('興趣',b.interest)+metric('信用下限',b.credit[0])+'</div>'+
                '<div class="triples">'+metric('生命 HP',d.hp)+metric('理智 SAN',c.stats.san)+metric('魔法 MP',d.mp)+metric('移動 MOV',d.move)+metric('體格',d.build)+metric('傷害加值',d.db)+'</div>'+
                (b.career<b.credit[0]?'<p class="warn">職業點不足最低信用，請核對屬性或職業。</p>':'')+'</div>';
            $('forward').disabled=b.career<b.credit[0];
        }catch(e){$('derivedView').innerHTML='<p class="panel warn">'+esc(e.message)+'</p>';$('forward').disabled=true;}
    }
    $('scores').oninput=calc;
    $('generateStats').onclick=()=>{
        const rolled=I.generate('試擲').stats;
        for(const k of Object.keys(names))draft.stats[k]=rolled[k];
        draft.changed=draft.rolled=true;
        $('rollHint').textContent='已重新擲骰，仍可直接編輯。';paint();
    };
    paint();
}
function trainingStep(){
    const c=draft.c,b=rules.budget(c),plan=draft.plan;
    const rows=Guide.options(c.jobId);
    const head='<div class="line head"><div>技能或專長</div><div>初始</div><div>投入</div><div>合計</div></div>';
    $('stage').innerHTML='<div class="allocation"><article class="panel"><div class="row"><h2>'+esc(c.occupation)+' · 本職</h2><button class="act" id="reassign">重新分配點數</button></div>'+
        '<div class="planHead"><label>建議風格<select id="style">'+option('vocation','本職優先')+option('balanced','均衡')+option('inquiry','調查')+option('action','行動')+'</select></label><button id="newPlan">重選專長與點數</button></div>'+
        '<p class="dim">重新分配會保留已選技能。重選會依風格更換專長與興趣。兩者都會重算點數。</p>'+
        '<div id="lines">'+head+'<div class="line"><label for="credit">信用評級 <small>'+b.credit.join('–')+'</small></label><span>0</span><input id="credit" type="number" min="'+b.credit[0]+'" max="'+b.credit[1]+'" value="'+plan.credit+'"><strong id="creditSum"></strong></div>'+
        rows.map((r,i)=>{
            const o=plan.picks[i];
            return (i===rows.length-4?'<h2 class="splitline">興趣</h2><p class="dim">可選四項不同的興趣。建卡後也可把興趣點加在本職技能上。</p>'+head:'')+
            '<div class="line"><div>'+(r.focus&&draft.style==='vocation'?'<small class="focus">主力 '+r.focus+'</small>':'')+(r.fixed?'<b>'+esc(o)+'</b>':'<label><span>'+(r.optional?'選填 · ':'')+esc(r.label)+'</span><select data-pick="'+i+'" id="pick'+i+'">'+
                option('',r.optional?'略過':'請選擇')+r.choices.map(n=>option(n,n)).join('')+'</select></label>')+
            '</div><span id="base'+i+'"></span><input type="number" inputmode="numeric" min="0" max="100" id="pts'+i+'" aria-label="第 '+(i+1)+' 項點數" value="'+plan.amounts[i]+'"><strong id="sum'+i+'"></strong></div>';
        }).join('')+'</div></article><aside class="panel sticky"><h2 class="longhelp">剩餘點數</h2><div id="budgetBox"></div><div id="problems" role="status"></div>'+
        '<div class="longhelp splitline dim">本職優先會把較多點數分給兩項主力技能。均衡會平均分配。調查偏好偵查、圖書館與心理學等技能，行動偏好閃避、格鬥與潛行等技能。建議先將總值控制在 75 內，有餘額再提高，最高 100。</div>'+
        (jobInfo(c.jobId)?'<details class="longhelp"><summary>原卡的本職技能</summary><p class="details dim">'+esc(jobInfo(c.jobId).skills)+'</p></details>':'')+'</aside></div>';
    $('style').value=draft.style;
    $('style').onchange=e=>{
        const style=e.target.value;
        if(draft.manual){
            $('style').value=draft.style;
            modal('切換建議風格？','<p>會保留已選專長，依新風格重新分配點數。</p>',()=>{
                draft.style=style;draft.manual=false;reset(false);
            },'套用風格');
        }else{draft.style=style;reset(true);}
    };
    rows.forEach((r,i)=>{if(!r.fixed)$('pick'+i).value=plan.picks[i];});
    function totals(){
        $('creditSum').textContent=Number.isInteger(plan.credit)?plan.credit:'—';
        rows.forEach((r,i)=>{
            const n=plan.picks[i],score=Guide.initial(c,n);
            $('base'+i).textContent=n?score:'—';
            $('pts'+i).disabled=!n;
            $('sum'+i).textContent=n&&Number.isInteger(plan.amounts[i])?score+plan.amounts[i]:'—';
        });
        const report=Guide.review(c,plan);
        const bar=(title,total,used)=>'<div><div class="row"><small>'+title+'剩餘</small><b>'+ (total-used)+' / '+total+'</b></div><div class="track"><span style="width:'+Math.min(100,used/total*100)+'%"></span></div></div>';
        $('budgetBox').innerHTML=bar('職業',b.career,report.career)+bar('興趣',b.interest,report.interest);
        $('problems').innerHTML=[...report.errors,...report.warnings].map(e=>'<div class="warn">'+esc(e)+'</div>').join('')||'<div class="tag">配點核對完成</div>';
        $('forward').disabled=!!report.errors.length;
    }
    $('lines').oninput=e=>{
        draft.manual=true;
        const pick=e.target.dataset.pick;
        if(pick!==undefined){
            plan.picks[pick]=e.target.value;
            if(!e.target.value)$('pts'+pick).value='0';
        }
        plan.credit=value('credit');
        plan.amounts=rows.map((_,i)=>value('pts'+i));
        totals();
    };
    function reset(all){
        const update=()=>{
            if(all)plan.picks=Guide.recommended(c,draft.style);
            Object.assign(plan,Guide.suggest(c,plan.picks,draft.style));
            draft.manual=false;trainingStep();
        };
        if(draft.manual)modal('重新計算配點？','<p>這將取代手動輸入的點數。'+(all?'選擇的專長與興趣也會更新。':'專長選擇會保留。')+'</p>',update,'重新計算');
        else update();
    }
    $('reassign').onclick=()=>reset(false);$('newPlan').onclick=()=>reset(true);
    totals();
}
function finishStep(){
    const c=draft.complete,b=rules.budget(c);
    $('stage').innerHTML='<div class="spread"><article class="panel"><div class="row"><h2>'+esc(c.name)+'</h2><small>'+esc(c.occupation)+' #'+c.jobId+' · '+c.age+' 歲</small></div>'+
        '<div class="triples">'+metric('生命',c.stats.hp)+metric('理智',c.stats.san)+metric('魔法',c.stats.mp)+'</div>'+
        '<h3 class="splitline">本職與興趣</h3>'+badges(c.skills.map(s=>({text:s.name+' '+s.value,open:s.points.interest>0})))+
        '<p class="dim">已投入職業 '+b.used.career+' / '+b.career+'　興趣 '+b.used.interest+' / '+b.interest+'</p></article>'+
        '<aside class="panel"><h2>起始行裝</h2><p class="dim">選取要放入背包的物品。請先和 KP 確認時代、價格與可用裝備。</p><div class="tray">'+startingItems.map(n=>'<button aria-pressed="'+draft.gear.has(n)+'" data-starter="'+n+'">'+n+'</button>').join('')+'</div>'+
        '<p class="highlight splitline">完成後可補上頭像、背景與個人物品。記得保存角色，本頁不會自動同步。</p></aside></div>';
    for(const el of $('stage').querySelectorAll('[data-starter]'))el.onclick=()=>{
        const n=el.dataset.starter;
        if(draft.gear.has(n))draft.gear.delete(n);else draft.gear.add(n);
        el.setAttribute('aria-pressed',draft.gear.has(n));
    };
}
