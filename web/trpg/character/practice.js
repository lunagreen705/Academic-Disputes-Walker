'use strict';

// Local walkthrough only. Exercise the same roster, validation and revision checks.
const practice=(()=>{
    let data;
    const copy=structuredClone;
    const collection={
        async findOne(q){ return data&&(q.revision==null||q.revision===data.revision)?copy(data):null; },
        async insertOne(record){data=copy(record);},
        async replaceOne(q,record){
            if(q.revision!==data.revision)return {matchedCount:0};
            data=copy(record);return {matchedCount:1};
        }
    };
    const { roster,CardConflict }=modules['./demoStore'];
    const r=roster(collection,{guildId:'local',channelId:'practice',user:{id:'test'}});
    const scope={context:'practice',user:'體驗者',guild:'離線示範',channel:'午夜列車'};
    let connected=false;
    return async (action,body)=>{
        if(action==='login'){
            if(!data)await r.run('new',{...base,name:'林曉月',occupation:'#91',age:28});
            connected=true;
            return scope;
        }
        if(!connected)throw Object.assign(Error('請先開始示範。'),{status:401});
        if(action==='logout'){connected=false;return {};}
        if(action==='session')return scope;
        if(action==='debit'){
            const selected=await r.run('adjust',{stat:'san',change:-1});
            return {name:selected.name,san:selected.stats.san};
        }
        try{return await r.sync(action,body);}
        catch(e){if(e instanceof CardConflict)e.status=409;throw e;}
    };
})();
