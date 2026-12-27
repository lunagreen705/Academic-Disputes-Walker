'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Run the real loader and interaction router, without network clients or real user files.
function load(file, mocks, env = {}) {
    const filename = path.join(__dirname, '..', file);
    const module = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, __dirname: path.dirname(filename), process: { env },
        require: id => mocks[id] ?? {}, console: { log() {}, warn() {}, error() {} }
    }, { filename });
    return module.exports;
}

class Builder {
    setTitle(title) { this.title = title; return this; }
    setCustomId(id) { this.customId = id; return this; }
    setLabel() { return this; }
    setStyle() { return this; }
    setRequired() { return this; }
    setValue() { return this; }
    setPlaceholder() { return this; }
    addComponents() { return this; }
    setColor() { return this; }
    setDescription() { return this; }
}

async function boot(telegram) {
    let client, ready, scheduled = 0, saved, tick;
    class Client {
        constructor() { client = this; this.riffy = { nodes: [], init() {}, on() {} }; this.user = { id: 'bot' }; }
        once(name, handler) { if (name === 'clientReady') ready = handler; }
        on() {}
        async login() {}
        isReady() { return true; }
    }
    const discord = { Client, Collection: Map, GatewayIntentBits: {}, EmbedBuilder: Builder,
        TextInputBuilder: Builder, ModalBuilder: Builder, ActionRowBuilder: Builder, TextInputStyle: {} };
    const initial = { id: 't', userId: 'u', action: 'sendDirectMessage', name: '提醒', enabled: true,
        args: { message: 'old' }, nextAt: Date.UTC(2099, 0, 3, 1, 30), cronExpression: '30 9 3 1 *', occurrence_count: 1, executedCount: 0 };
    const scheduler = load('utils/normal/schedulerManager.js', {
        path, 'discord.js': discord, 'node-cron': { schedule(expr, cb) { scheduled++; tick = cb; return { stop() {} }; } },
        './reminders': require('../utils/normal/reminders'),
        '../runtimeState': { read: () => [initial], write: (_, rows) => { saved = structuredClone(rows); } },
        fs: { existsSync: file => file.endsWith('personaltasks.json'),
            readFileSync: () => JSON.stringify([initial]), writeFileSync: (_, data) => { saved = JSON.parse(data); } }
    });
    const chrono = { parse: when => when === '九點' ? [{ start: { get: k => k === 'hour' ? 9 : 0 } }] : [] };
    const task = load('commands/normal/task.js', {
        'discord.js': discord, '../../utils/normal/schedulerManager': scheduler,
        'chrono-node': { zh: { casual: { clone: () => chrono } } },
        luxon: { DateTime: { now: () => ({ setZone: () => ({ toJSDate: () => new Date() }) }) } }
    });
    const config = { language: 'tw', commandsDir: 'commands/normal' };
    const route = load('events/interactionCreate.js', { path, '../config.js': config });
    const services = load('utils/ops/services.js', {
        './monitor': require('../utils/ops/monitor'), '../../config': config,
        '../trpgManager/logManager': { initialize() {} },
        '../entertainment/deckManager': { getAvailableDeckNames: () => ['異常物品', '隨機稱號'] },
        '../Tg/TrManager': telegram
    }, telegram ? { TG_TOKEN: 'fixture' } : {});
    load('bot.js', {
        './utils/ops/services': services,
        './utils/ops/lifecycle': require('../utils/ops/lifecycle'),
        path, 'discord.js': discord, './config.js': config, dotenv: { config() {} }, express: () => ({}),
        fs: { readdir() {}, readdirSync: () => [{ name: 'task.js', isDirectory: () => false }] },
        [path.join(__dirname, '../commands/normal/task.js')]: task,
        './utils/db/mongodb': { async connectToDatabase() {}, getCollections() { return {}; } },
        './utils/music/player.js': { initializePlayer() {} }, './utils/trpgManager/logManager.js': { initialize() {} },
        './utils/entertainment/deckManager': { loadDecks() {} },
        './utils/entertainment/morningRewards': { startRetries() {} },
        './utils/normal/schedulerManager': scheduler
    });
    await ready();
    client.ops.close();
    const send = interaction => route(client, { guild: {}, user: { id: 'u' }, isButton: () => false,
        isStringSelectMenu: () => false, isModalSubmit: () => true, ...interaction });
    return { client, send, scheduled, tick, saved: () => saved };
}

test('Discord schedules tasks without starting Telegram even with a legacy token', async () => {
    let starts = 0;
    for (const telegram of [undefined, { initTelegramBot() { starts++; } }]) {
        const { client, scheduled } = await boot(telegram);
        assert.equal(typeof client.taskActionFunctions?.sendDirectMessage, 'function');
        assert.equal(scheduled, 1);
        assert.ok(!client.ops.snapshot().services.some(row => row.name === 'Telegram'));
    }
    assert.equal(starts, 0);
});

test('task menu opens a registered modal, acknowledges once and persists edits', async () => {
    const { send, saved } = await boot();
    let modal;
    await send({ isStringSelectMenu: () => true, customId: 'edit-task-menu:u', values: ['t'],
        showModal: form => { modal = form; } });
    assert.equal(modal.customId, 'edit-task-modal:t:u');
    for (const when of ['', '每天九點']) {
        let deferrals = 0, reply;
        await send({ customId: modal.customId, fields: { getTextInputValue: key => key === 'editWhenInput' ? when : '讀書' },
            async deferReply() { deferrals++; this.deferred = true; }, async editReply(data) { reply = data; } });
        assert.equal(deferrals, 1);
        assert.match(reply.embeds[0].title, /編輯成功/);
        const [stored] = saved();
        assert.match(stored.args.message, /讀書/);
        assert.equal(stored.cronExpression, when ? '0 9 * * *' : '30 9 3 1 *');
        assert.equal(stored.occurrence_count, when ? undefined : 1);
        assert.equal(stored.executedCount, when ? undefined : 0);
    }
});

