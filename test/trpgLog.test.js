'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const storeModule = require('../utils/trpgManager/logStore');
const { createJournal } = require('../utils/trpgManager/logRetry');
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
        return Object.entries(query).every(([key, value]) => {
            if (key === 'images.id') return !!row.images?.some(image => image.id === value);
            const field = key.split('.').reduce((object, name) => object?.[name], row);
            if (value?.$exists != null) return (field !== undefined) === value.$exists;
            if (value?.$lte != null) return field <= value.$lte;
            if (value?.$nin) return !value.$nin.includes(field);
            return value?.$ne != null ? field !== value.$ne : field === value;
        });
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
        trpgLogEntryCollection: new Collection(),
        trpgLogShareCollection: new Collection()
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
    await assert.rejects(command(a, 'del', '同名'), /confirm/);
    await command(a, 'del', '同名', false, undefined, { confirm: true });
    assert.equal((await command(a, 'list')).logs.length, 1);
    assert.equal((await command(b, 'export', '同名')).records[0].text, 'B');
    assert.equal((await command(c, 'get', '同名')).records[0].text, 'C');
    assert.equal(db.trpgLogEntryCollection.rows.length, 5);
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

test('unhosted /log get returns a private file for both short and long texts', async () => {
    const { message, slash, replies, sent } = bot();
    const name = '雨 / 夜';
    await slash('log', { action: 'new', 'log-name': name });
    for (const text of ['偵查🎲\n第二行', '長'.repeat(3000) + '末行']) {
        await message(text);
        await slash('log', { action: 'get', 'log-name': name });
        const result = replies.at(-1);
        assert.doesNotMatch(result.content, /https?:|data=/);
        assert.match(result.files[0].name, /^[^/]+\.trpg\.json$/);
        const doc = JSON.parse(result.files[0].attachment);
        assert.equal(doc.name, name);
        assert.equal(doc.entries.at(-1).text, text);
    }
    assert.equal(sent.length, 1);
});

test('TXT retains speaker, dialogue, checks and bookmarks for import', () => {
    const data = {
        session: { ...a, logName: '午夜列車', createdAt: new Date('2026-12-26T12:00:00Z') },
        records: [
            { ...chat('「有人嗎？」'), authorName: '小林', type: 'dialogue' },
            { ...chat('偵查 42 / 60'), authorName: '阿澄', type: 'check', command: 'ra' },
            { ...chat('🔖 車票'), authorName: '守秘人', type: 'mark' },
            { ...chat('不公開'), type: 'note' }
        ]
    };
    const text = output.transcript(data);
    const headers = [...text.matchAll(/^\[[^\]\n]+\] (.+):\n(.+)$/gm)];
    assert.deepEqual(headers.map(m => [m[1], m[2]]), [
        ['小林 · 對話', '「有人嗎？」'], ['阿澄 · /ra', '偵查 42 / 60'], ['守秘人 · 書籤', '🔖 車票']
    ]);
    assert.doesNotMatch(text, /不公開/);
    const legacy = { legacy: true, session: { ...a, logName: '舊版', content: '[時間] 玩家:\n原文' } };
    assert.equal(output.transcript(legacy), legacy.session.content);
});

