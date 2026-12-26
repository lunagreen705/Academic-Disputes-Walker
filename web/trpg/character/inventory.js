'use strict';

const kit = require('./kit.json');
const I = require('../../../utils/trpgManager/investigator');

function check(ok) {
    if(!ok) throw new I.CardError('裝備資料有誤，請確認物品、數量與裝備狀態。');
}
const integer=(v,low,high)=>Number.isInteger(v)&&v>=low&&v<=high;
function info(type,index) {
    check(Object.hasOwn(kit,type)&&integer(index,0,kit[type].length-1));
    return kit[type][index];
}
function itemName(it) {return it.type==='item'?it.name:info(it.type,it.index).name;}
function capacity(it) {
    if(it.type!=='weapons')return null;
    const value=info(it.type,it.index).ammo;
    if(value==='一次性')return 1;
    return /^\d+$/.test(value)?Number(value):null;
}
function worn(c,type) {return c.inventory?.find(it=>it.type===type&&it.active);}
function equip(c,i,on) {
    const it=c.inventory?.[i];
    check(it&&it.type!=='item'&&typeof on==='boolean');
    if(it.active===on)return;
    const other=worn(c,it.type);
    if(it.type==='armor'){
        if(on){
            if(!other)c.basePenalty=c.penalty??0;
            c.penalty=it.penalty;
        }else{
            c.penalty=c.basePenalty;
            delete c.basePenalty;
        }
    }
    if(other)other.active=false;
    it.active=on;
}
function validate(item) {
    check(item && typeof item==='object'&&typeof item.type==='string'&&typeof item.note==='string'&&item.note.length<=250);
    const {type,index,note}=item;
    if(type==='item'){
        check(integer(item.quantity,1,999)&&!item.active);
        return {type,name:I.label(item.name,50),quantity:item.quantity,note};
    }
    const ref=info(type,index);
    check(typeof item.active==='boolean' && ref.name===item.name);
    const parsed={type,index,name:ref.name,note,active:item.active};
    if(type==='armor'){
        check(integer(item.penalty,0,9)&&(!Number.isInteger(ref.penalty)||item.penalty===ref.penalty));
        parsed.penalty=item.penalty;
    }
    const max=capacity(item);
    if(max!==null){
        check(integer(item.ammo,0,max));
        parsed.ammo=item.ammo;
    }
    return parsed;
}
function add(c,type,index,extra={}) {
    const item={type,note:extra.note??''};
    if(type==='item')Object.assign(item,{name:extra.name,quantity:extra.quantity??1});
    else{
        const ref=info(type,index);
        Object.assign(item,{index,name:ref.name,active:false});
        if(type==='armor')item.penalty=Number.isInteger(ref.penalty)?ref.penalty:extra.penalty;
        const max=capacity(item);
        if(max!==null)item.ammo=max;
    }
    const value=validate(item);
    if((c.inventory?.length??0)>=100)throw new I.CardError('背包最多放 100 筆。');
    (c.inventory??=[]).push(value);
    if(extra.active&&type!=='item')equip(c,c.inventory.length-1,true);
}
function remove(c,i) {
    check(c.inventory?.[i]);
    if(c.inventory[i].active)equip(c,i,false);
    c.inventory.splice(i,1);
}
function restore(c,items,basePenalty) {
    check(Array.isArray(items)&&items.length<=100);
    c.inventory=items.map(validate);
    for(const type of Object.keys(kit))check(c.inventory.filter(it=>it.type===type&&it.active).length<=1);
    const armor=worn(c,'armor');
    if(armor){
        check(armor.penalty===c.penalty&&integer(basePenalty,0,9));
        c.basePenalty=basePenalty;
    }else check(basePenalty==null);
}
module.exports={kit,info,itemName,capacity,add,equip,remove,validate,restore,worn};
