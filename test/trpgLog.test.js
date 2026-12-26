'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const storeModule = require('../utils/trpgManager/logStore');
const output = require('../utils/trpgManager/logOutput');
const roll = require('../utils/trpgManager/roll');
const investigator = require('../utils/trpgManager/investigator');
const { roster } = require('../utils/trpgManager/investigatorStore');

// Model the MongoDB calls used by the store. Reads return independent copies.
class Collection {
    rows = [];
    next = 0;
    async createIndex(keys, options) { this.index = { keys, options }; }
    matches(row, query) {
        return Object.entries(query).every(([key, value]) =>
            value?.$exists === false ? !(key in row) : row[key] === value);
    }
    find(query) {
        const rows = structuredClone(this.rows.filter(row => this.matches(row, query)));
        return {
            sort(spec) {
                const [key, dir] = Object.entries(spec)[0];
                rows.sort((a, b) => dir * (a[key] - b[key]));
                return this;
            },
            async toArray() { return rows; },
            async *[Symbol.asyncIterator]() { yield* rows; }
        };
    }
    async findOne(query) {
        return structuredClone(this.rows.find(row => this.matches(row, query)) || null);
    }
    async replaceOne(query, replacement) {
        const i = this.rows.findIndex(row => this.matches(row, query));
        if (i < 0) return { matchedCount: 0 };
        this.rows[i] = structuredClone(replacement);
        return { matchedCount: 1 };
    }
    async insertOne(doc) {
        if (doc._id != null) {
            if (this.rows.some(row => row._id === doc._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
            this.rows.push(structuredClone(doc));
            return { insertedId: doc._id };
        }
        if (this.index?.options?.unique && doc.channelId && this.rows.some(row =>
            Object.keys(this.index.keys).every(key => row[key] === doc[key]))) {
            throw Object.assign(new Error('duplicate'), { code: 11000 });
        }
        const insertedId = ++this.next;
        this.rows.push({ ...doc, _id: insertedId });
        return { insertedId };
    }
    async updateOne(query, change, options = {}) {
        let row = this.rows.find(item => this.matches(item, query));
        if (!row && options.upsert) {
            row = { ...query, ...change.$setOnInsert };
            this.rows.push(row);
        }
        if (!row) return { matchedCount: 0 };
        Object.assign(row, change.$set);
        for (const key in change.$unset) delete row[key];
        for (const key in change.$inc) row[key] = (row[key] ?? 0) + change.$inc[key];
        return { matchedCount: 1 };
    }
    async findOneAndUpdate(query, change, options) {
        assert.equal(options.returnDocument, 'after');
        assert.equal(options.includeResultMetadata, false);
        await this.updateOne(query, change, options);
        return this.findOne(query);
    }
    async deleteMany(query) { this.rows = this.rows.filter(row => !this.matches(row, query)); }
    async deleteOne(query) { return this.deleteMany(query); }
}

function database() {
    return {
        cocCharacterCollection: new Collection(),
        trpgSessionLogCollection: new Collection(),
        trpgLogStateCollection: new Collection(),
        trpgLogEntryCollection: new Collection()
    };
}
const a = { guildId: 'g', channelId: 'a' };
const b = { guildId: 'g', channelId: 'b' };
const chat = text => ({ type: 'message', text, eventId: text, at: new Date(), authorName: '玩家' });

test('same names in two channels and a different guild stay isolated across restarts, deletes and new sessions', async () => {
    const db = database();
    const store = storeModule.createLogStore(db);
    const c = { ...a, guildId: 'other' };
    await Promise.all([a, b, c].map(scope => store.command(scope, 'new', '同名')));
    await Promise.all([store.append(a, chat('A')), store.append(b, chat('B')), store.append(c, chat('C'))]);
    const { append, command } = storeModule.createLogStore(db);
    await command(a, 'off');
    await append(a, chat('不記錄'));
    await assert.rejects(command(a, 'del', '同名'), /結束/);
    await command(a, 'on');
    await append(a, chat('A2'));
    await command(a, 'halt');
    await assert.rejects(command(a, 'new', '同名'), /同名/);
    await command(a, 'new', '新劇本');
    await append(a, chat('新內容'));
    const ended = await command(a, 'end');
    assert.deepEqual(ended.records.map(row => row.text), ['新內容']);
    assert.ok(ended.session.endedAt);
    assert.deepEqual((await command(a, 'get', '同名')).records.map(row => row.text), ['A', 'A2']);
    await assert.rejects(command(b, 'get', '新劇本'), /本頻道/);
    await command(a, 'del', '同名');
    assert.equal((await command(a, 'list')).logs.length, 1);
    assert.equal((await command(b, 'export', '同名')).records[0].text, 'B');
    assert.equal((await command(c, 'get', '同名')).records[0].text, 'C');
    assert.equal(db.trpgLogEntryCollection.rows.length, 3);
});

test('a delayed publication cannot cross an end boundary or stall another channel', async () => {
    const { command, append } = storeModule.createLogStore(database());
    await command(a, 'new', '第一場');
    let finish;
    const pending = new Promise(resolve => { finish = resolve; });
    const first = append(a, pending.then(() => chat('first')));
    const second = append(a, chat('second'));
    const closed = command(a, 'end');
    const last = append(a, chat('after'));
    await command(b, 'new', '其他頻道');
    finish();
    await Promise.all([first, second, last]);
    assert.deepEqual((await closed).records.map(row => row.text), ['first', 'second']);
    await command(a, 'on', '第一場');
    await Promise.all(Array.from({ length: 50 }, (_, i) => append(a, chat('訊息' + i))));
    const { records, session } = await command(a, 'get', '第一場');
    assert.equal(session.endedAt, undefined);
    assert.equal(records.length, 52);
    assert.equal(records.at(-1).text, '訊息49');
});

test('only unique, published ra results count, with all six grades and no chat keyword matches', async () => {
    const { command, append } = storeModule.createLogStore(database());
    await command(a, 'new', '統計');
    await append(a, chat('大成功！失敗？'));
    await append(a, { ...chat('骰子'), type: 'roll', command: 'rd', result: 'critical' });
    for (const result of ['critical', 'extreme', 'hard', 'success', 'failure', 'fumble']) {
        const entry = { ...chat(result), type: 'check', command: 'ra', result };
        await append(a, entry);
        await append(a, entry);
    }
    await assert.rejects(append(a, Promise.reject(new Error('failed'))), /failed/);
    const stat = await command(a, 'stat');
    assert.deepEqual(stat.counts, { critical: 1, extreme: 1, hard: 1, success: 1, failure: 1, fumble: 1 });
    assert.match(output.statistics(stat), /共 6 次\n成功 4 次.*\n失敗 2 次/);
    assert.equal((await command(a, 'get', '統計')).records.length, 8);
});

test('legacy sessions are read-only, guild-scoped and never implicitly activated', async () => {
    const db = database();
    db.trpgLogStateCollection.rows.push({ guildId: 'g', currentLogName: '舊', isLogging: true });
    db.trpgSessionLogCollection.rows.push({ guildId: 'g', logName: '舊', content: '成功\n舊資料' },
        { guildId: 'other', logName: '其他', content: '別的伺服器' });
    const { command, append } = storeModule.createLogStore(db);
    await append(a, chat('ignore'));
    assert.equal(db.trpgLogEntryCollection.rows.length, 0);
    assert.equal((await command(a, 'list')).logs.length, 0);
    assert.equal((await command(a, 'list', null, true)).logs.length, 1);
    await assert.rejects(command(a, 'on', '舊', true), /僅供查閱/);
    await assert.rejects(command(a, 'del', '舊', true), /僅供查閱/);
    await assert.rejects(command(a, 'get', '其他', true), /找不到/);
    await command(a, 'new', '舊');
    assert.equal(output.transcript(await command(a, 'get', '舊', true)), '成功\n舊資料');
    assert.match(output.statistics(await command(a, 'stat', '舊', true)), /無法提供/);
    assert.equal((await command(a, 'get', '舊')).records.length, 0);
});

test('short renderer links round-trip Unicode, long transcripts retain all text in a file', () => {
    const data = { session: { ...a, logName: '雨 / 夜', createdAt: new Date() }, records: [chat('偵查🎲\n第二行')] };
    const short = output.renderLog(data);
    const encoded = short.content.match(/data=([^&]+)&/)[1];
    assert.equal(decodeURIComponent(Buffer.from(encoded, 'base64').toString()), output.transcript(data));
    data.records.push(chat('長'.repeat(3000) + '末行'));
    const long = output.renderLog(data);
    assert.match(long.files[0].name, /^[^/]+\.txt$/);
    assert.equal(long.files[0].attachment.toString(), output.transcript(data));
});
// Load the real Discord entry points with deterministic dice and no client credentials.
function bot() {
    class Embed {
        setColor() { return this; }
        setTitle(text) { this.title = text; return this; }
        setDescription(text) { this.description = text; return this; }
    }
    const db = database();
    const sent = [], replies = [], errors = [];
    const discord = {
        PermissionFlagsBits: { ManageMessages: 1, Administrator: 2 },
        ApplicationCommandOptionType: { Subcommand: 1, String: 3, Integer: 4, Boolean: 5 },
        EmbedBuilder: Embed
    };
    function load(file, dependencies) {
        const module = { exports: {} };
        vm.runInNewContext(fs.readFileSync(require.resolve('../' + file), 'utf8'), {
            module, console: { error: (...args) => errors.push(args) },
            require(name) {
                if (name === 'discord.js') return discord;
                if (!(name in dependencies)) throw Error('unexpected import ' + name);
                return dependencies[name];
            }
        }, { filename: file });
        return module.exports;
    }
    const manager = load('utils/trpgManager/logManager', {
        '../../config': { ownerID: ['owner'] }, './logStore': storeModule, './logOutput': output
    });
    manager.initialize(db);
    const event = load('events/logCreate', { '../utils/trpgManager/logManager': manager });
    const playerStore = { forPlayer: interaction => roster(db.cocCharacterCollection, interaction) };
    const dice = load('utils/trpgManager/cocManager/dice', {
        '../investigator': investigator, '../investigatorStore': playerStore,
        '../../../config.js': {}, '../logManager': manager,
        '../roll': { ...roll, rollSingle: n => roll.rollSingle(n, () => 0.41),
            percentile: modifier => roll.percentile(modifier, () => 0.41),
            rollExpression: text => roll.rollExpression(text, () => 0.42) }
    });
    const commands = {};
    for (const name of ['log', 'r', 'rd', 'ra', 'pc', 'sc']) {
        commands[name] = load('commands/trpg/' + name, {
            '../../utils/trpgManager/logManager': manager, '../../utils/trpgManager/cocManager/dice.js': dice,
            '../../utils/trpgManager/investigator': investigator, '../../utils/trpgManager/investigatorStore': playerStore,
            '../../utils/trpgManager/cocManager/dice': dice
        });
    }
    const channel = { id: 'a', async send(payload) { sent.push(payload); } };
    const user = { id: 'player', username: '玩家' };
    const perms = level => ({ has: bit => level >= bit });
    let id = 0;
    const message = (content, level = 1, overrides = {}) => event.execute(null, {
        ...a, id: String(++id), channel, content, author: user, inGuild: () => true,
        member: { permissionsIn: () => perms(level) }, async reply(payload) { replies.push(payload); },
        ...overrides
    });
    const slash = (name, opts, level = 1, overrides = {}) => commands[name].run(null, {
        ...a, id: String(++id), user, channel, memberPermissions: perms(level),
        options: {
            getSubcommand: () => opts.action, getString: key => opts[key] ?? null,
            getInteger: key => opts[key], getBoolean: key => opts[key] ?? null
        },
        async deferReply(payload) {
            assert.equal(payload.ephemeral, name === 'log' || name === 'pc' || opts.hidden === true);
            this.deferred = true;
        },
        async editReply(payload) { replies.push(payload); },
        async reply(payload) { replies.push(payload); },
        ...overrides
    });
    return { db, message, slash, errors, sent, replies, manager, commands };
}

test('slash and text commands share permission checks and log only player chat and valid rolls', async () => {
    const { message, slash, sent, replies, db, errors, commands } = bot();
    assert.equal(commands.log.options.length, 10);
    await message('log new 未授權', 0);
    await slash('log', { action: 'new', 'log-name': '未授權' }, 0);
    assert.equal(sent.length, 0);
    assert.ok(replies.every(reply => reply.content.includes('管理訊息')));
    await message('log new 午夜 列車');
    await message('解謎成功');
    await message('私訊', 1, { inGuild: () => false });
    await message('機器人', 1, { author: { bot: true } });
    await slash('r', { expression: 'd6+d4' });
    assert.match(replies.at(-1).embeds[0].description, /最終結果：5/);
    await slash('rd', { num: '20' });
    await slash('ra', { skill: '偵查', target: 50 });
    await slash('ra', { skill: '聆聽', target: 40 });
    await slash('rd', { num: '20abc' });
    assert.equal(replies.at(-1).ephemeral, true);
    await message('/log off');
    await slash('ra', { skill: '不列入', target: 40 });
    await slash('log', { action: 'on' });
    await message('.stat log 午夜 列車');
    assert.match(replies.at(-1).content, /共 2 次\n成功 1 次.*\n失敗 1 次/);
    await message('.log end');
    assert.match(sent.at(-1).content, /結束記錄/);
    const rows = db.trpgLogEntryCollection.rows;
    assert.deepEqual(rows.map(row => row.command), [undefined, 'r', 'rd', 'ra', 'ra']);
    assert.equal(rows[3].skill, '偵查');
    assert.equal(rows[3].roll, 42);
    assert.equal(rows[3].target, 50);
    assert.equal(rows[3].result, 'success');
    assert.equal(rows[4].result, 'failure');
    assert.deepEqual(errors, []);
});

test('legacy access requires admin or bot owner and stays private', async () => {
    const { db, slash, sent, replies } = bot();
    db.trpgSessionLogCollection.rows.push({ guildId: 'g', logName: '封存', content: '私密內容' });
    const opts = { action: 'list', legacy: true };
    await slash('log', opts);
    assert.match(replies.at(-1).content, /僅限/);
    await slash('log', opts, 2);
    assert.match(replies.at(-1).content, /封存/);
    await slash('log', { ...opts, action: 'get', 'log-name': '封存' }, 0, { user: { id: 'owner' } });
    assert.match(replies.at(-1).content, /日誌連結/);
    assert.equal(sent.length, 0);
});

test('a delayed slash acknowledgement preserves order relative to chat', async () => {
    const { slash, message, db } = bot();
    await message('log new A');
    let finish;
    const ack = new Promise(resolve => { finish = resolve; });
    const pause = slash('log', { action: 'off' }, 1, { deferReply: () => ack });
    const pending = message('暫停後');
    await new Promise(resolve => setImmediate(resolve));
    finish();
    await Promise.all([pause, pending]);
    assert.equal(db.trpgLogEntryCollection.rows.length, 0);
    assert.equal(db.trpgLogStateCollection.rows[0].isLogging, false);
});

test('database failures never cause a reroll or extra reply, and failed Discord posts are not saved', async () => {
    const { slash, message, db, replies, errors, manager } = bot();
    await message('log new A');
    await assert.rejects(slash('rd', { num: '6' }, 1, { reply: async () => { throw Error('offline'); } }), /offline/);
    await message('下一則');
    assert.equal(db.trpgLogEntryCollection.rows.length, 1);
    db.trpgLogEntryCollection.updateOne = async () => { throw Error('database offline'); };
    await slash('rd', { num: '6' });
    assert.equal(replies.length, 1);
    assert.ok(errors.some(args => args.includes('database offline')));
    manager.initialize(null);
    await slash('rd', { num: '6' });
    assert.equal(replies.length, 2);
    await slash('log', { action: 'list' });
    assert.match(replies.at(-1).content, /資料庫尚未連線/);
});

test('hidden rolls are private, absent from transcripts and excluded from statistics', async () => {
    const { db, slash, message, replies, sent } = bot();
    await message('log new 私骰');
    for (const [name, opts] of [['r', { expression: '2#4d6k3' }], ['rd', { num: '20' }],
        ['ra', { skill: '潛行', target: 50, bonus: -2 }]]) {
        await slash(name, { ...opts, hidden: true });
        assert.equal(replies.at(-1).ephemeral, true);
        assert.match(replies.at(-1).embeds[0].title, /🔒/);
    }
    assert.equal(sent.length, 1);
    assert.equal(db.trpgLogEntryCollection.rows.length, 0);
    await slash('log', { action: 'stat' });
    assert.match(replies.at(-1).content, /共 0 次/);
});

test('public rolls save reason, repeated results and selected rule without duplicating checks', async () => {
    const { db, slash, message, replies } = bot();
    await message('log new 複合骰');
    await slash('r', { expression: '2#4d6kh3', reason: '建立能力值' });
    await slash('ra', { skill: '偵查', target: 50, bonus: 2, rule: 'threshold' });
    const [roll, check] = db.trpgLogEntryCollection.rows;
    assert.equal(roll.results.length, 2);
    assert.match(roll.text, /建立能力值/);
    assert.equal(check.rule, 'threshold');
    assert.equal(check.candidates.length, 3);
    await slash('log', { action: 'stat' });
    assert.match(replies.at(-1).content, /共 1 次/);
    await slash('r', { expression: '10#50d1000k50', reason: '長'.repeat(100) });
    assert.ok(replies.at(-1).embeds[0].description.length <= 4096);
    assert.equal(db.trpgLogEntryCollection.rows[2].results.length, 10);
});

test('rosters are player/guild scoped, bind per channel, follow renames and require delete confirmation', async () => {
    const collection = database().cocCharacterCollection;
    const user = { id: 'user' };
    const home = roster(collection, { ...a, user });
    const other = roster(collection, { ...b, user });
    const foreign = roster(collection, { ...a, user, guildId: 'other' });
    const stranger = roster(collection, { ...a, user: { id: 'someone' } });
    const card = await home.run('new', { name: 'Alice' });
    await assert.rejects(home.run('new', { name: 'Ａlice' }), /同名/);
    await assert.rejects(other.run('show'), /選卡/);
    await assert.rejects(foreign.run('use', { name: 'Alice' }), /找不到/);
    await assert.rejects(stranger.run('delete', { name: 'Alice', confirm: true }), /找不到/);
    await other.run('new', { name: 'Bob' });
    assert.equal((await home.run('show')).id, card.id);
    assert.equal((await other.run('show')).name, 'Bob');
    await other.run('use', { name: 'alice' });
    await home.run('rename', { name: '陳醫師' });
    assert.equal((await other.run('show')).name, '陳醫師');
    await assert.rejects(other.run('delete', { name: '陳醫師', confirm: false }), /confirm/);
    await home.run('delete', { name: '陳醫師', confirm: true });
    await assert.rejects(other.run('show'), /選卡/);
    await assert.rejects(home.run('show'), /選卡/);
    assert.equal((await other.run('list')).cards.length, 1);
});

test('a stale write, duplicate name or invalid edit cannot overwrite saved stats', async () => {
    const collection = database().cocCharacterCollection;
    const sheet = roster(collection, { ...a, user: { id: 'user' } });
    await sheet.run('new', { name: '小林', san: 70 });
    const updates = await Promise.allSettled([-5, -10].map(change => sheet.run('adjust', { stat: 'san', change })));
    assert.equal(updates.filter(row => row.status === 'fulfilled').length, 1);
    assert.match(updates.find(row => row.status === 'rejected').reason.message, /沒有覆寫/);
    const saved = await sheet.run('show');
    assert.ok([60, 65].includes(saved.stats.san));
    await assert.rejects(sheet.run('set', { dex: 30, san: 100 }), /整數/);
    assert.deepEqual(await sheet.run('show'), saved);
});

test('pc management is private, skill checks use the active sheet, explicit zero bypasses it', async () => {
    const { slash, message, db, replies, errors } = bot();
    await message('log new 調查');
    await slash('pc', { action: 'new', name: '陳醫師', pow: 60, occupation: '醫師', age: 32 });
    assert.match(replies.at(-1).embeds[0].description, /醫師.*32 歲/);
    await slash('pc', { action: 'skill', skill: '偵查', value: 60 });
    await slash('pc', { action: 'set', dex: 72 });
    await slash('pc', { action: 'list' });
    assert.match(replies.at(-1).content, /▶ 陳醫師/);
    await slash('ra', { skill: '偵察', bonus: 1 });
    assert.match(replies.at(-1).embeds[0].description, /陳醫師/);
    await slash('ra', { skill: 'DEX', hidden: true });
    assert.match(replies.at(-1).embeds[0].description, /72/);
    await slash('ra', { skill: '閃避' });
    await slash('ra', { skill: '偵查', target: 0 });
    await slash('pc', { action: 'forget', skill: '偵查' });
    await slash('ra', { skill: '偵查' });
    assert.match(replies.at(-1).content, /查無/);
    const rows = db.trpgLogEntryCollection.rows;
    assert.deepEqual(rows.map(row => row.target), [60, 36, 0]);
    assert.equal(rows[0].cardName, '陳醫師');
    assert.equal(rows[2].cardName, undefined);
    assert.equal(rows[0].stats, undefined);
    assert.deepEqual(errors, []);
});

test('sanity checks persist once, honor hidden and never affect ra totals', async () => {
    const { slash, message, db, replies } = bot();
    await message('log new 夜晚');
    await slash('pc', { action: 'new', name: '林', san: 60 });
    const options = { success: '3', failure: '3' };
    await slash('sc', options, 1, { id: 'duplicate' });
    await slash('sc', options, 1, { id: 'duplicate' });
    assert.match(replies.at(-1).content, /已處理過/);
    await slash('sc', { ...options, hidden: true });
    const [saved] = db.cocCharacterCollection.rows;
    assert.ok(saved.recent.every(id => typeof id === 'string'));
    assert.equal(saved.checks, undefined);
    await slash('sc', { success: '1', failure: 'bad' });
    assert.match(replies.at(-1).content, /損失請填/);
    await slash('pc', { action: 'show' });
    assert.match(replies.at(-1).embeds[0].description, /SAN 54\/99/);
    assert.deepEqual(db.trpgLogEntryCollection.rows.map(row => row.command), ['sc']);
    await slash('log', { action: 'stat' });
    assert.match(replies.at(-1).content, /共 0 次/);
});

test('a slow card lookup cannot move a check into the next transcript; manual target works without MongoDB', async () => {
    const { message, slash, db, replies } = bot();
    await message('log new 第一團');
    await slash('pc', { action: 'new', name: 'K', dex: 55 });
    const collection = db.cocCharacterCollection;
    const read = collection.findOne.bind(collection);
    let release;
    const pending = new Promise(resolve => { release = resolve; });
    collection.findOne = async query => { await pending; return read(query); };
    const check = slash('ra', { skill: '敏捷' });
    const close = message('log halt');
    const open = message('log new 第二團');
    await new Promise(resolve => setImmediate(resolve));
    release();
    await Promise.all([check, close, open]);
    assert.equal(db.trpgLogEntryCollection.rows[0].sessionId, db.trpgSessionLogCollection.rows[0]._id);
    collection.findOne = async () => { throw Error('offline'); };
    await slash('ra', { skill: '手動', target: 80 });
    assert.match(replies.at(-1).embeds[0].description, /80/);
    await slash('ra', { skill: '敏捷' });
    assert.match(replies.at(-1).content, /無法確認/);
    assert.equal(db.trpgLogEntryCollection.rows.length, 2);
});

test('replayed adjustments do not charge twice, and a card with 80 long skill names fits a private embed', async () => {
    const { slash, db, replies } = bot();
    await slash('pc', { action: 'new', name: '博士', con: 50, siz: 50, occupation: '研'.repeat(50) });
    for (let i = 0; i < 2; i++) {
        await slash('pc', { action: 'adjust', stat: 'hp', change: -4 }, 1, { id: 'hit' });
    }
    assert.match(replies.at(-1).content, /已處理過/);
    const [saved] = db.cocCharacterCollection.rows;
    const [card] = saved.cards;
    assert.equal(card.stats.hp, 6);
    for (let i = 0; i < 80; i++) investigator.setSkill(card, String(i).padStart(32, '術'), 100);
    assert.throws(() => investigator.setSkill(card, '第 81 項', 10), /80/);
    await slash('pc', { action: 'show' });
    assert.ok(replies.at(-1).embeds[0].description.length <= 4096);
});

test('dice, log and investigator options respect the Discord size limit, unique names and required-first order', () => {
    const { commands } = bot();
    function verify(options) {
        assert.ok(options.length <= 25);
        assert.equal(new Set(options.map(field => field.name)).size, options.length);
        let optional = false;
        for (const field of options) {
            assert.ok(field.name.length <= 32 && field.description.length <= 100);
            assert.ok([1, 3, 4, 5].includes(field.type));
            if (!field.required) optional = true;
            else assert.equal(optional, false);
            if (field.options) verify(field.options);
        }
    }
    for (const command of Object.values(commands)) verify(command.options);
});
