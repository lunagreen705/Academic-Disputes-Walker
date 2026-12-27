'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { createInventoryManager, InventoryError, MAX_ITEMS } = require('../utils/entertainment/inventoryManager');

const uid = '123456789012345678';
const firstId = '333333333333333333';
const day = '2026-12-26';

function load(file, mocks, globals = {}) {
    const filename = path.join(__dirname, '..', file);
    const module = {};
    vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
        module, __dirname: path.dirname(filename), require: id => mocks[id] ?? {},
        console: { log() {}, warn() {}, error() {} }, process: { env: {} }, ...globals
    }, { filename });
    return module.exports;
}

function fixture(t) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'morning-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const profile = { inventory: [], grantIds: [] };
    const state = { today: day, profile, draws: 0, mode: 'online' };
    const profiles = {
        findOne: async () => profile,
        async updateOne(filter, update) {
            if (state.mode === 'offline') throw Error('offline');
            if (update.$setOnInsert) return;
            if (profile.lastMorningRoll >= filter.$or[1].lastMorningRoll.$lt ||
                profile.grantIds.includes(filter.grantIds.$ne) ||
                profile.inventory.length >= MAX_ITEMS) return { modifiedCount: 0 };
            Object.assign(profile, update.$set);
            profile.inventory.push(update.$push.inventory);
            profile.grantIds.push(update.$addToSet.grantIds);
            if (state.mode === 'lost-ack') throw Error('connection dropped after commit');
            return { modifiedCount: 1 };
        }
    };
    const manager = createInventoryManager(() => ({ profiles }));
    const attempts = [];
    const inventory = { InventoryError, morningDrop(user, id, date, score, draw, random) {
        const roll = random();
        attempts.push({ id, date, score, roll });
        return manager.morningDrop(user, id, date, score, draw, () => roll);
    } };
    state.attempts = attempts;
    const deck = { drawFromDeck() { state.draws++; return state.noDeck ? null : '懷錶' + state.draws; } };
    class Embed {
        constructor() { this.fields = []; }
        setColor() { return this; }
        setTitle() { return this; }
        addFields(...fields) { this.fields.push(...fields); return this; }
        setFooter() { return this; }
    }
    const affection = load('utils/entertainment/affectionManager.js', {
        './legacyBalances': { ledger: () => require('../utils/entertainment/legacyBalances').openLedger(
            { existsSync: () => true, readFileSync: () => '{}' }, {}) },
        path, fs: { existsSync: () => true, readFileSync: () => '{}', promises: { async writeFile() {}, async rename() {} } }
    });
    affection.getTodayDateStr = () => state.today;
    state.points = () => affection.getAffection(uid);
    state.entries = () => JSON.parse(fs.readFileSync(path.join(dir, 'morning-pending.json'), 'utf8'));
    state.restart = () => {
        const timers = [];
        const morning = load('utils/entertainment/morningRewards.js', {
            'node:fs': { ...fs, renameSync(...args) {
                if (state.readOnly) throw Error('disk full');
                fs.renameSync(...args);
            } }, 'node:path': path, './inventoryManager': inventory, './deckManager': deck
        }, {
            process: { env: { MORNING_REWARD_DIR: dir } },
            setTimeout(fn, ms) { timers.push({ fn, ms }); return { unref() {} }; }
        });
        const event = load('events/affectionCreate.js', {
            '../utils/entertainment/morningRewards': morning,
            '../utils/entertainment/affectionManager': affection,
            'discord.js': { EmbedBuilder: Embed }
        });
        state.greet = async (id = firstId) => {
            let result;
            await event.execute({}, { id, content: '早上好基地', author: { id: uid },
                async reply(data) { result = typeof data === 'string' ? data : data.embeds[0].fields.at(-1).value; } });
            return result;
        };
        morning.startRetries();
        state.tick = async ms => {
            const timer = timers.shift();
            assert.equal(timer.ms, ms);
            await timer.fn();
        };
    };
    state.restart();
    return state;
}

test('retry after outage reuses the first roll and does not award affection twice', async t => {
    const s = fixture(t);
    s.mode = 'offline';
    assert.match(await s.greet(), /待發/);
    const [claim] = s.entries();
    assert.equal(s.points(), 1);
    assert.equal(claim.id, firstId);
    s.restart();
    s.mode = 'online';
    assert.match(await s.greet(firstId + '1'), /懷錶1/);
    assert.equal(s.attempts.length, 2);
    assert.deepEqual(s.attempts[1], s.attempts[0]);
    assert.deepEqual(s.profile.grantIds, [firstId]);
    assert.equal(s.draws, 1);
    assert.equal(s.points(), 1);
    assert.deepEqual(s.entries(), []);
});