// Load the real Discord entry points with deterministic dice and no client credentials.
function bot(options = {}) {
    class Embed {
        setColor() { return this; }
        setTitle(text) { this.title = text; return this; }
        setDescription(text) { this.description = text; return this; }
    }
    const db = database();
    const sent = [], replies = [], errors = [];
    const discord = {
        PermissionFlagsBits: { ManageMessages: 1, Administrator: 2, ViewChannel: 4, SendMessages: 8 },
        ApplicationCommandOptionType: { Subcommand: 1, String: 3, Integer: 4, Boolean: 5, Channel: 7, Role: 8 },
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
        '../../config': { ownerID: ['owner'] }, './logStore': storeModule, './logOutput': output,
        './logWeb': require('../utils/trpgManager/logWeb'),
        './logMedia': require('../utils/trpgManager/logMedia'),
        './logRetry': { createJournal }
    });
    manager.initialize(db, { journal: createJournal(null), autoRetry: false, web: { origin: '' }, ...options });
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
    for (const name of ['log', 'r', 'rd', 'ra', 'pc', 'sc', 'npc', 'narrate']) {
        commands[name] = load('commands/trpg/' + name, {
            '../../utils/trpgManager/logManager': manager, '../../utils/trpgManager/cocManager/dice.js': dice,
            '../../utils/trpgManager/coc/rules': require('../utils/trpgManager/coc/rules'),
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
            getRole: key => opts[key], getChannel: key => opts[key],
            getInteger: key => opts[key], getBoolean: key => opts[key] ?? null
        },
        async deferReply(payload) {
            assert.equal(payload.ephemeral, ['log', 'pc', 'npc', 'narrate'].includes(name) || opts.hidden === true);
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
    assert.equal(commands.log.options.length, 23);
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
    assert.doesNotMatch(replies.at(-1).content, /https?:|data=|私密內容/);
    assert.equal(replies.at(-1).files[0].attachment.toString(), '私密內容');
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
    const { slash, message, db, replies, sent, manager } = bot();
    await message('log new A');
    await assert.rejects(slash('rd', { num: '6' }, 1, { reply: async () => { throw Error('offline'); } }), /offline/);
    await message('下一則');
    assert.equal(db.trpgLogEntryCollection.rows.length, 1);
    db.trpgLogEntryCollection.updateOne = async () => { throw Error('database offline'); };
    await slash('rd', { num: '6' });
    assert.equal(replies.length, 1);
    assert.match(sent.at(-1).content, /排隊/);
    await slash('log', { action: 'status' });
    assert.match(replies.at(-1).content, /待補寫 1 筆/);
    manager.initialize(null);
    await slash('rd', { num: '6' });
    assert.equal(replies.length, 3);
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
    assert.match(replies.at(-1).embeds[0].description, /目標數值：\*\*25/);
    await slash('ra', { skill: '未設定的自訂技能' });
    assert.match(replies.at(-1).content, /查無/);
    const rows = db.trpgLogEntryCollection.rows;
    assert.deepEqual(rows.map(row => row.target), [60, 36, 0, 25]);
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
            assert.ok([1, 3, 4, 5, 7, 8].includes(field.type));
            if (!field.required) optional = true;
            else assert.equal(optional, false);
            if (field.options) verify(field.options);
        }
    }
    for (const command of Object.values(commands)) verify(command.options);
});

test('a failed public notice never activates a log, and on cannot replace an active or paused log', async () => {
    const { slash, db, replies, message } = bot();
    const failed = { channel: { async send() { throw Error('forbidden'); } } };
    await slash('log', { action: 'new', 'log-name': '失敗' }, 1, failed);
    assert.match(replies.at(-1).content, /無法在本頻道公告/);
    assert.equal(db.trpgSessionLogCollection.rows.length, 0);
    await message('log new A');
    await message('log halt');
    await message('log new B');
    await message('log on A');
    assert.match(replies.at(-1).content, /先用/);
    await message('log off');
    await message('log on A');
    assert.match(replies.at(-1).content, /先用/);
    await slash('log', { action: 'on' }, 1, failed);
    await message('暫停中');
    assert.equal(db.trpgLogEntryCollection.rows.length, 0);
    assert.equal(db.trpgLogStateCollection.rows[0].currentLogName, 'B');
    assert.equal(db.trpgSessionLogCollection.rows[1].parts.length, 1);
});

test('KP and default rules apply only to the selected channel and reload on restart', async () => {
    const { db, manager, slash, replies } = bot();
    const role = { id: 'kp', guild: { id: 'g' } };
    const kp = { member: { roles: { cache: new Map([['kp', role]]) } } };
    const cfg = { action: 'config', 'kp-role': role, rule: 'threshold' };
    await slash('log', cfg);
    assert.match(replies.at(-1).content, /管理員/);
    await slash('log', { ...cfg, 'kp-role': { ...role, id: 'g' } }, 2);
    assert.match(replies.at(-1).content, /特定 KP/);
    await slash('log', cfg, 2);
    manager.initialize(db, { journal: createJournal(null), autoRetry: false });
    assert.equal(await manager.channelRule(a), 'threshold');
    assert.equal(await manager.channelRule(b), 'original');
    await slash('log', { action: 'new', 'log-name': '夜' }, 0, { ...kp, channelId: 'b' });
    assert.match(replies.at(-1).content, /管理訊息/);
    await slash('log', { action: 'new', 'log-name': '夜' }, 0, kp);
    await slash('ra', { skill: '偵查', target: 60 });
    await slash('ra', { skill: '偵查', target: 60, rule: 'original' });
    assert.deepEqual(db.trpgLogEntryCollection.rows.map(r => r.rule), ['threshold', 'original']);
    await slash('log', { action: 'config', reset: true }, 0, kp);
    assert.match(replies.at(-1).content, /管理員/);
    await slash('log', { action: 'config', reset: true }, 2);
    await slash('log', { action: 'halt' }, 0, kp);
    assert.match(replies.at(-1).content, /管理訊息/);
    assert.equal(db.trpgLogStateCollection.rows[0].isLogging, true);
    assert.equal(await manager.channelRule(a), 'original');
});

