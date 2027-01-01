'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { BSON } = require('mongodb');
const { randomBytes, createCipheriv, createDecipheriv } = require('node:crypto');
const { promisify } = require('node:util');
const { gzip, gunzip } = require('node:zlib');

const root = path.resolve(__dirname, '../..');
const LIMIT = 64 * 1024 * 1024;
const MAGIC = Buffer.from('ADW1');
const databases = {
    'Academic-Disputes-base': ['Profiles', 'Trades', 'PrivateNotes'],
    'Academic-Disputes-music': ['SongPlayLists', 'AutoplaySettings'],
    'Telegram-Bot': ['Subscribers', 'Links'],
    'TRPG-CoC-Records': ['CoCCharacters', 'TRPGSessions', 'TRPGLogStates', 'TRPGLogEntries']
};
const names = Object.entries(databases).flatMap(([db, collections]) => collections.map(name => db + '/' + name));
const legacyNames = names.filter(name => name !== 'Academic-Disputes-base/PrivateNotes');
function selectedTables(data) {
    const expected = data?.version === 1 ? legacyNames : data?.version === 2 ? names : null;
    if (!expected || !data.files || !data.tables || Object.keys(data.tables).length !== expected.length ||
        !expected.every(name => Array.isArray(data.tables[name]))) throw Error('備份結構異常。');
    return expected;
}

function key(value) {
    if (!/^[a-f0-9]{64}$/i.test(value || '')) throw Error('BACKUP_KEY_HEX 必須為獨立的 32 位元組金鑰。');
    return Buffer.from(value, 'hex');
}

async function seal(data, secret) {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(secret), iv);
    const raw = Buffer.from(JSON.stringify(data));
    if (raw.length > LIMIT) throw Error('備份超過容量限制。');
    const compressed = await promisify(gzip)(raw);
    const body = Buffer.concat([cipher.update(compressed), cipher.final()]);
    return Buffer.concat([MAGIC, iv, cipher.getAuthTag(), body]);
}

async function open(bytes, secret) {
    if (!bytes.subarray(0, 4).equals(MAGIC) || bytes.length > LIMIT + 100000) throw Error('未知備份格式或大小異常。');
    const decipher = createDecipheriv('aes-256-gcm', key(secret), bytes.subarray(4, 16), { authTagLength: 16 });
    decipher.setAuthTag(bytes.subarray(16, 32));
    const compressed = Buffer.concat([decipher.update(bytes.subarray(32)), decipher.final()]);
    const data = JSON.parse(await promisify(gunzip)(compressed, { maxOutputLength: LIMIT }));
    for (const name of selectedTables(data)) {
        const rows = data.tables[name];
        if (!Array.isArray(rows)) throw Error('缺少資料表。');
        for (const row of rows) decode(row);
    }
    for (const [name, text] of Object.entries(data.files)) {
        if (!/^(affection|guild|morning-pending|reminders|rain-alerts|events\/\d+-\d+|trpg-pending\/[\w%-]+)\.json$/.test(name)) {
            throw Error('非預期的檔案名稱。');
        }
        JSON.parse(text);
    }
    return data;
}

function decode(row) {
    const doc = BSON.deserialize(Buffer.from(row, 'base64'), { promoteValues: false });
    if (!Object.hasOwn(doc, '_id')) throw Error('文件缺少識別碼。');
    return doc;
}

