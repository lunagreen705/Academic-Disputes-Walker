'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {once}=require('node:events');
const {Collection}=require('./helpers/trpgCollection');
const {createCharacterAuth}=require('../utils/trpgManager/characterAuth');
const {registerCharacterRoutes}=require('../utils/trpgManager/characterRoutes');
const {roster,CardConflict}=require('../utils/trpgManager/investigatorStore');
const I=require('../utils/trpgManager/investigator');
const file=require('../web/trpg/character/file');
const bag=require('../web/trpg/character/inventory');
const guide=require('../web/trpg/character/guide');
const {compare}=require('../web/trpg/character/merge');
const {build}=require('../web/trpg/character/build');
const url='https://bot.example.org/trpg/character/';
const actor={guildId:'g',channelId:'c',guild:{name:'夜班'},channel:{name:'車站'},user:{id:'123',username:'白川'}};
const base={name:'何醫師',occupation:'#223',upgrade:true,age:45,str:55,con:50,siz:80,dex:80,int:55,pow:55,edu:65,app:55,luck:0};
function fixture(options={}){
    const db={cocCharacterCollection:new Collection(),cocWebSessionCollection:new Collection()};
    const auth=createCharacterAuth(db,url,{clientId:'',secret:'',...options});
    return {db,auth,player:roster(db.cocCharacterCollection,actor)};
}
async function invite(auth,person=actor){
    const text=await auth.issue(person);
    return {ticket:text.match(/#(?:oauth|pair)=([\w-]{43})>/)[1],pin:text.match(/\|\|(\d{8})\|\|/)?.[1]};
}
async function login(auth,person=actor){
    const account=await auth.start(await invite(auth,person));
    return (cmd,options={})=>auth.dispatch(account.token,cmd,{...options,context:account.info.context});
}
function makeDoc(){
    const c=I.generate(base.name,base),picks=guide.recommended(c);
    const ready=guide.apply(c,{picks,...guide.suggest(c,picks,'vocation')});
    ready.story={notes:'玩家筆記',people:'船長'};
    bag.add(ready,'armor',0,{active:true});
    bag.add(ready,'item',null,{name:'證物',quantity:2,note:'字條'});
    return file.output(ready);
}
const save=(doc=makeDoc())=>({id:null,revision:0,activate:true,doc});

test('private invitation is single use even during a race; session and ticket stored as digests',async()=>{
    const {auth,db}=fixture(), pair=await invite(auth);
    const table=db.cocWebSessionCollection;
    assert.equal(table.index.options.expireAfterSeconds,0);
    assert(!JSON.stringify(table.rows).includes(pair.ticket));
    assert(!JSON.stringify(table.rows).includes(pair.pin));
    const both=await Promise.allSettled([auth.start(pair),auth.start(pair)]);
    assert.equal(both.filter(r=>r.status==='fulfilled').length,1);
    const {info,token}=both.find(r=>r.status==='fulfilled').value;
    assert(!JSON.stringify(table.rows).includes(token));
    assert.equal(info.user,'白川');
    await assert.rejects(auth.dispatch(token,'list',{context:'wrong'}),{status:401});
    await auth.dispatch(token,'logout',{context:info.context});
    await assert.rejects(auth.dispatch(token,'session',{}),{status:401});
});

test('enforces attempt cap and absolute expiry before any database cleanup',async()=>{
    let t=100;
    const {auth}=fixture({now:()=>t});
    const one=await invite(auth);
    const wrong={...one,pin:one.pin==='12345678'?'11111111':'12345678'};
    for(let i=0;i<5;i++)await assert.rejects(auth.start(wrong),{status:401});
    await assert.rejects(auth.start(one),{status:401});
    const two=await invite(auth);
    t+=300000;
    await assert.rejects(auth.start(two),{status:401});
    const session=await login(auth);
    t+=8*3600000;
    await assert.rejects(session('list'),{status:401});
});

test('membership check before login and on subsequent use, including disappearance of a member',async()=>{
    let t=100, member=true;
    const discord={guilds:{cache:new Map([['g',{members:{fetch:async ({user,force})=>{
        assert.equal(user,'123');assert(force);if(member)return {id:user};
        throw Object.assign(Error(),{code:10007});
    }}}]])}};
    const {auth}=fixture({discord,now:()=>t});
    const session=await login(auth);
    t+=60000;member=false;
    await assert.rejects(session('list'),{status:401});
    await assert.rejects(login(auth),{status:401});
});

test('revocation is confined to the invoking player and guild and includes outstanding invitations',async()=>{
    const {auth}=fixture();
    const a=await login(auth),b=await login(auth,{...actor,channelId:'another'});
    const g=await login(auth,{...actor,guildId:'other'}),p=await login(auth,{...actor,user:{id:'234'}});
    const pending=await invite(auth);
    await auth.revoke(actor);
    for(const s of [a,b])await assert.rejects(s('list'),{status:401});
    await assert.rejects(auth.start(pending),{status:401});
    for(const s of [g,p])assert.equal((await s('list')).revision,0);
});

test('Discord OAuth authorization requests identify only and validates state, PKCE browser and Discord subject',async()=>{
    let expectedVerifier,id='456',count=0;
    const {auth,db}=fixture({clientId:'321',request:async (path,o)=>{
        count++;
        if(path.endsWith('/token')){
            assert.equal(o.body.get('code_verifier'),expectedVerifier);
            assert.equal(o.body.get('redirect_uri'),url+'callback');
            return {ok:true,json:async()=>({access_token:'never-store',refresh_token:'private-refresh'})};
        }
        assert.equal(path,'https://discord.com/api/v10/users/@me');
        assert.equal(o.headers.Authorization,'Bearer never-store');
        return {ok:true,json:async()=>({id})};
    }});
    async function start(){
        const pair=await invite(auth);assert.equal(pair.pin,undefined);
        const result=await auth.start(pair);
        expectedVerifier=result.verifier;
        const q=new URL(result.authorize).searchParams;
        assert.equal(q.get('scope'),'identify');assert.equal(q.get('code_challenge_method'),'S256');
        assert.equal(q.get('redirect_uri'),url+'callback');
        return {state:q.get('state'),code:'code',iss:'https://discord.com'};
    }
    const first=await start();
    await assert.rejects(auth.callback({...first,iss:'https://other.example'},expectedVerifier),{status:401});
    await assert.rejects(auth.callback(first,'A'.repeat(43)),{status:401});
    assert.equal(count,0);
    await assert.rejects(auth.callback(first,expectedVerifier),{status:403});
    await assert.rejects(auth.callback(first,expectedVerifier),{status:401});
    id='123';const q=await start();
    assert.equal((await auth.callback(q,expectedVerifier)).info.channel,'車站');
    assert.doesNotMatch(JSON.stringify(db.cocWebSessionCollection.rows),/never-store|private-refresh/);
});

test('a full character travels from browser to Discord and back, preserving identity and equipment',async()=>{
    const {auth,player}=fixture(),send=await login(auth);
    const initial=await send('save',{...save(),guildId:'ignore',userId:'ignore',channelId:'ignore'});
    const c=await player.run('show');
    assert.equal(c.id,initial.id);assert.equal(c.stats.luck,0);assert.equal(c.inventory.length,2);
    assert.deepEqual(await send('read',{id:initial.id,revision:1}),{same:true,revision:1});
    await player.run('sc',{success:'2',failure:'2'},'evt-1');
    await player.run('adjust',{stat:'hp',change:-3},'evt-2');
    await player.run('rename',{name:'江醫師'},'evt-3');
    const fresh=await send('read',{id:c.id,revision:1});
    assert.equal(fresh.doc.profile.san,53);
    assert.equal(fresh.doc.profile.hp,10);
    assert.equal(fresh.doc.profile.name,'江醫師');
    assert.deepEqual(fresh.doc.inventory,initial.doc.inventory);
    assert.deepEqual(fresh.doc.training,initial.doc.training);
    fresh.doc.profile.luck=72;
    const written=await send('save',{...save(fresh.doc),id:c.id,revision:fresh.revision,activate:false});
    assert.equal(written.activeId,c.id);
    assert.equal((await player.run('show')).stats.luck,72);
    await assert.rejects(player.run('sc',{success:'2',failure:'2'},'evt-1'),/重複/);
    await assert.rejects(player.run('set',{penalty:2}),/穿戴/);
});

test('web requests do not choose user or guild and active selection stays channel-local',async()=>{
    const {auth,player}=fixture();
    const a=await login(auth),b=await login(auth,{...actor,channelId:'two'});
    const stored=await a('save',save());
    assert.equal((await b('list')).activeId,null);
    const doc=makeDoc();doc.profile.name='同團好友';
    const second=await b('save',{...save(doc),revision:1});
    assert.equal(second.activeId,second.id);
    assert.equal((await player.run('show')).id,stored.id);
    await b('select',{id:stored.id,revision:2});
    assert.equal((await b('list')).activeId,stored.id);
    for(const who of [{...actor,guildId:'two'},{...actor,user:{id:'666'}}]){
        const other=await login(auth,who);
        assert.equal((await other('list',{guildId:'g',userId:'123'})).cards.length,0);
        await assert.rejects(other('read',{id:stored.id}),CardConflict);
        await assert.rejects(other('save',{...save(),id:stored.id}),CardConflict);
    }
});

test('two writes from one version have only one winner and deletion cannot be undone by a stale editor',async()=>{
    const {auth,player}=fixture(),send=await login(auth);
    const c=await player.run('new',base);
    const push={...save(),id:c.id,revision:1};
    const together=await Promise.allSettled([send('save',push),send('save',push)]);
    assert.equal(together.filter(x=>x.status==='fulfilled').length,1);
    assert(together.find(x=>x.status==='rejected').reason instanceof CardConflict);
    await player.run('delete',{name:base.name,confirm:true});
    await assert.rejects(send('save',push),CardConflict);
    assert.equal((await send('list')).cards.length,0);
});

test('does not promote legacy data silently or keep obsolete specialty choices',async()=>{
    const {auth,db,player}=fixture(),send=await login(auth);
    const c=await player.run('new',base);
    delete db.cocCharacterCollection.rows[0].cards[0].rules;
    assert.equal((await send('list')).cards[0].enhanced,false);
    await assert.rejects(send('read',{id:c.id}),/舊卡/);
    await assert.rejects(send('save',{...save(),revision:1,id:c.id}),/舊卡/);
    await player.run('set',{upgrade:true});
    const sheet=db.cocCharacterCollection.rows[0].cards[0];
    sheet.training=guide.recommended(sheet).slice(0,guide.slots(sheet.jobId).length);
    await player.run('set',{occupation:'#91'});
    assert.equal((await send('read',{id:c.id})).doc.training,null);
});

test('validation rejects invalid data, duplicates and overflow before any roster mutation',async()=>{
    const {auth,player}=fixture(),send=await login(auth);
    const bad=save();bad.doc.profile.hp=95;
    await assert.rejects(send('save',bad),I.CardError);
    assert.equal((await send('list')).revision,0);
    await send('save',save());
    await assert.rejects(send('save',{...save(),revision:1}),/同名/);
    for(let i=0;i<19;i++)await player.run('new',{name:'調查員'+i});
    await assert.rejects(send('save',{...save(),revision:20}),/20/);
    assert.equal((await send('list')).cards.length,20);
});

test('three-way merge handles independent fields and needs a decision for shared changes',()=>{
    const original=makeDoc(), a=structuredClone(original),b=structuredClone(original);
    a.profile.hp--; b.profile.san--;
    a.story.people='張先生';b.story.notes='雨夜';
    const distinct=compare(original,a,b);
    assert.equal(distinct.doc.profile.san,54);assert.equal(distinct.doc.profile.hp,12);
    assert.deepEqual(distinct.doc.story,{people:'張先生',notes:'雨夜'});
    a.profile.san=50;
    assert.equal(compare(original,a,b).pending.length,1);
    assert.equal(compare(original,a,b).doc,undefined);
    assert.equal(compare(original,a,b,{'profile.san':'remote'}).doc.profile.san,54);
    assert.equal(compare(original,a,b,{'profile.san':'local'}).doc.profile.san,50);
    b.profile.con=1;b.profile.hp=original.profile.hp;
    assert(compare(original,a,b,{'profile.san':'local'}).problem);
});

test('Express endpoints require same-origin JSON, bind the session cookie and reject stale writes',async t=>{
    const {auth}=fixture();
    const app=require('express')(), origin='https://bot.example.org';
    registerCharacterRoutes(app,origin,()=>auth);
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');t.after(()=>server.close());
    let cookie='';
    const post=(method,obj={},override={})=>fetch('http://127.0.0.1:'+server.address().port+'/api/trpg/v1/character/'+method,
        {method:'POST',headers:{'Content-Type':'application/json',Origin:origin,'X-TRPG-Editor':'1',Cookie:cookie,...override},body:JSON.stringify(obj)});
    const pair=await invite(auth);
    assert.equal((await post('login',pair,{Origin:'https://other.example'})).status,403);
    assert.equal((await post('login',pair,{'X-TRPG-Editor':''})).status,403);
    assert.equal((await post('session')).status,401);
    const loginResponse=await post('login',pair);
    const set=loginResponse.headers.get('set-cookie');
    assert.match(set,/^__Host-coc-session=.+; Path=\/;.*HttpOnly; Secure; SameSite=Strict/);
    assert.match(loginResponse.headers.get('cache-control'),/no-store/);
    cookie=set.split(';')[0];
    const {context}=await loginResponse.json();
    assert.equal((await post('list',{context:'other'})).status,401);
    assert.equal((await post('save',{...save(),context})).status,200);
    assert.equal((await post('save',{...save(),context})).status,409);
    assert.equal((await post('save',{...save(),context,revision:1})).status,422);
    assert.equal((await post('save',{text:'a'.repeat(1048576)})).status,413);
    assert.equal((await post('logout',{context})).status,200);
    assert.equal((await post('session')).status,401);
});

test('offline build stays disconnected and only the live build makes same-origin calls',()=>{
    const offline=build(),preview=build({},{demo:true}),online=build({},{online:true});
    for(const html of [offline,preview]){
        assert(html.includes("connect-src 'none'"));
        assert(!html.includes("connect-src 'self'"));
    }
    assert(online.includes("connect-src 'self'"));
    assert(!online.includes('const practice='));
    assert.throws(()=>build({},{demo:true,online:true}));
});

test('logout during a pending Discord membership check cannot restore a session',async()=>{
    const discord={guilds:{cache:new Map([['g',{members:{fetch:async()=>{
        await auth.revoke(actor);
        return {id:'123'};
    }}}]])}};
    const {auth,db}=fixture({discord});
    await assert.rejects(login(auth),{status:401});
    assert.equal(db.cocWebSessionCollection.rows.length,0);
});

test('OAuth callback sets a session only for the expected account and drops query parameters',async t=>{
    let id='456';
    const {auth}=fixture({clientId:'321',request:async path=>({
        ok:true,json:async()=>path.endsWith('/token')?{access_token:'test'}:{id}
    })});
    const app=require('express')(), origin=new URL(url).origin;
    registerCharacterRoutes(app,origin,()=>auth);
    const server=app.listen(0,'127.0.0.1');
    await once(server,'listening');t.after(()=>server.close());
    const local='http://127.0.0.1:'+server.address().port;
    async function callback(){
        const initial=await fetch(local+'/api/trpg/v1/character/login',{method:'POST',
            headers:{Origin:origin,'X-TRPG-Editor':'1','Content-Type':'application/json'},
            body:JSON.stringify(await invite(auth))});
        const raw=initial.headers.get('set-cookie');
        assert.match(raw,/^__Host-coc-pkce=.+HttpOnly; Secure; SameSite=Lax/);
        const state=new URL((await initial.json()).authorize).searchParams.get('state');
        const response=await fetch(local+'/trpg/character/callback?code=sample&state='+state,
            {headers:{Cookie:raw.split(';')[0]},redirect:'manual'});
        assert.equal(response.status,303);
        assert.equal(response.headers.get('referrer-policy'),'no-referrer');
        assert.match(response.headers.get('set-cookie'),/__Host-coc-pkce=;/);
        return response.headers;
    }
    const wrong=await callback();
    assert.equal(wrong.get('location'),'/trpg/character/#mismatch');
    assert.doesNotMatch(wrong.get('set-cookie'),/__Host-coc-session/);
    id='123';
    const success=await callback();
    assert.equal(success.get('location'),'/trpg/character/#connected');
    assert.match(success.get('set-cookie'),/__Host-coc-session=.+HttpOnly; Secure; SameSite=Strict/);
});