test('invalid time, stale task or wrong user cannot change the reminder', async () => {
    const { send, saved } = await boot();
    for (const [id, expected] of [['t:u', /無法理解/], ['deleted:u', /找不到/], ['t:other', /無權/]]) {
        const responses = [];
        await send({ customId: 'edit-task-modal:' + id, fields: { getTextInputValue: () => '???' },
            async deferReply() { responses.push('deferred'); },
            async reply(data) { responses.push(data.content); }, async editReply(data) { responses.push(data.content); } });
        assert.equal(responses.length, id.endsWith(':u') ? 2 : 1);
        assert.match(responses.at(-1), expected);
        assert.equal(saved(), undefined);
    }
});

test('the actual DM handler propagates failures and never prints private content', async () => {
    const { client } = await boot();
    const task = { id: 'demo', userId: 'u', nextAt: 12345, args: { message: 'private' } };
    let sent;
    client.users = { fetch: async () => ({ send: async payload => { sent = payload; throw Error('closed'); } }) };
    await assert.rejects(client.taskActionFunctions.sendDirectMessage(task, client), /closed/);
    assert.equal(sent.content, 'private');
    assert.equal(sent.nonce, 'demo-12345');
    assert.equal(sent.enforceNonce, true);
});

test('one-time reminders keep the year and relative time across the Taipei midnight boundary', async () => {
    const calls = [];
    const command = load('commands/normal/task.js', {
        'discord.js': { EmbedBuilder: Builder },
        '../../utils/normal/schedulerManager': { addOrUpdateTask: (_, __, task) => { calls.push(task); return true; } },
        'chrono-node': { zh: { casual: { clone: () => ({
            parse: (input, ref) => {
                assert.equal(ref.timezone, 480);
                return [{ start: { get: key => ({ year: 2099, month: 1, day: 1, hour: 9, minute: 0 })[key] } }];
            }
        }) } } },
        crypto: { randomUUID: () => 'test-uuid' }
    });
    const before = Date.now();
    for (const when of ['2099年1月1日9點', '10分鐘後', '每週五 20:00', '每天 08:00']) {
        await command.run({}, { client: {}, user: { id: 'u' }, async deferReply() {}, async editReply() {},
            options: { getSubcommand: () => 'set', getString: key => key === 'when' ? when : '讀書' } });
    }
    assert.equal(calls[0].nextAt, Date.parse('2099-01-01T09:00:00+08:00'));
    assert.ok(calls[1].nextAt >= before + 600000 && calls[1].nextAt <= Date.now() + 600000);
    assert.equal(calls[2].cronExpression, '0 20 * * 5');
    assert.equal(calls[3].cronExpression, '0 8 * * *');
});

test('private reminder storage wins over a stale tracked file and never PUTs to GitHub', async () => {
    const rows = [{ id: 'local', userId: 'u', action: 'sendDirectMessage', nextAt: Date.now() + 600000, enabled: true }];
    const writes = [];
    const scheduler = load('utils/normal/schedulerManager.js', {
        path, './reminders': require('../utils/normal/reminders'),
        'node-cron': { schedule: () => ({ stop() {} }) },
        '../runtimeState': { read: () => rows, write: (key, data) => writes.push([key, data]) },
        fs: { existsSync: name => name.endsWith('personaltasks.json'), readFileSync: () => '[]' }
    });
    await scheduler.initializeScheduler({}, {});
    assert.equal(scheduler.getTasksByUserId('u')[0].id, 'local');
    assert.equal(scheduler.deleteTask({}, {}, 'local', 'u'), true);
    assert.equal(writes[0][0], 'reminders.json');
    assert.equal(writes[0][1].length, 0);
});

test('task list and select menu can both reach reminders beyond a full page', async () => {
    class Fields extends Builder {
        items = [];
        setAuthor() { return this; }
        addFields(item) { this.items.push(item); return this; }
        addOptions(items) { this.items = items; return this; }
        addComponents(component) { this.items = component.items; return this; }
    }
    const tasks = Array.from({ length: 30 }, (_, index) => ({
        id: String(index), name: '提醒' + index, cronExpression: '0 9 * * *', enabled: true
    }));
    const command = load('commands/normal/task.js', {
        'discord.js': { EmbedBuilder: Fields, StringSelectMenuBuilder: Fields, ActionRowBuilder: Fields },
        '../../utils/normal/schedulerManager': { getTasksByUserId: () => tasks },
        'chrono-node': { zh: { casual: { clone: () => ({}) } } }
    });
    for (const action of ['list', 'toggle', 'edit', 'delete']) {
        let reply;
        await command.run({}, { user: { id: 'person' }, options: { getInteger: () => 2, getSubcommand: () => action },
            reply: data => { reply = data; } });
        const rows = (reply.embeds || reply.components)[0].items;
        assert.equal(rows.length, 10);
        assert.match(rows[0].label || rows[0].name, /提醒20/);
    }
});
