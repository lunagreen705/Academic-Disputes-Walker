'use strict';

const { createHash, randomBytes } = require('node:crypto');
const TAIPEI = 8 * 60 * 60_000;
const DAY = 86_400_000;
const TTL = 5 * 60_000;
const MAX_PENDING = 256;
const MAX_PER_USER = 3;
const MAX_ACTIVE_WORKFLOWS = 20;
const TEMPLATES = Object.freeze({
    meeting: Object.freeze({ label: '會議準備', steps: Object.freeze(['確認會議時間、地點或連結與必要資料。', '整理三個要討論的重點及想提出的問題。', '會後記下決定、負責人與下一步。']) }),
    interview: Object.freeze({ label: '面試準備', steps: Object.freeze(['核對公司、職缺、面試地點或連結。', '準備自我介紹、兩項實例、作品集及三個提問。', '預留交通或設備測試時間；面試後記下重點。']) }),
    deadline: Object.freeze({ label: '截止前檢查', steps: Object.freeze(['確認交付要求、截止時間與交件方式。', '完成必要項目並逐一核對缺漏。', '送出前留備份，核對提交或收件結果。']) }),
    study: Object.freeze({ label: '學習專注', steps: Object.freeze(['挑定一個具體學習目標，準備練習環境。', '先做一題實作，再查找卡住的核心概念。', '記錄錯誤、複習重點及下一次練習。']) })
});
const own = (obj,key) => Object.hasOwn(obj,key);
const stamp = ms => new Date(ms + TAIPEI).toISOString().slice(0,16).replace('T',' ') + ' (Asia/Taipei)';
const fail = message => { throw new Error(message); };
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

function parseTaipei(value) {
    if (typeof value !== 'string') fail('請輸入台北時間 YYYY-MM-DD HH:mm。');
    const match = /^(20\d\d)-(\d\d)-(\d\d) (\d\d):(\d\d)$/.exec(value.trim());
    if (!match) fail('時間格式須為 YYYY-MM-DD HH:mm，例如 2027-01-05 09:30。');
    const [year,month,day,hour,minute] = match.slice(1).map(Number);
    if (hour > 23 || minute > 59) fail('時間無效。');
    const local = Date.UTC(year,month-1,day,hour,minute);
    const d = new Date(local);
    if (d.getUTCFullYear()!==year || d.getUTCMonth()+1!==month || d.getUTCDate()!==day ||
        d.getUTCHours()!==hour || d.getUTCMinutes()!==minute) fail('日期無效（不自動補日期）。');
    return local-TAIPEI;
}

function plan({ userId, template, title, when, leadMinutes = 30 }, now = Date.now()) {
    if (typeof userId!=='string' || !/^\d{1,25}$/.test(userId)) fail('使用者 ID 無效。');
    if (typeof template!=='string' || !own(TEMPLATES,template)) fail('未知的工作流程模板。');
    if (typeof title!=='string') fail('主題無效。');
    title=title.trim();
    if (!title || title.length>100 || /[\x00-\x1f\x7f]/.test(title)) fail('主題限 1–100 字單行。');
    if (!Number.isInteger(leadMinutes) || leadMinutes<0 || leadMinutes>10080) fail('提前分鐘限 0–10080（最多七天）。');
    const dueAt=parseTaipei(when),remindAt=dueAt-leadMinutes*60_000;
    if (!Number.isFinite(now)||remindAt<now+60_000||dueAt>now+366*DAY) fail('提醒至少須在一分鐘後，截止時間最多一年內。');
    const t=TEMPLATES[template];
    const planHash=digest([1,userId,template,title,dueAt,leadMinutes]);
    // Existing DM nonce is id + '-' + nextAt; eight hex keeps it <= 25 chars.
    const id=planHash.slice(0,8),local=new Date(remindAt+TAIPEI);
    const message=['📋 個人工作流程｜'+t.label,'主題：'+title,'目標：'+stamp(dueAt),'',
        ...t.steps.map((s,i)=>String(i+1)+'. '+s)].join('\n');
    const task={id,userId,name:'流程：'+Array.from(title).slice(0,24).join(''),nextAt:remindAt,
        cronExpression:`${local.getUTCMinutes()} ${local.getUTCHours()} ${local.getUTCDate()} ${local.getUTCMonth()+1} *`,
        action:'sendDirectMessage',timezone:'Asia/Taipei',enabled:true,occurrence_count:1,executedCount:0,
        args:{message},workflow:{version:1,planHash,template,dueAt,leadMinutes}};
    return {title,template,t: t.label,dueAt,remindAt,leadMinutes,steps:[...t.steps],task};
}

