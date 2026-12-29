'use strict';
const { TEMPLATES, stamp, createWorkflowService }=require('../../utils/normal/personalWorkflow');

const options=[
    {name:'preview',description:'預覽個人流程，不建立提醒',type:1,options:[
        {name:'template',description:'工作流程模板',type:3,required:true,choices:Object.entries(TEMPLATES).map(([value,x])=>({name:x.label,value}))},
        {name:'title',description:'主題或工作名稱',type:3,required:true,max_length:100},
        {name:'when',description:'台北目標時間 YYYY-MM-DD HH:mm',type:3,required:true,max_length:16},
        {name:'lead_minutes',description:'提前幾分鐘提醒（預設30；0代表目標時間）',type:4,required:false,min_value:0,max_value:10080}
    ]},
    {name:'confirm',description:'確認剛才的預覽並建立本人提醒',type:1,options:[{name:'token',description:'五分鐘內有效的預覽代碼',type:3,required:true,min_length:24,max_length:24}]},
    {name:'cancel',description:'取消尚未確認的預覽',type:1,options:[{name:'token',description:'預覽代碼',type:3,required:true,min_length:24,max_length:24}]}
];

function buildCommand(serviceForClient) {
    return {
        name:'workflow',description:'零 AI 個人工作流程與提醒模板',options,
        async run(client,interaction){
            const sub=interaction.options.getSubcommand();
            const userId=interaction.user.id;
            const service=serviceForClient(client);
            const reply=content=>interaction.reply({content,ephemeral:true,allowedMentions:{parse:[]}});
            if(sub==='preview'){
                let preview;
                try{
                    preview=service.preview({userId,template:interaction.options.getString('template',true),title:interaction.options.getString('title',true),when:interaction.options.getString('when',true),leadMinutes:interaction.options.getInteger('lead_minutes')??30});
                }catch(error){return reply('⚠️ '+error.message);}
                const p=preview.plan;
                return reply(['📋 預覽（尚未建立任何提醒）',p.t+'｜'+p.title,
                    '目標：'+stamp(p.dueAt),'提醒：'+stamp(p.remindAt),
                    ...p.steps.map((s,i)=>String(i+1)+'. '+s),
                    '這會建立 **一則** 私訊提醒（含三項檢查清單）。',
                    '本人確認：\`/workflow confirm token:'+preview.token+'\`',
                    '取消：\`/workflow cancel token:'+preview.token+'\`',
                    '代碼最多五分鐘有效，未確認不會保存；重啟後需重新預覽。'].join('\n'));
            }
            if(sub==='cancel'){
                const key=interaction.options.getString('token',true);
                return reply(service.cancel(userId,key)?'已取消本次未確認預覽。':'找不到有效的本人預覽代碼。');
            }
            if(sub==='confirm'){
                const key=interaction.options.getString('token',true);
                const result=service.confirm(userId,key);
                const labels={
                    invalid:'找不到有效的本人預覽代碼，請重新預覽。',
                    collision:'提醒 ID 與不同內容碰撞，或原提醒已修改；未覆寫任何提醒。請使用 /task list 核對。',
                    failed:'無法確認提醒已保存；未聲稱成功。可先 /task list 核對，再使用原代碼重試。',
                    capacity:'個人流程提醒已達 20 則上限；請先在 /task 刪除不需要的提醒。'
                };
                if(result.status==='created')return reply('✅ 已建立一則本人流程提醒，ID：'+result.id+'。用 /task list 查看或管理。');
                if(result.status==='already-exists'||result.status==='already-confirmed')return reply('ℹ️ 此流程已確認／已有相同提醒，不重複建立。ID：'+result.id+'。請用 /task list 核對目前狀態。');
                return reply('⚠️ '+(labels[result.status]||'無法確認操作結果。'));
            }
            return reply('未知的工作流程操作。');
        }
    };
}
const services=new WeakMap();
function liveService(client){
    if(!services.has(client)){
        const scheduler=require('../../utils/normal/schedulerManager');
        services.set(client,createWorkflowService({
            list:userId=>scheduler.getTasksByUserId(userId),
            insert:task=>scheduler.addOrUpdateTask(client,client.taskActionFunctions,task)
        }));
    }
    return services.get(client);
}
module.exports={...buildCommand(liveService),buildCommand};
