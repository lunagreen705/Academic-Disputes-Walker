'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { MongoClient } = require('mongodb');
const { randomUUID } = require('node:crypto');
const { createEconomy, collection } = require('../utils/entertainment/economy');
const { createInventoryManager } = require('../utils/entertainment/inventoryManager');

const alice = '100000000000000001', bob = '100000000000000002';
const item = '200000000000000001', title = '200000000000000002';
const integration = process.env.WALKER_TEST_DB === '1' ? test : test.skip;
async function fixture(t) {
    const client = new MongoClient('mongodb://127.0.0.1:27463/?replicaSet=devrs', { serverSelectionTimeoutMS: 6000 });
    const db = client.db('walker_test_' + randomUUID().replaceAll('-', ''));
    t.after(async () => { try { await db.dropDatabase(); } finally { await client.close(); } });
    const profiles = db.collection('Profiles');
    const trades = db.collection('Trades');
    const economy = createEconomy(() => profiles, () => ({ affection: 1 }));
    const bag = createInventoryManager(() => ({ client, profiles, trades }));
    return { economy, bag, profiles, db };
}

integration('MongoDB concurrent paid draws, daily credit and one-time recycling', async t => {
    const { economy, bag } = await fixture(t);
    const results = await Promise.allSettled([item, title].map(id =>
        economy.draw(alice, id, '異常物品', () => '懷錶', () => 0)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
    const row = await economy.profile(alice);
    assert.equal(row.affection, 0);
    assert.equal(row.inventory.length, 1);
    await assert.rejects(economy.draw(alice, '300000000000000001', '隨機稱號', () => '未取得'), /不足/);
    const sign = () => economy.greet(alice, '2026-12-27', true);
    assert.equal((await Promise.all([sign(), sign()])).filter(Boolean).length, 1);
    const recycle = () => economy.recycle(alice, row.inventory[0]);
    const attempts = await Promise.allSettled([recycle(), recycle()]);
    assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
    const after = await bag.getProfile(alice);
    assert.equal(after.scrap, 8);
    assert.equal(after.affection, 1);
    assert.equal(collection(after).entries.length, 1);
    await assert.rejects(economy.draw(alice, row.inventory[0].id, '異常物品', () => '懷錶'), /已完成/);
    assert.equal((await bag.getProfile(alice)).affection, 1);
});

integration('MongoDB swaps preserve the catalog and never recycle a transferred item', async t => {
    const { economy, bag } = await fixture(t);
    const a = await economy.draw(alice, item, '異常物品', () => '鏡子');
    const b = await economy.draw(bob, title, '隨機稱號', () => '觀測者');
    const trade = await bag.createTrade({ id: '333333333333333333', from: alice, to: bob, giveId: item, wantId: title });
    await bag.acceptTrade(bob, trade._id);
    await assert.rejects(economy.recycle(alice, a.reward), /轉手/);
    await assert.rejects(economy.recycle(alice, b.reward), /正式物品/);
    assert.equal(collection(await bag.getProfile(alice)).entries.length, 2);
    assert.equal((await bag.getProfile(bob)).inventory[0].id, item);
});

integration('an authenticated backup restores BSON and private state only to an empty destination', async t => {
    const fs = require('node:fs/promises');
    const os = require('node:os');
    const path = require('node:path');
    const { randomBytes } = require('node:crypto');
    const { snapshot, seal, open, restore } = require('../utils/ops/backup');
    const { db } = await fixture(t);
    // Keep all namespaces inside the random test database, even on a failed assertion.
    function scoped(prefix) {
        return {
            withSession: db.client.withSession.bind(db.client),
            db: name => ({
                collection: coll => db.collection(prefix + name + coll),
                createCollection: coll => db.createCollection(prefix + name + coll),
                listCollections: () => db.listCollections({ name: { $regex: '^' + prefix } })
            })
        };
    }
    const src = scoped('source'), dest = scoped('restored');
    const profiles = client => client.db('Academic-Disputes-base').collection('Profiles');
    const runtime = client => client.db('Academic-Disputes-base').collection('Runtime');
    await runtime(src).insertOne({ _id: 'runtime-v1', tasks: 3 });
    await src.db('Telegram-Bot').collection('Works').insertOne({ _id: 'book' });
    const record = { _id: alice, affection: 6, updated: new Date(), image: Buffer.from('fixture') };
    await profiles(src).insertOne(record);
    const data = await snapshot(src, { 'events/1-2.json': '[]' });
    const secret = randomBytes(32).toString('hex');
    const legacy = { ...data, version: 1, tables: { ...data.tables } };
    for (const name of ['Academic-Disputes-base/Runtime', 'Telegram-Bot/Works',
        'Telegram-Bot/Publications', 'Telegram-Bot/PixivWatch']) delete legacy.tables[name];
    assert.equal((await open(await seal(legacy, secret), secret)).version, 1);
    await assert.rejects(open(await seal({ ...legacy, version: 2 }, secret), secret));
    const malformed = await seal({ ...data, files: { '../escape.json': '{}' } }, secret);
    await assert.rejects(open(malformed, secret), /檔案名稱/);
    const encrypted = await seal(data, secret);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-restore-'));
    t.after(() => fs.rm(root, { force: true, recursive: true }));
    const restored = await open(encrypted, secret);
    await restore(dest, restored, path.join(root, 'clean'));
    assert.equal((await runtime(dest).findOne({ _id: 'runtime-v1' })).tasks, 3);
    assert.ok(await dest.db('Telegram-Bot').collection('Works').findOne({ _id: 'book' }));
    const row = await profiles(dest).findOne({ _id: alice });
    assert.deepEqual(row.updated, record.updated);
    assert.equal(row.affection, 6);
    assert.equal(row.image.value().toString(), 'fixture');
    assert.equal(await fs.readFile(path.join(root, 'clean/events/1-2.json'), 'utf8'), '[]');
    await assert.rejects(restore(dest, restored, path.join(root, 'another')), /拒絕覆蓋/);
    encrypted[45] ^= 1;
    await assert.rejects(open(encrypted, secret));
});

integration('reader subscriptions reuse legacy chat IDs and exclude groups and duplicates', async t => {
    const { db } = await fixture(t);
    const { createReaders } = require('../telegram/readers');
    const records = db.collection('Subscribers');
    const readers = createReaders(records);
    await readers.prepare();
    await records.insertMany([{ chatId: 11 }, { chatId: 11 }, { chatId: -44 }, { chatId: '12' }]);
    assert.equal(await readers.join(11), false);
    assert.deepEqual(await readers.list(), [11]);
    const results = await Promise.all([readers.join(22), readers.join(22)]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(await records.countDocuments({ chatId: 22 }), 1);
    await readers.leave(11);
    assert.equal(await readers.has(11), false);
    assert.deepEqual(await readers.list(), [22]);
    await assert.rejects(readers.join(-44));
    assert.equal(await records.countDocuments({ chatId: -44 }), 1);
});

integration('scheduled posts survive restart, can be cancelled and are claimed once across workers', async t => {
    const { db } = await fixture(t);
    const { createPublications, runDue } = require('../telegram/publications');
    const { createReaders } = require('../telegram/readers');
    const store = createPublications(db, 77, 7);
    const other = createPublications(db, 77, 8);
    const readers = createReaders(db.collection('Subscribers'));
    await store.prepare();
    await readers.join(11);
    const entry = { text: '預約公告', photo: 'file_id', rows: [] };
    for (const key of ['job1', 'job2', 'job1']) await store.schedule({ key, due: 100, entry });
    assert.equal((await store.scheduled(0)).length, 2);
    assert.equal(await other.cancel('job1'), false);
    assert.equal(await store.cancel('job2'), true);
    assert.equal(await store.claim(99), null);
    await readers.leave(11);
    await readers.join(12);
    await readers.join(13);
    const delivered = [], results = [];
    const runner = () => runDue({
        store: createPublications(db, 77, 7), readers, now: () => 110, active: () => true,
        wait: async () => {}, report: assert.fail,
        async deliver(id, notice) {
            assert.equal(notice.photo, 'file_id');
            delivered.push(id);
            await readers.leave(id === 12 ? 13 : 12);
        },
        complete: async (job, failed) => results.push([job.sent, job.skipped, failed])
    });
    await Promise.all([runner(), runner(), runner()]);
    assert.equal(delivered.length, 1);
    assert.ok([12, 13].includes(delivered[0]));
    assert.deepEqual(results, [[1, 1, 0]]);
    assert.equal(await store.cancel('job1'), false);
    const saved = await db.collection('Publications').findOne({ key: 'job1' });
    assert.equal(saved.state, 'done');
    assert.ok(!saved.ids && !saved.entry && saved.expires instanceof Date);
});

integration('a reclaimed publication skips the interrupted delivery and rejects a stale worker', async t => {
    const { db } = await fixture(t);
    const { createPublications, runDue } = require('../telegram/publications');
    const store = createPublications(db, 777, 7);
    await store.schedule({ key: 'job', due: 100, entry: { text: '公告', rows: [] } });
    const old = await store.claim(100);
    await store.change(old, { $set: { ids: [11, 12], next: 1 } }, 100);
    assert.equal(await store.claim(101), null);
    const sent = [];
    let summary;
    await runDue({
        store, readers: { has: async () => true }, now: () => 130000, active: () => true,
        wait: async () => {}, report: assert.fail, deliver: async id => sent.push(id),
        complete: async (job, failed) => { summary = [job.sent, failed]; }
    });
    assert.deepEqual(sent, [12]);
    assert.deepEqual(summary, [1, 1]);
    await assert.rejects(store.change({ ...old, next: 2 }, { $set: { sent: 5 } }, 140000));
});

integration('Pixiv suggestions are durable and require author approval to enter the catalog or go out', async t => {
    const { db } = await fixture(t);
    const { createPublications } = require('../telegram/publications');
    const { createReaders } = require('../telegram/readers');
    const { createNotices } = require('../telegram/notices');
    const store = createPublications(db, 777, 7);
    const readers = createReaders(db.collection('Subscribers'));
    await readers.join(22);
    await store.prepare();
    await store.configure('47');
    const firstCheck = await store.claimCheck(100);
    assert.equal(await store.claimCheck(102), null);
    await store.disable();
    await store.configure('47');
    assert.equal(await store.checked(firstCheck, { seen: ['novel:13'] }), false);
    let time = 100;
    const messages = [], errors = [];
    const all = { novels: { 13: null }, illusts: [], manga: [] };
    const newBot = () => createNotices({
        admin: 7, username: 'TestBot', store, readers, now: () => time, wait: async () => {}, report: e => errors.push(e),
        request: async url => Response.json({ error: false, body: url.includes('/profile/all') ? all :
            { works: { 14: { id: 14, userId: 47, title: '新章', xRestrict: 0 } } } }),
        bot: {
            async sendMessage(id, text, opts) {
                const msg = { id, text, opts, message_id: messages.length + 1 };
                messages.push(msg);
                return msg;
            },
            async answerCallbackQuery() {}, async editMessageText() {}
        }
    });
    const service = newBot();
    await service.tick();
    await service.drain();
    all.novels[14] = null;
    time += 900000;
    const restarted = newBot();
    await restarted.tick();
    const pending = (await store.getWatch()).pending;
    assert.equal(pending.length, 1);
    const click = (data, id = 7, message_id = 1) => restarted.handle({ callback_query: {
        id: 'click', from: { id }, data, message: { message_id, chat: { id, type: 'private' } }
    } });
    const key = pending[0].key;
    await click('pv:save:' + key, 22);
    assert.equal((await store.works(0)).length, 0);
    await click('pv:save:' + key);
    assert.equal((await store.works(0))[0].title, '新章');
    await store.saveWork({ title: '新章', url: 'https://example.org/edited', description: '編輯過' }, time);
    await click('pv:save:' + key);
    assert.equal((await store.works(0))[0].description, '編輯過');
    await click('pv:preview:' + key);
    const preview = messages.at(-1);
    assert.ok(messages.every(m => m.id === 7));
    const send = preview.opts.reply_markup.inline_keyboard.flat().find(b => b.callback_data?.startsWith('send:'));
    await click(send.callback_data, 7, preview.message_id);
    await restarted.drain();
    assert.deepEqual(errors, []);
    assert.equal(messages.filter(m => m.id === 22).length, 1);
    assert.deepEqual((await store.getWatch()).pending, []);
    assert.equal(await store.removeWork('新章'), true);
    assert.equal((await store.works(0)).length, 0);
});

integration('runtime migration previews, refuses conflicts, keeps stale files from rescheduling a DM', async t => {
    const { db, profiles } = await fixture(t);
    const { migrate } = require('../scripts/migrate-runtime');
    const { openReminders } = require('../utils/normal/mongoReminders');
    const runtime = db.collection('Runtime');
    const storage = { client: db.client, profiles, runtime };
    const source = {
        balances: { [alice]: { affection: 5 } },
        pending: [{ userId: alice, id: item, score: 93, roll: 0.13, day: '2026-12-27' }],
        reminders: [{ id: 'test', userId: alice, action: 'sendDirectMessage', enabled: true, nextAt: 1, occurrence_count: 1 }]
    };
    assert.equal((await migrate(storage, source)).applied, false);
    assert.equal(await profiles.countDocuments(), 0);
    await profiles.insertOne({ _id: alice, affection: 0 });
    await assert.rejects(migrate(storage, source, true), /conflict/);
    assert.equal(await runtime.countDocuments(), 0);
    await profiles.updateOne({ _id: alice }, { $unset: { affection: '' } });
    await migrate(storage, source, true);
    const row = await profiles.findOne({ _id: alice });
    assert.equal(row.affection, 5);
    assert.deepEqual(row.pendingMorning, source.pending);
    let sent = 0;
    const open = () => openReminders(runtime, async () => { sent++; });
    const one = await open(), two = await open();
    await Promise.all([one.tick(), two.tick()]);
    assert.equal(sent, 1);
    assert.ok((await migrate(storage, source, true)).alreadyMigrated);
    const three = await open();
    assert.deepEqual(three.list(), []);
    assert.ok(await three.upsert(source.reminders[0]));
    const four = await open();
    assert.ok(await four.remove('test', alice));
    await three.tick();
    assert.equal(sent, 1);
});

integration('sign-in stores one pending roll with credit and retries a lost receipt without another reward', async t => {
    const { economy, profiles, bag } = await fixture(t);
    const day = '2026-12-27';
    const reservation = { day, userId: alice, id: item, score: 99, roll: 0.14 };
    const greet = () => economy.greet(alice, day, true, reservation);
    assert.equal((await Promise.all([greet(), greet()])).filter(Boolean).length, 1);
    const row = await profiles.findOne({ _id: alice });
    assert.deepEqual(row.pendingMorning, [reservation]);
    assert.equal(row.affection, 2);
    const vm = require('node:vm');
    const mod = {};
    let drop = true, draws = 0;
    const collection = {
        findOne: (...args) => profiles.findOne(...args),
        updateOne: (filter, update) => {
            if (drop && update.$pull) { drop = false; throw Error('offline'); }
            return profiles.updateOne(filter, update);
        }
    };
    const modules = {
        'node:path': require('node:path'), './inventoryManager': { ...bag, InventoryError: Error },
        './deckManager': { drawFromDeck: () => 'test' + ++draws },
        '../db/mongodb': { getBaseStorage: () => ({ profiles: collection }) }
    };
    vm.runInNewContext(require('node:fs').readFileSync(require.resolve('../utils/entertainment/morningRewards'), 'utf8'), {
        __dirname, process: { env: { BOT_STATE_STORAGE: 'mongo' } }, module: mod, require: k => modules[k]
    });
    assert.ok((await mod.exports.deliver(alice)).retry);
    assert.ok((await mod.exports.deliver(alice)).confirmed);
    const after = await profiles.findOne({ _id: alice });
    assert.equal(draws, 1);
    assert.equal(after.inventory.length, 1);
    assert.equal(after.pendingMorning.length, 0);
});

integration('publication wake follows a schedule, expired lease and a restart with no duplicate sends', async t => {
    const { db } = await fixture(t);
    const { createPublications } = require('../telegram/publications');
    const { createNotices } = require('../telegram/notices');
    const store = createPublications(db, 34, 7);
    await store.prepare();
    let now = 0;
    const sent = [];
    const service = () => createNotices({ store, admin: 7, now: () => now,
        readers: { list: async () => [44], has: async () => true }, wait: async () => {},
        bot: { sendMessage: async id => sent.push(id) }, report: assert.fail });
    assert.equal(await store.publicationDue(), Infinity);
    await store.schedule({ key: 'one', due: 1000, entry: { text: 'a\nb\nc', rows: [] } });
    assert.equal(await store.publicationDue(), 1000);
    const old = await store.claim(1000);
    assert.equal(await store.publicationDue(), old.leaseUntil);
    const first = service();
    now = old.leaseUntil - 1;
    await first.tick();
    assert.deepEqual(sent, []);
    now++;
    await first.tick();
    assert.deepEqual(sent, [44, 7]);
    await first.drain();
    const restarted = service();
    await restarted.tick();
    await restarted.drain();
    assert.deepEqual(sent, [44, 7]);
});

integration('a reminder checkpoint timeout retries only the database receipt', async t => {
    const { db } = await fixture(t);
    const { openReminders } = require('../utils/normal/mongoReminders');
    const rows = db.collection('Runtime');
    let sends = 0, blocked = true;
    const open = () => openReminders({
        find: f => rows.find(f), findOne: f => rows.findOne(f),
        insertOne: row => rows.insertOne(row),
        replaceOne: (f, row) => rows.replaceOne(f, row),
        async deleteOne(f) {
            if (blocked) { blocked = false; throw Error('timeout'); }
            return rows.deleteOne(f);
        }
    }, async () => { sends++; });
    const worker = await open();
    await worker.upsert({ id: 'receipt', userId: alice, enabled: true, action: 'sendDirectMessage',
        nextAt: 42, occurrence_count: 1 });
    await assert.rejects(worker.tick(), /timeout/);
    await worker.upsert({ id: 'next', userId: alice, enabled: true, action: 'sendDirectMessage',
        nextAt: 43, occurrence_count: 1 });
    await worker.flush();
    await worker.flush();
    assert.equal(sends, 1);
    assert.deepEqual((await open()).list().map(row => row.id), ['next']);
    await Promise.all([worker.tick(), worker.tick()]);
    assert.equal(sends, 2);
    assert.equal((await open()).list().length, 0);
});
