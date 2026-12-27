'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotices, notice } = require('../notices');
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
    await f.send(7, '/share');
    assert.match(f.sent.at(-1).text, /https:\/\/t\.me\/ExampleBot\?start=updates/);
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
    assert.equal(f.sent.length, 2);
    assert.match(f.edits.at(-1).text, /沒有發送/);
    await f.click(f.sent[0], 'reader:stop', 11);
    assert.equal(f.ids.size, 0);
    assert.match(f.sent.at(-1).text, /已取消訂閱/);
    assert.equal(f.errors.length, 2);
});
