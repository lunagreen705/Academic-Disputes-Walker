'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createNotes, LIMITS, NoteError } = require('../utils/normal/notes');
const { createCommand, renderNote, renderList } = require('../commands/normal/notes');
const alice = '100000000000000001', bob = '100000000000000002';
const request = n => (300000000000000000n + BigInt(n)).toString();

class MemoryCollection {
    constructor() { this.docs = new Map(); }
    async findOne(query) {
        assert.deepEqual(Object.keys(query), ['_id']);
        const doc = this.docs.get(query._id);
        return doc ? structuredClone(doc) : null;
    }
    async updateOne(query, change, options = {}) {
        // No action may use a global query or trust user-chosen IDs alone.
        assert.match(query._id, /^\d{15,22}$/);
        let doc = this.docs.get(query._id);
        if (options.upsert) {
            assert.deepEqual(Object.keys(query), ['_id']);
            assert.ok(change.$setOnInsert);
            if (!doc) this.docs.set(query._id, { _id: query._id, ...structuredClone(change.$setOnInsert) });
            return { matchedCount: doc ? 1 : 0, modifiedCount: 0 };
        }
        assert.equal(query.schema, 1);
        const missed = { matchedCount: 0, modifiedCount: 0 };
        if (!doc || doc.schema !== query.schema) return missed;
        if (change.$push) {
            assert.equal(query['notes.' + (LIMITS.notes - 1)].$exists, false);
            if (doc.notes.length >= LIMITS.notes || doc.notes.some(n => n.id === query['notes.id'].$ne)) return missed;
            doc.notes.push(structuredClone(change.$push.notes));
        } else {
            const i = doc.notes.findIndex(n => n.id === query['notes.id']);
            if (i < 0) return missed;
            if (change.$set) {
                for (const [key, value] of Object.entries(change.$set)) {
                    assert.ok(key.startsWith('notes.$.'));
                    doc.notes[i][key.slice('notes.$.'.length)] = structuredClone(value);
                }
            } else if (change.$pull) {
                assert.equal(change.$pull.notes.id, query['notes.id']);
                doc.notes.splice(i, 1);
            } else assert.fail('Unknown update');
        }
        return { matchedCount: 1, modifiedCount: 1 };
    }
}
function fixture() {
    const storage = new MemoryCollection();
    let now = 1767225600000;
    return { storage, manager: createNotes(() => storage, () => new Date(now++)) };
}
const make = (manager, owner, n, extra = {}) =>
    manager.create(owner, request(n), { title: '私人標題 ' + n, body: '文字 ' + n, ...extra });

test('owner isolated CRUD, literal Unicode search, status, archive/restore, export and confirmed deletion', async () => {
    const { storage, manager } = fixture();
    const a = (await make(manager, alice, 1, { title: 'ＧＵＩ [.*]', body: 'Alice 專屬 @everyone', tags: 'Java,SQL，java', status: 'todo' })).note;
    const b = (await make(manager, bob, 2, { body: 'Bob private secret' })).note;
    const duplicate = await make(manager, alice, 1, { title: 'Changed retry' });
    assert.equal(duplicate.created, false);
    assert.equal(duplicate.note.title, a.title);
    assert.deepEqual(a.tags, ['Java', 'SQL']);
    assert.equal(await manager.view(bob, a.id), null);
    assert.equal(await manager.edit(bob, a.id, { title: 'unauthorized' }), false);
    assert.equal(await manager.archive(bob, a.id, true), false);
    assert.equal(await manager.remove(bob, a.id, true), false);
    assert.equal((await manager.view(alice, a.id)).title, a.title);
    assert.equal((await manager.list(alice, { query: 'gui [.*]', filter: 'todo' })).total, 1);
    assert.equal((await manager.list(alice, { query: 'Java' })).total, 1);
    assert.equal((await manager.list(alice, { query: 'Bob' })).total, 0);
    assert.equal((await manager.list(bob, { query: 'Alice' })).total, 0);
    await manager.edit(alice, a.id, { status: 'done', tags: '-', body: '  保留縮排\n新內容  ' });
    const changed = await manager.view(alice, a.id);
    assert.deepEqual(changed.tags, []);
    assert.equal(changed.status, 'done');
    assert.equal(changed.body, '  保留縮排\n新內容  ');
    assert.equal((await manager.list(alice, { filter: 'todo' })).total, 0);
    assert.equal((await manager.list(alice, { filter: 'done' })).total, 1);
    await manager.archive(alice, a.id, true);
    assert.equal((await manager.list(alice)).total, 0);
    assert.equal((await manager.list(alice, { filter: 'archived', query: '新內容' })).total, 1);
    storage.docs.get(alice).notes[0].privateMetadata = 'must-not-export';
    const exported = await manager.exportOwn(alice);
    const json = JSON.parse(exported.buffer);
    assert.equal(exported.count, 1);
    assert.equal(json.notes[0].id, a.id);
    assert.equal(json.notes[0].archived, true);
    assert.equal(json.notes[0].body, changed.body);
    assert.equal(json.notes[0].privateMetadata, undefined);
    assert.equal(exported.buffer.includes(Buffer.from(b.id)), false);
    assert.equal(exported.buffer.includes(Buffer.from('Bob private secret')), false);
    assert.equal(exported.buffer.includes(Buffer.from(alice)), false);
    assert.equal(await manager.archive(alice, a.id, false), true);
    await assert.rejects(manager.remove(alice, a.id, false), /確認/);
    assert.ok(await manager.view(alice, a.id));
    assert.equal(await manager.remove(alice, a.id, true), true);
    assert.equal(await manager.view(alice, a.id), null);
    assert.ok(await manager.view(bob, b.id));
});

