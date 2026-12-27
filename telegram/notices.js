'use strict';

const { randomBytes } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const { isReader } = require('./readers');

const button = (text, callback_data) => ({ text, callback_data });
const keyboard = rows => ({
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: rows }
});
const stop = button('取消訂閱', 'reader:stop');
const join = button('訂閱作品更新', 'reader:start');
const help = '📚 作品更新通知\n\n按「訂閱作品更新」接收新章節通知。\n隨時可用 /stop 取消訂閱。';
const authorHelp = '\n\n作者選單\n/announce 加上更新內容，最後一行可放閱讀網址。\n/share 取得讀者訂閱連結\n/count 查看訂閱人數';
const example = '請用一則訊息送出，例如\n\n/announce 《作品名稱》第十二章\n本週更新已公開。\nhttps://example.org/chapter/12';

function notice(content) {
    const lines = content.trim().split(/\r?\n/);
    const last = lines.at(-1).trim();
    const rows = [];
    if (/^https?:\/\/\S+$/i.test(last)) {
        const url = new URL(last);
        if (url.username || url.password || url.href.length > 2048) throw Error('Invalid link');
        rows.push([{ text: '📖 閱讀最新章節', url: url.href }]);
        lines.pop();
    }
    const body = lines.join('\n').trim();
    if (!body || body.length > 3800) throw Error('Invalid length');
    return { text: '📚 作品更新\n\n' + body, rows };
}

function createNotices({ bot, readers, admin, username, now = Date.now, wait = sleep, report = () => {} }) {
    const link = 'https://t.me/' + username + '?start=updates';
    // Only the newest preview is valid. Restarting intentionally invalidates drafts.
    let draft;
    let sending;
    const tell = (id, text, rows = []) => bot.sendMessage(id, text, rows.length ? keyboard(rows) : {});
    const edit = (message_id, text) => bot.editMessageText(text, {
        chat_id: admin, message_id, reply_markup: { inline_keyboard: [] }
    });

    async function subscription(id, action) {
        let subscribed, added;
        if (action === 'start') {
            added = await readers.join(id);
            subscribed = true;
        } else if (action === 'stop') {
            await readers.leave(id);
            subscribed = false;
        } else {
            subscribed = await readers.has(id);
        }
        const text = subscribed
            ? (added ? '🔔 訂閱成功！' : '🔔 你已訂閱作品更新。') + '\n新章節發布時，我會把通知送到這裡。'
            : action === 'stop' ? '已取消訂閱。想再收到作品更新時，按下方按鈕即可。' : help;
        return tell(id, text + (id === admin ? authorHelp : ''), [[subscribed ? stop : join]]);
    }

    async function preview(content) {
        if (sending) return tell(admin, '上一則通知仍在發送中，請等結果出來後再試。');
        let entry;
        try { entry = notice(content); }
        catch { return tell(admin, '請輸入 1 至 3800 字的正文，並檢查網址。\n' + example); }
        const ids = await readers.list();
        const key = randomBytes(12).toString('hex');
        const controls = [button('取消', 'cancel:' + key)];
        if (ids.length) controls.unshift(button('確認發送', 'send:' + key));
        const heading = ids.length ? `預覽 · 最多 ${ids.length} 位讀者 · 10 分鐘內確認` : '預覽 · 目前沒有訂閱者';
        const message = await tell(admin, heading + '\n\n' + entry.text, [...entry.rows, controls]);
        draft = { ...entry, ids, key, messageId: message.message_id, expires: now() + 600000 };
    }

    async function broadcast(entry) {
        let sent = 0, skipped = 0, failed = 0;
        for (const id of entry.ids) {
            try {
                // Freeze the audience at preview time and still honor subsequent opt-outs.
                if (!await readers.has(id)) { skipped++; continue; }
                await tell(id, entry.text, [...entry.rows, [stop]]);
                sent++;
            } catch (error) {
                // A transport failure may occur after delivery. Do not send again.
                failed++;
                report(error);
            }
            await wait(70);
        }
        const result = `發送結束\n成功 ${sent}　已退訂 ${skipped}　未確認 ${failed}`;
        await edit(entry.messageId, result).catch(() => tell(admin, result));
    }

    async function callback(query) {
        const message = query.message;
        const id = query.from?.id;
        const ack = text => bot.answerCallbackQuery(query.id, text ? { text } : {});
        if (!isReader(id) || query.from.is_bot || message?.chat?.type !== 'private' ||
            id !== message.chat.id || !message.message_id || message.date === 0) return ack('請在私訊使用 /menu。');
        if (query.data === 'reader:stop' || query.data === 'reader:start') {
            // An expired acknowledgement must not prevent an unsubscribe.
            const answer = ack().catch(report);
            await subscription(id, query.data.slice(7));
            return answer;
        }
        const match = /^(send|cancel):([a-f0-9]{24})$/.exec(query.data || '');
        if (id !== admin || !match || !draft || now() >= draft.expires || draft.key !== match[2] ||
            draft.messageId !== message.message_id || sending) return ack('預覽無效或已處理。');
        const current = draft;
        draft = undefined;
        if (match[1] === 'cancel' || !current.ids.length) {
            await ack().catch(report);
            return edit(current.messageId, '已取消，沒有發送。');
        }
        // Consume before awaiting so repeated clicks do not trigger a second broadcast.
        try {
            await ack('已確認發送');
        } catch (error) {
            report(error);
            return edit(current.messageId, '無法確認，沒有發送。請重新建立預覽。');
        }
        sending = broadcast(current).catch(report).finally(() => { sending = undefined; });
    }

    async function handle(update) {
        if (update.callback_query) return callback(update.callback_query);
        const msg = update.message;
        const id = msg?.chat?.id;
        if (!isReader(id) || msg.chat.type !== 'private' || msg.from?.id !== id || msg.from.is_bot || !msg.text) return;
        const match = /^\/([a-z]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(msg.text.trim());
        if (!match || (match[2] && match[2].toLowerCase() !== username.toLowerCase())) return;
        const action = match[1].toLowerCase();
        const arg = (match[3] || '').trim();
        if (action === 'ping') return tell(id, '作品通知服務運作中。');
        if (action === 'stop') return subscription(id, 'stop');
        if (action === 'start' && (!arg || arg === 'updates')) return subscription(id, 'start');
        if (id === admin) {
            if (action === 'announce') return arg ? preview(arg) : tell(admin, example);
            if (action === 'count') return tell(admin, `目前有 ${(await readers.list()).length} 位讀者訂閱。`);
            if (action === 'share') return tell(admin, '把以下連結貼在作品簡介或章末，讀者按「開始」即可訂閱。\n' + link);
        }
        return subscription(id, 'menu');
    }

    return { handle, link, drain: async () => { await sending; } };
}

module.exports = { createNotices, notice };
