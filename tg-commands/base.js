'use strict';
const links = require('../utils/Tg/links');
const bag = require('../utils/entertainment/inventoryManager');
const affection = require('../utils/entertainment/affectionManager');
const { collection } = require('../utils/entertainment/economy');
const { summary } = require('../utils/ops/monitor');

module.exports = {
    name: '/link /unlink /me /bag /stop /status',
    description: '私訊綁定、解除、個人資料、背包、退訂及管理員狀態',
    pattern: /^\/(link|unlink|me|bag|stop|status)(?:\s+(\S+))?\s*$/,
    async execute({ bot, msg, match, discordClient, removeSubscriber, TG_ADMIN_ID }) {
        const id = msg.chat.id;
        const send = content => bot.sendMessage(id, content, { link_preview_options: { is_disabled: true } });
        if (msg.chat.type !== 'private' || id !== msg.from?.id) return send('請改用私訊操作，勿在群組張貼綁定碼。');
        const [, command, arg] = match;
        if (command === 'stop') {
            await removeSubscriber(id);
            return send('已取消公告訂閱。');
        }
        if (command === 'status') {
            return send(id === TG_ADMIN_ID ? summary(discordClient.ops.snapshot()) : '限管理員使用。');
        }
        if (command === 'link') {
            const ok = /^[a-f0-9]{32}$/.test(arg || '') && await links.bind(id, arg);
            return send(ok ? '已連結。使用 /me 或 /bag。' : '綁定碼失效或已有連結。請先解除舊連結，再到 Discord 取得新碼。');
        }
        if (command === 'unlink') {
            await links.unlink('telegram', id);
            return send('已解除連結。');
        }
        const uid = await links.find(id);
        if (!uid) return send('請先在 Discord 使用 /電報 綁定。');
        const profile = await bag.getProfile(uid);
        const items = profile.inventory || [];
        if (command === 'me') {
            const { entries, achievements, scrap } = collection(profile);
            const points = await affection.getAffection(uid);
            const title = items.find(x => x.id === profile.equippedTitle)?.name || '未裝備';
            return send(`稱號 · ${title}\n好感度 ${points} 點 · 材料 ${scrap} 份\n圖鑑 ${entries.length} 種 · 成就 ${achievements.filter(x => x[1]).length}/${achievements.length}`);
        }
        if (!items.length) return send('背包還是空的。');
        const pages = Math.ceil(items.length / 10);
        const page = /^\d{1,4}$/.test(arg || '') ? Math.max(1, Math.min(pages, Number(arg))) : 1;
        return send([`背包 · ${page}/${pages}`, ...items.slice((page - 1) * 10, page * 10)
            .map(x => `【${x.rarity || 'N'}】${x.name}`), page < pages ? `下一頁 /bag ${page + 1}` : ''].join('\n'));
    }
};
