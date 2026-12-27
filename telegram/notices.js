'use strict';
const { setTimeout: sleep } = require('node:timers/promises');
const { createClock } = require('./clock');
const { isReader } = require('./readers');
const { button, keyboard, catalog, jobList, work } = require('./content');
const { createBroadcast, stop } = require('./broadcast');
const { createFeedback } = require('./feedback');
const { authorId, checkPixiv, inbox } = require('./pixiv');

const join = button('訂閱作品更新', 'reader:start');
const authorHelp = [
    '作者選單',
    '/announce 發布文字或圖片公告',
    '/schedule 預約發布　/scheduled 管理排程',
    '/work 加入或編輯作品　/unwork 移除作品',
    '/pixiv 偵測更新　/count 訂閱人數'
].join('\n');
const workHelp = '請分行輸入書名、閱讀網址和簡介（選填）。同名作品會更新原資料。\n\n/work 夜航\nhttps://example.org/night\n一封寄往過去的信。';

function createNotices({
    bot, readers, store, admin, username, feed, request, active = () => true,
    now = Date.now, wait = sleep, report = () => {}
}) {
    let scanning, closed = false;
    const online = () => !closed && active();
    const jobs = createClock({ online, now, report, deadline: () => store.publicationDue(),
        work: () => broadcast.tick() });
    const pixivClock = createClock({ online, now, report, deadline: () => store.pixivDue(), work: scan });
    const broadcast = createBroadcast({ bot, readers, admin, store, now, wait, report,
        active: online, reschedule: jobs.changed });
    const feedback = createFeedback({ bot, admin, now, report });
    const tell = (id, text, rows = []) => bot.sendMessage(id, text, rows.length ? keyboard(rows) : {});
    const show = (id, { text, rows }, messageId) => messageId
        ? bot.editMessageText(text, { chat_id: id, message_id: messageId, ...keyboard(rows) })
        : tell(id, text, rows);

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
            : action === 'stop' ? '已取消訂閱。隨時可以再加入。' : '📚 作品更新通知\n按「訂閱作品更新」接收新章節通知。';
        const rows = [[button('📚 作品目錄', 'works:0'), button('💌 寫給作者', 'feedback')], [subscribed ? stop : join]];
        if (id === admin) rows.push([button('⏰ 管理排程', 'jobs:0'), button('Pixiv 更新', 'pixiv:0')]);
        return tell(id, text + (id === admin ? '\n\n' + authorHelp : ''), rows);
    }

    async function page(id, kind, index, messageId) {
        if (kind === 'works') return show(id, catalog(await store.works(index), index), messageId);
        if (id !== admin) return;
        if (kind === 'jobs') return show(id, jobList(await store.scheduled(index), index), messageId);
        return show(id, inbox(await store.getWatch(), index, feed), messageId);
    }

    function scan() {
        if (!online() || scanning) return;
        scanning = checkPixiv({
            store, feed, request, now, report,
            notify: (text, pending) => tell(admin, text, pending ? [[button('查看新作品', 'pixiv:0')]] : [])
        }).catch(report).finally(() => { scanning = undefined; });
        return scanning;
    }

    async function pixiv(arg) {
        if (!arg) return page(admin, 'pixiv', 0);
        if (arg === 'off') {
            await store.disable();
            pixivClock.changed();
            return tell(admin, '已停止追蹤並清空待處理清單，作品目錄不受影響。');
        }
        const source = arg === 'feed' && feed ? 'feed' : authorId(arg);
        if (!source) return tell(admin, '請輸入 /pixiv 加上作者數字編號或 https://www.pixiv.net/users/… 個人頁網址。');
        const current = await store.getWatch();
        if (current?.source === source) return page(admin, 'pixiv', 0);
        if (current) return tell(admin, '目前已有追蹤來源。更換前請先處理待辦作品，再用 /pixiv off 清空追蹤。');
        await store.configure(source);
        pixivClock.changed();
        await tell(admin, '已開始追蹤。首次檢查只記錄既有作品，之後每 15 分鐘檢查一次。');
        void pixivClock.tick();
    }

    async function callback(query) {
        const message = query.message;
        const id = query.from?.id;
        const ack = text => bot.answerCallbackQuery(query.id, text ? { text } : {});
        if (!isReader(id) || query.from.is_bot || message?.chat?.type !== 'private' ||
            id !== message.chat.id || !message.message_id || message.date === 0) return ack('請在私訊使用 /menu。');
        const data = query.data || '';
        if (data === 'reader:stop' || data === 'reader:start' || data === 'menu') {
            const answer = ack().catch(report);
            await subscription(id, data.slice(7));
            return answer;
        }
        if (data === 'feedback') {
            await ack().catch(report);
            return feedback.submit(id);
        }
        const navigation = /^(works|jobs|pixiv):(\d{1,6})$/.exec(data);
        if (navigation && (navigation[1] === 'works' || id === admin)) {
            await ack().catch(report);
            // A button on a welcome message must not replace its unsubscribe control.
            const replace = message.text?.startsWith('📚 作品目錄 ·') || message.text?.startsWith('⏰ 待發布 ·') ||
                message.text?.startsWith('Pixiv ·');
            return page(id, navigation[1], Number(navigation[2]), replace ? message.message_id : undefined);
        }
        if (id !== admin) return ack('此操作僅限作者。');
        const cancel = /^unschedule:([a-f0-9]{24})$/.exec(data);
        if (cancel) {
            const removed = await store.cancel(cancel[1]);
            jobs.changed();
            await ack(removed ? '已取消排程。' : '排程已取消或已開始發送。').catch(report);
            return page(admin, 'jobs', 0, removed ? message.message_id : undefined);
        }
        const action = /^pv:(preview|save|skip):([a-f0-9]{16})$/.exec(data);
        if (!action) return broadcast.confirm(query, ack);
        const entry = (await store.getWatch())?.pending.find(x => x.key === action[2]);
        if (!entry) return ack('這筆作品已處理或失效。');
        if (action[1] === 'skip') {
            await store.dismiss(entry.key);
            await ack('已移出待處理清單。').catch(report);
            return page(admin, 'pixiv', 0, message.message_id);
        }
        if (action[1] === 'save') {
            await store.saveWork({ title: entry.title, url: entry.url, description: '' }, now(), true);
            return ack('已加入目錄。同名作品保留原資料。');
        }
        await ack().catch(report);
        return broadcast.preview(entry.title + '\n' + entry.url, { candidate: entry.key });
    }

    async function handle(update) {
        if (update.callback_query) return callback(update.callback_query);
        const msg = update.message;
        const id = msg?.chat?.id;
        if (!isReader(id) || msg.chat.type !== 'private' || msg.from?.id !== id || msg.from.is_bot) return;
        const input = (msg.text || msg.caption || '').trim();
        const match = /^\/([a-z]+)(?:@(\w+))?(?:\s+([\s\S]*))?$/i.exec(input);
        if (!match) {
            if (msg.text && !input.startsWith('/')) return feedback.reply(id, msg);
            return;
        }
        if (match[2] && match[2].toLowerCase() !== username.toLowerCase()) return;
        const action = match[1].toLowerCase();
        const arg = (match[3] || '').trim();
        if (!msg.text && !['announce', 'schedule'].includes(action)) return;
        if (action === 'ping') return tell(id, '作品通知服務運作中。');
        if (action === 'stop') return subscription(id, 'stop');
        if (action === 'start' && (!arg || arg === 'updates')) return subscription(id, 'start');
        if (action === 'works') return page(id, 'works', 0);
        if (action === 'feedback') return feedback.submit(id, arg);
        if (id === admin) {
            if (action === 'announce' || action === 'schedule') {
                const photo = (msg.photo || msg.reply_to_message?.photo)?.at(-1)?.file_id;
                if (msg.media_group_id || (!msg.text && !photo)) return tell(id, '請單獨上傳一張照片，在說明欄附上指令。');
                return broadcast.preview(arg, { photo, timed: action === 'schedule' });
            }
            if (action === 'count') return tell(id, `目前有 ${(await readers.list()).length} 位讀者訂閱。`);
            if (action === 'scheduled') return page(id, 'jobs', 0);
            if (action === 'pixiv') return pixiv(arg);
            if (action === 'work') {
                let entry;
                try { entry = work(arg); }
                catch { return tell(id, workHelp); }
                await store.saveWork(entry, now());
                return tell(id, `已更新目錄「${entry.title}」。`, [[button('查看作品目錄', 'works:0')]]);
            }
            if (action === 'unwork') {
                if (!arg) return tell(id, '請輸入 /unwork 加上完整書名。');
                return tell(id, await store.removeWork(arg) ? '已從目錄移除。' : '目錄中找不到這個書名。');
            }
        }
        return subscription(id, 'menu');
    }

    function tick() {
        return Promise.all([jobs.tick(), pixivClock.tick()]);
    }
    function ready() {
        if (closed) return;
        jobs.start();
        pixivClock.start();
    }
    function suspend() {
        jobs.stop();
        pixivClock.stop();
    }
    async function drain() {
        closed = true;
        await Promise.all([jobs.stop(), pixivClock.stop(), broadcast.drain(), scanning]);
    }
    return { handle, ready, tick, suspend, drain };
}

module.exports = { createNotices };
