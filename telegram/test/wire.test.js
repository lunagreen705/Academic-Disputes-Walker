'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { TelegramBot } = require('node-telegram-bot-api');
const { createNotices } = require('../notices');

test('the installed Telegram SDK sends real inline keyboards with photo IDs, captions and feedback prompts', async () => {
    const calls = [], errors = [];
    const bot = new TelegramBot('dummy', {
        filepath: false, polling: false,
        request: {
            fetch: async (url, init) => {
                const method = url.split('/').at(-1);
                const data = Object.fromEntries(new URLSearchParams(init.body));
                if (data.reply_markup) data.reply_markup = JSON.parse(data.reply_markup);
                calls.push({ method, ...data });
                return Response.json({ ok: true, result: { message_id: calls.length } });
            }
        }
    });
    const service = createNotices({
        admin: 7, bot, username: 'TestBot', wait: async () => {}, report: err => errors.push(err),
        readers: { list: async () => [21], has: async id => id === 21 }
    });
    const chat = { id: 7, type: 'private' };
    await service.handle({ message: { from: { id: 7 }, chat, caption: '/announce 新章發布\nhttps://example.org/read',
        photo: [{ file_id: 'file_1' }] } });
    const [preview] = calls;
    assert.equal(preview.method, 'sendPhoto');
    assert.equal(preview.chat_id, '7');
    const data = preview.reply_markup.inline_keyboard[1][0].callback_data;
    await service.handle({ callback_query: {
        id: 'ok', from: { id: 7 }, data, message: { chat, message_id: 1 }
    } });
    await service.drain();
    assert.deepEqual(errors, []);
    assert.deepEqual(calls.map(x => x.method), ['sendPhoto', 'answerCallbackQuery', 'sendPhoto', 'editMessageCaption']);
    assert.equal(calls[2].photo, 'file_1');
    assert.equal(calls[2].chat_id, '21');
    assert.equal(calls[2].reply_markup.inline_keyboard[0][0].url, 'https://example.org/read');
    assert.doesNotMatch(calls[2].caption, /預覽/);
    assert.match(calls[3].caption, /成功 1/);
    assert.equal(calls[3].message_id, '1');
    await service.handle({ message: { from: { id: 21 }, chat: { id: 21, type: 'private' }, text: '/feedback' } });
    assert.equal(calls.at(-1).reply_markup.force_reply, true);
});