test('narration, bookmarks, OOC, private notes, and HTML escaping keep distinct audiences', async () => {
    const { slash, message, sent, replies, db } = bot();
    const name = '午夜</title>';
    const other = { user: { id: 'other', username: '另一位主持人' } };
    await slash('log', { action: 'new', 'log-name': name, chapter: '候車室' });
    await message('「門開了嗎？」');
    await message('*點燈*');
    await message('((休息))');
    await message('（（回來了））');
    await message('/log note 手誤');
    await slash('log', { action: 'note', text: '密碼 128' });
    await slash('log', { action: 'note', text: '密碼 256' }, 2, other);
    await slash('npc', { name: '站長', text: '拒絕' }, 0);
    await slash('narrate', { text: '遠處傳來鈴聲。' });
    await slash('npc', { name: '站長', text: '快上車！' });
    await slash('log', { action: 'mark', text: '鈴聲 <script>alert(0)</script> @everyone' });
    assert.equal(sent.length, 4);
    assert.ok(sent.every(p => p.allowedMentions.parse.length === 0));
    assert.deepEqual(db.trpgLogEntryCollection.rows.map(r => r.type),
        ['dialogue', 'action', 'ooc', 'ooc', 'note', 'note', 'narrate', 'npc', 'mark']);
    await slash('log', { action: 'notes' });
    assert.match(replies.at(-1).content, /128/);
    assert.doesNotMatch(replies.at(-1).content, /256/);
    await slash('log', { action: 'notes' }, 2, other);
    assert.match(replies.at(-1).content, /256/);
    assert.doesNotMatch(replies.at(-1).content, /128/);
    await slash('log', { action: 'search', keyword: '密碼' });
    assert.match(replies.at(-1).content, /沒有符合/);
    await slash('log', { action: 'search', keyword: '休息', 'include-ooc': true });
    assert.match(replies.at(-1).content, /休息/);
    await slash('log', { action: 'parts' });
    assert.match(replies.at(-1).content, /候車室[\s\S]*🔖 鈴聲/);
    assert.doesNotMatch(replies.at(-1).content, /點燈/);
    await slash('log', { action: 'export', 'log-name': name, format: 'html' });
    assert.equal(sent.length, 4);
    const html = replies.at(-1).files[0].attachment.toString();
    assert.doesNotMatch(html, /<script>|午夜<\/title>|密碼|休息|回來了|手誤|拒絕/);
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /【站長】快上車/);
    assert.match(html, /【旁白】遠處傳來/);
    assert.match(html, /href="#(entry-\d+)">◆[\s\S]*<article id="\1"/);
    await slash('log', { action: 'export', 'log-name': name, format: 'txt', 'include-ooc': true });
    const text = replies.at(-1).files[0].attachment.toString();
    assert.match(text, /休息[\s\S]*回來了/);
    assert.doesNotMatch(text, /密碼/);
});

test('play time excludes breaks, and chapter statistics use actual public SAN loss per player', async () => {
    let ms = 0;
    const { command, append } = storeModule.createLogStore(database(), { now: () => new Date(ms) });
    await command(a, 'new', '列車');
    await append(a, { ...chat('1'), authorId: 'a', type: 'sanity', command: 'sc', name: 'K', cost: 7, loss: 2 });
    await append(a, { ...chat('2'), authorId: 'a', type: 'check', command: 'ra', result: 'critical', cardName: 'K' });
    await append(a, { ...chat('3'), authorId: 'b', type: 'ooc' });
    ms += 5000;
    await command(a, 'off');
    ms += 25000;
    await command(a, 'on', null, false, null, { chapter: '隧道' });
    await append(a, { ...chat('4'), authorId: 'b' });
    ms += 7000;
    const stats = await command(a, 'stat');
    assert.equal(stats.duration, 12000);
    assert.equal(stats.loss, 2);
    assert.equal(stats.players.length, 2);
    assert.equal(stats.players[0].counts.critical, 1);
    assert.deepEqual(stats.players[0].cards, ['K']);
    assert.equal(stats.players[1].messages, 1);
    const subset = await command(a, 'stat', null, false, null, { part: 2 });
    assert.equal(subset.duration, 7000);
    assert.equal(subset.loss, 0);
    assert.equal(subset.players.length, 1);
    await assert.rejects(command(a, 'export', '列車', false, null, { part: 3 }), /找不到/);
    const data = await command(a, 'export', '列車', false, null, { part: 2 });
    assert.deepEqual(data.records.map(row => row.text), ['4']);
    assert.doesNotMatch(output.transcript(data), /第 1 場/);
    await command(a, 'halt');
    ms += 13000;
    assert.equal((await command(a, 'stat', '列車')).duration, 12000);
});

