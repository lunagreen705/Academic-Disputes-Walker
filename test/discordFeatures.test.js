'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const os = require('node:os');

function load(file, mocks, globals = {}) {
    const filename = require.resolve('../' + file);
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, __dirname: path.dirname(filename), process: { env: {} },
        console: { log() {}, error() {}, warn() {} },
        require(id) {
            if (Object.hasOwn(mocks, id)) return mocks[id];
            throw Error('unexpected dependency ' + id);
        },
        setTimeout: () => ({ unref() {} }), setInterval: () => ({ unref() {} }), ...globals
    }, { filename });
    return module.exports;
}

function aiFixture(env = { AI_MODE: 'gemini', GEMINI_API_KEY: 'fixture' }) {
    let created = 0;
    const personas = [];
    class GoogleGenAI {
        constructor() {
            this.chats = { create() {
                const id = ++created;
                let turn = 0;
                return { sendMessage: async () => ({ text: id + '-' + (++turn) }) };
            } };
        }
    }
    const manager = load('utils/ai/aiManager', {
        '@google/genai': { GoogleGenAI },
        './personaManager': { getPersona(id) { personas.push(id); return 'staff'; } },
        '../../data/ai/persona.json': { staff: { systemInstruction: 'test' } },
        './localFeatures': require('../utils/ai/localFeatures')
    }, { process: { env } });
    const events = load('events/aiCreate', {
        '../utils/ai/aiManager': manager, '../utils/ai/dailyEvents': {}
    });
    async function chat(guildId, channelId) {
        let result;
        await events.execute({ user: { id: 'bot' } }, {
            author: { id: 'player' }, guild: guildId && { id: guildId }, content: '<@bot> test',
            mentions: { has: () => true }, channel: {
                id: channelId, async sendTyping() {}, async send(payload) { result = payload.content; }
            }
        });
        return result;
    }
    return { manager, personas, chat };
}

test('AI conversations use separate channel, thread and DM sessions, keeping guild personas', async () => {
    const { manager, chat, personas } = aiFixture();
    assert.equal(await chat('guild', 'kp'), '1-1');
    assert.equal(await chat('guild', 'public'), '2-1');
    assert.equal(await chat('guild', 'thread'), '3-1');
    assert.deepEqual(personas, ['guild', 'guild', 'guild']);
    assert.equal(await chat('other', 'public'), '4-1');
    assert.equal(await chat(null, 'public'), '5-1');
    assert.equal(await manager.generateEvent('test', 'guild'), '6-1');
    assert.equal(await chat('guild', 'public'), '2-2');
    manager.clearMemory('guild', 'kp');
    assert.equal(await chat('guild', 'public'), '2-3');
    assert.equal(await chat('guild', 'kp'), '7-1');
});

test('clearing a shared channel memory requires moderation access and only affects that channel', async () => {
    const cleared = [];
    const command = load('commands/ai/memory', {
        'discord.js': { PermissionFlagsBits: { ManageMessages: 1 } }, '../../config': { ownerID: ['owner'] },
        '../../utils/ai/aiManager': { clearMemory: (...keys) => cleared.push(keys) }
    });
    for (const allowed of [false, true]) {
        await command.run(null, {
            guildId: 'g', channelId: 'c', memberPermissions: { has: () => allowed }, user: { id: 'player' },
            reply: async response => assert.equal(response.ephemeral, true)
        });
        assert.equal(cleared.length, Number(allowed));
    }
    assert.deepEqual(cleared[0], ['g', 'c']);
});

function dailyFixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'events-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    function restart() {
        const state = load('utils/runtimeState', { 'node:fs': fs, 'node:path': path },
            { process: { env: { BOT_STATE_DIR: dir } } });
        return load('utils/ai/dailyEvents', { '../runtimeState': state, 'node:crypto': require('node:crypto') });
    }
    const sent = [];
    const message = {
        guild: { id: 'g' }, author: { id: 'u', username: '調查員' },
        channel: { id: 'kp', send: async payload => { sent.push(payload); return { id: 'sent' }; } }
    };
    return { restart, sent, message };
}