test('atomic quota counts archived items, idempotent repeated create and paginated search', async () => {
    const { manager } = fixture();
    const outcomes = await Promise.allSettled(Array.from({ length: 110 }, (_, i) => make(manager, alice, i, { title: 'common' })));
    assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 100);
    for (const r of outcomes.filter(r => r.status === 'rejected')) assert.match(r.reason.message, /100 筆/);
    let first = await manager.list(alice, { query: 'common' });
    assert.equal(first.rows.length, 8);
    assert.equal(first.total, 100);
    assert.equal(first.pages, 13);
    assert.equal((await manager.list(alice, { query: 'common', page: 100 })).rows.length, 4);
    const target = first.rows[0].id;
    await manager.archive(alice, target, true);
    await assert.rejects(make(manager, alice, 111), /100 筆/);
    await manager.remove(alice, target, true);
    assert.ok((await make(manager, alice, 111)).created);
    assert.equal((await manager.list(alice, { filter: 'all' })).total, 100);
    assert.ok((await make(manager, bob, 111)).created);
    assert.equal((await manager.list(bob)).total, 1);
});

test('input and output bounds: invalid owner/ID, control characters, max lengths and filters', async () => {
    const { manager } = fixture();
    for (const bad of [
        { title: '' }, { title: 'a\nb' }, { title: 'X'.repeat(81) }, { body: 'z'.repeat(1401) },
        { body: '\0' }, { tags: '1,2,3,4,5,6' }, { tags: 't'.repeat(21) }, { status: 'owner' }
    ]) await assert.rejects(make(manager, alice, 1, bad), NoteError);
    await assert.rejects(make(manager, { $ne: alice }, 1), NoteError);
    await assert.rejects(manager.view(alice, { $ne: '' }), NoteError);
    await assert.rejects(manager.list(alice, { filter: '__proto__' }), NoteError);
    await assert.rejects(manager.list(alice, { page: -1 }), NoteError);
    await assert.rejects(manager.list(alice, { query: ' '.repeat(101) }), NoteError);
    for (let i = 0; i < 8; i++) await make(manager, alice, i, {
        title: '`'.repeat(80), body: '😀'.repeat(700), tags: ['x','y','z','a','b'].map(x=>x.repeat(20)).join(','),
    });
    const result = await manager.list(alice);
    assert.ok(renderList(result).length <= 2000);
    assert.ok(renderNote(result.rows[0]).length <= 2000);
    await assert.rejects(manager.edit(alice, result.rows[0].id, {}), /至少一個/);
});

