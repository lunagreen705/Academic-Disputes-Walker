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
    const record = { _id: alice, affection: 6, updated: new Date(), image: Buffer.from('fixture') };
    await profiles(src).insertOne(record);
    const privateNotes = client => client.db('Academic-Disputes-base').collection('PrivateNotes');
    const note = { _id: alice, notes: [{ id: 'fixture', title:'private', text:'owned' }] };
    await privateNotes(src).insertOne(note);
    const data = await snapshot(src, { 'events/1-2.json': '[]' });
    assert.equal(data.version, 2);
    assert.equal(data.tables['Academic-Disputes-base/PrivateNotes'].length, 1);
    const secret = randomBytes(32).toString('hex');
    const malformed = await seal({ ...data, files: { '../escape.json': '{}' } }, secret);
    await assert.rejects(open(malformed, secret), /檔案名稱/);
    const encrypted = await seal(data, secret);
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'walker-restore-'));
    t.after(() => fs.rm(root, { force: true, recursive: true }));
    const restored = await open(encrypted, secret);
    await restore(dest, restored, path.join(root, 'clean'));
    const row = await profiles(dest).findOne({ _id: alice });
    assert.deepEqual(row.updated, record.updated);
    assert.equal(row.affection, 6);
    assert.equal(row.image.value().toString(), 'fixture');
    assert.deepEqual(await privateNotes(dest).findOne({ _id: alice }), note);
    assert.equal(await fs.readFile(path.join(root, 'clean/events/1-2.json'), 'utf8'), '[]');
    await assert.rejects(restore(dest, restored, path.join(root, 'another')), /拒絕覆蓋/);
    encrypted[45] ^= 1;
    await assert.rejects(open(encrypted, secret));
});

integration('links are single-use, expire, and cannot replace an existing account', async t => {
    const { db } = await fixture(t);
    const { createLinks } = require('../utils/Tg/links');
    let time = 0;
    const links = createLinks(() => db.collection('Links'), () => time);
    const key = links.issue(alice);
    assert.equal(await links.bind(100, key), true);
    assert.equal(await links.bind(101, key), false);
    assert.equal(await links.bind(101, links.issue(alice)), false);
    assert.equal(await links.bind(100, links.issue(bob)), false);
    const expired = links.issue(bob);
    time += 300001;
    assert.equal(await links.bind(202, expired), false);
    await links.unlink('discord', alice);
    assert.equal(await links.find(100), undefined);
});
