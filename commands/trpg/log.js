'use strict';
const { ApplicationCommandOptionType: Type } = require('discord.js');
const { handleLogCommand } = require('../../utils/trpgManager/logManager');

function logName(required = true) {
    return {
        name: 'log-name', type: Type.String, required,
        description: required ? '日誌名稱' : '日誌名稱，預設為本頻道目前的日誌'
    };
}

const legacy = {
    name: 'legacy', type: Type.Boolean, required: false,
    description: '改為查閱舊版伺服器日誌，限管理員或 Bot 擁有者'
};

module.exports = {
    name: 'log',
    description: '管理本頻道的 TRPG 跑團日誌。',
    options: [
        { name: 'new', description: '建立日誌並開始記錄。', options: [{ ...logName(), max_length: 100 }] },
        { name: 'on', description: '繼續記錄指定的日誌。', options: [logName(false)] },
        { name: 'off', description: '暫停記錄目前的日誌。' },
        { name: 'halt', description: '結束記錄目前的日誌。' },
        { name: 'end', description: '結束記錄並分享日誌連結或文字檔。' },
        { name: 'list', description: '列出本頻道的日誌。', options: [legacy] },
        { name: 'get', description: '取得日誌連結或文字檔。', options: [logName(), legacy] },
        { name: 'del', description: '刪除已結束的日誌。', options: [logName()] },
        { name: 'stat', description: '統計日誌中的 /ra 技能檢定。', options: [logName(false), legacy] },
        { name: 'export', description: '將日誌匯出成 Word 檔案。', options: [logName(), legacy] }
    ].map(option => ({ type: Type.Subcommand, ...option })),

    async run(client, interaction) {
        const options = interaction.options;
        const legacy = options.getBoolean('legacy') ?? false;
        const name = options.getString('log-name');
        return handleLogCommand(interaction, options.getSubcommand(), legacy ? name : name?.trim(), legacy);
    }
};
