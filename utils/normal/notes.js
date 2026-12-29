'use strict';
const { createHash } = require('node:crypto');

const LIMITS = Object.freeze({ notes: 100, title: 80, body: 1400, tags: 5, tag: 20, query: 100, page: 8, exportBytes: 1_500_000 });
const STATUSES = new Set(['note', 'todo', 'done']);
const FILTERS = new Set(['active', 'archived', 'todo', 'done', 'all']);
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u;

class NoteError extends Error {
    constructor(message) { super(message); this.name = 'NoteError'; }
}
function requireOwner(owner) {
    if (typeof owner !== 'string' || !/^\d{15,22}$/.test(owner)) throw new NoteError('無法辨認 Discord 使用者。');
    return owner;
}
function requireId(id) {
    if (typeof id !== 'string' || !/^[a-f0-9]{16}$/i.test(id)) throw new NoteError('請使用清單中的 16 碼筆記 ID。');
    return id.toLowerCase();
}
function stringField(value, max, label, singleLine = false) {
    if (typeof value !== 'string' || !value.trim() || value.length > max || CONTROL.test(value) ||
        (singleLine && /[\r\n\t\u2028\u2029]/u.test(value))) {
        throw new NoteError(label + '須為 1–' + max + ' 字' + (singleLine ? '的單行文字。' : '。'));
    }
    return value;
}
function normalize(text) { return text.normalize('NFKC').toLowerCase(); }
function tagsField(raw) {
    if (raw === undefined || raw === null) return [];
    if (typeof raw !== 'string' || raw.length > LIMITS.tags * (LIMITS.tag + 1)) throw new NoteError('標籤最多 5 個，每個限 20 字。');
    if (raw.trim() === '-') return [];
    const values = raw.split(/[,，]/u).map(x => x.trim()).filter(Boolean);
    if (values.length > LIMITS.tags) throw new NoteError('標籤最多 5 個，每個限 20 字。');
    const unique = new Map();
    for (const v of values) {
        stringField(v, LIMITS.tag, '每個標籤', true);
        if (!unique.has(normalize(v))) unique.set(normalize(v), v);
    }
    return [...unique.values()];
}
function statusField(status) {
    if (!STATUSES.has(status)) throw new NoteError('狀態必須為筆記、待辦或完成。');
    return status;
}
function requestId(owner, interactionId) {
    if (typeof interactionId !== 'string' || !/^\d{15,22}$/.test(interactionId)) throw new NoteError('無法辨認 Discord 互動。');
    // A repeated delivery of the same command does not consume another slot.
    return createHash('sha256').update(owner + ':' + interactionId).digest('hex').slice(0, 16);
}
function matches(note, filter) {
    if (filter === 'all') return true;
    if (filter === 'archived') return note.archived === true;
    if (note.archived) return false;
    return filter === 'active' || note.status === filter;
}
function privateFields(note) {
    // Project stored documents to the public schema defensively, even when a
    // database administrator has added metadata to storage.
    if (!note || typeof note !== 'object' || typeof note.id !== 'string' ||
        !/^[a-f0-9]{16}$/.test(note.id) || typeof note.title !== 'string' ||
        typeof note.body !== 'string' || note.title.length > LIMITS.title ||
        note.body.length > LIMITS.body || !Array.isArray(note.tags) ||
        note.tags.length > LIMITS.tags || note.tags.some(t => typeof t !== 'string' || t.length > LIMITS.tag) ||
        !STATUSES.has(note.status) || typeof note.archived !== 'boolean' ||
        ![note.createdAt, note.updatedAt].every(t => typeof t === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(t))) {
        throw Error('Private note record invalid');
    }
    const { id, title, body, tags, status, archived, createdAt, updatedAt } = note;
    return { id, title, body, tags: tags.slice(), status, archived, createdAt, updatedAt };
}
function listOrder(a, b) {
    return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
}

