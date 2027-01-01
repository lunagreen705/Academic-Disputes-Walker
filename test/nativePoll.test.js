'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const poll = require('../commands/normal/poll');

const VIEW = 1n << 10n;
const SEND = 1n << 11n;
const THREAD_SEND = 1n << 38n;
const POLL = 1n << 49n;
const permissions = flags => ({ has: permission => (flags & permission) === permission });

function interaction(values = {}, additional = {}) {
    const replies = [];
    const all = { question: '周五桌遊玩哪個？', choice1: '農家樂', choice2: '魔鎮驚魂', ...values };
    const i = {
        guildId: 'test-guild',
        guild: { id: 'test-guild' },
        channel: { type: 0 },
        memberPermissions: permissions(VIEW | SEND | POLL),
        appPermissions: permissions(VIEW | SEND | POLL),
        replied: false,
        deferred: false,
        options: {
            getSubcommand: () => all.action ?? 'create',
            getString: k => all[k] ?? null,
            getInteger: k => all[k] ?? null,
            getBoolean: k => all[k] ?? null
        },
        async reply(payload) { replies.push(payload); this.replied = true; },
        ...additional
    };
    return { i, replies };
}

function privateOnly(replies, message) {
    assert.equal(replies.length, 1);
    assert.equal(replies[0].flags, 64);
    assert.equal(replies[0].poll, undefined);
    assert.match(replies[0].content, message);
    assert.deepEqual(replies[0].allowedMentions, { parse: [], repliedUser: false });
}

test('slash registration metadata has required parameters before optional arguments and API bounds', () => {
    assert.equal(poll.name, 'poll');
    assert.deepEqual(poll.options.map(x => x.name), ['create', 'rsvp']);
    for (const cmd of poll.options) {
        let optional = false;
        for (const arg of cmd.options) {
            if (!arg.required) optional = true;
            else assert.equal(optional, false);
        }
        assert.equal(cmd.options.find(x => x.name === 'hours').max_value, 768);
    }
    assert.equal(poll.options[0].options.filter(x => x.name.startsWith('choice')).length, 10);
});

test('explicit invocation uses one public native poll reply with default duration and no mentions', async () => {
    const { i, replies } = interaction();
    await poll.run(null, i);
    assert.equal(replies.length, 1);
    assert.deepEqual(replies[0], {
        poll: {
            question: { text: '周五桌遊玩哪個？' },
            answers: [{ text: '農家樂' }, { text: '魔鎮驚魂' }],
            duration: 24,
            allowMultiselect: false,
            layoutType: 1
        },
        allowedMentions: { parse: [], repliedUser: false }
    });
    await poll.run(null, i);
    assert.equal(replies.length, 1, 'already acknowledged invocation cannot create a second poll');
});

test('all 10 choices, max duration, multi-select, trim and no duplicate normalization side effects', async () => {
    let args = { question: '  活動日期？  ', hours: 768, multiple: true };
    for (let n = 1; n <= 10; n++) args['choice' + n] = '  ' + n + '號  ';
    const { i, replies } = interaction(args);
    await poll.run(null, i);
    assert.equal(replies[0].poll.question.text, '活動日期？');
    assert.equal(replies[0].poll.allowMultiselect, true);
    assert.equal(replies[0].poll.duration, 768);
    assert.deepEqual(replies[0].poll.answers.map(x => x.text), Array.from({ length: 10 }, (_, n) => (n + 1) + '號'));
});

test('RSVP is a single-choice attendance poll, not an auto-notification or scheduled event', async () => {
    const { i, replies } = interaction({ action: 'rsvp', event: '桌遊團', when: '1/2 19:00（台灣）', hours: 1 });
    await poll.run(null, i);
    assert.deepEqual(replies[0].poll.answers.map(x => x.text), ['會參加', '可能參加／待確認', '不能參加']);
    assert.equal(replies[0].poll.allowMultiselect, false);
    assert.equal(replies[0].poll.duration, 1);
    assert.equal(replies[0].poll.question.text, '活動出席｜桌遊團｜1/2 19:00（台灣）');
});

test('missing or invalid question/choices/date/duration never posts a public poll', async () => {
    const cases = [
        [{ question: '  ' }, /問題/],
        [{ question: '字'.repeat(301) }, /問題/],
        [{ choice1: '' }, /選項/],
        [{ choice2: '字'.repeat(56) }, /選項/],
        [{ choice2: ' 農家樂 ' }, /重複/],
        [{ choice1: 'Ａ    Ｂ', choice2: 'a b' }, /重複/],
        [{ choice3: ' ' }, /選項/],
        [{ choice1: '不\n行' }, /控制字元/],
        [{ choice2: '不\u200b行' }, /控制字元/],
        [{ hours: 0 }, /小時/],
        [{ hours: 769 }, /小時/],
        [{ hours: 1.5 }, /小時/],
        [{ multiple: 'true' }, /多選/],
        [{ action: 'rsvp', event: '桌遊', when: null }, /活動時間/],
        [{ action: 'unknown' }, /未知/]
    ];
    for (const [values, message] of cases) {
        const { i, replies } = interaction(values);
        await poll.run(null, i);
        privateOnly(replies, message);
    }
});

