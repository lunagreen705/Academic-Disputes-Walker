'use strict';
const { randomUUID } = require('node:crypto');

// Keep pending work independent of which process is polling Telegram.
function createPublications(db, botId, admin) {
    const scope = String(botId) + ':' + admin;
    const books = db.collection('Works');
    const jobs = db.collection('Publications');
    const watch = db.collection('PixivWatch');
    const id = key => scope + ':' + key;
    const leaseMs = 120000;
    return {
        async prepare() {
            await books.createIndex({ scope: 1, updated: -1, _id: 1 });
            await jobs.createIndex({ scope: 1, state: 1, due: 1 });
            await jobs.createIndex({ scope: 1, state: 1, leaseUntil: 1 }, { partialFilterExpression: { state: 'sending' } });
            await jobs.createIndex({ expires: 1 }, { expireAfterSeconds: 0 });
        },
        async saveWork(book, now, onlyNew = false) {
            await books.updateOne({ _id: id(book.title) },
                { [onlyNew ? '$setOnInsert' : '$set']: { ...book, scope, updated: now } }, { upsert: true });
        },
        async removeWork(title) {
            return (await books.deleteOne({ _id: id(title) })).deletedCount === 1;
        },
        works: page => books.find({ scope }).sort({ updated: -1, _id: 1 }).skip(page * 5).limit(6).toArray(),
        async schedule({ key, due, entry }) {
            // No recipient list until the job becomes due. Repeated confirmations are idempotent.
            await jobs.updateOne({ _id: id(key) }, { $setOnInsert: {
                scope, key, due, entry, state: 'queued', next: 0, sent: 0, skipped: 0
            } }, { upsert: true });
        },
        scheduled: page => jobs.find({ scope, state: 'queued' }).sort({ due: 1, _id: 1 }).skip(page * 5).limit(6).toArray(),
        async cancel(key) {
            return (await jobs.deleteOne({ _id: id(key), state: 'queued' })).deletedCount === 1;
        },
        async publicationDue() {
            const [queued, leased] = await Promise.all([
                jobs.findOne({ scope, state: 'queued' }, { sort: { due: 1 }, projection: { due: 1 } }),
                jobs.findOne({ scope, state: 'sending' }, { sort: { leaseUntil: 1 }, projection: { leaseUntil: 1 } })
            ]);
            return Math.min(queued?.due ?? Infinity, leased?.leaseUntil ?? Infinity);
        },
        async pixivDue() {
            const row = await watch.findOne({ _id: scope }, { projection: { nextCheck: 1 } });
            return row?.nextCheck ?? Infinity;
        },
        async claim(now) {
            return jobs.findOneAndUpdate({
                scope, due: { $lte: now },
                $or: [{ state: 'queued' }, { state: 'sending', leaseUntil: { $lte: now } }]
            }, {
                $set: { state: 'sending', owner: randomUUID(), leaseUntil: now + leaseMs }
            }, { sort: { due: 1, _id: 1 }, returnDocument: 'after' });
        },
        async change(job, update, now) {
            const result = await jobs.updateOne({
                _id: job._id, state: 'sending', owner: job.owner, next: job.next
            }, { ...update, $set: { leaseUntil: now + leaseMs, ...update.$set } });
            if (!result.matchedCount) throw Error('Publication ownership changed');
        },
        getWatch: () => watch.findOne({ _id: scope }),
        configure: source => watch.replaceOne({ _id: scope }, {
            source, generation: randomUUID(), nextCheck: 0, failures: 0, pending: []
        }, { upsert: true }),
        disable: () => watch.deleteOne({ _id: scope }),
        claimCheck: now => watch.findOneAndUpdate({ _id: scope, nextCheck: { $lte: now } },
            { $set: { nextCheck: now + 120000, lock: randomUUID() } }, { returnDocument: 'after' }),
        async checked(current, patch, additions = []) {
            // Changing the watched profile invalidates a request already in flight.
            const update = { $set: patch, $unset: { lock: '' } };
            if (additions.length) update.$push = { pending: { $each: additions } };
            const result = await watch.updateOne({
                _id: scope, generation: current.generation, lock: current.lock
            }, update);
            return result.matchedCount === 1;
        },
        async dismiss(key) {
            const result = await watch.updateOne({ _id: scope }, { $pull: { pending: { key } } });
            return result.modifiedCount === 1;
        }
    };
}

async function runDue({ store, readers, deliver, now, active, wait, report, complete }) {
    const job = await store.claim(now());
    if (!job) return;
    if (!job.ids) {
        job.ids = await readers.list();
        await store.change(job, { $set: { ids: job.ids } }, now());
    }
    while (job.next < job.ids.length) {
        if (!active()) {
            await store.change(job, { $set: { leaseUntil: 0, owner: null } }, now());
            return;
        }
        const reader = job.ids[job.next];
        // Database errors before reservation are safe to retry. After reservation a
        // crash may mean delivery succeeded, so never retry that reader automatically.
        const subscribed = await readers.has(reader);
        await store.change(job, { $inc: { next: 1 } }, now());
        job.next++;
        let outcome = 'skipped';
        if (subscribed) {
            try {
                await deliver(reader, job.entry);
                outcome = 'sent';
            } catch (error) {
                outcome = null;
                report(error);
            }
        }
        if (outcome) {
            await store.change(job, { $inc: { [outcome]: 1 } }, now());
            job[outcome]++;
        }
        if (subscribed) await wait(70);
    }
    const failed = job.ids.length - job.sent - job.skipped;
    await store.change(job, {
        $set: { state: 'done', failed, expires: new Date(now() + 7 * 86400000) },
        $unset: { ids: '', entry: '', owner: '' }
    }, now());
    await complete(job, failed);
}

module.exports = { createPublications, runDue };
