'use strict';

let slotId=null;
const vaultKey='coc.notebook.v2.';
function activate(next,modified=false,id=null){
    resetLink();
    card=next;undo=[];historyRows=[];dirty=modified;paid=false;slotId=id;
    $('search').value='';$('paid').textContent='只看已設定';$('paid').setAttribute('aria-pressed','false');
    leaveStudio();
}
function drawStory(){
    $('noPhoto').hidden=!card.portrait;
    for(const id of ['portrait','portraitView']){
        $(id).hidden=!card.portrait;
        if(card.portrait)$(id).src=card.portrait;else $(id).removeAttribute('src');
    }
    $('badge').hidden=!!card.portrait;
    $('storyView').innerHTML=Object.entries(file.storyFields).map(([key,label])=>{
        const s=card.story?.[key];
        return s?'<div class="dt"><b>'+label+'</b><div class="details">'+esc(s)+'</div></div>':'';
    }).join('')||'<p class="highlight">補上角色的動機、重要之人與經歷，方便跑團時查看。</p>';
}
$('editStory').onclick=()=>modal('編輯人物誌','<div id="storyForm" class="form">'+
    Object.entries(file.storyFields).map(([k,n],i)=>'<label class="'+(i>3?'full':'')+'">'+n+
        '<textarea rows="'+(i<4?'1':i>8?'4':'2')+'" id="story_'+k+'" maxlength="1500">'+esc(card.story?.[k])+'</textarea></label>').join('')+'</div>',
    ()=>change(c=>{c.story=Object.fromEntries(Object.keys(file.storyFields).map(k=>[k,$('story_'+k).value.trim()]));}),'儲存人物誌');
$('photo').onclick=()=>$('photoFile').click();
$('noPhoto').onclick=()=>change(c=>delete c.portrait);
$('photoFile').onchange=async e=>{
    const f=e.target.files[0];e.target.value='';
    if(!f)return;
    const before=card;
    try{
        if(!['image/jpeg','image/png','image/webp'].includes(f.type)||f.size>6*1024*1024)throw Error('請選擇 6 MB 以內的 JPG、PNG 或 WebP。');
        const pic=await createImageBitmap(f);
        const canvas=document.createElement('canvas');
        const ratio=Math.min(1,384/Math.max(pic.width,pic.height));
        canvas.width=Math.max(1,Math.round(pic.width*ratio));canvas.height=Math.max(1,Math.round(pic.height*ratio));
        const ctx=canvas.getContext('2d');
        ctx.fillStyle='#fffdf6';ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(pic,0,0,canvas.width,canvas.height);pic.close();
        const portrait=canvas.toDataURL('image/jpeg',0.82);
        if(portrait.length>200000)throw Error('頭像資料過大，請改用較小的圖片。');
        if(card===before)change(c=>{c.portrait=portrait;});
    }catch(err){message(err.message||'無法讀取該圖片。');}
};

// No implicit writes. Browser storage may be unavailable for a file URL.
function openShelf(){
    modal('本機角色','<p class="dim">只保存在這台裝置的目前瀏覽器。清除網站資料、搬動 HTML 或改用其他瀏覽器都可能無法讀取，請另存 JSON。共用裝置請留意隱私。</p>'+
        '<div id="shelfBody"></div><div id="saveOptions" class="actions"></div>');
    const body=$('shelfBody');
    try{
        const entries=[];
        for(let i=0;i<localStorage.length;i++){
            const key=localStorage.key(i);
            if(!key?.startsWith(vaultKey))continue;
            try{
                const row=JSON.parse(localStorage.getItem(key));
                entries.push({key,row,name:I.label(row.doc.profile.name)});
            }catch{entries.push({key,name:'無法解析的本機存檔'});}
        }
        entries.sort((a,b)=>(b.row?.updated??0)-(a.row?.updated??0));
        body.innerHTML=entries.map(({key,row,name},i)=>'<div class="archiveRow row"><div><b>'+esc(name)+'</b> '+(slotId===key?'<span class="tag">使用中</span>':'')+
            '<br><small>'+esc(row?new Date(row.updated).toLocaleString('zh-TW'):'請改用備份')+'</small></div><div class="actions">'+(row?button('loadslot',i,'讀取'):'')+
            button('erase',i,'刪除')+'</div></div>').join('')||'<p>尚未儲存角色。</p>';
        body.onclick=e=>{
            const d=e.target.closest('button')?.dataset;if(!d)return;
            if(d.loadslot!=null){
                const it=entries[d.loadslot];
                try{
                    const next=file.input(it.row.doc);
                    modal('讀取本機角色','<p>切換至「'+esc(next.name)+'」？未存檔內容與草稿會清除。</p>',()=>activate(next,false,it.key),'確認讀取');
                }catch(err){$('fail').textContent=err.message;}
            }
            if(d.erase!=null){
                const it=entries[d.erase];
                modal('刪除本機存檔','<p>刪除「'+esc(it.name)+'」的這份本機存檔？此操作無法復原。</p>',()=>{
                    localStorage.removeItem(it.key);
                    if(it.key===slotId){slotId=null;dirty=true;}
                    message('已刪除本機存檔。');
                },'永久刪除');
            }
        };
        if(draft)return;
        $('saveOptions').innerHTML='<button type="button" class="solid" id="saveNew">另存新角色</button>'+
            (slotId&&localStorage.getItem(slotId)?'<button type="button" id="saveHere">更新目前存檔</button>':'');
        function save(id){
            const doc=file.output(card);file.input(doc);
            try{localStorage.setItem(id,JSON.stringify({updated:Date.now(),doc}));}
            catch{throw Error('空間不足或瀏覽器限制儲存，請改用 JSON 存檔。');}
            dirty=false;slotId=id;message('已保存到本機角色。');
        }
        $('saveNew').onclick=()=>{
            try{save(vaultKey+crypto.randomUUID());$('dialog').close();}catch(e){$('fail').textContent=e.message;}
        };
        if($('saveHere'))$('saveHere').onclick=()=>modal('更新目前存檔','<p>以「'+esc(card.name)+'」的目前內容覆蓋選用的本機存檔？</p>',()=>save(slotId),'更新');
    }catch{body.textContent='目前瀏覽器無法使用本機儲存。請在人物卡上使用 JSON 存檔與讀取。';}
}
$('shelf').onclick=openShelf;
begin(true);
