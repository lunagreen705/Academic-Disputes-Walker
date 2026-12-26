'use strict';

// A three-way comparison. Keep each skill plan, item list and image indivisible.
// Scalar resources and separate story fields can be reconciled independently.
const transfer = require('./file');
const fields = {name:'姓名',occupation:'職業',age:'年齡',penalty:'移動減值',hp:'HP',mp:'MP',san:'SAN',luck:'幸運',
    str:'力量',con:'體質',siz:'體型',dex:'敏捷',app:'外貌',int:'智力',pow:'意志',edu:'教育',
    portrait:'頭像',inventory:'裝備',basePenalty:'原移動減值',skills:'技能與配點',training:'本職選項'};
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
function compare(base,local,remote,decisions={}) {
    const merged={format:remote.format,profile:{},story:{}};
    const changes=[];
    function reconcile(group, keys) {
        const value=(doc,k)=>group?doc[group]?.[k]:doc[k];
        for (const key of keys) {
            const before=value(base,key), a=value(local,key), b=value(remote,key);
            const id=group?group+'.'+key:key;
            const conflict=!same(a,b)&&!same(a,before)&&!same(b,before);
            const useLocal=conflict?decisions[id]==='local':same(b,before);
            if(!same(a,b)){
                changes.push({id, title:group==='story'?transfer.storyFields[key]:fields[key],
                    local:a, remote:b, conflict, chosen:useLocal?'local':'remote'});
            }
            const chosen=useLocal?a:b;
            if(chosen!==undefined)(group?merged[group]:merged)[key]=structuredClone(chosen);
        }
    }
    reconcile('profile',Object.keys(fields).filter(k=>!['portrait','inventory','basePenalty','skills','training'].includes(k)));
    reconcile('story',Object.keys(transfer.storyFields));
    reconcile('', ['portrait','inventory','basePenalty','skills','training']);
    const pending=changes.filter(x=>x.conflict&&!['local','remote'].includes(decisions[x.id]));
    if(!pending.length) {
        try {
            const checked=transfer.input(merged);
            return {changes,pending,doc:transfer.output(checked)};
        } catch {
            return {changes,pending,problem:'合併後的屬性、技能或裝備不相容。請先備份，再讀取伺服器版本，手動重做變更。'};
        }
    }
    return {changes,pending};
}
module.exports={compare,same};