function identical(existing,task) {
    // A manually edited or unrelated reminder with the same ID is never
    // overwritten, even when its original workflow hash is still attached.
    return existing?.id===task.id && existing.userId===task.userId &&
        existing.workflow?.version===1 && existing.workflow.planHash===task.workflow.planHash &&
        existing.nextAt===task.nextAt && existing.cronExpression===task.cronExpression &&
        existing.action===task.action && existing.timezone===task.timezone &&
        existing.occurrence_count===task.occurrence_count && existing.name===task.name &&
        existing.args?.message===task.args.message;
}

function createWorkflowService({ list, insert, now = Date.now, token = () => randomBytes(12).toString('hex') }) {
    if (typeof list!=='function'||typeof insert!=='function') throw Error('Missing scheduler interface');
    const pending=new Map(),receipts=new Map();
    function prune() {
        const time=now();
        for(const [key,p] of pending) if(p.expires<=time)pending.delete(key);
        for(const [key,p] of receipts) if(p.expires<=time)receipts.delete(key);
    }
    function preview(input) {
        prune();
        const p=plan(input,now());
        const ownPending=[...pending.values()].filter(x=>x.owner===input.userId);
        const duplicate=ownPending.find(x=>x.plan.task.workflow.planHash===p.task.workflow.planHash);
        if(duplicate)return {token:duplicate.token,expires:duplicate.expires,plan:structuredClone(duplicate.plan)};
        if(pending.size>=MAX_PENDING||ownPending.length>=MAX_PER_USER)fail('預覽數已達上限，請先取消或等待五分鐘逾期。');
        let key;
        for(let i=0;i<5;i++){
            key=token();if(typeof key==='string'&&/^[a-f0-9]{24}$/.test(key)&&!pending.has(key)&&!receipts.has(key))break;
            key=null;
        }
        if(!key)fail('暫時無法建立確認代碼，請稍後重試。');
        const record={token:key,owner:input.userId,expires:Math.min(now()+TTL,p.remindAt),plan:p};
        pending.set(key,record);
        return {token:key,expires:record.expires,plan:structuredClone(p)};
    }
    function confirm(userId,key) {
        prune();
        const previous=receipts.get(key);
        if(previous&&previous.owner===userId)return {status:'already-confirmed',id:previous.id};
        const p=pending.get(key);
        if(!p||p.owner!==userId) return {status:'invalid'};
        if(p.plan.remindAt<=now()) {pending.delete(key);return {status:'invalid'};}
        const task=p.plan.task;
        // Both calls deliberately synchronous: the existing scheduler store
        // commits one record atomically. No await/race window between read/write.
        let ownTasks;
        try {ownTasks=list(userId);}
        catch {return {status:'failed'};}
        if(!Array.isArray(ownTasks)||ownTasks.some(t=>t.userId!==userId))return {status:'failed'};
        const existing=ownTasks.filter(t=>t.id===task.id);
        if(existing.length>1||existing.length===1&&!identical(existing[0],task))return {status:'collision'};
        if(!existing.length && ownTasks.filter(t=>t.workflow?.version===1).length>=MAX_ACTIVE_WORKFLOWS)return {status:'capacity'};
        if(!existing.length){
            try {if(insert(structuredClone(task))!==true)return {status:'failed'};}
            catch {return {status:'failed'};}
        }
        pending.delete(key);
        receipts.set(key,{owner:userId,id:task.id,expires:now()+TTL});
        // bounded even under continuous successful previews
        while(receipts.size>MAX_PENDING)receipts.delete(receipts.keys().next().value);
        return {status:existing.length?'already-exists':'created',id:task.id};
    }
    function cancel(userId,key) {
        prune();
        const p=pending.get(key);
        if(!p||p.owner!==userId)return false;
        pending.delete(key);
        return true;
    }
    return {preview,confirm,cancel};
}

module.exports={TEMPLATES,parseTaipei,stamp,plan,identical,createWorkflowService,TTL,MAX_PENDING,MAX_PER_USER,MAX_ACTIVE_WORKFLOWS};