test('recycle bin preserves entries, rename keeps identity, merge is read-only and channel scoped', async () => {
    const { command, append } = storeModule.createLogStore(database());
    for (const [scope, name] of [[a, '東'], [a, '南'], [b, '西']]) {
        await command(scope, 'new', name);
        await append(scope, chat('原文' + name));
        await command(scope, 'halt');
    }
    const run = (action, opts) => command(a, action, '東', false, null, opts);
    await run('del', { confirm: true });
    assert.equal((await command(a, 'trash')).logs.length, 1);
    await assert.rejects(command(b, 'restore', '東'), /本頻道/);
    for (const action of ['get', 'on', 'export', 'stat']) await assert.rejects(run(action), /本頻道/);
    await assert.rejects(command(a, 'new', '東'), /同名/);
    await run('restore');
    assert.equal((await command(a, 'trash')).logs.length, 0);
    await assert.rejects(run('rename', { newName: '南' }), /同名/);
    await assert.rejects(run('merge', { other: '西' }), /兩份/);
    await run('rename', { newName: '北' });
    const data = await command(a, 'merge', '北', false, null, { other: '南' });
    assert.match(output.transcript(data), /北[\s\S]*原文東[\s\S]*原文南/);
    assert.equal((await command(a, 'list')).logs.length, 2);
    assert.equal((await command(a, 'get', '北')).records.length, 1);
});

test('only explicit share uses a configured destination, rechecking access without falling back', async () => {
    const { slash, message, sent, replies } = bot();
    const delivered = [];
    let allowed = true;
    const output = { type: 0, guildId: 'g', id: 'target', permissionsFor: () => ({ has: () => allowed }),
        async send(payload) { delivered.push(payload); } };
    const actor = { guild: { channels: { fetch: async id => id === 'target' ? output : null } } };
    await slash('log', { action: 'config', output: { ...output, guildId: 'other' } }, 2, actor);
    assert.match(replies.at(-1).content, /同一伺服器/);
    await slash('log', { action: 'config', output }, 2, actor);
    await message('log new 大廳');
    await message('開門');
    const opts = { action: 'export', 'log-name': '大廳', format: 'txt' };
    await slash('log', opts, 1, actor);
    assert.match(replies.at(-1).files[0].attachment.toString(), /開門/);
    assert.equal(delivered.length, 0);
    await slash('log', { ...opts, share: true }, 1, actor);
    assert.equal(delivered.length, 1);
    allowed = false;
    await slash('log', { ...opts, share: true }, 1, actor);
    assert.match(replies.at(-1).content, /查看和發言/);
    assert.equal(sent.length, 1);
    assert.equal(delivered.length, 1);
    await slash('log', { action: 'end' }, 1, actor);
    assert.match(sent.at(-1).files[0].name, /\.html$/);
    assert.equal(delivered.length, 1);
});

test('a lost write acknowledgement survives restart and replays once in order, even after pause', async t => {
    const dir = fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'trpg-'));
    t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
    const db = database();
    const start = () => storeModule.createLogStore(db, { journal: createJournal(dir) });
    const store = start();
    await store.command(a, 'new', '寫入');
    const entries = db.trpgLogEntryCollection;
    const write = entries.updateOne.bind(entries);
    entries.updateOne = async (...args) => { await write(...args); throw Error('lost ack'); };
    assert.equal((await store.append(a, chat('第一筆'))).first, true);
    const result = await store.append(a, chat('第二筆'));
    assert.equal(result.first, false);
    assert.equal(result.pending, 2);
    assert.equal(fs.readdirSync(dir).length, 1);
    assert.equal((await store.command(a, 'status')).pending, 2);
    await assert.rejects(store.command(a, 'end'), /補寫/);
    await store.command(a, 'off');
    await store.append(a, chat('不寫入'));
    entries.updateOne = write;
    const reboot = start();
    assert.equal((await reboot.command(b, 'status')).pending, 0);
    assert.equal((await reboot.command(a, 'status')).pending, 2);
    await reboot.retryAll();
    assert.equal((await reboot.command(a, 'retry')).count, 0);
    assert.equal(fs.readdirSync(dir).length, 0);
    const data = await reboot.command(a, 'end');
    assert.deepEqual(data.records.map(r => r.text), ['第一筆', '第二筆']);
    assert.ok(data.records.every(r => r.at instanceof Date && r.part === 1));
});

