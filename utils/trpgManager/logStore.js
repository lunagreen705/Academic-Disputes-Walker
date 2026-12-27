'use strict';

const { createJournal } = require('./logRetry');
const { summarize } = require('./logReport');

class LogError extends Error {}

function validName(name) {
    if (!name?.trim() || name.length > 100 || /[\r\n]/.test(name)) {
        throw new LogError('請使用 1 到 100 字的單行日誌名稱。');
    }
    return name.trim();
}

function createLogStore({ trpgSessionLogCollection: sessions, trpgLogStateCollection: states,
    trpgLogEntryCollection: entries }, { journal = createJournal(null), now = () => new Date() } = {}) {
    const queues = new Map();
    // Retain only confirmed activity and settings for the current bot process.
    const known = new Map();
    // A miss is only a hint for append. Commands always re-read durable state.
    const idle = new Map();
    const maxIdle = 4096;
    let indexes;
    const rules = new Map();
    let timer, loading;
    async function ensureIndexes() {
        if (!indexes) {
            indexes = Promise.all([
                sessions.createIndex({ guildId: 1, channelId: 1, logName: 1 },
                    { unique: true, partialFilterExpression: { channelId: { $exists: true } } }),
                entries.createIndex({ sessionId: 1, sequence: 1 }),
                entries.createIndex({ 'images.id': 1 }, { sparse: true })
            ]).catch(error => { indexes = null; throw error; });
        }
        return indexes;
    }

    function ordered(scope, ready, work) {
        const { guildId, channelId } = scope;
        if (!guildId || !channelId) throw new LogError('無法辨識日誌頻道。');
        const key = guildId + ':' + channelId;
        const previous = queues.get(key) || Promise.resolve();
        const task = Promise.allSettled([previous, ready]).then(async ([, reply]) => {
            if (reply.status === 'rejected') throw reply.reason;
            return work(key, reply.value);
        });
        const cleanup = () => { if (queues.get(key) === tail) queues.delete(key); };
        const tail = task.then(cleanup, cleanup);
        queues.set(key, tail);
        return task;
    }

    function remember(key, state) {
        idle.delete(key);
        if (!state) {
            if (idle.size >= maxIdle) idle.delete(idle.keys().next().value);
            idle.set(key, Number(now()) + 60000);
        }
        if (state?.rule) rules.set(key, state.rule);
        else rules.delete(key);
        if (state?.sessionId || state?.rule || state?.kpRoleId || state?.outputId) known.set(key, state);
        else known.delete(key);
        return state;
    }

    async function readState(key) {
        return remember(key, await states.findOne({ _id: key }));
    }

    async function changeState(key, state, changes) {
        const filter = state?.sessionId ? { _id: key, sessionId: state.sessionId } : { _id: key };
        try {
            const result = await states.updateOne(filter, { $set: changes }, { upsert: !state?.sessionId });
            if (!result.matchedCount && !result.upsertedCount) throw new LogError('日誌狀態已變更，請用 /log status 確認。');
        } catch (error) {
            // A timed-out pause may have committed. Do not trust the previous recording flag.
            idle.delete(key);
            known.delete(key);
            throw error;
        }
        return remember(key, { ...state, ...changes });
    }

    async function write(scope, key, state, row) {
        // Re-read the actual BSON ID from state on restart. Never replay into another log.
        if (String(state?.sessionId) !== row.session) throw new LogError('待補寫的場次不符，已停止補寫。');
        const reserved = await states.findOneAndUpdate(
            { _id: key, sessionId: state.sessionId }, { $inc: { sequence: 1 } },
            { returnDocument: 'after', includeResultMetadata: false });
        if (!reserved) throw new LogError('場次已變更，未寫入其他日誌。');
        const event = row.event;
        await entries.updateOne({ _id: event.eventId }, {
            $setOnInsert: { ...event, at: new Date(event.at), ...scope,
                sessionId: state.sessionId, sequence: reserved.sequence }
        }, { upsert: true });
    }

    async function flush(scope, key, state) {
        if (journal.blocked(key)) throw new LogError('待補寫檔案損壞，請通知 Bot 管理員。');
        const rows = journal.rows(key);
        let done = 0;
        try {
            for (const row of rows) {
                await write(scope, key, state, row);
                done++;
            }
        } finally {
            if (done) journal.save(key, rows.slice(done));
        }
        return done;
    }

    async function capture(scope, key, state, entry) {
        const row = { session: String(state.sessionId), event: { ...entry, part: state.part || 0 } };
        const rows = journal.rows(key);
        if (!rows.length && !journal.blocked(key)) {
            try {
                await write(scope, key, state, row);
                return { pending: 0 };
            } catch (error) {
                console.error('[TRPG] 寫入失敗，已排入補寫', error.code || error.name);
            }
        }
        if (!rows.some(item => item.event.eventId === entry.eventId)) journal.save(key, [...rows, row]);
        return { pending: journal.rows(key).length, first: rows.length === 0,
            volatile: journal.volatile(key) || journal.blocked(key) };
    }

    function append(scope, pending) {
        return ordered(scope, pending, async (key, entry) => {
            if (!entry) return;
            if (idle.has(key)) {
                if (idle.get(key) > Number(now())) return;
                idle.delete(key);
            }
            const state = known.get(key) || await readState(key);
            if (!state?.isLogging || !state.sessionId) return;
            // Delay attachment downloads until the queue confirms this message belongs to a log.
            const value = typeof entry === 'function' ? await entry() : entry;
            if (value) return capture(scope, key, state, value);
        });
    }

    async function retryAll() {
        await Promise.all(journal.keys().map(key => {
            const [guildId, channelId] = key.split(':');
            const scope = { guildId, channelId };
            return ordered(scope, null, async () => flush(scope, key, await readState(key)))
                .catch(error => console.error('[TRPG] 補寫未完成', error.code || error.name));
        }));
    }

    async function readSession(scope, session, options, action) {
        const query = { ...scope, sessionId: session._id };
        if (action === 'parts') query.type = 'mark';
        else if (action === 'notes') Object.assign(query, { type: 'note', authorId: options.authorId });
        else query.type = { $ne: 'note' };
        if (options.part) {
            if (!session.parts?.some(p => p.number === options.part)) throw new LogError('找不到這一場。');
            query.part = options.part;
        }
        const records = [];
        const needle = options.keyword?.trim().toLowerCase();
        if (action === 'search' && !needle) throw new LogError('請指定搜尋文字。');
        // The display text contains the full roll breakdown. Skip raw dice arrays on reads.
        const projection = { results: 0, groups: 0, candidates: 0, imageData: 0 };
        if (action === 'stat') projection.text = 0;
        for await (const row of entries.find(query, { projection }).sort({ sequence: 1 })) {
            if (row.type === 'note' && (action !== 'notes' || row.authorId !== options.authorId)) continue;
            if (row.type === 'ooc' && !options.includeOoc) continue;
            if (action === 'search' && !row.text.toLowerCase().includes(needle)) continue;
            records.push(row);
        }
        return { session, records, part: options.part };
    }

    function command(scope, action, logName, legacy = false, acknowledged, options = {}) {
        return ordered(scope, acknowledged, async key => {
            if (legacy && !['list', 'get', 'stat', 'export'].includes(action)) throw new LogError('舊版日誌僅供查閱。');
            let state, offline = false;
            if (!legacy) {
                try { state = await readState(key); }
                catch (error) {
                    if (action !== 'status') throw error;
                    offline = true;
                    state = known.get(key);
                }
            }
            options.authorize?.(state);
            const pending = journal.rows(key).length;
            const health = { state, pending, offline, volatile: journal.volatile(key), blocked: journal.blocked(key) };
            if (action === 'status') return health;
            if (action === 'retry') return { count: await flush(scope, key, state) };
            await ensureIndexes();
            const filter = legacy ? { guildId: scope.guildId, channelId: { $exists: false } } : scope;
            const live = legacy ? filter : { ...filter, deletedAt: { $exists: false } };
            if (action === 'list' || action === 'trash') {
                const query = action === 'trash' ? { ...scope, deletedAt: { $exists: true } } : live;
                const logs = await sessions.find(query, { projection: { logName: 1, createdAt: 1 } })
                    .sort({ createdAt: -1 }).toArray();
                return { ...health, logs };
            }
            if (action === 'config') {
                const settings = { ...scope };
                for (const field of ['rule', 'kpRoleId', 'outputId']) {
                    if (options.settings?.[field] !== undefined) settings[field] = options.settings[field];
                }
                return { ...health, state: await changeState(key, state, settings) };
            }
            if (!legacy && (pending || health.blocked) && !['off', 'revoke', 'mark', 'note', 'npc', 'narrate'].includes(action)) {
                throw new LogError('仍有資料待補寫，請先用 /log retry。可先用 /log off 暫停。');
            }
            if (['mark', 'note', 'npc', 'narrate'].includes(action)) {
                if (!state?.isLogging) throw new LogError('請先開始或繼續記錄。');
                if (!options.event?.text?.trim()) throw new LogError('請填入內容。');
                if (action !== 'note') await options.announce?.(options.event.text);
                return capture(scope, key, state, options.event);
            }
            if (action === 'new' || action === 'on') {
                const name = validName(logName || (action === 'on' && state?.currentLogName) || '');
                if (state?.sessionId && (action === 'new' || state.currentLogName !== name)) {
                    throw new LogError('本頻道已有日誌，請先用 /log halt 或 /log end 結束。');
                }
                if (state?.isLogging) throw new LogError('這份日誌已在記錄中。');
                let session = await sessions.findOne({ ...scope, logName: name });
                if (action === 'new' && session) throw new LogError('本頻道已有同名日誌，請續錄或先從回收桶復原。');
                if (action === 'on' && (!session || session.deletedAt)) throw new LogError('本頻道沒有這份日誌。');
                const part = (session?.parts?.length || 0) + 1;
                const title = options.chapter ? validName(options.chapter) : '第 ' + part + ' 場';
                // No activation or session creation until the public notice succeeds.
                await options.announce?.(`📖 ${action === 'new' ? '開始' : '繼續'}記錄「${name}」 · ${title}。記錄期間將保存文字及圖片附件。`);
                const startedAt = now();
                const parts = session?.parts || [];
                // Recover an interrupted activation or finalization without double-counting an open interval.
                const last = parts.at(-1);
                if (last && !last.endedAt) last.interrupted = true;
                parts.push({ number: part, title, startedAt });
                if (session) {
                    const updated = await sessions.updateOne({ ...live, _id: session._id }, { $set: { parts }, $unset: { endedAt: '' } });
                    if (!updated.matchedCount) throw new LogError('日誌已變更，請重新確認。');
                } else {
                    session = { ...scope, logName: name, createdAt: startedAt, parts };
                    const added = await sessions.insertOne(session);
                    session._id = added.insertedId;
                }
                const active = { ...scope, sessionId: session._id, currentLogName: name, isLogging: true, part };
                await changeState(key, state, active);
                return { name };
            }
            if (['off', 'halt', 'end'].includes(action)) {
                if (!state?.sessionId) throw new LogError('本頻道沒有使用中的日誌。');
                if (action === 'off' && !state.isLogging) throw new LogError('日誌已暫停。');
                const session = await sessions.findOne({ ...live, _id: state.sessionId });
                if (!session) throw new LogError('找不到使用中的日誌。');
                const changes = action === 'off' ? { isLogging: false } :
                    { isLogging: false, currentLogName: null, sessionId: null, part: null };
                await changeState(key, state, changes);
                const endedAt = now();
                const parts = session.parts || [];
                const last = parts.at(-1);
                if (last && !last.endedAt) last.endedAt = endedAt;
                const fields = action === 'off' ? { parts } : { parts, endedAt };
                await sessions.updateOne({ ...scope, _id: session._id }, { $set: fields });
                if (action === 'end') {
                    const data = await readSession(scope, { ...session, ...fields }, options, action);
                    return { ...data, outputId: state.outputId };
                }
                return { name: session.logName };
            }

            const name = logName || state?.currentLogName;
            if (!name) throw new LogError('請指定日誌名稱。');
            const query = action === 'restore' ? { ...scope, deletedAt: { $exists: true } } : live;
            const session = await sessions.findOne({ ...query, logName: name });
            if (!session) throw new LogError(legacy ? '找不到這份舊版日誌。' : '本頻道沒有這份日誌。');
            if (legacy) return { session, legacy: true };
            const id = { ...scope, _id: session._id };
            if (['del', 'rename'].includes(action) && (state?.currentLogName === name || !session.endedAt)) {
                throw new LogError('請先結束日誌。');
            }
            switch (action) {
                case 'revoke':
                    await sessions.updateOne(id, { $inc: { linkVersion: 1 } });
                    return { name };
                case 'del':
                    if (!options.confirm) throw new LogError('請用 /log del 並設定 confirm:true 確認移至回收桶。');
                    await sessions.updateOne(id, { $set: { deletedAt: now() }, $inc: { linkVersion: 1 } });
                    return { name };
                case 'restore':
                    await sessions.updateOne(id, { $unset: { deletedAt: '' } });
                    return { name };
                case 'rename': {
                    const newName = validName(options.newName);
                    if (await sessions.findOne({ ...scope, logName: newName })) throw new LogError('本頻道已有同名日誌。');
                    await sessions.updateOne(id, { $set: { logName: newName } });
                    return { name: newName };
                }
                case 'merge': {
                    const other = await sessions.findOne({ ...live, logName: options.other });
                    if (!other || other.logName === name) throw new LogError('請選本頻道兩份不同的日誌。');
                    const first = await readSession(scope, session, options, action);
                    const second = await readSession(scope, other, options, action);
                    return { sections: [first, second], name: name + '＋' + other.logName };
                }
                case 'parts':
                case 'stat':
                case 'search':
                case 'notes':
                case 'get':
                case 'export': {
                    const data = await readSession(scope, session, options, action);
                    if (action === 'stat') return summarize(data, now());
                    return { ...data, outputId: state?.outputId };
                }
                default: throw new LogError('未知的日誌指令。');
            }
        });
    }

    function start(autoRetry = true) {
        loading = (async () => {
            for await (const row of states.find({ rule: { $exists: true } }, { projection: { rule: 1 } })) {
                if (!known.has(row._id)) rules.set(row._id, row.rule);
            }
        })().catch(() => console.error('[TRPG] 無法載入頻道房規'));
        if (!autoRetry) return;
        let busy = false;
        async function tick() {
            if (busy) return;
            busy = true;
            try { await retryAll(); }
            finally { busy = false; }
        }
        void tick();
        timer = setInterval(tick, 30000);
        timer.unref();
    }

    async function ruleFor(scope) {
        await loading;
        return rules.get(scope.guildId + ':' + scope.channelId) || 'original';
    }

    async function drain() {
        await loading;
        while (queues.size) await Promise.allSettled([...queues.values()]);
    }
    return { append, command, retryAll, start, ruleFor, drain, close: () => clearInterval(timer) };
}

module.exports = { createLogStore, LogError };