test('lost acknowledgment and restart cannot recreate an already traded item', async t => {
    const s = fixture(t);
    s.mode = 'lost-ack';
    await s.greet();
    assert.equal(s.entries().length, 1);
    assert.equal(s.profile.inventory.pop().id, firstId);
    s.restart();
    s.mode = 'online';
    await s.tick(0);
    assert.deepEqual(s.entries(), []);
    assert.equal(s.profile.inventory.length, 0);
    assert.equal(s.draws, 1);
});

test('full bag keeps two days in order, then background retry succeeds after restart', async t => {
    const s = fixture(t);
    s.profile.inventory.length = MAX_ITEMS;
    assert.match(await s.greet(), /背包已滿/);
    s.today = '2026-12-27';
    await s.greet(firstId + '1');
    const pending = s.entries();
    assert.deepEqual(pending.map(x => x.day), [day, s.today]);
    s.restart();
    await s.tick(0);
    assert.deepEqual(s.entries(), pending);
    s.profile.inventory.length = 0;
    await s.tick(300000);
    assert.deepEqual(s.profile.grantIds, [firstId, firstId + '1']);
    assert.equal(s.points(), 2);
    assert.deepEqual(s.entries(), []);
});

test('unavailable deck keeps the score and concurrent greetings only issue once', async t => {
    const s = fixture(t);
    s.noDeck = true;
    await s.greet();
    const [claim] = s.entries();
    s.noDeck = false;
    await Promise.all([s.greet(firstId + '1'), s.greet(firstId + '2')]);
    assert.equal(s.points(), 1);
    assert.deepEqual(s.profile.grantIds, [claim.id]);
    assert.equal(s.draws, 2);
    assert.deepEqual(s.entries(), []);
});

test('failed queue write never marks the day as already greeted', async t => {
    const s = fixture(t);
    s.readOnly = true;
    assert.match(await s.greet(), /尚未計入簽到/);
    assert.equal(s.points(), 0);
    s.readOnly = false;
    await s.greet(firstId + '1');
    assert.equal(s.points(), 1);
    assert.deepEqual(s.profile.grantIds, [firstId + '1']);
});

test('base storage can retry when MongoDB was unavailable at boot', async () => {
    let instances = 0, closes = 0;
    class MongoClient {
        constructor() { instances++; }
        async connect() { throw Error('unavailable'); }
        async close() { closes++; }
        db() { return { collection: name => name }; }
    }
    const db = load('utils/db/mongodb.js', { mongodb: { MongoClient }, dotenv: { config() {} },
        '../../config.js': { mongodbUri: 'test' } });
    await db.connectToDatabase();
    assert.equal(db.getBaseStorage().profiles, 'Profiles');
    assert.equal(db.getBaseStorage().trades, 'Trades');
    assert.equal(instances, 2);
    assert.equal(closes, 1);
    await Promise.all([db.close(), db.close()]);
    assert.equal(closes, 2);
    assert.throws(() => db.getBaseStorage(), /已停止/);
    await assert.rejects(db.connectToDatabase(), /已停止/);
});

test('MongoDB driver reuses the client and supports the base session API offline', async t => {
    const { MongoClient } = require('mongodb');
    // Exercise real database and collection handles without connecting to a server.
    t.mock.method(MongoClient.prototype, 'connect', async function () { return this; });
    const db = load('utils/db/mongodb.js', {
        mongodb: { MongoClient }, dotenv: { config() {} },
        '../../config.js': { mongodbUri: 'mongodb://127.0.0.1:27017' }
    });
    await db.connectToDatabase();
    const { client, profiles, trades } = db.getBaseStorage();
    t.after(() => client.close());
    await db.connectToDatabase();
    assert.equal(db.getBaseStorage().client, client);
    assert.equal(profiles.namespace, 'Academic-Disputes-base.Profiles');
    assert.equal(trades.namespace, 'Academic-Disputes-base.Trades');
    assert.equal(db.getCollections().cocCharacterCollection.namespace, 'TRPG-CoC-Records.CoCCharacters');
    const active = await client.withSession(session =>
        session.withTransaction(async () => session.inTransaction()));
    assert.equal(active, true);
});