test('mention controls deny @everyone, @here, member and role syntax in all displayed user text', async () => {
    for (const values of [
        { question: '@everyone' }, { choice1: '@Here' },
        { choice2: '<@123456789>' }, { choice3: '<@!123>' },
        { choice2: '<@&123>' }, { question: '＠everyone' },
        { action: 'rsvp', event: '聚會', when: '<@&123>' }
    ]) {
        const { i, replies } = interaction(values);
        await poll.run(null, i);
        privateOnly(replies, /不可標記/);
    }
    const { i, replies } = interaction({ question: 'contact@example.com 或 🕵️‍♀️？' });
    await poll.run(null, i);
    assert.ok(replies[0].poll);
});

test('guild and channel permissions are fail-closed for user and application; thread permission is separate', async () => {
    for (const [patch, expected] of [
        [{ guildId: null, guild: null }, /伺服器/],
        [{ channel: { type: 15 } }, /文字/],
        [{ memberPermissions: permissions(SEND | POLL) }, /您缺少/],
        [{ memberPermissions: permissions(VIEW | SEND) }, /您缺少/],
        [{ memberPermissions: permissions(VIEW | POLL) }, /您缺少/],
        [{ appPermissions: permissions(VIEW | SEND) }, /機器人缺少/],
        [{ appPermissions: null }, /機器人缺少/],
        [{ channel: { type: 11 } }, /您缺少/],
        [{ channel: { type: 12, archived: true } }, /可發言/],
        [{ channel: { type: 12, locked: true } }, /可發言/]
    ]) {
        const { i, replies } = interaction({}, patch);
        await poll.run(null, i);
        privateOnly(replies, expected);
    }
    const { i, replies } = interaction({}, {
        channel: { type: 11 },
        memberPermissions: permissions(VIEW | THREAD_SEND | POLL),
        appPermissions: permissions(VIEW | THREAD_SEND | POLL)
    });
    await poll.run(null, i);
    assert.ok(replies[0].poll);
});

test('no retry on an uncertain API failure, and no poll reply after defer', async () => {
    let calls = 0;
    const { i } = interaction({}, { async reply(response) {
        calls++;
        assert.ok(response.poll);
        throw Object.assign(Error('network failure'), { code: 'ECONNRESET' });
    } });
    await assert.rejects(poll.run(null, i), /network failure/);
    assert.equal(calls, 1);
    const deferred = interaction({}, { deferred: true });
    await poll.run(null, deferred.i);
    assert.equal(deferred.replies.length, 0);
});

test('existing slash router dispatches the command, still applies runtime channel guard and does not resend a poll on error', async () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const vm = require('node:vm');
    const filename = path.join(__dirname, '../events/interactionCreate.js');
    const module = { exports: {} };
    const langFile = path.join(__dirname, '../languages/tw.js');
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, __dirname: path.dirname(filename),
        console: { log() {}, warn() {}, error() {} },
        require(id) {
            if (id === '../config.js') return { language: 'tw' };
            if (id === 'discord.js') return { InteractionType: { ApplicationCommand: 2, ApplicationCommandAutocomplete: 4 } };
            if (id === 'path') return path;
            if (id === langFile) return {};
            throw Error('unexpected dependency ' + id);
        }
    }, { filename });
    const router = module.exports;
    const ops = [];
    const client = {
        // Mirror the actual loader's omission of permissions.
        commands: new Map([['poll', { name: poll.name, description: poll.description, options: poll.options, run: poll.run }]]),
        ops: { mark: () => ops.push('ok'), fail: () => ops.push('failed') }
    };
    function throughRouter(patch) {
        return interaction({}, {
            isButton: () => false,
            isStringSelectMenu: () => false,
            isModalSubmit: () => false,
            type: 2,
            commandName: 'poll',
            member: { permissions: { has: () => true } },
            ...patch
        });
    }
    const sent = throughRouter();
    await router(client, sent.i);
    assert.equal(sent.replies.length, 1);
    assert.ok(sent.replies[0].poll);
    const denied = throughRouter({ memberPermissions: permissions(VIEW | SEND) });
    await router(client, denied.i);
    privateOnly(denied.replies, /您缺少/);
    const attempted = [];
    const uncertain = throughRouter({ async reply(payload) {
        attempted.push(payload);
        if (payload.poll) throw Object.assign(Error('transport failure'), { code: 'ECONNRESET' });
    } });
    await router(client, uncertain.i);
    assert.equal(attempted.filter(x => x.poll).length, 1);
    assert.match(attempted.at(-1).content, /確認操作結果再重試/);
    assert.deepEqual(ops, ['ok', 'ok', 'failed']);
});