function invocation(command, action, owner, values, interactionId, guildId) {
    const replies = [];
    const interaction = {
        user: { id: owner }, id: request(interactionId), guildId,
        options: {
            getSubcommand: () => action,
            getString: k => values[k] ?? null,
            getInteger: k => values[k] ?? null,
            getBoolean: k => values[k] ?? null
        },
        async deferReply(payload) { assert.equal(payload.ephemeral, true); assert.deepEqual(payload.allowedMentions.parse, []); },
        async editReply(payload) {
            assert.deepEqual(payload.allowedMentions.parse, []);
            assert.deepEqual(payload.allowedMentions.users, []);
            assert.deepEqual(payload.allowedMentions.roles, []);
            assert.equal(payload.flags, 4);
            assert.ok(payload.content.length <= 2000);
            replies.push(payload);
        }
    };
    return command.run({}, interaction).then(() => {
        assert.equal(replies.length, 1);
        return replies[0];
    });
}
test('actual Discord command handler: private cross-guild/DM notes, suppressed pings/embeds, owner-only export and safe failure', async () => {
    const { manager } = fixture();
    const command = createCommand(manager);
    assert.equal(command.name, '筆記');
    assert.equal(command.options.length, 9);
    const invoke = (action, owner, values, n, guild = 'guild-one') => invocation(command, action, owner, values, n, guild);
    let reply = await invoke('新增', alice, { 標題: '我的筆記', 內容: '@everyone <@100000000000000002> https://example.invalid 私人內容', 狀態: 'todo' }, 1);
    const noteId = reply.content.match(/[a-f0-9]{16}/)[0];
    reply = await invoke('清單', alice, {}, 2, 'guild-two');
    assert.match(reply.content, /我的筆記/);
    reply = await invoke('查看', alice, { id: noteId }, 3, null);
    assert.match(reply.content, /私人內容/);
    reply = await invoke('搜尋', alice, { 關鍵字: '私人' }, 4);
    assert.match(reply.content, /我的筆記/);
    reply = await invoke('查看', bob, { id: noteId }, 5);
    assert.match(reply.content, /找不到/);
    for (const [action, values] of [
        ['編輯', { id: noteId, 標題: 'intrusion' }], ['封存', { id: noteId }], ['還原', { id: noteId }], ['刪除', { id: noteId, 確認: true }]
    ]) assert.match((await invoke(action, bob, values, 6)).content, /找不到/);
    reply = await invoke('刪除', alice, { id: noteId, 確認: false }, 7);
    assert.match(reply.content, /確認/);
    assert.match((await invoke('編輯', alice, { id: noteId, 狀態: 'done' }, 8)).content, /更新/);
    assert.match((await invoke('封存', alice, { id: noteId }, 9)).content, /封存/);
    reply = await invoke('匯出', alice, {}, 10, null);
    assert.equal(reply.files[0].name, 'walker-notes.json');
    assert.equal(JSON.parse(reply.files[0].attachment).notes[0].archived, true);
    reply = await invoke('匯出', bob, {}, 11);
    assert.equal(JSON.parse(reply.files[0].attachment).notes.length, 0);
    assert.match((await invoke('還原', alice, { id: noteId }, 12)).content, /還原/);
    assert.match((await invoke('刪除', alice, { id: noteId, 確認: true }, 13)).content, /永久刪除/);
    const broken = createCommand({ list: async () => { throw Error('private query: mongodb://password@example.invalid/'); } });
    reply = await invocation(broken, '清單', alice, {}, 14, null);
    assert.match(reply.content, /暫時無法/);
    assert.doesNotMatch(reply.content, /password|mongodb/);
});

// Runs with the project's existing WALKER_TEST_DB=1 local replica-test environment,
// never with the production Mongo URI. No dependency is imported for normal unit tests.
const integration = process.env.WALKER_TEST_DB === '1' ? test : test.skip;
integration('real MongoDB quota and simultaneous owner updates are atomic', async t => {
    const { MongoClient } = require('mongodb');
    const { randomUUID } = require('node:crypto');
    const client = new MongoClient('mongodb://127.0.0.1:27463/?replicaSet=devrs', { serverSelectionTimeoutMS: 6000 });
    const db = client.db('walker_test_notes_' + randomUUID().replaceAll('-', ''));
    t.after(async () => { try { await db.dropDatabase(); } finally { await client.close(); } });
    const manager = createNotes(() => db.collection('PrivateNotes'));
    const results = await Promise.allSettled(Array.from({ length: 105 }, (_, i) => make(manager, alice, i)));
    assert.equal(results.filter(r => r.status === 'fulfilled').length, 100);
    for (const r of results.filter(r => r.status === 'rejected')) assert.match(r.reason.message, /100 筆/);
    const id = (await manager.list(alice)).rows[0].id;
    const [, a, b] = await Promise.all([
        make(manager, bob, 1), manager.edit(alice, id, { title: 'update' }), manager.edit(alice, id, { status: 'done' })
    ]);
    assert.equal(a, true); assert.equal(b, true);
    assert.equal((await manager.view(alice,id)).title, 'update');
    assert.equal((await manager.view(alice,id)).status, 'done');
    assert.equal(await manager.remove(bob,id,true), false);
    assert.equal(await manager.remove(alice,id,true), true);
    assert.ok((await make(manager,alice,106)).created);
});