test('outages keep known recordings queued and refuse to replay them into a different log', async () => {
    const db = database();
    const { append, command } = storeModule.createLogStore(db);
    await command(a, 'new', '離線');
    const states = db.trpgLogStateCollection;
    const find = states.findOne.bind(states);
    states.findOne = async () => { throw Error('offline'); };
    const expected = states.rows[0].sessionId;
    await append(a, chat('未寫入'));
    const status = await command(a, 'status');
    assert.equal(status.pending, 1);
    assert.equal(status.offline, true);
    states.findOne = find;
    states.rows[0].sessionId = 99;
    await assert.rejects(command(a, 'retry'), /場次不符/);
    assert.equal(db.trpgLogEntryCollection.rows.length, 0);
    states.rows[0].sessionId = expected;
    assert.equal((await command(a, 'retry')).count, 1);
    assert.equal(db.trpgLogEntryCollection.rows[0].sessionId, expected);
});

test('malformed pending files stay untouched, and unrelated channels continue recording', async t => {
    const path = require('node:path');
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'trpg-'));
    t.after(() => fs.rmSync(dir, { force: true, recursive: true }));
    const file = path.join(dir, 'g%3Aa.json');
    fs.writeFileSync(file, '{');
    const store = storeModule.createLogStore(database(), { journal: createJournal(dir) });
    assert.equal((await store.command(a, 'status')).blocked, true);
    await assert.rejects(store.command(a, 'new', '保護'), /補寫/);
    await assert.rejects(store.command(a, 'retry'), /損壞/);
    await store.command(b, 'new', '其他');
    await store.append(b, chat('正常'));
    assert.equal((await store.command(b, 'end')).records.length, 1);
    assert.equal(fs.readFileSync(file, 'utf8'), '{');
});

test('when a pause commits but its reply is lost, subsequent chat stays private', async () => {
    const db = database();
    const { append, command } = storeModule.createLogStore(db);
    await command(a, 'new', '中斷');
    const states = db.trpgLogStateCollection;
    const change = states.updateOne.bind(states);
    states.updateOne = async (...args) => { await change(...args); throw Error('lost ack'); };
    await assert.rejects(command(a, 'off'), /lost ack/);
    await append(a, chat('休息時聊天'));
    states.updateOne = change;
    await command(a, 'on');
    await append(a, chat('回來了'));
    assert.equal((await command(a, 'stat')).incomplete, true);
    const result = await command(a, 'end');
    assert.deepEqual(result.records.map(row => row.text), ['回來了']);
    assert.match(output.transcript(result), /時間不明/);
});

test('V1.2 entries survive a continuation as unnumbered history without invented timings', async () => {
    const db = database();
    db.trpgSessionLogCollection.rows.push({ ...a, _id: 42, logName: '先前的團', createdAt: new Date() });
    db.trpgLogStateCollection.rows.push({ ...a, _id: 'g:a', sessionId: 42, currentLogName: '先前的團', isLogging: true });
    const { command, append } = storeModule.createLogStore(db);
    await append(a, chat('舊場次'));
    await command(a, 'off');
    await command(a, 'on');
    await append(a, chat('新場次'));
    const data = await command(a, 'end');
    assert.match(output.transcript(data), /未分場紀錄[\s\S]+舊場次[\s\S]+第 1 場[\s\S]+新場次/);
    const part = await command(a, 'get', '先前的團', false, null, { part: 1 });
    assert.deepEqual(part.records.map(row => row.text), ['新場次']);
});

const { captureImages } = require('../utils/trpgManager/logMedia');
const { createShares, registerRoutes } = require('../utils/trpgManager/logWeb');
const attachment = (name, extra = {}) => ({
    name, contentType: 'image/png', url: 'https://cdn.discordapp.com/attachments/12/34/picture.png?ex=secret', ...extra
});
async function pngResponse() {
    const bytes = await require('sharp')({ create: {
        width: 48, height: 32, channels: 4, background: { r: 10, g: 100, b: 240, alpha: 0.8 }
    } }).png().toBuffer();
    return new Response(bytes);
}

test('record only while active, handle image-only and mixed Discord messages in order, preserve text on failure', async () => {
    let calls = 0;
    const request = async (url, opts) => {
        assert.equal(opts.redirect, 'error');
        calls++;
        return pngResponse();
    };
    const { message, slash, db, replies, sent } = bot({ request });
    const files = { attachments: new Map([[1, attachment('地圖.png')]]) };
    await message('', 1, files);
    await message('log new 線索');
    assert.match(sent.at(-1).content, /圖片附件/);
    const first = message('', 1, files);
    const second = message('這是照片', 1, { attachments: [
        attachment('A.png'), attachment('B.png', { size: 9 * 1024 * 1024 }), attachment('SPOILER_C.png')
    ] });
    await message('log off');
    await Promise.all([first, second]);
    await message('', 1, files);
    assert.equal(calls, 3);
    const rows = db.trpgLogEntryCollection.rows;
    assert.deepEqual(rows.map(r => r.text), ['', '這是照片']);
    assert.deepEqual(rows[1].images.map(i => i.available), [true, false, true]);
    assert.equal(rows[1].images[2].spoiler, true);
    assert.doesNotMatch(JSON.stringify(rows), /discordapp|ex=secret/);
    await slash('log', { action: 'get', 'log-name': '線索' });
    const archive = replies.at(-1).files[0];
    assert.match(archive.name, /\.trpg\.json$/);
    const doc = JSON.parse(archive.attachment);
    assert.equal(doc.version, 1);
    assert.match(doc.entries[0].images[0].dataUrl, /^data:image\/png;base64,/);
    assert.equal(doc.entries[1].images[1].available, false);
    assert.equal(doc.entries[1].images[1].width, 1);
    assert.equal(doc.entries[1].images[1].dataUrl, undefined);
    assert.doesNotMatch(archive.attachment.toString(), /authorId|eventId|channelId|imageData|guildId/);
    await slash('log', { action: 'export', format: 'json', share: true, 'log-name': '線索' });
    assert.match(replies.at(-1).content, /私下/);
});

