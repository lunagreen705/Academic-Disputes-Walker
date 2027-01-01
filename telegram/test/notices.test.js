'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotices } = require('../notices');
const { notice } = require('../content');
const { settings } = require('../index');

function fixture(recipients = [11, 12], extra = {}) {
    const ids = new Set(recipients);
    const sent = [], edits = [], answers = [], errors = [];
    const readers = {
        async join(id) { const old = ids.has(id); ids.add(id); return !old; },
        async leave(id) { ids.delete(id); },
        async has(id) { return ids.has(id); },
        async list() { return [...ids]; }
    };
    const bot = {
        async sendMessage(id, text, options) {
            const msg = { id, text, options, message_id: sent.length + 1 };
            sent.push(msg);
            return msg;
        },
        async editMessageText(text, options) { edits.push({ text, options }); },
        async answerCallbackQuery(id, opts) { answers.push({ id, opts }); }
    };
    const service = createNotices({ readers, bot, admin: 7, username: 'ExampleBot',
        wait: async () => {}, report: e => errors.push(e), ...extra });
    const chat = id => ({ type: 'private', id });
    const send = (id, text, from = id, type = 'private') => service.handle({
        message: { chat: { id, type }, from: { id: from }, text }
    });
    const click = (msg, data, id = 7, from = id) => service.handle({ callback_query: {
        id: 'query', data, message: { chat: chat(id), message_id: msg.message_id }, from: { id: from }
    } });
    const preview = async () => {
        await send(7, '/announce 《夜航》第八章\n今晚更新。\nhttps://example.org/read/8');
        return sent.at(-1);
    };
    return { ids, readers, bot, sent, edits, answers, errors, send, click, preview, service };
}
const buttons = msg => msg.options.reply_markup.inline_keyboard.flat();
const action = (msg, key = 'send:') => buttons(msg).find(b => b.callback_data?.startsWith(key)).callback_data;

test('standalone settings require no Discord credentials and reject malformed author IDs', () => {
    const env = { TG_ADMIN_ID: '7', TG_TOKEN: 'fixture', TG_MONGODB_URI: 'fixture' };
    assert.equal(settings(env).admin, 7);
    assert.equal(settings({ ...env, TG_MONGODB_URI: '', mongodbUri: 'legacy' }).uri, 'legacy');
    for (const id of ['7x', '0', '-7', '1e4', '9007199254740993', '']) {
        assert.throws(() => settings({ ...env, TG_ADMIN_ID: id }));
    }
});

test('a reader follows the public link, presses start, and can leave or join again', async () => {
    const f = fixture([]);
    await f.send(7, '/menu');
    assert.doesNotMatch(f.sent.at(-1).text, /t\.me|訂閱連結/);
    await f.send(20, '/start updates');
    const welcome = f.sent.at(-1);
    assert.match(welcome.text, /訂閱成功/);
    assert.doesNotMatch(welcome.text, /Discord|背包|綁定|announce/);
    await f.send(20, '/start');
    assert.equal(f.ids.size, 1);
    assert.match(f.sent.at(-1).text, /已訂閱/);
    await f.click(welcome, 'reader:stop', 20);
    assert.equal(f.ids.size, 0);
    await f.click(f.sent.at(-1), 'reader:start', 20);
    assert.ok(f.ids.has(20));
    await f.send(20, '/stop');
    assert.ok(!f.ids.has(20));
    await f.send(20, '/start connect');
    assert.ok(!f.ids.has(20));
});

test('groups, forged users, other bots and non-authors cannot create a broadcast', async () => {
    const f = fixture([]);
    await f.send(-100, '/start', 7, 'group');
    await f.send(-100, '/announce leaked', 7, 'supergroup');
    await f.send(8, '/announce leaked', 7);
    await f.send(7, '/announce@OtherBot leaked');
    assert.equal(f.sent.length, 0);
    await f.send(8, '/announce leaked');
    await f.send(8, '/count');
    assert.equal(f.ids.size, 0);
    assert.ok(f.sent.every(row => row.id === 8 && !/leaked|announce|位讀者/.test(row.text)));
});