test('daily reports survive restart, roll over at Taipei midnight, and isolate users and servers', async t => {
    const { restart, sent, message } = dailyFixture(t);
    const before = new Date('2026-12-31T15:59:59Z');
    const after = new Date('2026-12-31T16:00:00Z');
    const generate = async () => 'report';
    const events = restart();
    await Promise.all([events.trigger(message, generate, before), events.trigger(message, generate, before)]);
    assert.equal(sent.length, 1);
    assert.match(sent[0].content, /MIO-20261231/);
    assert.equal(await restart().trigger(message, generate, before), 'done');
    await restart().trigger(message, generate, after);
    assert.match(sent[1].content, /2027-01-01T00:00:00/);
    assert.equal(restart().history('g', 'u', 'kp').length, 2);
    assert.equal(restart().history('g', 'u', 'public').length, 0);
    assert.equal(restart().history('g', 'other', 'kp').length, 0);
    assert.equal(await restart().trigger({ ...message, guild: { id: 'other' } }, generate, after), 'sent');
});

test('failed generation or Discord send never spends the daily claim, retries reuse pending reports', async t => {
    const { restart, sent, message } = dailyFixture(t);
    await assert.rejects(restart().trigger(message, async () => { throw Error('AI offline'); }), /offline/);
    const send = message.channel.send;
    message.channel.send = async () => { throw Error('no permission'); };
    await assert.rejects(restart().trigger(message, async () => '原始紀錄'), /permission/);
    assert.equal(restart().history('g', 'u', 'kp').length, 0);
    message.channel.send = send;
    await restart().trigger(message, async () => assert.fail('should reuse pending report'));
    assert.match(sent[0].content, /原始紀錄/);
    assert.equal(restart().history('g', 'u', 'kp').length, 1);
});

test('queue paginates the live list through the global button router without a second interaction', async () => {
    class Builder {
        setColor() { return this; }
        setFooter() { return this; }
        setAuthor() { return this; }
        setLabel() { return this; }
        setStyle() { return this; }
        setDisabled() { return this; }
        setCustomId(id) { this.id = id; return this; }
        setDescription(text) { this.text = text; return this; }
        addComponents(...buttons) { this.buttons = buttons; return this; }
    }
    const lang = { queue: { embed: { queueEmptyDescription: 'empty' } } };
    const discord = { EmbedBuilder: Builder, ButtonBuilder: Builder, ActionRowBuilder: Builder, ButtonStyle: {} };
    const config = { language: 'tw' };
    const command = load('commands/music/queue', {
        'discord.js': discord, '../../config.js': config, '../../UI/icons/musicicons.js': {}, '../../languages/tw.js': lang
    });
    const route = load('events/interactionCreate', {
        'discord.js': discord, '../config.js': config, path, [require.resolve('../languages/tw')]: lang
    });
    const track = title => ({ info: { title } });
    const player = { current: track('current'), queue: Array.from({ length: 12 }, (_, i) => track('Song' + (i + 1))) };
    const client = { riffy: { players: { get: () => player } }, commands: new Map([['queue', command]]) };
    const replies = [], updates = [];
    const interaction = { guild: {}, guildId: 'guild', user: { id: 'owner' }, client,
        async reply(payload) { replies.push(payload); }, async update(payload) { updates.push(payload); },
        isButton: () => true };
    await command.run(client, interaction, lang);
    const first = replies[0];
    assert.equal(first.embeds[0].text.split('\n').length, 10);
    assert.match(first.embeds[0].text, /current[\s\S]*1\.\*\* Song1[\s\S]*9\.\*\* Song9/);
    const customId = first.components[0].buttons[1].id;
    await route(client, { ...interaction, customId });
    assert.equal(replies.length, 1);
    assert.equal(updates.length, 1);
    assert.match(updates[0].embeds[0].text, /^.*10\.\*\* Song10[\s\S]*12\.\*\* Song12/);
    await route(client, { ...interaction, customId, user: { id: 'guest' } });
    assert.equal(replies.at(-1).ephemeral, true);
    assert.equal(updates.length, 1);
    player.queue.splice(1);
    player.current = null;
    await route(client, { ...interaction, customId });
    assert.match(updates.at(-1).embeds[0].text, /Song1/);
    assert.equal(updates.at(-1).components.length, 0);
    player.queue.length = 0;
    await route(client, { ...interaction, customId });
    assert.equal(updates.at(-1).embeds[0].text, 'empty');
});

