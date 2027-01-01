'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const { createWorkflowService, parseTaipei, plan, TTL, MAX_ACTIVE_WORKFLOWS }=require('../utils/normal/personalWorkflow');
const { createReminders }=require('../utils/normal/reminders');
const { buildCommand }=require('../commands/normal/workflow');

const now=Date.parse('2026-12-31T23:00:00+08:00');
const base={userId:'123456789',template:'meeting',title:'Figma 回顧',when:'2027-01-01 00:30',leadMinutes:30};
function fixture(initial=[]){
    let stamp=now,seq=0,writes=0,sends=[],rows=initial,full=false;
    const engine=createReminders(rows, data=>{
        if(full)throw Error('disk full');
        writes++;rows=structuredClone(data);
    },async task=>sends.push(task),()=>stamp);
    const core=createWorkflowService({
        list:id=>engine.list().filter(t=>t.userId===id),insert:t=>engine.upsert(t),
        now:()=>stamp, token:()=>String(++seq).padStart(24,'0')
    });
    return {core,engine,advance:ms=>stamp+=ms,setTime:t=>stamp=t,setFull:value=>full=value,
        writes:()=>writes,rows:()=>rows,sends:()=>sends};
}

test('strict Taipei date/time across year and leap date, bounded title, lead and timeline',()=>{
    assert.equal(parseTaipei('2027-01-01 00:30'),Date.parse('2027-01-01T00:30:00+08:00'));
    assert.equal(parseTaipei('2028-02-29 12:00'),Date.parse('2028-02-29T12:00:00+08:00'));
    for(const input of ['2027-02-29 12:00','2027-13-01 10:30','2027-01-01 24:00','2027-01-01 12:60','tomorrow','2027-01-01T12:00Z']) assert.throws(()=>parseTaipei(input));
    const p=plan(base,now);
    assert.equal(p.remindAt,Date.parse('2027-01-01T00:00:00+08:00'));
    assert.equal(p.task.cronExpression,'0 0 1 1 *');
    assert.equal(p.task.timezone,'Asia/Taipei');
    assert.equal(p.task.occurrence_count,1);
    assert.equal(p.task.id.length,8);
    assert.match(p.task.workflow.planHash,/^[a-f0-9]{64}$/);
    assert.equal(p.task.id+'-'+p.task.nextAt,p.task.id+'-'+p.remindAt);
    assert.equal(plan(base,now).task.id,p.task.id);
    assert.notEqual(plan({...base,userId:'99'},now).task.workflow.planHash,p.task.workflow.planHash);
    for(const change of [{template:'constructor'},{title:'a\nb'},{title:'x'.repeat(101)},{leadMinutes:-1},{leadMinutes:10081},{when:'2028-01-03 00:30'},{when:'2026-12-31 23:01'}]) assert.throws(()=>plan({...base,...change},now));
});

test('preview writes nothing, owner-only token confirmation, same plan no duplicate, actual DM delivery once',async()=>{
    const f=fixture(),p=f.core.preview(base);
    assert.equal(f.writes(),0);assert.deepEqual(f.engine.list(),[]);
    assert.equal(f.core.preview(base).token,p.token);
    assert.deepEqual(f.core.confirm('999',p.token),{status:'invalid'});
    assert.equal(f.core.cancel('999',p.token),false);
    // The caller receives a clone; mutating it cannot change the approved plan.
    p.plan.task.args.message='tampered';p.plan.task.userId='999';
    const a=f.core.confirm(base.userId,p.token);
    assert.equal(a.status,'created');assert.equal(f.writes(),1);
    assert.equal(f.engine.list()[0].userId,base.userId);
    assert.match(f.engine.list()[0].args.message,/Figma 回顧/);
    assert.equal(f.core.confirm(base.userId,p.token).status,'already-confirmed');
    const b=f.core.preview(base);
    assert.notEqual(b.token,p.token);
    assert.equal(f.core.confirm(base.userId,b.token).status,'already-exists');
    assert.equal(f.writes(),1);assert.equal(f.engine.list().length,1);
    f.setTime(f.engine.list()[0].nextAt);await f.engine.tick();await f.engine.tick();
    assert.equal(f.sends().length,1);assert.deepEqual(f.engine.list(),[]);
    assert.equal(f.sends()[0].userId,base.userId);
});

test('single durable write failure leaves nothing partially created, retry creates at most one',()=>{
    const f=fixture(),p=f.core.preview(base);
    f.setFull(true);
    assert.equal(f.core.confirm(base.userId,p.token).status,'failed');
    assert.deepEqual(f.engine.list(),[]);
    f.setFull(false);
    assert.equal(f.core.confirm(base.userId,p.token).status,'created');
    assert.equal(f.core.confirm(base.userId,p.token).status,'already-confirmed');
    assert.equal(f.writes(),1);
});

