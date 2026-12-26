'use strict';

class LogError extends Error {}

// One queue per Discord channel/thread. No transcript or active session is cached.
function createLogStore({ trpgSessionLogCollection: sessions, trpgLogStateCollection: states,
    trpgLogEntryCollection: entries }) {
    const queues = new Map();
    let indexes;
    function ensureIndexes() {
        if (!indexes) {
            indexes = Promise.all([
                sessions.createIndex({ guildId: 1, channelId: 1, logName: 1 },
                    { unique: true, partialFilterExpression: { channelId: { $exists: true } } }),
                entries.createIndex({ sessionId: 1, sequence: 1 })
            ]).catch(error => { indexes = null; throw error; });
        }
        return indexes;
    }

    function ordered(scope, ready, work) {
        const { guildId, channelId } = scope;
        if (!guildId || !channelId) throw new LogError('無法辨識日誌頻道。');
        const key = guildId + ':' + channelId;
        const previous = queues.get(key) || Promise.resolve();
        // Wait for both the preceding operation and the Discord reply. A rejected
        // reply must not let later operations overtake a pending write.
        const task = Promise.allSettled([previous, ready]).then(async ([, reply]) => {
            if (reply.status === 'rejected') throw reply.reason;
            await ensureIndexes();
            return work(key, reply.value);
        });
        // A failed write must not break subsequent operations.
        const cleanup = () => { if (queues.get(key) === tail) queues.delete(key); };
        const tail = task.then(cleanup, cleanup);
        queues.set(key, tail);
        return task;
    }

    function append(scope, pending) {
        return ordered(scope, pending, async (key, entry) => {
            if (!entry) return;
            // Reserve a sequence and get the active session together. No upsert for chat.
            const state = await states.findOneAndUpdate(
                { _id: key, isLogging: true }, { $inc: { sequence: 1 } },
                { returnDocument: 'after', includeResultMetadata: false });
            if (!state?.sessionId) return;
            await entries.updateOne({ _id: entry.eventId }, {
                $setOnInsert: { ...entry, ...scope, sessionId: state.sessionId, sequence: state.sequence }
            }, { upsert: true });
        });
    }

    async function readSession(scope, session) {
        const records = await entries.find({ ...scope, sessionId: session._id }).sort({ sequence: 1 }).toArray();
        return { session, records };
    }

    function command(scope, action, logName, legacy = false, acknowledged) {
        return ordered(scope, acknowledged, async key => {
            if (legacy && !['list', 'get', 'stat', 'export'].includes(action)) {
                throw new LogError('舊版日誌僅供查閱。');
            }
            const filter = legacy ? { guildId: scope.guildId, channelId: { $exists: false } } : scope;
            const state = legacy ? null : await states.findOne({ _id: key });
            if (action === 'list') {
                const logs = await sessions.find(filter, { projection: { logName: 1, createdAt: 1 } })
                    .sort({ createdAt: -1 }).toArray();
                return { logs, state };
            }
            if (action === 'new') {
                if (!logName || logName.length > 100 || /[\r\n]/.test(logName)) {
                    throw new LogError('請使用 1 到 100 字的單行日誌名稱。');
                }
                if (state?.sessionId) throw new LogError('本頻道已有日誌，請先用 /log halt 或 /log end 結束。');
                const session = { ...scope, logName, createdAt: new Date() };
                let result;
                try {
                    result = await sessions.insertOne(session);
                } catch (error) {
                    if (error.code === 11000) throw new LogError('本頻道已有同名日誌，可使用 /log on 繼續。');
                    throw error;
                }
                await activate(key, scope, result.insertedId, logName);
                return { name: logName };
            }
            if (['off', 'halt', 'end'].includes(action)) {
                if (!state?.sessionId) throw new LogError('本頻道沒有使用中的日誌。');
                if (action === 'off' && !state.isLogging) throw new LogError('日誌已暫停。');
                const session = await sessions.findOne({ ...scope, _id: state.sessionId });
                if (!session) throw new LogError('找不到使用中的日誌。');
                const changes = action === 'off' ? { isLogging: false } :
                    { isLogging: false, currentLogName: null, sessionId: null };
                await states.updateOne({ _id: key, sessionId: state.sessionId }, { $set: changes });
                if (action !== 'off') {
                    session.endedAt = new Date();
                    await sessions.updateOne({ ...scope, _id: session._id }, { $set: { endedAt: session.endedAt } });
                }
                if (action === 'end') return readSession(scope, session);
                return { name: session.logName };
            }

            const name = logName || (['stat', 'on'].includes(action) && state?.currentLogName);
            if (!name) throw new LogError('請指定日誌名稱。');
            const session = await sessions.findOne({ ...filter, logName: name });
            if (!session) throw new LogError(legacy ? '找不到這份舊版日誌。' : '本頻道沒有這份日誌。');
            if (legacy) return { session, legacy: true };
            const query = { ...scope, sessionId: session._id };
            switch (action) {
                case 'on':
                    if (state?.currentLogName === name && state.isLogging) throw new LogError('這份日誌已在記錄中。');
                    await activate(key, scope, session._id, name);
                    await sessions.updateOne({ ...scope, _id: session._id }, { $unset: { endedAt: '' } });
                    return { name };
                case 'del':
                    if (state?.currentLogName === name) throw new LogError('刪除前請先結束目前日誌。');
                    await entries.deleteMany(query);
                    await sessions.deleteOne({ ...scope, _id: session._id });
                    return { name };
                case 'stat': {
                    const counts = { critical: 0, extreme: 0, hard: 0, success: 0, failure: 0, fumble: 0 };
                    const checks = entries.find({ ...query, type: 'check', command: 'ra' }, { projection: { result: 1 } });
                    for await (const row of checks) {
                        if (Object.hasOwn(counts, row.result)) counts[row.result]++;
                    }
                    return { name, counts };
                }
                case 'get':
                case 'export':
                    return readSession(scope, session);
                default:
                    throw new LogError('未知的日誌指令。');
            }
        });
    }

    function activate(key, scope, sessionId, name) {
        return states.updateOne({ _id: key }, {
            $set: { ...scope, sessionId, currentLogName: name, isLogging: true }
        }, { upsert: true });
    }

    return { append, command };
}

module.exports = { createLogStore, LogError };