async function localFiles(env) {
    const state = env.BOT_STATE_DIR || path.join(root, 'data/runtime');
    const morning = env.MORNING_REWARD_DIR || path.join(root, 'data/entertainment/affection');
    const journal = env.TRPG_PENDING_DIR ||
        path.join(env.BOT_STATE_DIR || path.join(os.homedir(), '.academic-disputes-walker'), 'trpg-pending');
    const files = {};
    async function read(name, file) {
        try {
            const stat = await fs.lstat(file);
            if (!stat.isFile() || stat.size > LIMIT) throw Error('狀態檔案異常。');
            files[name] = await fs.readFile(file, 'utf8');
            JSON.parse(files[name]);
        } catch (error) {
            if (error.code !== 'ENOENT') throw error;
        }
    }
    for (const name of ['reminders.json', 'rain-alerts.json']) await read(name, path.join(state, name));
    await read('morning-pending.json', path.join(morning, 'morning-pending.json'));
    await read('affection.json', env.BASE_AFFECTION_FILE || path.join(root, 'data/entertainment/affection/user_affection.json'));
    if (env.BASE_AFFECTION_FILE && !files['affection.json']) throw Error('缺少指定的好感度檔案。');
    await read('guild.json', path.join(root, 'data/ai/guild.json'));
    for (const [section, dir] of [['events', path.join(state, 'events')], ['trpg-pending', journal]]) {
        let entries;
        try { entries = await fs.readdir(dir); }
        catch (error) { if (error.code === 'ENOENT') continue; throw error; }
        for (const name of entries.filter(s => s.endsWith('.json'))) {
            await read(section + '/' + name, path.join(dir, name));
        }
    }
    return files;
}

async function snapshot(client, files) {
    // All database reads share one snapshot. Local files require a quiet window.
    const tables = await client.withSession(session => session.withTransaction(async () => {
        const result = {};
        let size = Buffer.byteLength(JSON.stringify(files));
        for (const name of names) {
            const [db, table] = name.split('/');
            const rows = result[name] = [];
            const cursor = client.db(db).collection(table).find({}, { raw: true, session, batchSize: 50 });
            for await (const row of cursor) {
                const value = row.toString('base64');
                size += value.length + 3;
                if (size > LIMIT) throw Error('備份超過容量限制。');
                rows.push(value);
            }
        }
        return result;
    }, { readConcern: { level: 'snapshot' }, readPreference: 'primary' }));
    return { version: 2, created: new Date().toISOString(), files, tables };
}

function external(directory) {
    if (!directory || !path.isAbsolute(directory) || directory === root || directory.startsWith(root + path.sep)) {
        throw Error('請指定倉庫外的絕對路徑。');
    }
}

async function backup(client, env = process.env) {
    const folder = env.BACKUP_DIR;
    external(folder);
    key(env.BACKUP_KEY_HEX);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    external(await fs.realpath(folder));
    const data = await snapshot(client, await localFiles(env));
    const bytes = await seal(data, env.BACKUP_KEY_HEX);
    const file = path.join(folder, 'walker-' + data.created.replace(/[:.]/g, '-') + '.adw');
    await fs.writeFile(file + '.tmp', bytes, { mode: 0o600, flag: 'wx' });
    await open(await fs.readFile(file + '.tmp'), env.BACKUP_KEY_HEX);
    await fs.rename(file + '.tmp', file);
    return file;
}

async function restore(client, data, target) {
    // Only a new filesystem target and unused database names are allowed.
    const expected = selectedTables(data);
    external(target);
    external(await fs.realpath(path.dirname(target)));
    for (const db of Object.keys(databases)) {
        if (await client.db(db).listCollections({}, { nameOnly: true }).hasNext()) {
            throw Error('還原目標已有資料表，拒絕覆蓋。');
        }
    }
    await fs.mkdir(target, { mode: 0o700 });
    // Old v1 snapshots have no private notes. Do not pretend they do.
    for (const name of expected) {
        const [db, table] = name.split('/');
        const col = await client.db(db).createCollection(table);
        if (table === 'Links') await col.createIndex({ discordId: 1 }, { unique: true });
        const rows = data.tables[name];
        for (let i = 0; i < rows.length; i += 100) await col.insertMany(rows.slice(i, i + 100).map(decode));
        if (await col.countDocuments() !== rows.length) throw Error('還原筆數不符。');
    }
    for (const [name, text] of Object.entries(data.files)) {
        const file = path.join(target, name);
        await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await fs.writeFile(file, text, { flag: 'wx', mode: 0o600 });
    }
}

module.exports = { backup, restore, snapshot, open, seal };