test('reject non-Discord URLs, wrong paths, redirects, forged images and large downloads independently', async () => {
    let calls = 0;
    const { images, imageData } = await captureImages([
        attachment('a.png', { url: 'https://cdn.discordapp.com.example.org/attachments/12/34/x.png' }),
        attachment('b.png', { url: 'https://cdn.discordapp.com/other/12/34/x.png' }),
        attachment('c.png', { url: 'http://cdn.discordapp.com/attachments/12/34/x.png' }),
        attachment('d.png'), attachment('e.png'), attachment('f.png'), attachment('valid.png')
    ], async () => {
        switch (++calls) {
            case 1: return new Response(null, { status: 302 });
            case 2: return new Response('<svg onload="alert(1)"/>');
            case 3: return new Response(null, { headers: { 'Content-Length': '9000000' } });
            default: return pngResponse();
        }
    });
    assert.equal(calls, 4);
    assert.equal(Object.keys(imageData).length, 1);
    assert.deepEqual(images.map(i => i.available), [false, false, false, false, false, false, true]);
});

test('offline files preserve actual pixels, escape captions, hide spoilers and survive missing bytes', async () => {
    const saved = await captureImages([attachment('"><script>.png'), attachment('SPOILER_隱藏.png')], pngResponse);
    const data = { session: { ...a, logName: '列車', createdAt: new Date() }, records: [
        { ...chat('第一行\n第二行'), ...saved, sequence: 1 },
        { ...chat('私人'), ...saved, type: 'note', sequence: 2 }
    ] };
    const file = async (format, load) => (await output.exportFile(data, format, load)).files[0].attachment;
    const html = (await file('html')).toString();
    assert.equal((html.match(/<img /g) || []).length, 2);
    assert.doesNotMatch(html, /<script>|SPOILER_|私人|discordapp|https?:/);
    assert.match(html, /<details><summary>劇透圖片/);
    const pixels = Buffer.from(html.match(/data:image\/png;base64,([^"]+)/)[1], 'base64');
    const decoded = await require('sharp')(pixels).raw().toBuffer({ resolveWithObject: true });
    assert.deepEqual([decoded.info.width, decoded.info.height], [48, 32]);
    const txt = (await file('txt')).toString();
    assert.match(txt, /第二行\n\[圖片：.*\]\n\[劇透圖片\]/);
    assert.doesNotMatch(txt, /SPOILER_|私人/);
    const lost = (await file('html', async () => { throw Error('not found'); })).toString();
    assert.match(lost, /第二行[\s\S]*圖片無法讀取/);
    assert.doesNotMatch(lost, /<img /);
    const word = await file('docx');
    // File names in the zip's central directory are uncompressed.
    assert.match(word.toString('latin1'), /word\/media\/[^/]{1,80}\.png/);
    data.records[0].images = [saved.images[1]];
    assert.doesNotMatch((await file('docx')).toString('latin1'), /word\/media\/[^/]{1,80}\.png/);
});

test('web grants bind the selected chapter, scope, OOC flag, timeline, image IDs, and revocation version', async () => {
    let now = 0;
    const web = { origin: 'https://bot.example.org', now: () => now, canvas: Buffer.from('canvas') };
    const { message, slash, replies, db } = bot({ web, request: pngResponse });
    const service = createShares(db, web);
    const files = { attachments: [attachment('票.png')] };
    const name = '車站';
    const action = (action, other, level) => slash('log', { action, 'log-name': name, ...other }, level);
    await action('new');
    await message('上集', 1, files);
    await action('off');
    await action('on', { chapter: '下集' });
    await message('「開門」', 1, files);
    await message('((旁觀))', 1, files);
    await action('note', { text: '密碼' });
    await action('get', { part: 2 });
    const link = replies.at(-1).content;
    assert.doesNotMatch(link, /開門|data=|旁觀|密碼/);
    const token = link.match(/<https:\/\/bot\.example\.org\/trpg\/#\/log\/([\w-]{43})>/)[1];
    assert.doesNotMatch(JSON.stringify(db.trpgLogShareCollection.rows), new RegExp(token));
    await message('未來訊息', 1, files);
    await message('log new 車站', 1, b);
    await message('別的頻道', 1, { ...b, ...files });
    const visible = (await service.resolve(token)).body;
    assert.deepEqual(visible.entries.map(e => e.text), ['「開門」']);
    assert.equal(visible.entries[0].chapter, '下集');
    assert.doesNotMatch(JSON.stringify(visible), /密碼|imageData|dataUrl|authorId|channelId|guildId|未來訊息/);
    const id = visible.entries[0].images[0].id;
    const photo = await service.resolve(token, id);
    assert.equal(photo.type, 'image/png');
    assert.ok(photo.body.length);
    for (const row of db.trpgLogEntryCollection.rows) {
        if (row.images && row.images[0].id !== id) assert.equal(await service.resolve(token, row.images[0].id), undefined);
    }
    assert.equal(await service.resolve(token, '../../a'), undefined);
    assert.equal(await service.resolve('x'.repeat(43)), undefined);
    await action('revoke', {}, 0);
    assert.ok(await service.resolve(token));
    await action('revoke');
    assert.equal(await service.resolve(token), undefined);
    assert.equal(await service.resolve(token, id), undefined);
    const getToken = async () => {
        await action('get', { 'include-ooc': true });
        return replies.at(-1).content.match(/#\/log\/([\w-]{43})/)[1];
    };
    const next = await getToken();
    assert.deepEqual((await service.resolve(next)).body.entries.map(e => e.text),
        ['上集', '「開門」', '((旁觀))', '未來訊息']);
    now += 7 * 86400000;
    assert.equal(await service.resolve(next), undefined);
    const last = await getToken();
    await action('halt');
    await action('del', { confirm: true });
    await action('restore');
    assert.equal(await service.resolve(last), undefined);
});

test('API uses authorization header only, disallows foreign browser origins, no caching', async () => {
    const handlers = {};
    const token = 'z'.repeat(43);
    registerRoutes({ get: (path, handler) => { handlers[path] = handler; }, options() {} },
        () => ({ resolve: async value => value === token && { type: 'application/json', body: { version: 1 } } }),
        { origin: 'https://bot.example.org', canvas: Buffer.from('canvas') });
    async function http(method, headers) {
        const result = { headers: {}, set(obj) { Object.assign(this.headers, obj); },
            status(n) { this.code = n; return this; }, end() {}, sendStatus(n) { this.code = n; },
            type() { return this; }, send(body) { this.body = body; } };
        await handlers['/api/trpg/v1/log']({ method, query: { token }, params: {}, get: k => headers[k] }, result);
        return result;
    }
    const Origin = 'https://bot.example.org';
    const Authorization = 'Bearer ' + token;
    assert.equal((await http('OPTIONS', { Origin })).code, 204);
    assert.equal((await http('GET', { Origin })).code, 401);
    assert.equal((await http('GET', { Origin: 'https://bad.example', Authorization })).code, 403);
    const ok = await http('GET', { Origin, Authorization });
    assert.equal(ok.headers['Access-Control-Allow-Origin'], Origin);
    assert.match(ok.headers['Cache-Control'], /no-store/);
    assert.equal(ok.body.version, 1);
    assert.equal(createShares(database(), { origin: 'http://127.0.0.1' }), null);
});

test('self-hosted canvas generates only same-origin links and serves the packaged app', async () => {
    const db = database();
    const origin = 'https://bot.example.org';
    const canvas = Buffer.from('<!doctype html>');
    assert.equal(createShares(db, { origin, canvas: null }), null);
    const shares = createShares(db, { origin, canvas });
    const link = await shares.issue({ session: { ...a, _id: 1, logName: '夜' }, records: [] });
    assert.ok(link.content.includes(origin + '/trpg/#/log/'));
    const handlers = new Map();
    registerRoutes({ get: (path, handler) => handlers.set(path, handler), options() {} }, () => shares, { canvas, origin });
    const response = { set() {}, type(mime) { this.mime = mime; return this; }, send(data) { this.body = data; } };
    handlers.get('/trpg/')({}, response);
    assert.equal(response.mime, 'text/html');
    assert.equal(response.body, canvas);
    assert.equal(handlers.size, 3);
    const { readCanvas } = require('../utils/trpgManager/logWeb');
    const built = readCanvas(origin).toString();
    assert.match(built, /匯入舊連結/);
    assert.match(built, /TRPG 神話日誌畫布/);
    assert.doesNotMatch(built, /<script\s+src=|<link\s+href=/i);
    for (const script of built.matchAll(/<script>([\s\S]*?)<\/script>/g)) {
        assert.doesNotThrow(() => new vm.Script(script[1]));
    }
    assert.equal(readCanvas(''), null);
    assert.equal(readCanvas('http://bot.example.org'), null);
});

test('import a previous URL locally without contacting its host', () => {
    const code = fs.readFileSync(require.resolve('../web/trpg/parser'), 'utf8');
    const parse = vm.runInNewContext(code + '\nparser.importLegacyLink', { URL, URLSearchParams, atob, TextDecoder });
    const content = '[23:10] 林夏：\n「有人嗎？」\n第二行 🎲';
    const encoded = Buffer.from(encodeURIComponent(content)).toString('base64');
    for (const prefix of ['?', '#/?', '#/log/234?']) {
        const data = parse(`<https://retired.example/${prefix}data=${encoded}&name=月台>`);
        assert.equal(data.text, content);
        assert.equal(data.name, '月台');
    }
    assert.throws(() => parse('https://retired.example/#/log/123'), /沒有團錄全文/);
    assert.throws(() => parse('javascript:alert(1)'), /網址格式/);
    assert.throws(() => parse('https://retired.example/?data=%%%'), /Base64/);
});

test('new cards use the template and share paid skill totals with private inspection and /ra', async () => {
    const { slash, replies, db, commands, errors } = bot();
    let choices;
    await commands.pc.autocomplete({
        options: { getFocused: () => ({ name: 'occupation', value: '私家偵探' }) },
        respond: list => { choices = list; }
    });
    assert.equal(choices.map(x => x.value).join(','), '#91,#219');
    await slash('pc', {action:'new',name:'醫師',occupation:'#223',edu:50,int:50,pow:65,dex:80,con:50,siz:80,str:50});
    const view = replies.at(-1).embeds[0];
    assert.match(view.description, /醫生.*#223/);
    assert.match(view.description, /職業點 200\/200/);
    assert.match(view.description, /移動 8.*體格 1.*DB \+1D4.*重傷 7/);
    await slash('pc', {action:'train',skill:'偵查',career:30,interest:15,growth:5});
    assert.match(replies.at(-1).embeds[0].description, /職業點 170\/200.*興趣點 85\/100/);
    const rev = db.cocCharacterCollection.rows[0].revision;
    await slash('pc', {action:'inspect',skill:'偵察'});
    assert.match(replies.at(-1).content, /普通 75.*困難 37.*極限 15/);
    assert.equal(db.cocCharacterCollection.rows[0].revision,rev);
    await slash('ra',{skill:'偵察'});
    assert.match(replies.at(-1).embeds[0].description,/目標數值：\*\*75/);
    await slash('pc', {action:'skill',skill:'克蘇魯神話',value:50});
    assert.match(replies.at(-1).embeds[0].description,/SAN 49\/49/);
    await slash('sc',{success:'2',failure:'2'});
    await slash('pc',{action:'show'});
    assert.match(replies.at(-1).embeds[0].description,/SAN 47\/49/);
    assert.deepEqual(errors,[]);
});

test('pc editor privately points to the mounted static page without reading or writing a roster', async () => {
    const { slash, replies, manager, db } = bot();
    await slash('pc', { action:'editor' });
    assert.match(replies.at(-1).content, /尚未啟用/);
    const get = new Map();
    const origin = process.env.TRPG_PUBLIC_BASE_URL;
    try {
        process.env.TRPG_PUBLIC_BASE_URL='https://bot.example.org';
        manager.installRoutes({ get:(path,cb)=>get.set(path,cb), options() {} });
    } finally {
        if (origin == null) delete process.env.TRPG_PUBLIC_BASE_URL;
        else process.env.TRPG_PUBLIC_BASE_URL=origin;
    }
    await slash('pc', { action:'editor' });
    assert.ok(replies.at(-1).content.includes('<https://bot.example.org/trpg/character/>'));
    assert.equal(db.cocCharacterCollection.rows.length,0);
    const res = { set(data) { this.headers=data; }, type(mime){ this.mime=mime; return this; }, send(page){ this.body=page; } };
    get.get('/trpg/character/')({},res);
    assert.equal(res.mime,'text/html');
    assert.match(res.body, /建立調查員/);
    assert.match(res.body, /connect-src 'none'/);
    assert(!res.body.includes('id="logName"'));
    assert(get.has('/trpg/'));
    assert.equal(require('../utils/trpgManager/logWeb').registerEditor({},'http://example.org'),null);
});