test('same-ID edited or unrelated reminder never overwritten; existing paused plan stays paused',()=>{
    const p=plan(base,now);
    for(const existing of [{...p.task,args:{message:'edited'}},{...p.task,workflow:undefined},{...p.task,workflow:{...p.task.workflow,planHash:'foreign'}}]){
        const f=fixture([existing]),preview=f.core.preview(base);
        assert.equal(f.core.confirm(base.userId,preview.token).status,'collision');
        assert.equal(f.writes(),0);
        assert.deepEqual(f.engine.list(),[existing]);
    }
    const f=fixture([{...p.task,enabled:false}]),preview=f.core.preview(base);
    assert.equal(f.core.confirm(base.userId,preview.token).status,'already-exists');
    assert.equal(f.engine.list()[0].enabled,false);assert.equal(f.writes(),0);
});

test('expiration, cancel, restart, and bounded per-user capacity',()=>{
    const f=fixture(),p=f.core.preview(base);
    assert.equal(f.core.cancel(base.userId,p.token),true);
    assert.equal(f.core.confirm(base.userId,p.token).status,'invalid');
    const q=f.core.preview(base);f.advance(TTL);
    assert.equal(f.core.confirm(base.userId,q.token).status,'invalid');
    const h=fixture(),v=h.core.preview(base);
    const restarted=fixture();
    // token persistence is intentionally not assumed across process restart
    assert.equal(restarted.core.confirm(base.userId,v.token).status,'invalid');
    h.core.preview({...base,title:'2'});h.core.preview({...base,title:'3'});
    assert.throws(()=>h.core.preview({...base,title:'4'}),/上限/);
    const task=plan(base,now).task;
    const initial=Array.from({length:MAX_ACTIVE_WORKFLOWS},(_,i)=>({...task,id:'old'+i}));
    const m=fixture(initial),x=m.core.preview(base);
    assert.equal(m.core.confirm(base.userId,x.token).status,'capacity');assert.equal(m.writes(),0);
});

test('cross-user list contamination or unsupported async storage refuses, no write',()=>{
    let attempts=0;
    const f=createWorkflowService({list:()=>[{userId:'wrong'}],insert:()=>{attempts++;return true;},now:()=>now});
    const p=f.preview(base);assert.equal(f.confirm(base.userId,p.token).status,'failed');assert.equal(attempts,0);
    // The production scheduler API is synchronous; any incorrect return is not
    // counted as a confirmed success.
    const x=createWorkflowService({list:()=>[],insert:()=>false,now:()=>now});
    assert.equal(x.confirm(base.userId,x.preview(base).token).status,'failed');
});

test('actual slash command entry: preview, unauthorized, confirm, duplicate and cancel, no live Discord',async()=>{
    const f=fixture(),command=buildCommand(()=>f.core),client={};
    const invoke=async(sub,userId,values={})=>{
        const replies=[];
        await command.run(client,{user:{id:userId},options:{getSubcommand:()=>sub,getString:key=>values[key],getInteger:key=>values[key]},reply:async message=>replies.push(message)});
        assert.equal(replies.length,1);assert.equal(replies[0].ephemeral,true);
        assert.deepEqual(replies[0].allowedMentions,{parse:[]});return replies[0].content;
    };
    assert.equal(command.name,'workflow');
    assert.deepEqual(command.options.map(x=>x.name),['preview','confirm','cancel']);
    const response=await invoke('preview',base.userId,{template:'interview',title:'面試 @everyone',when:base.when,lead_minutes:30});
    assert.match(response,/尚未建立任何提醒/);assert.match(response,/面試準備/);assert.equal(f.writes(),0);
    const token=/confirm token:([a-f0-9]{24})/.exec(response)[1];
    assert.match(await invoke('confirm','999',{token}),/找不到有效/);
    assert.match(await invoke('confirm',base.userId,{token}),/已建立一則/);
    assert.match(await invoke('confirm',base.userId,{token}),/不重複/);
    assert.equal(f.writes(),1);
    const next=await invoke('preview',base.userId,{template:'study',title:'練習 SQL',when:base.when});
    const t=/confirm token:([a-f0-9]{24})/.exec(next)[1];
    assert.match(await invoke('cancel',base.userId,{token:t}),/已取消/);
    assert.match(await invoke('confirm',base.userId,{token:t}),/找不到有效/);
    assert.equal(f.writes(),1);
});