// Every query/update contains the authenticated owner as _id. A single bounded
// document per owner makes creation+quota enforcement atomic even across shards
// or multiple bot processes. MongoDB's default unique _id index is sufficient.
function createNotes(getCollection, now = () => new Date()) {
    async function read(owner, collection = getCollection()) {
        const doc = await collection.findOne({ _id: owner }, { projection: { schema: 1, notes: 1 } });
        if (!doc) return [];
        if (doc.schema !== 1 || !Array.isArray(doc.notes) || doc.notes.length > LIMITS.notes) throw Error('Private note state invalid');
        return doc.notes.map(privateFields);
    }
    async function ensure(owner, collection) {
        try {
            await collection.updateOne({ _id: owner }, { $setOnInsert: { schema: 1, notes: [] } }, { upsert: true });
        } catch (error) {
            if (error?.code !== 11000) throw error;
            // Another process won the upsert race; its existing owner doc is used.
        }
    }
    async function create(owner, interactionId, input) {
        requireOwner(owner);
        const id = requestId(owner, interactionId);
        const title = stringField(input.title, LIMITS.title, '標題', true);
        const body = stringField(input.body, LIMITS.body, '內容');
        const tags = tagsField(input.tags);
        const status = statusField(input.status ?? 'note');
        const timestamp = now().toISOString();
        const note = { id, title, body, tags, status, archived: false, createdAt: timestamp, updatedAt: timestamp };
        const collection = getCollection();
        await ensure(owner, collection);
        const result = await collection.updateOne({
            _id: owner, schema: 1,
            ['notes.' + (LIMITS.notes - 1)]: { $exists: false },
            'notes.id': { $ne: id }
        }, { $push: { notes: note } });
        if (result.modifiedCount === 1) return { note, created: true };
        const notes = await read(owner, collection);
        const existing = notes.find(x => x.id === id);
        if (existing) return { note: existing, created: false };
        if (notes.length >= LIMITS.notes) throw new NoteError('已達 100 筆上限（含封存）。先匯出或確認刪除舊筆記再新增。');
        throw Error('Private note creation did not confirm');
    }
    async function view(owner, id) {
        requireOwner(owner); id = requireId(id);
        return (await read(owner)).find(note => note.id === id) ?? null;
    }
    async function list(owner, { filter = 'active', query = null, page = 1 } = {}) {
        requireOwner(owner);
        if (!FILTERS.has(filter)) throw new NoteError('未知的筆記篩選條件。');
        if (!Number.isSafeInteger(page) || page < 1 || page > 100) throw new NoteError('頁碼須為 1–100。');
        const needle = query === null ? null : normalize(stringField(query, LIMITS.query, '關鍵字', true).trim());
        const rows = (await read(owner)).filter(note => matches(note, filter) && (needle === null ||
            [note.title, note.body, ...note.tags].some(value => normalize(value).includes(needle)))).sort(listOrder);
        const pages = Math.max(1, Math.ceil(rows.length / LIMITS.page));
        const actual = Math.min(page, pages);
        return { rows: rows.slice((actual - 1) * LIMITS.page, actual * LIMITS.page), total: rows.length, page: actual, pages };
    }
    async function edit(owner, id, fields) {
        requireOwner(owner); id = requireId(id);
        const set = {};
        if (fields.title !== undefined && fields.title !== null) set['notes.$.title'] = stringField(fields.title, LIMITS.title, '標題', true);
        if (fields.body !== undefined && fields.body !== null) set['notes.$.body'] = stringField(fields.body, LIMITS.body, '內容');
        if (fields.tags !== undefined && fields.tags !== null) set['notes.$.tags'] = tagsField(fields.tags);
        if (fields.status !== undefined && fields.status !== null) set['notes.$.status'] = statusField(fields.status);
        if (!Object.keys(set).length) throw new NoteError('請提供至少一個更新欄位。');
        set['notes.$.updatedAt'] = now().toISOString();
        const result = await getCollection().updateOne({ _id: owner, schema: 1, 'notes.id': id }, { $set: set });
        return result.matchedCount === 1;
    }
    async function archive(owner, id, archived) {
        requireOwner(owner); id = requireId(id);
        if (typeof archived !== 'boolean') throw new NoteError('未知封存狀態。');
        const result = await getCollection().updateOne({ _id: owner, schema: 1, 'notes.id': id }, {
            $set: { 'notes.$.archived': archived, 'notes.$.updatedAt': now().toISOString() }
        });
        return result.matchedCount === 1;
    }
    async function remove(owner, id, confirmed) {
        requireOwner(owner); id = requireId(id);
        if (confirmed !== true) throw new NoteError('永久刪除需將「確認」設為 true。若只是整理，請改用封存。');
        const result = await getCollection().updateOne({ _id: owner, schema: 1, 'notes.id': id }, { $pull: { notes: { id } } });
        return result.modifiedCount === 1;
    }
    async function exportOwn(owner) {
        requireOwner(owner);
        const notes = (await read(owner)).slice().sort(listOrder);
        // No guild, Discord user ID, DB document or other owner metadata is exported.
        const json = JSON.stringify({ format: 'walker-private-notes-v1', exportedAt: now().toISOString(), notes }, null, 2) + '\n';
        if (Buffer.byteLength(json, 'utf8') > LIMITS.exportBytes) throw Error('Private notes export exceeded bound');
        return { count: notes.length, buffer: Buffer.from(json, 'utf8') };
    }
    return { create, view, list, edit, archive, remove, exportOwn };
}

const defaultNotes = createNotes(() => {
    const { client } = require('../db/mongodb').getBaseStorage();
    return client.db('Academic-Disputes-base').collection('PrivateNotes');
});
module.exports = { ...defaultNotes, createNotes, NoteError, LIMITS };
