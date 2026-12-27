'use strict';
const { ApplicationCommandOptionType: T, MessageFlags } = require('discord.js');
const links = require('../../utils/Tg/links');

module.exports = {
    name: '電報', description: '管理你的 Telegram 私訊連結',
    options: [
        { name: '綁定', description: '取得五分鐘有效的一次性綁定碼', type: T.Subcommand },
        { name: '解除', description: '解除帳號連結並撤銷綁定碼', type: T.Subcommand }
    ],
    async run(client, i) {
        const flags = MessageFlags.Ephemeral;
        if (i.options.getSubcommand() === '解除') {
            await i.deferReply({ flags });
            await links.unlink('discord', i.user.id);
            return i.editReply('已解除連結並撤銷尚未使用的綁定碼。');
        }
        if (!process.env.TG_TOKEN) return i.reply({ flags, content: 'Telegram 功能未啟用。' });
        const code = links.issue(i.user.id);
        return i.reply({ flags, content: `請在 5 分鐘內私訊基地的 Telegram Bot，下列指令限用一次，請勿分享。\n\`/link ${code}\`` });
    }
};
