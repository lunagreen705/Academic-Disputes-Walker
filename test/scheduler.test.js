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
    let client, ready, scheduled = 0, saved;
    class Client {
        constructor() { client = this; this.riffy = { init() {} }; this.user = { id: 'bot' }; }
        once(name, handler) { if (name === 'clientReady') ready = handler; }
        on() {}
        async login() {}
    }
    const discord = { Client, Collection: Map, GatewayIntentBits: {}, EmbedBuilder: Builder,
        TextInputBuilder: Builder, ModalBuilder: Builder, ActionRowBuilder: Builder, TextInputStyle: {} };
    const initial = { id: 't', userId: 'u', action: 'sendDirectMessage', name: '提醒', enabled: true,
        args: { message: 'old' }, cronExpression: '30 9 3 1 *', occurrence_count: 1, executedCount: 0 };
    const scheduler = load('utils/normal/schedulerManager.js', {
        path, 'discord.js': discord, 'node-cron': { schedule() { scheduled++; return { stop() {} }; } },
        fs: { existsSync: file => file.endsWith('personaltasks.json'),
            readFileSync: () => JSON.stringify([initial]), writeFileSync: (_, data) => { saved = JSON.parse(data); } }
    });
    const chrono = { parse: when => when === '每天九點' ? [{ start: { get: k => k === 'hour' ? 9 : 0 } }] : [] };
    const task = load('commands/normal/task.js', {
        'discord.js': discord, '../../utils/normal/schedulerManager': scheduler,
        'chrono-node': { zh: { casual: { clone: () => chrono } } },
        luxon: { DateTime: { now: () => ({ setZone: () => ({ toJSDate: () => new Date() }) }) } }
    });
    const config = { language: 'tw', commandsDir: 'commands/normal' };
    const route = load('events/interactionCreate.js', { path, '../config.js': config });
    load('bot.js', {
        path, 'discord.js': discord, './config.js': config, dotenv: { config() {} }, express: () => ({}),
        fs: { readdir() {}, readdirSync: () => [{ name: 'task.js', isDirectory: () => false }] },
        [path.join(__dirname, '../commands/normal/task.js')]: task,
        './utils/Tg/TrManager.js': telegram || load('utils/Tg/TrManager.js', {}),
        './utils/db/mongodb': { async connectToDatabase() {}, getCollections() { return {}; } },
        './utils/music/player.js': { initializePlayer() {} }, './utils/trpgManager/logManager.js': { initialize() {} },
        './utils/entertainment/deckManager': { loadDecks() {} },
        './utils/entertainment/morningRewards': { startRetries() {} },
        './utils/normal/schedulerManager': scheduler
    });
    await ready();
    const send = interaction => route(client, { guild: {}, user: { id: 'u' }, isButton: () => false,
        isStringSelectMenu: () => false, isModalSubmit: () => true, ...interaction });
    return { client, send, scheduled, saved: () => saved };
}

test('scheduler starts once with no Telegram token, a failure, or long polling', async () => {
    for (const telegram of [
        undefined,
        { initTelegramBot() { throw Error('unavailable'); } },
        { initTelegramBot: () => ({ startPolling: async () => { throw Error('polling'); } }) },
        { initTelegramBot: () => ({ startPolling: () => new Promise(() => {}) }) }
    ]) {
        const { client, scheduled } = await boot(telegram);
        assert.equal(typeof client.taskActionFunctions?.sendDirectMessage, 'function');
        assert.equal(scheduled, 1);
    }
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
