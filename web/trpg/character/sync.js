'use strict';
(()=>{
    const Merge=modules['./merge'];
    const demo=networkMode==='demo';
    const label=demo?'離線同步示範':'Discord 同步';
    const service=demo?'示範角色庫':'伺服器';
    const dialog=$('dialog');
    let session=null,bound=null,busy=false,checking=false,warning='',invite=null;
    const current=()=>JSON.parse(JSON.stringify(file.output(card)));
    const canonical=doc=>JSON.parse(JSON.stringify(file.output(file.input(doc))));
    const changed=()=>bound&&!Merge.same(current(),bound.base);
    const action=(id,title,style='')=>'<button type="button" id="'+id+'" class="'+style+'">'+esc(title)+'</button>';
    const note=s=>'<p class="dim smallcopy">'+esc(s)+'</p>';
    const scope=()=>esc(session.user)+'　／　'+esc(session.guild)+'　／　#'+esc(session.channel);
    const on=(id,fn)=>{if($(id))$(id).onclick=()=>run(fn);};
    const forget=()=>{bound=null;warning='';};
    resetLink=forget;
    function refresh(){
        const linked=!!(session&&bound);
        $('cloudButton').textContent=session?(demo?'示範角色庫':'我的角色庫'):label;
        $('cloudStart').textContent=$('cloudButton').textContent;
        $('cloudStatus').hidden=!session;
        $('quickCheck').hidden=!linked;
        $('quickWrite').hidden=false;
        $('quickWrite').textContent=linked?'同步變更':demo?'加入示範庫':'上傳新角色';
        $('quickWrite').disabled=!!(linked&&!changed()&&!warning);
        $('cloudStatus').dataset.color=warning?'alert':'';
        $('edition').textContent=linked?(demo?'離線示範':'已連線'):'本機編輯';
        if(!session)return;
        $('cloudLabel').textContent=session.guild+' · #'+session.channel+'　'+(warning||
            (linked?(changed()?'有尚未同步的變更':'已同步 · 版本 '+bound.revision)+(bound.activeId===bound.id?' · 頻道選用':''):'本機角色，尚未上傳'));
    }
    refreshLink=refresh;
    async function api(method,args={}){
        const body={ ...args, context:session?.context };
        if(demo)return practice(method,body);
        const r=await fetch('/api/trpg/v1/character/'+method,{
            method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',mode:'same-origin',
            headers:{'Content-Type':'application/json','X-TRPG-Editor':'1'},
            body:JSON.stringify(body),signal:AbortSignal.timeout(22000)
        });
        const result=await r.json();
        if(!r.ok)throw Object.assign(Error(result.error||'暫時無法同步。'),{status:r.status});
        return result;
    }
    function failure(e){
        if(e.status===401){session=null;forget();}
        const msg=e.status||e instanceof I.CardError?e.message:'連線中斷，請先核對伺服器版本。本頁的編輯仍保留。';
        if(dialog.open)$('fail').textContent=msg;
        else message(msg);
        if(bound)warning=msg;
        refresh();
    }
    // Explicit operations are serialized. While a save is in flight the rest of the editor stays inert.
    async function run(fn){
        if(busy)return;
        busy=true;
        $('fail').textContent='';
        $('close').disabled=true;
        try{await fn();}catch(e){failure(e);}
        finally{busy=false;$('close').disabled=false;refresh();}
    }
    dialog.addEventListener('cancel',e=>{if(busy)e.preventDefault();});
    function intro(){
        if(demo){
            modal('本機試用雙向同步','<p>使用範例調查員「林曉月」試著扣除 SAN、調整 HP 或處理兩邊同時修改的情況。</p>'+
                '<p class="highlight">這是裝置上的暫時示範，不會登入 Discord、連線或傳送資料。關閉網頁後示範角色庫會清除。</p>'+
                action('practice','開始示範','solid'));
            on('practice',async()=>{ session=await api('login');await library(); });
            return;
        }
        if(invite){
            const paired=invite.kind==='pair';
            modal('連接 Discord 帳號','<p>只在你剛剛使用 <b>/pc editor</b> 的頻道進行配對。請勿使用別人轉傳的連結或代碼。</p>'+
                (paired?'<label>私人回覆中的 8 位數配對碼<input id="pairCode" inputmode="numeric" pattern="[0-9]{8}" maxlength="8" autocomplete="one-time-code" required></label>':
                    note('授權後會核對目前 Discord 帳號與指令發起者是否相同，只要求基本帳號識別。'))+
                note('登入有效 8 小時。上傳角色前會再次確認。')+action('pairNow',paired?'配對登入':'前往 Discord 授權','solid'));
            const submit=async()=>{
                if(paired&&!$('pairCode').reportValidity())return;
                const result=await api('login',{ticket:invite.ticket,pin:paired?$('pairCode').value:undefined});
                invite=null;
                if(result.authorize){
                    const target=new URL(result.authorize);
                    if(target.origin!=='https://discord.com'||target.pathname!=='/oauth2/authorize')throw Error();
                    location.assign(target.href);return;
                }
                forget();session=result;await library();
            };
            on('pairNow',submit);
            if(paired)$('pairCode').onkeydown=e=>{
                if(e.key==='Enter'){e.preventDefault();run(submit);}
            };
            return;
        }
        modal('連接 Discord 帳號','<p>在跑團頻道執行 <b>/pc editor</b>，再開啟 Bot 私下回覆的連結。請在該分頁完成驗證。</p>'+
            note('若已有本機角色，先下載 JSON，再用已配對的分頁讀取並選擇上傳。')+action('recheck','重新查看登入狀態'));
        on('recheck',async()=>{
            session=await api('session');forget();await library();
        });
    }
    function bindTo(snapshot){
        bound={id:snapshot.id,revision:snapshot.revision,base:canonical(snapshot.doc),activeId:snapshot.activeId};
        warning='';dirty=false;refresh();
    }
    function replaceFrom(snapshot,opening=false){
        const incoming=file.input(snapshot.doc);
        if(opening)activate(incoming);
        else{
            // Keep local history visible but prevent undo from restoring pre-sync resources.
            card=incoming;undo=[];render();
        }
        bindTo(snapshot);
    }
    function showLoad(row){
        modal('開啟「'+row.name+'」？','<p>將從 '+scope()+' 載入人物。原本的本機檔案會保留，但本頁未儲存的內容與創角草稿將清除。</p>'+
            note('開啟後會定期接收 Bot 變更。網頁編輯需按「同步變更」才會寫回。')+action('pullNow','確認載入','solid'));
        on('pullNow',async()=>{
            const result=await api('read',{id:row.id});
            replaceFrom(result,true);dialog.close();message('已讀取 '+card.name+'。');
        });
    }
    async function library(){
        if(!session)return intro();
        if(!dialog.open)modal(label,note('正在讀取角色清單…'));
        const result=await api('list');
        const rows=result.cards;
        const head='<div class="cloudCard"><div class="row"><b>'+esc(session.user)+'</b>'+action('signout',demo?'結束示範':'登出')+'</div>'+
            '<small>'+esc(session.guild)+' · #'+esc(session.channel)+'</small></div>';
        const controls=draft?'':'<div class="actions tools">'+
            (bound?action('review','檢查更新')+action('sendCard','同步變更','solid')+action('unlink','轉成本機副本'):
                action('sendCard',demo?'加入示範角色庫':'上傳為新角色','solid'))+'</div>';
        modal(demo?'離線示範角色庫':'我的 Discord 角色',head+
            (demo?'<p class="highlight">本機模擬，不連線。先開啟角色，再試著讓 Bot 扣 SAN。</p>':'')+
            (draft?note('選擇已有角色，或關閉視窗繼續創角。完成後可從總覽上傳。'):note('本頁角色　'+card.name))+
            controls+'<div class="row tools"><b>伺服器角色　'+rows.length+' / 20</b>'+action('reloadCards','重整')+'</div>'+
            (rows.length?rows.map((r,i)=>'<div class="cloudRow"><b>'+esc(r.name)+'</b>'+
                (result.activeId===r.id?'<span class="tag">頻道選用</span>':'')+
                (bound?.id===r.id?'<span class="tag">編輯中</span>':'')+
                '<div class="dim">'+esc(r.occupation||'未設定職業')+'</div>'+
                (r.enhanced?'<div class="actions">'+action('getCard'+i,bound?.id===r.id?'重新載入':'開啟角色','act')+
                    (result.activeId===r.id?'':action('useCard'+i,'此頻道選用'))+'</div>':
                    note('舊卡請先在 Discord 選用後使用 /pc set upgrade:true。'))+'</div>').join(''):note('尚無角色。完成創角後可以上傳並選用。'))+
            (demo&&result.activeId?action('debit','模擬 Bot 扣 1 SAN'):'')+
            note('角色在同一伺服器內共用數值，每個頻道分開選用。'));
        rows.forEach((r,i)=>{
            on('getCard'+i,()=>showLoad(r));
            on('useCard'+i,()=>{
                modal('確認選用角色','<p>在 '+scope()+' 選用「'+esc(r.name)+'」進行 /ra 和 /sc 檢定。本頁角色保持不變。</p>'+
                    action('useNow','確認選用','solid'));
                on('useNow',async()=>{
                    const selected=await api('select',{id:r.id,revision:result.revision});
                    if(bound){
                        bound.activeId=selected.activeId;
                        if(bound.revision===result.revision)bound.revision=selected.revision;
                    }
                    dialog.close();message('已選用 '+r.name+'。');
                });
            });
        });
        on('debit',async()=>{
            const info=await api('debit');
            dialog.close();message(info.name+'　模擬 Bot 扣除 1 SAN，剩餘 '+info.san);
            if(!draft&&bound)await check(true);
        });
        on('signout',async()=>{
            await api('logout');session=null;forget();dialog.close();
            message('已登出。畫面上的角色仍在本機，使用共用裝置請關閉分頁。');
        });
        on('reloadCards',library);
        on('sendCard',()=>prepareWrite(result));
        on('review',()=>check(true));
        on('unlink',()=>{
            forget();dirty=true;dialog.close();message('已轉為本機副本，伺服器角色保持不變。');
        });
    }
    async function prepareWrite(roster){
        if(draft||!session)return;
        if(!dialog.open)modal(label,note('核對版本中…'));
        const status=roster??await api('list');
        if(bound&&bound.revision!==status.revision)return check(true);
        const doc=current();
        file.input(doc);
        const isNew=!bound;
        const activeNow=bound&&status.activeId===bound.id;
        modal(isNew?'上傳新角色':'同步「'+card.name+'」',
            '<div class="cloudCard">'+scope()+'</div><p>將「'+esc(card.name)+'」的屬性、技能、裝備、頭像與人物誌一併寫入'+service+'。</p>'+
            '<p class="highlight">人物誌可能含私人筆記。確認後，使用同一角色的其他頻道也會讀到更新的數值。</p>'+
            (activeNow?note('此頻道已選用這張卡。'):'<label class="group"><input id="chooseActive" type="checkbox" '+(!status.activeId?'checked':'')+'>同時在這個頻道選用</label>')+
            action('pushNow',isNew?'確認上傳':'確認同步','solid'));
        on('pushNow',()=>write({id:bound?.id??null,revision:status.revision,doc,activate:!!$('chooseActive')?.checked}));
    }
    async function write(payload){
        try{
            const saved=await api('save',payload);
            replaceFrom(saved);
            dialog.close();message('已同步至'+service+'。');
        }catch(e){
            if(e.status===409&&bound)return check(true);
            if(e.status===409){await library();$('fail').textContent='清單已更新，請再次核對後上傳。';return;}
            throw e;
        }
    }
    function describe(v){
        if(Array.isArray(v))return v.map(s=>{
            if(typeof s==='string')return s;
            if(s.skill)return s.skill+'　'+(s.value??[
                s.base==null?'':'基礎 '+s.base, '職業 '+s.career,'興趣 '+s.interest,'成長 '+s.growth
            ].filter(Boolean).join('、'));
            return [s.name,s.active?'已裝備':'',s.quantity?'× '+s.quantity:'',
                s.ammo!=null?'彈藥 '+s.ammo:'',s.penalty!=null?'移動減值 '+s.penalty:'',s.note].filter(Boolean).join('　');
        }).join('\n')||'空白';
        if(v===undefined||v===null||v==='')return '未填';
        return String(v);
    }
    function compare(snapshot){
        const local=current(), remote=canonical(snapshot.doc), base=bound.base;
        const result=Merge.compare(base,local,remote);
        const decisions={};
        const row=(x,i)=>{
            const renderValue=k=>x.id==='portrait'&&x[k]?
                '<img class="avatarDiff" alt="人物頭像" src="'+esc(x[k])+'">':esc(describe(x[k]));
            if(!x.conflict)return '<div class="cloudRow"><b>'+esc(x.title)+'</b> · 採用'+(x.chosen==='local'?'本機':'伺服器')+
                '<div class="dim details">'+renderValue(x.chosen)+'</div></div>';
            return '<div class="cloudRow"><b>'+esc(x.title)+'</b><span class="tag">兩邊都改過</span><div class="compareOptions">'+
                ['local','remote'].map((k,n)=>'<label><input type="radio" name="decision'+i+'" value="'+k+'">'+
                    (n?'伺服器':'本機')+'<small>'+renderValue(k)+'</small></label>').join('')+'</div></div>';
        };
        modal('核對同步差異','<p>從版本 '+bound.revision+' 到 '+snapshot.revision+'，角色資料已變動。只有一邊改過的欄位會保留新值。兩邊都改過的欄位請逐一選擇。</p>'+
            result.changes.map(row).join('')+'<p id="mergeStatus" class="highlight"></p><div class="actions">'+
            action('keepLocal','留在本機')+action('getRemote','改讀伺服器')+action('combine','確認合併並同步','solid')+'</div>');
        function refreshChoice(){
            const choice=Merge.compare(base,local,remote,decisions);
            $('mergeStatus').textContent=choice.problem||(choice.pending.length?'還有 '+choice.pending.length+' 個欄位待選擇。':'已通過人物卡驗證，可確認同步。');
            $('combine').disabled=!choice.doc;
            return choice;
        }
        result.changes.forEach((x,i)=>{
            for(const radio of dialog.querySelectorAll('[name="decision'+i+'"]')){
                radio.onchange=()=>{decisions[x.id]=radio.value;refreshChoice();};
            }
        });
        refreshChoice();
        on('getRemote',()=>showLoad({id:snapshot.id,name:remote.profile.name}));
        on('keepLocal',()=>{dialog.close();message('保留本機內容，尚未覆寫任何資料。');});
        on('combine',async()=>{
            const merged=refreshChoice().doc;
            if(merged)await write({id:bound.id,revision:snapshot.revision,doc:merged,activate:false});
        });
    }
    async function check(manual=false){
        if(!bound||draft||!session||(!manual&&(checking||busy||dialog.open||document.hidden)))return;
        if(manual&&!dialog.open)modal(label,note('正在檢查角色更新…'));
        const start=bound;
        checking=true;
        try{
            const result=await api('read',{id:start.id,revision:start.revision});
            if(bound!==start||draft||(!manual&&(dialog.open||busy)))return;
            if(result.same) {
                warning='';
                if(manual){
                    if(changed())return await prepareWrite();
                    dialog.close();message('已是最新版本。');
                }
                return;
            }
            const remote=canonical(result.doc);
            if(Merge.same(remote,bound.base)){
                bound.revision=result.revision;bound.activeId=result.activeId;warning='';
                if(manual&&changed())return await prepareWrite(result);
                if(manual){dialog.close();message('角色內容已是最新。');}
            }else if(!changed()||Merge.same(remote,current())){
                replaceFrom(result);if(manual)dialog.close();message('已接收'+service+'變更。');
            }else{
                warning='雙方都有變更 · 請核對差異';
                if(manual)compare(result);
            }
        }catch(e){
            if(bound!==start)return;
            if(e.status===409){
                forget();dirty=true;
                if(manual)dialog.close();
                message('原角色已不存在。本頁保留為本機副本。');
            }else if(e.status===401||manual)failure(e);
            else warning='更新暫停 · 請檢查連線';
        }finally{checking=false;refresh();}
    }
    const open=()=>session?library():intro();
    for(const id of ['cloudStart','cloudButton']){
        $(id).hidden=false;on(id,open);
    }
    on('quickCheck',()=>check(true));
    on('quickWrite',()=>prepareWrite());
    $('cloudHelp').hidden=false;
    $('cloudHelp').innerHTML='<div class="row"><h2>'+label+'</h2>'+action('showLibrary',demo?'開啟示範':'開啟角色庫','solid')+'</div>'+
        note(demo?'此檔案只示範同步。正式連線請透過已部署的 Bot 使用 /pc editor。':'配對後可開啟或上傳角色。僅在手動確認後寫入，已連線角色每 15 秒檢查 Bot 的變更。');
    on('showLibrary',open);
    $('introMode').textContent=demo?'離線體驗　／　可試用本機同步示範':'使用 /pc editor 的私人連結配對';
    $('manualHelp').textContent='如需逐條建卡，可在 V1.5 以上的 Bot 手動輸入下列指令。';
    $('dataPolicy').textContent=demo?'離線試用，示範資料不會傳出。':'配對後可手動同步。';
    refresh();
    setInterval(()=>check(false),15000);
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)check(false);});
    function handleLocation(initial){
        const fragment=location.hash.slice(1);
        const match=/^(pair|oauth)=([A-Za-z0-9_-]{43})$/.exec(fragment);
        if(fragment)history.replaceState(null,'',location.pathname);
        if(match){
            // A link pasted into an already open editor may only trigger hashchange.
            if(!initial&&(busy||session||dirty||draft?.changed||dialog.open&&callback)){
                const text='此分頁正在使用，請在新分頁開啟 Discord 的私人連結。目前的編輯已保留。';
                if(dialog.open)$('fail').textContent=text;else message(text);
                return;
            }
            invite={kind:match[1],ticket:match[2]};intro();
        }else if(!initial)return;
        else if(['failed','mismatch'].includes(fragment)){
            modal('登入未完成',note(fragment==='mismatch'?'登入的 Discord 帳號與指令發起者不符，請在原帳號重開 /pc editor。':'授權取消、已過期或服務設定有誤。請重新使用 /pc editor。'));
        }else{
            run(async()=>{
                try{session=await api('session');}
                catch(e){if(fragment==='connected'||e.status!==401)throw e;return;}
                if(fragment==='connected')await library();
            });
        }
    }
    if(!demo){
        window.addEventListener('hashchange',()=>handleLocation(false));
        handleLocation(true);
    }
})();
