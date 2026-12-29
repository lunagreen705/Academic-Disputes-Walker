'use strict';

const tools = require('../../utils/normal/localTools');
const textOption = (name, description, max = tools.LIMITS.text) => ({ name, description, type:3, required:true, max_length:max });
const selection = (name, description, values) => ({
    name, description, type:3, required:true, choices:values.map(value => ({ name:value,value }))
});
const sub = (name,description,options) => ({ name,description,type:1,options });
const noMentions = () => ({ parse:[], users:[], roles:[], repliedUser:false });

function privateReply(content, extra = {}) {
    return { content, ...extra, ephemeral:true, allowedMentions:noMentions() };
}
function textResult(title, body, filename) {
    if (Buffer.byteLength(body,'utf8') > tools.LIMITS.outputBytes) {
        throw new tools.ToolInputError('結果超過 48 KiB 上限，請拆分輸入。');
    }
    const message = title+'\n```text\n'+body+'\n```';
    // A user-supplied fence can break Discord formatting. Preserve exact result as a .txt, not an executable.
    if (message.length <= 1900 && !body.includes('```')) {
        return privateReply(message);
    }
    return privateReply(title+'\n內容過長或含 Markdown 圍欄，完整結果以純文字附件提供。', {
        files:[{ attachment: Buffer.from(body,'utf8'), name:filename }]
    });
}
const approximate = '（浮點運算，顯示最多 12 位有效數字）';

module.exports = {
    name:'工具',
    description:'免費本機計算、單位換算、文字、JSON、網址及時間工具',
    options:[
        sub('計算','安全四則／乘方／餘數計算，不執行程式碼',[
            textOption('算式','例如 (2+3)*4、2^3、1e3/8；% 是餘數',tools.LIMITS.expression)
        ]),
        sub('換算','長度、重量、時間、溫度及資料容量換算',[
            {name:'數值',description:'欲換算的數值（最多 ±10^15）',type:10,required:true,min_value:-1e15,max_value:1e15},
            {name:'原單位',description:'原始單位',type:3,required:true,choices:tools.unitChoices()},
            {name:'目標單位',description:'目標單位',type:3,required:true,choices:tools.unitChoices()}
        ]),
        sub('文字','統計可見字元、Unicode、UTF-8 位元組、行數',[
            textOption('內容','欲統計的文字（不會公開顯示）')
        ]),
        sub('json','驗證、格式化或壓縮 JSON，不改寫大整數',[
            selection('操作','選擇 JSON 操作',['驗證','格式化','壓縮']),
            textOption('內容','JSON 文字')
        ]),
        sub('網址','百分比編碼／解碼 URI 元件，不開啟網址',[
            selection('操作','選擇網址操作',['編碼','解碼']),
            textOption('內容','網址元件或已編碼文字；+ 保留原樣')
        ]),
        sub('時間','產生 Discord 動態時間標記，未指定時區為 UTC+08',[
            textOption('日期時間','例如 2027-01-01 09:30 或 2027-01-01T01:30Z',64)
        ])
    ],
    async run(client, interaction) {
        let response;
        try {
            const opt=interaction.options;
            const action=opt.getSubcommand();
            switch(action) {
                case '計算': {
                    const result=tools.displayNumber(tools.calculate(opt.getString('算式',true)));
                    response=privateReply('計算結果：`'+result+'`\n'+approximate);
                    break;
                }
                case '換算': {
                    const n=opt.getNumber('數值',true), from=opt.getString('原單位',true), to=opt.getString('目標單位',true);
                    const result=tools.displayNumber(tools.convert(n,from,to));
                    response=privateReply(tools.displayNumber(n)+' '+from+' = **'+result+' '+to+'**\n'+approximate);
                    break;
                }
                case '文字': {
                    const stats=tools.textStats(opt.getString('內容',true));
                    response=privateReply('可見字元（字素）：'+stats.graphemes+'\nUnicode 碼位：'+stats.codePoints+
                        '\nUTF-16 單元：'+stats.units+'\nUTF-8 位元組：'+stats.bytes+
                        '\n行數（含空行）：'+stats.lines+'\n空白分隔詞段：'+stats.tokens+'（非中文分詞）');
                    break;
                }
                case 'json': {
                    const mode=opt.getString('操作',true), result=tools.formatJson(opt.getString('內容',true),mode);
                    response=mode==='驗證' ? privateReply('JSON 語法有效。未檢查資料結構或重複鍵。') :
                        textResult('JSON '+mode+'結果（原數值與字串不改寫）',result,'json-result.txt');
                    break;
                }
                case '網址': {
                    const mode=opt.getString('操作',true), result=tools.urlTransform(opt.getString('內容',true),mode);
                    response=textResult('URI 元件'+mode+'結果',result,'url-result.txt');
                    break;
                }
                case '時間': {
                    const {unix,utc,zone}=tools.discordTime(opt.getString('日期時間',true));
                    response=privateReply('指定時區：'+zone+'\nUTC：`'+utc+'`\n完整時間：<t:'+unix+':F>\n相對時間：<t:'+unix+':R>\n可複製：`<t:'+unix+':F>`、`<t:'+unix+':R>`');
                    break;
                }
                default: throw new tools.ToolInputError('未知工具，請從指令選單重新選擇。');
            }
        } catch (error) {
            // Do not expose raw inputs, parser internals or possibly private values in logs/errors.
            if (!(error instanceof tools.ToolInputError)) {
                response=privateReply('⚠️ 工具無法完成。請檢查輸入格式後重試。');
            } else response=privateReply('⚠️ '+error.message);
        }
        // Only reply once; no deferred/public interaction and no other state or calls.
        return interaction.reply(response);
    }
};
