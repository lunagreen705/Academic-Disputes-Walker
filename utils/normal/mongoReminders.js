'use strict';
const { randomUUID } = require('node:crypto');
const { createReminders, settleWrites } = require('./reminders');

const key = task => 'dm:' + task.userId + ':' + task.id;
const record = task => ({ _id: key(task), task, kind: 'dm', revision: randomUUID(), until: 0 });

// Retain the existing reminder rules and synchronous read API. Only the worker
// holding the current revision can send or commit a receipt for this occurrence.
async function openReminders(rows, send, now = Date.now) {
    const tasks = new Map();
    for await (const row of rows.find({ kind: 'dm' })) tasks.set(row._id, row);
    const receipts = new Map();
    const active = new Set();
    function remember(id, row) {
        if (row) tasks.set(id, row);
        else tasks.delete(id);
    }
    async function save(id, current, next) {
        const filter = { _id: id, revision: current.revision };
        const result = next ? await rows.replaceOne(filter, next) : await rows.deleteOne(filter);
        if (!(result.matchedCount || result.deletedCount)) {
            remember(id, await rows.findOne({ _id: id }));
            return false;
        }
        remember(id, next);
        return true;
    }
    async function edit(task, remove) {
        const id = key(task);
        const old = tasks.get(id);
        if (active.has(id) || receipts.has(id) || old?.until > now()) return false;
        if (remove && !old) return false;
        active.add(id);
        try {
            if (remove) return await save(id, old, null);
            const rules = createReminders([], () => {}, send, now);
            if (!rules.upsert(task)) return false;
            const next = record(rules.list()[0]);
            if (old) return await save(id, old, next);
            try { await rows.insertOne(next); }
            catch (error) {
                if (error.code !== 11000) throw error;
                remember(id, await rows.findOne({ _id: id }));
                return false;
            }
            tasks.set(id, next);
            return true;
        } finally { active.delete(id); }
    }
    function due(row, at) {
        const { task } = row;
        return !active.has(row._id) && (receipts.has(row._id) || (task.enabled && row.until <= at &&
            (at >= (task.retryAt ?? task.nextAt) || (task.end_date && Date.parse(task.end_date) < at)
                || (task.occurrence_count && task.executedCount >= task.occurrence_count))));
    }
    async function run(row) {
        const { _id: id, task } = row;
        const at = now();
        active.add(id);
        try {
            if (!receipts.has(id)) {
                const lock = { ...row, revision: randomUUID(), until: at + 120000 };
                if (!await save(id, row, lock)) return;
                const rules = createReminders([task], () => {}, send, now);
                await rules.tick();
                const [remaining] = rules.list();
                receipts.set(id, { lock, next: remaining ? record(remaining) : null });
            }
            // An ambiguous write is retried using the same revision without a second DM.
            const { lock, next } = receipts.get(id);
            await save(id, lock, next);
            receipts.delete(id);
        } finally { active.delete(id); }
    }
    return {
        list: () => Array.from(tasks.values(), row => ({ ...row.task })),
        async tick() {
            const at = now();
            await settleWrites([...tasks.values()].filter(row => due(row, at)).map(run));
        },
        async flush() {
            // Never take new leases or send another DM during shutdown.
            await settleWrites([...receipts].map(async ([id, { lock, next }]) => {
                await save(id, lock, next);
                receipts.delete(id);
            }));
        },
        upsert: task => edit(task, false),
        remove: (id, userId) => edit({ id, userId }, true)
    };
}
module.exports = { openReminders, record };
