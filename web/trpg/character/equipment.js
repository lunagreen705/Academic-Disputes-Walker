'use strict';

const types={weapons:'武器',armor:'防具',vehicles:'載具',item:'物品'};
function infoLine(type,x) {
    if(type==='weapons')return x.skill+' · 傷害 '+x.damage+' · 射程 '+x.range+' · 裝彈 '+x.ammo;
    if(type==='armor')return '護甲 '+x.protection+' · '+x.location+' · 移動減值 '+x.penalty;
    return x.skill+' · 移動 '+x.mov+' · 體格 '+x.build+' · 乘客 '+x.passengers;
}
function drawBag(){
    const inventory=card.inventory??[];
    const worn=inventory.filter(it=>it.active);
    $('wearing').innerHTML=worn.map(it=>{
        const data=Bag.info(it.type,it.index);
        return '<div class="pinned"><strong>'+esc(it.name)+'</strong><div class="dim">'+esc(infoLine(it.type,it.type==='armor'?{...data,penalty:it.penalty}:data))+'</div>'+
            (it.type==='weapons'?button('roll',data.skill,'檢定 '+data.skill,'act'):'')+'</div>';
    }).join('')||'<p class="dim">目前沒有使用中的裝備。</p>';
    const armor=Bag.worn(card,'armor');
    $('activeKit').innerHTML='<div class="triples">'+metric('收納項目',inventory.length+' / 100')+metric('護甲值',armor?Bag.info('armor',armor.index).protection:'—')+metric('目前移動 MOV',I.derived(card).move)+'</div>';
    $('packList').innerHTML=inventory.map((it,i)=>{
        const data=it.type==='item'?null:Bag.info(it.type,it.index);
        const max=Bag.capacity(it);
        const remaining=max!=null?'<div class="row"><b>剩餘 '+it.ammo+' / '+max+'</b><div class="actions">'+
            '<button data-useone="'+i+'" '+(it.ammo?'':'disabled')+'>消耗 1</button>'+button('refill',i,'補滿')+'</div></div>':'';
        return '<article class="slot '+(it.active?'equipped':'')+'"><div class="row"><span class="tag">'+types[it.type]+(it.active?' · 使用中':'')+'</span>'+
            (it.type==='item'?'<b>× '+it.quantity+'</b>':'')+'</div><h3>'+esc(it.name)+'</h3>'+
            (data?'<p class="dim">'+esc(infoLine(it.type,it.type==='armor'?{...data,penalty:it.penalty}:data))+'</p>':'')+
            (it.note?'<div class="details">'+esc(it.note)+'</div>':'')+remaining+
            '<div class="actions">'+(data?button('equip',i,it.active?'卸下':it.type==='armor'?'穿戴':'使用',it.active?'':'act'):'')+
            (it.type==='weapons'?button('roll',data.skill,'技能檢定'):'')+
            button('edititem',i,'編輯')+button('drop',i,'移除')+'</div></article>';
    }).join('')||'<p class="dim">背包目前是空的。可從上方清單或資料庫加入裝備。</p>';
}
const noteBox=note=>'<label class="full">物品備註<textarea rows="2" id="itemNote" maxlength="250">'+esc(note)+'</textarea></label>';
function itemForm(i){
    const it=card.inventory?.[i]??{type:'item',name:'',quantity:1,note:''};
    const flexible=it.type==='armor'&&!Number.isInteger(Bag.info('armor',it.index).penalty);
    const max=Bag.capacity(it);
    modal(i==null?'新增物品':'編輯 · '+it.name,'<div class="form">'+(it.type==='item'?
        '<label class="span2">名稱<input id="itemName" maxlength="50" value="'+esc(it.name)+'" required></label>'+num('qty','數量',it.quantity,1,999):'')+
        (flexible?num('cost','移動減值',it.penalty,0,9):'')+(max!=null?num('ammo','剩餘',it.ammo,0,max):'')+noteBox(it.note)+'</div>',()=>{
            change(c=>{
                const updated={...it,note:$('itemNote').value};
                if(it.type==='item')Object.assign(updated,{name:$('itemName').value,quantity:value('qty')});
                if(flexible)updated.penalty=value('cost');
                if(max!=null)updated.ammo=value('ammo');
                if(i==null)Bag.add(c,'item',null,updated);
                else{
                    c.inventory[i]=Bag.validate(updated);
                    if(flexible&&it.active)c.penalty=updated.penalty;
                }
            });
        },'儲存');
}
function selectItem(type,index){
    const data=Bag.info(type,index);
    const flexible=type==='armor'&&!Number.isInteger(data.penalty);
    const other=Bag.worn(card,type);
    modal('加入 · '+data.name,'<p>'+esc(infoLine(type,data))+'</p>'+
        (flexible?'<p class="warn">原卡沒有明確數值。請先與 KP 確認移動減值，無懲罰可填 0。</p>'+num('cost','移動減值','',0,9):'')+
        noteBox('')+'<label class="group"><input id="equipNow" type="checkbox">立即使用'+
        (other?'（會卸下 '+esc(other.name)+'）':'')+'</label>',()=>{
            change(c=>Bag.add(c,type,index,{penalty:flexible?value('cost'):null,note:$('itemNote').value,active:$('equipNow').checked}));
            message('已加入 '+data.name);
        },'加入背包');
}
function picker(type){
    modal('選擇'+types[type],'<input id="pickQuery" class="find" type="search" placeholder="搜尋名稱或技能" aria-label="搜尋裝備"><div id="pickerList" class="tools"></div>');
    const paint=()=>{
        $('pickerList').innerHTML=Bag.kit[type].map((x,i)=>match(x.name+' '+infoLine(type,x),$('pickQuery').value)?
            '<button type="button" data-addkit="'+type+'" data-index="'+i+'">'+esc(x.name)+'<small>'+esc(infoLine(type,x))+'</small></button>':'').join('')||'<p>沒有符合的裝備。</p>';
    };
    $('pickQuery').oninput=paint;paint();$('pickQuery').focus();
}
$('newItem').onclick=()=>itemForm(null);
document.addEventListener('click',e=>{
    const d=e.target.closest('button')?.dataset;if(!d)return;
    try{
        if(d.picker)picker(d.picker);
        if(d.addkit)selectItem(d.addkit,Number(d.index));
        if(d.equip!=null)change(c=>Bag.equip(c,+d.equip,!c.inventory[d.equip].active));
        if(d.edititem!=null)itemForm(+d.edititem);
        if(d.drop!=null)modal('移除物品','<p>移除 '+esc(card.inventory[d.drop].name)+'？使用中的裝備也會卸下。</p>',
            ()=>change(c=>Bag.remove(c,+d.drop)),'移除');
        if(d.useone!=null)change(c=>{const it=c.inventory[d.useone];if(it.ammo>0)it.ammo--;});
        if(d.refill!=null)change(c=>{const it=c.inventory[d.refill];it.ammo=Bag.capacity(it);});
    }catch(err){message(err.message);}
});