test('only the author can confirm a specific private preview, and a double click sends once', async () => {
    const f = fixture();
    const msg = await f.preview();
    assert.equal(f.sent.length, 1);
    assert.equal(msg.id, 7);
    const key = action(msg);
    assert.ok(Buffer.byteLength(key) <= 64);
    await f.click(msg, key, 11);
    await f.click(msg, key, 7, 11);
    await f.click({ message_id: 999 }, key);
    assert.equal(f.sent.length, 1);
    await Promise.all([f.click(msg, key), f.click(msg, key)]);
    await f.service.drain();
    assert.deepEqual(f.sent.map(row => row.id), [7, 11, 12]);
    assert.match(f.sent[1].text, /第八章\n今晚更新/);
    assert.doesNotMatch(f.sent[1].text, /預覽|讀者/);
    assert.equal(buttons(f.sent[1])[0].url, 'https://example.org/read/8');
    assert.equal(buttons(f.sent[1])[1].callback_data, 'reader:stop');
    assert.match(f.edits.at(-1).text, /成功 2/);
});

test('superseded, cancelled and expired previews never deliver', async () => {
    let now = 0;
    const f = fixture([11], { now: () => now });
    const old = await f.preview();
    const current = await f.preview();
    await f.click(old, action(old));
    await f.click(current, action(current, 'cancel:'));
    await f.click(current, action(current));
    const expired = await f.preview();
    now = 600000;
    await f.click(expired, action(expired));
    await f.service.drain();
    assert.ok(f.sent.every(x => x.id === 7));
    const empty = fixture([]);
    assert.ok(!buttons(await empty.preview()).some(x => x.callback_data?.startsWith('send:')));
});

test('honor opt-outs, exclude later subscribers and do not resend ambiguous failures', async () => {
    const f = fixture([11, 12, 13]);
    const msg = await f.preview();
    await f.send(11, '/stop');
    await f.send(14, '/start');
    const seen = [];
    f.bot.sendMessage = async id => {
        seen.push(id);
        if (id === 12) throw Error('offline');
    };
    await f.click(msg, action(msg));
    await f.service.drain();
    assert.deepEqual(seen, [12, 13]);
    assert.equal(f.errors.length, 1);
    assert.match(f.edits.at(-1).text, /成功 1.*已退訂 1.*未確認 1/);
});

test('plain text stays plain, and an invalid link, long body or missing title cannot be published', () => {
    assert.equal(notice('更新了 <章節>').rows.length, 0);
    assert.throws(() => notice('https://example.org'));
    assert.throws(() => notice('章節\nhttps://bad:secret@example.org'));
    assert.throws(() => notice('文'.repeat(3801)));
});

test('a failed acknowledgement permits an unsubscribe but blocks a broadcast', async () => {
    const f = fixture([11]);
    await f.send(11, '/menu');
    const preview = await f.preview();
    f.bot.answerCallbackQuery = async () => { throw Error('callback expired'); };
    await f.click(preview, action(preview));
    await f.service.drain();
    assert.equal(f.sent.length, 2);
    assert.match(f.edits.at(-1).text, /沒有發送/);
    await f.click(f.sent[0], 'reader:stop', 11);
    assert.equal(f.ids.size, 0);
    assert.match(f.sent.at(-1).text, /已取消訂閱/);
    assert.equal(f.errors.length, 2);
});

test('reader feedback is explicit, private, rate limited and only accepts a reply to the right prompt', async () => {
    let time = 0;
    const f = fixture([11], { now: () => time });
    await f.send(11, '/menu');
    const welcome = f.sent.at(-1);
    await f.click(welcome, action(welcome, 'feedback'), 11);
    const prompt = f.sent.at(-1);
    assert.ok(prompt.options.reply_markup.force_reply);
    await f.send(11, 'private chat text');
    const reply = id => f.service.handle({ message: {
        chat: { id: 11, type: 'private' }, from: { id: 11, username: 'hidden' },
        reply_to_message: { message_id: id }, text: '期待下集！'
    } });
    await reply(777);
    assert.equal(f.sent.length, 2);
    await reply(prompt.message_id);
    await reply(prompt.message_id);
    await f.send(11, '/feedback duplicate');
    const forwarded = f.sent.filter(m => m.id === 7);
    assert.equal(forwarded.length, 1);
    assert.match(forwarded[0].text, /期待下集/);
    assert.doesNotMatch(JSON.stringify(forwarded), /hidden|duplicate|private chat/);
    time += 60000;
    await f.send(11, '/feedback ' + '文'.repeat(1001));
    await f.send(11, '/feedback 好看');
    assert.equal(f.sent.filter(m => m.id === 7).length, 2);
    await f.send(12, '/feedback 群組', 12, 'group');
    assert.equal(f.sent.filter(m => m.id === 7).length, 2);
});

