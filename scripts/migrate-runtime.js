'use strict';
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { createReminders } = require('../utils/normal/reminders');
const { record } = require('../utils/normal/mongoReminders');

// Run offline with the last authoritative files. Never replace a live balance,
// resurrect a completed reminder or assign a new roll to an existing claim.
async function migrate({ client, profiles, runtime }, data, apply = false) {
    const { balances, pending, reminders } = data;
    if (!balances || typeof balances !== 'object' || Array.isArray(balances) || !Array.isArray(pending)) {
        throw Error('Invalid source');
    }
    const tasks = createReminders(reminders, () => {}, () => {}).list();
    if (tasks.some(t => !t.id || !t.userId || t.action !== 'sendDirectMessage' || !Number.isFinite(t.nextAt))) {
        throw Error('Invalid reminder');
    }
    const ids = new Set(tasks.map(t => record(t)._id));
    if (ids.size !== tasks.length) throw Error('Duplicate reminder');
    const byUser = new Map();
    for (const row of pending) {
        if (!/^\d{17,20}$/.test(row.id) || !/^\d{4}-\d\d-\d\d$/.test(row.day)
            || !Number.isInteger(row.score) || row.score < 0 || row.score > 100
            || !Number.isFinite(row.roll) || row.roll < 0 || row.roll >= 1) throw Error('Invalid claim');
        if (!byUser.has(row.userId)) byUser.set(row.userId, []);
        const entries = byUser.get(row.userId);
        if (entries.some(e => e.id === row.id || e.day === row.day)) throw Error('Duplicate claim');
        entries.push(row);
    }
    const users = new Set([...Object.keys(balances), ...byUser.keys()]);
    const marker = { _id: 'runtime-v1' };
    const summary = { users: users.size, pending: pending.length, tasks: tasks.length };
    return client.withSession(session => session.withTransaction(async () => {
        if (await runtime.findOne(marker, { session })) return { alreadyMigrated: true };
        if (await runtime.findOne({ kind: 'dm' }, { session })) throw Error('Destination has reminders');
        for (const _id of users) {
            if (!/^\d{17,20}$/.test(_id)) throw Error('Invalid account');
            const old = balances[_id];
            const existing = await profiles.findOne({ _id }, { session });
            const points = existing?.affection ?? old?.affection;
            if (existing?.affection === null || !Number.isSafeInteger(points) || points < 0 ||
                existing?.pendingMorning?.length ||
                (existing?.affection !== undefined && old && !data.profilesAuthoritative &&
                    (old.affection !== points || old.lastGreetDate !== existing.lastGreetDate ||
                    (old.greetCountToday || 0) !== (existing.greetCountToday || 0)))) throw Error('Balance conflict');
            const patch = existing?.affection === undefined ? {
                affection: points, lastGreetDate: old.lastGreetDate || '', greetCountToday: old.greetCountToday || 0
            } : {};
            const queue = (byUser.get(_id) || []).filter(e =>
                !(existing?.lastMorningRoll >= e.day || existing?.grantIds?.includes(e.id)));
            if (queue.length) patch.pendingMorning = queue;
            if (apply && Object.keys(patch).length) await profiles.updateOne({ _id }, {
                $set: patch, $setOnInsert: { inventory: [], equippedTitle: null, grantIds: [] }
            }, { upsert: true, session });
        }
        if (apply) {
            if (tasks.length) await runtime.insertMany(tasks.map(record), { session });
            await runtime.insertOne({ ...marker, ...summary, at: new Date() }, { session });
        }
        return { ...summary, applied: apply };
    }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' } }));
}

async function main() {
    require('dotenv').config({ quiet: true });
    const env = process.env;
    const read = async file => JSON.parse(await readFile(file, 'utf8'));
    async function optional(file, fallback) {
        try { return await read(file); }
        catch (e) { if (e.code !== 'ENOENT') throw e; return fallback; }
    }
    const root = path.join(__dirname, '../data');
    const folder = path.join(root, 'entertainment/affection');
    const source = {
        balances: await read(env.BASE_AFFECTION_FILE || path.join(folder, 'user_affection.json')),
        pending: await optional(path.join(env.MORNING_REWARD_DIR || folder, 'morning-pending.json'), []),
        reminders: await optional(path.join(env.BOT_STATE_DIR || path.join(root, 'runtime'), 'reminders.json'), null)
            ?? await optional(path.join(root, 'normal/task/personaltasks.json'), []),
        profilesAuthoritative: env.BASE_ECONOMY === '1'
    };
    const storage = require('../utils/db/mongodb').getBaseStorage();
    try {
        const apply = process.argv.length === 3 && process.argv[2] === '--apply';
        if (apply) await storage.profiles.createIndex({ 'pendingMorning.0': 1 }, { sparse: true });
        console.log(await migrate(storage, source, apply));
    } finally { await storage.client.close(); }
}
if (require.main === module) main().catch(e => {
    console.error('未完成遷移，請核對來源、餘額與資料庫權限。', e.code || e.name);
    process.exitCode = 1;
});
module.exports = { migrate };
