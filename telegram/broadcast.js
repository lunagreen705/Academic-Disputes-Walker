'use strict';

const { randomBytes } = require('node:crypto');
const { button, keyboard, notice, schedule, taipei } = require('./content');
const { runDue } = require('./publications');

const stop = button('取消訂閱', 'reader:stop');
const example = '請用一則訊息送出。圖片公告可把指令寫在單張照片的說明欄。\n\n/announce 《作品名稱》第十二章\n本週更新已公開。\nhttps://example.org/chapter/12';
const scheduleHelp = '請指定未來的台灣時間，使用 24 小時制。\n/schedule YYYY-MM-DD HH:mm 更新內容\n閱讀網址（選填）';
const result = (sent, skipped, failed) => `發送結束\n成功 ${sent}　已退訂 ${skipped}　未確認 ${failed}`;

function createBroadcast({ bot, admin, readers, store, now, report, wait, active, reschedule = () => {} }) {
    let draft, sending;
    const tell = text => bot.sendMessage(admin, text);
    const send = (id, entry, text, rows) => entry.photo
        ? bot.sendPhoto(id, entry.photo, { caption: text, reply_markup: { inline_keyboard: rows } })
        : bot.sendMessage(id, text, keyboard(rows));
    const deliver = (id, entry) => send(id, entry, entry.text, [...entry.rows, [stop]]);
    async function edit(current, text) {
        const options = { chat_id: admin, message_id: current.messageId, reply_markup: { inline_keyboard: [] } };
        const action = current.entry.photo ? 'editMessageCaption' : 'editMessageText';
        await bot[action](text, options).catch(() => tell(text));
    }

    async function preview(content, { photo, timed = false, candidate } = {}) {
        if (!content) return tell(timed ? scheduleHelp : example);
        if (sending) return tell('上一則通知仍在發送中，請稍後再試。');
        let due, entry;
        if (timed) {
            try { ({ due, content } = schedule(content, now())); }
            catch { return tell(scheduleHelp); }
        }
        try { entry = notice(content, photo); }
        catch { return tell(`請輸入 1 至 ${photo ? 900 : 3800} 字的正文，並檢查網址。\n` + (timed ? scheduleHelp : example)); }
        const ids = timed ? null : await readers.list();
        const key = randomBytes(12).toString('hex');
        const controls = [button('取消', 'cancel:' + key)];
        if (timed || ids.length) controls.unshift(button(timed ? '確認排程' : '確認發送', 'send:' + key));
        const audience = timed ? `台灣時間 ${taipei(due)} · 屆時的訂閱者` :
            ids.length ? `最多 ${ids.length} 位讀者` : '目前沒有訂閱者';
        const heading = `預覽 · ${audience} · 10 分鐘內確認`;
        const message = await send(admin, entry, heading + '\n\n' + entry.text, [...entry.rows, controls]);
        draft = { entry, ids, due, key, candidate, messageId: message.message_id, expires: now() + 600000 };
    }

    async function immediate(current) {
        let sent = 0, skipped = 0, failed = 0;
        for (const id of current.ids) {
            try {
                if (!await readers.has(id)) { skipped++; continue; }
                await deliver(id, current.entry);
                sent++;
            } catch (error) {
                // Never retry an ambiguous delivery.
                failed++;
                report(error);
            }
            await wait(70);
        }
        await edit(current, result(sent, skipped, failed));
    }

    async function confirm(query, ack) {
        const match = /^(send|cancel):([a-f0-9]{24})$/.exec(query.data || '');
        if (query.from.id !== admin || !match || !draft || now() >= draft.expires ||
            draft.key !== match[2] || draft.messageId !== query.message.message_id) {
            return ack('預覽無效或已處理。');
        }
        if (sending && match[1] === 'send') return ack('正在發送其他通知，請稍後再按。');
        const current = draft;
        draft = undefined;
        if (match[1] === 'cancel' || (!current.due && !current.ids.length)) {
            await ack().catch(report);
            return edit(current, '已取消，沒有發送。');
        }
        // Set the gate before awaiting Telegram. The scheduler and repeated clicks share it.
        sending = (async () => {
            try { await ack('處理中'); }
            catch (error) {
                report(error);
                return edit(current, '無法確認，沒有發送。請重新建立預覽。');
            }
            if (current.due) {
                if (current.due <= now()) return edit(current, '指定時間已過，沒有排程。');
                try { await store.schedule(current); }
                catch (error) {
                    report(error);
                    return edit(current, '無法確認是否已排程，請先用 /scheduled 核對。');
                }
                finally { reschedule(); }
                return edit(current, `已排程 · 台灣時間 ${taipei(current.due)}\n用 /scheduled 查看或取消。`);
            }
            if (current.candidate && !await store.dismiss(current.candidate)) {
                return edit(current, '這筆 Pixiv 更新已處理或失效，沒有發送。');
            }
            await immediate(current);
        })().catch(report).finally(() => { sending = undefined; });
        // Persist scheduled jobs before advancing the Telegram offset. Immediate
        // broadcasts stay in the background so readers can still opt out.
        if (current.due) await sending;
    }

    function tick() {
        if (!active() || sending) return;
        sending = runDue({
            store, readers, now, active, wait, report, deliver,
            complete: (job, failed) => tell(`⏰ ${taipei(job.due)} · ${job.entry.text.split('\n')[2].slice(0, 60)}\n` +
                result(job.sent, job.skipped, failed))
        }).catch(report).finally(() => { sending = undefined; });
        return sending;
    }
    return { preview, confirm, tick, drain: async () => { await sending; } };
}

module.exports = { createBroadcast, stop };