test('only the author can manage the paged catalog or the publication queue', async () => {
    const books = Array.from({ length: 6 }, (_, i) => ({
        title: '小說' + i, url: 'https://example.org/' + i, description: '簡介'
    }));
    const actions = [];
    const store = {
        works: async i => books.slice(i * 5),
        saveWork: async entry => actions.push(entry),
        removeWork: async title => actions.push(title),
        scheduled: async () => { throw Error('unauthorized'); },
        cancel: async () => { throw Error('unauthorized'); }
    };
    const f = fixture([], { store });
    const command = '/work 新作\nhttps://example.org/link\n介紹';
    for (const text of [command, '/unwork 新作', '/scheduled', '/pixiv 55', '/schedule 2099-01-01 12:00 標題']) {
        await f.send(11, text);
    }
    await f.send(11, '/works');
    const first = f.sent.at(-1);
    assert.equal(buttons(first).filter(b => b.url).length, 5);
    assert.doesNotMatch(first.text, /小說5/);
    await f.click(first, 'jobs:0', 11);
    await f.click(first, 'unschedule:' + 'f'.repeat(24), 11);
    await f.click(first, action(first, 'works:1'), 11);
    assert.match(f.sent.at(-1).text, /小說5/);
    await f.send(7, '/work 測試\ntg://unsafe');
    assert.equal(actions.length, 0);
    await f.send(7, command);
    await f.send(7, '/unwork 新作');
    assert.deepEqual(actions, [{ title: '新作', url: 'https://example.org/link', description: '介紹' }, '新作']);
});

function sendPhoto(f, caption, fields = {}) {
    return f.service.handle({ message: {
        from: { id: 7 }, chat: { type: 'private', id: 7 }, caption,
        photo: [{ file_id: 'small' }, { file_id: 'large_123' }], ...fields
    } });
}

test('photo notices reuse a Telegram file ID, preview privately and edit the right caption', async () => {
    const f = fixture([11]);
    const photos = [], captions = [];
    f.bot.sendPhoto = async (id, photo, options) => {
        const row = { id, photo, options, message_id: photos.length + 1 };
        photos.push(row);
        return row;
    };
    f.bot.editMessageCaption = async text => captions.push(text);
    await sendPhoto(f, '/announce ' + '甲'.repeat(901));
    await sendPhoto(f, '/announce 相簿', { media_group_id: 'a' });
    await sendPhoto(f, '/announce 不可使用', { from: { id: 11 }, chat: { type: 'private', id: 11 } });
    assert.equal(photos.length, 0);
    await sendPhoto(f, '/announce 新作封面\nhttps://example.org/chap');
    assert.equal(photos.length, 1);
    assert.match(photos[0].options.caption, /預覽/);
    await f.click(photos[0], action(photos[0]));
    await f.service.drain();
    assert.deepEqual(photos.map(p => [p.id, p.photo]), [[7, 'large_123'], [11, 'large_123']]);
    assert.doesNotMatch(photos[1].options.caption, /預覽/);
    assert.equal(buttons(photos[1])[0].url, 'https://example.org/chap');
    assert.match(captions[0], /成功 1/);
});

test('Taipei calendar validation and confirmation are required for scheduled text and photos', async () => {
    let time = Date.UTC(2026, 11, 27, 2);
    const jobs = [];
    const f = fixture([], { store: {
        schedule: async job => jobs.push(job),
        scheduled: async () => jobs,
        cancel: async key => jobs.splice(jobs.findIndex(j => j.key === key), 1).length > 0
    }, now: () => time });
    f.bot.sendPhoto = (id, _, options) => f.bot.sendMessage(id, options.caption, options);
    f.bot.editMessageCaption = f.bot.editMessageText;
    for (const date of ['2026-12-27 10:00', '2027-02-29 19:00', '2027-01-01 24:00', '2027-01-01 22:62']) {
        await f.send(7, '/schedule ' + date + ' 新作');
        assert.match(f.sent.at(-1).text, /請指定未來/);
    }
    await f.send(7, '/schedule 2026-12-27 10:01 即將逾時');
    const expired = f.sent.at(-1);
    time += 61000;
    await f.click(expired, action(expired));
    assert.equal(jobs.length, 0);
    await sendPhoto(f, '/schedule 2027-01-01 00:00\n跨年更新');
    const preview = f.sent.at(-1);
    await Promise.all([f.click(preview, action(preview)), f.click(preview, action(preview))]);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].due, Date.UTC(2026, 11, 31, 16));
    assert.equal(jobs[0].entry.photo, 'large_123');
    await f.send(7, '/scheduled');
    const list = f.sent.at(-1);
    assert.match(list.text, /跨年更新/);
    await f.click(list, action(list, 'unschedule:'));
    assert.equal(jobs.length, 0);
});