test('daily keyword with a mention dispatches only the daily event and history is private', async () => {
    let daily = 0, chat = 0;
    const event = load('events/aiCreate', {
        '../utils/ai/aiManager': { async getAIResponse() { chat++; }, isGeminiEnabled: () => false },
        '../utils/ai/dailyEvents': { async trigger() { daily++; return 'sent'; } }
    });
    const message = { content: '晚上好基地 <@bot>', author: { id: 'u' }, mentions: { has: () => true } };
    await event.execute({ user: { id: 'bot' } }, message);
    await event.execute({}, { ...message, author: { bot: true } });
    assert.equal(daily, 1);
    assert.equal(chat, 0);
    const command = load('commands/ai/events', {
        '../../utils/ai/dailyEvents': { history(...ids) {
            assert.deepEqual(ids, ['g', 'u', 'c']);
            return [{ day: '2026-12-27', content: 'new' }, { day: '2026-12-26', content: 'old' }];
        } }
    });
    await command.run(null, { guildId: 'g', user: { id: 'u' }, channelId: 'c',
        options: { getString: () => '2026-12-26' }, async reply(payload) {
            assert.equal(payload.ephemeral, true);
            assert.equal(payload.content, 'old');
        } });
});

test('zero API mode stays local with a saved key and no explicit opt-in', async () => {
    const { manager, chat, personas } = aiFixture({ GEMINI_API_KEY: 'stored-key' });
    assert.equal(manager.isGeminiEnabled(), false);
    assert.match(await chat('guild', 'one'), /零 API 模式/);
    assert.match(await manager.generateEvent('unused', 'guild'), /本機虛構觀測紀錄/);
    await assert.rejects(manager.getTarotAIResponse('not transmitted'), /未啟用/);
    assert.deepEqual(personas, []);
    const { manager: noKey } = aiFixture({ AI_MODE: 'gemini' });
    assert.equal(noKey.isGeminiEnabled(), false);
    assert.match(await noKey.getAIResponse('one', 'g', 'c'), /零 API/);
});

test('only selected personal chat inputs can run in DM; other commands remain guild-only', async () => {
    const lang = {};
    const config = { language: 'tw' };
    const type = { ApplicationCommand: 2 };
    const route = load('events/interactionCreate', {
        'discord.js': { InteractionType: type }, '../config.js': config, path,
        [require.resolve('../languages/tw')]: lang
    });
    const executed = [], replies = [];
    const command = name => ({ run: async () => executed.push(name) });
    const client = { commands: new Map(['筆記', '工具', 'manage'].map(n => [n, command(n)])) };
    const dm = { type: 2, guild: null, isChatInputCommand: () => true,
        isButton: () => false, isStringSelectMenu: () => false, isModalSubmit: () => false,
        reply: async x => replies.push(x) };
    await route(client, {...dm, commandName:'筆記'});
    await route(client, {...dm, commandName:'工具'});
    await route(client, {...dm, commandName:'manage'});
    await route(client, {...dm, commandName:'筆記', isChatInputCommand: () => false});
    assert.deepEqual(executed, ['筆記','工具']);
    assert.equal(replies.length, 2);
});
