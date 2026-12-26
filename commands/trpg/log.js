'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const { handleLogCommand } = require('../../utils/trpgManager/logManager');

function string(name, description, max = 100, required = false) {
    return { name, description, type: Type.String, required, min_length: 1, max_length: max };
}
function flag(name, description) {
    return { name, description, type: Type.Boolean };
}
const logName = string('log-name', '日誌名稱', 100, true);
const current = { ...logName, required: false, description: '日誌名稱，預設為本頻道目前的日誌' };
const chapter = string('chapter', '新場次的標題');
const part = { name: 'part', description: '只選取指定場次，從 1 開始', type: Type.Integer, min_value: 1 };
const includeOoc = flag('include-ooc', '包含用雙括號標註的場外對話');
const legacy = flag('legacy', '查閱舊版伺服器日誌，限管理員或 Bot 擁有者');
const share = flag('share', '分享至設定的輸出頻道，未設定時使用本頻道');
const format = {
    name: 'format', description: '檔案格式', type: Type.String,
    choices: [{ name: 'Word', value: 'docx' }, { name: '離線 HTML', value: 'html' }, { name: '純文字', value: 'txt' }]
};
const rule = {
    name: 'rule', description: '本頻道 /ra 預設房規', type: Type.String,
    choices: [{ name: '原房規', value: 'original' }, { name: '分段房規', value: 'threshold' }]
};

module.exports = {
    name: 'log',
    description: '管理本頻道或討論串的 TRPG 日誌。',
    options: [
        ['new', '建立日誌並開始第一場。', [logName, chapter]],
        ['on', '續錄並開啟下一場。', [current, chapter]],
        ['off', '暫停，目前場次停止計時。'],
        ['halt', '結束記錄，不分享日誌。'],
        ['end', '結束並在本頻道分享日誌，預設為離線 HTML。', [format, share]],
        ['status', '查看記錄狀態、補寫筆數與頻道設定。'],
        ['retry', '立即嘗試補寫本頻道日誌。'],
        ['config', '設定本頻道 KP、預設房規及分享頻道，限管理員或 Bot 擁有者。', [
            { name: 'kp-role', type: Type.Role, description: '可管理本頻道日誌的身分組' },
            { name: 'output', type: Type.Channel, channel_types: [0, 5], description: '指定分享頻道' },
            rule, flag('reset', '先移除所有自訂設定，再套用本次設定')
        ]],
        ['parts', '查看場次起訖時間和公開書籤。', [current]],
        ['list', '列出本頻道的日誌。', [legacy]],
        ['get', '私下取得日誌連結或可匯入的圖文檔案。', [logName, part, includeOoc, legacy]],
        ['revoke', '撤銷這份日誌所有限時連結，已下載的副本仍會保留。', [logName]],
        ['del', '將已結束的日誌移到回收桶。', [logName, { ...flag('confirm', '確定移至回收桶'), required: true }]],
        ['trash', '列出本頻道可復原的日誌。'],
        ['restore', '從回收桶復原日誌。', [logName]],
        ['rename', '替已結束的日誌改名。', [logName, string('new-name', '新名稱', 100, true)]],
        ['mark', '在目前場次加入公開書籤。', [string('text', '書籤內容', 120, true)]],
        ['note', '寫入私人筆記，不會公開或匯出。', [string('text', '筆記內容', 1800, true)]],
        ['notes', '只查閱自己寫的私人筆記。', [current, part]],
        ['search', '搜尋日誌，私人筆記不列入結果。', [string('keyword', '搜尋文字', 100, true), current, part, includeOoc]],
        ['stat', '統計公開檢定、發言、理智損失與場次時間。', [current, part, legacy]],
        ['export', '私下匯出日誌，預設 Word，分享需另行指定。', [logName, {
            ...format, choices: [...format.choices, { name: '畫布匯入檔（限私下）', value: 'json' }]
        }, part, includeOoc, share, legacy]],
        ['merge', '依序合併匯出兩份日誌，保留原件。', [logName, string('other', '第二份日誌名稱', 100, true), format, includeOoc]]
    ].map(([name, description, options]) => ({ type: Type.Subcommand, name, description, ...(options && { options }) })),

    async run(client, interaction) {
        const opts = interaction.options;
        const legacy = opts.getBoolean('legacy') ?? false;
        const name = opts.getString('log-name');
        return handleLogCommand(interaction, opts.getSubcommand(), legacy ? name : name?.trim(), legacy, {
            part: opts.getInteger('part'), chapter: opts.getString('chapter'), newName: opts.getString('new-name'),
            includeOoc: opts.getBoolean('include-ooc'), text: opts.getString('text'), keyword: opts.getString('keyword'),
            confirm: opts.getBoolean('confirm'), other: opts.getString('other')?.trim(), format: opts.getString('format'),
            share: opts.getBoolean('share'), rule: opts.getString('rule'), reset: opts.getBoolean('reset'),
            role: opts.getRole('kp-role'), output: opts.getChannel('output')
        });
    }
};
