'use strict';

const { buildCanvas } = require('../../web/trpg/build');
const { createHash, randomBytes } = require('node:crypto');
const { LogError } = require('./logStore');
const { validImage, imageId } = require('./logMedia');

const digest = token => createHash('sha256').update(token).digest('hex');

function httpsOrigin(value) {
    try {
        const url = new URL(value);
        if (url.protocol === 'https:' && !url.username && !url.password && url.href === url.origin + '/') {
            return url.origin;
        }
    } catch { /* No public HTTPS endpoint. Keep offline exports available. */ }
    return null;
}

function checkCount(records) {
    if (records.length > 20000) throw new LogError('畫布一次可讀取 20,000 筆，請指定 part 分場取得或用 /log export 改選 HTML。');
}

// Whitelist fields. In particular, omit Discord IDs, internal event data and private notes.
function documentFor({ session, records }, offline = false) {
    checkCount(records);
    const parts = new Map((session.parts || []).map(p => [p.number, p.title]));
    const entries = records.filter(r => r.type !== 'note').map(row => ({
        id: String(row.sequence), at: new Date(row.at).toISOString(), author: row.type === 'narrate' ? '旁白' : row.authorName,
        type: row.type === 'mark' ? 'bookmark' : row.type, text: row.text, part: row.part || 0, chapter: parts.get(row.part) || '未分場紀錄',
        command: row.command, result: typeof row.result === 'string' ? row.result : undefined,
        images: (row.images || []).map(image => {
            const { id, name, spoiler, width, height, mime } = image;
            const available = validImage(image) && (!offline || !!image.bytes);
            const dataUrl = offline && available ? `data:${mime};base64,${image.bytes.toString('base64')}` : undefined;
            // The canvas requires positive dimensions even for a missing-image placeholder.
            return { id, name, spoiler, width: width || 1, height: height || 1, mime, available, dataUrl };
        })
    }));
    return { version: 1, name: session.logName, entries };
}

function readCanvas(origin = process.env.TRPG_PUBLIC_BASE_URL) {
    if (!httpsOrigin(origin)) return null;
    try {
        return buildCanvas();
    } catch (error) {
        console.warn('[TRPG] 畫布載入失敗，改用私人檔案匯出。', error.code || error.name);
        return null;
    }
}

function createShares(collections, { origin = process.env.TRPG_PUBLIC_BASE_URL, now = Date.now, canvas } = {}) {
    const { trpgLogShareCollection: grants, trpgSessionLogCollection: sessions,
        trpgLogEntryCollection: entries } = collections;
    const base = httpsOrigin(origin);
    if (!base || !grants || !canvas) return null;
    let index;
    async function issue({ session, records, part }, includeOoc) {
        checkCount(records);
        index ??= grants.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 })
            .catch(e => { index = null; throw e; });
        await index;
        const token = randomBytes(32).toString('base64url');
        const { guildId, channelId, _id: sessionId, linkVersion = 0 } = session;
        const expiresAt = new Date(now() + 7 * 86400000);
        await grants.insertOne({
            _id: digest(token), guildId, channelId, sessionId, linkVersion, expiresAt,
            lastSequence: records.at(-1)?.sequence ?? 0, part: part || 0, includeOoc: !!includeOoc
        });
        const url = `${base}/trpg/#/log/${token}`;
        return { content: `📖 ${session.logName} · 持有連結者皆可閱讀這次選取的團錄與圖片，7 天後失效。可用 /log revoke 提前撤銷。\n<${url}>` };
    }

    async function resolve(token, id) {
        if (!/^[A-Za-z0-9_-]{43}$/.test(token) || (id !== undefined && !imageId.test(id))) return;
        const grant = await grants.findOne({ _id: digest(token) });
        if (!grant || !(grant.expiresAt > now())) return;
        const { guildId, channelId, sessionId, lastSequence, part, includeOoc } = grant;
        const session = await sessions.findOne({ guildId, channelId, _id: sessionId, deletedAt: { $exists: false } });
        if (!session || (session.linkVersion || 0) !== grant.linkVersion) return;
        const query = { guildId, channelId, sessionId, sequence: { $lte: lastSequence },
            type: { $nin: includeOoc ? ['note'] : ['note', 'ooc'] } };
        if (part) query.part = part;
        if (id !== undefined) {
            // Always apply the transcript's visibility filters, even with a known image ID.
            const key = 'imageData.' + id;
            const row = await entries.findOne({ ...query, 'images.id': id },
                { projection: { images: 1, [key]: 1 } });
            const image = row?.images?.find(item => item.id === id && validImage(item));
            if (!image || !row.imageData?.[id]) return;
            return { type: image.mime, body: Buffer.from(row.imageData[id], 'base64') };
        }
        const projection = { imageData: 0, results: 0, groups: 0, candidates: 0 };
        const records = await entries.find(query, { projection }).sort({ sequence: 1 }).toArray();
        return { type: 'application/json', body: { ...documentFor({ session, records }), expiresAt: grant.expiresAt } };
    }
    return { issue, resolve };
}

// Serve the same editor shell to everyone. Private data is only returned through authenticated calls.
const { createCharacterAuth } = require('./characterAuth');
function registerEditor(app, origin = process.env.TRPG_PUBLIC_BASE_URL, current) {
    const base = httpsOrigin(origin);
    if (!base) return null;
    const path = '/trpg/character/';
    let page;
    try {
        const online = typeof current === 'function' && typeof app.post === 'function';
        page = require('../../web/trpg/character/build').build({}, { online });
        if (online) require('./characterRoutes').registerCharacterRoutes(app,base,current);
    } catch (error) {
        console.warn('[TRPG] 調查員手冊載入失敗。', error.code || error.name);
        return null;
    }
    app.get(path, (_req, res) => {
        res.set({ 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'" });
        return res.type('text/html').send(page);
    });
    return base + path;
}

function registerRoutes(app, current, { canvas, origin = process.env.TRPG_PUBLIC_BASE_URL } = {}) {
    const allowedOrigin = httpsOrigin(origin);
    if (!allowedOrigin || !canvas) return;
    app.get('/trpg/', (_req, res) => {
        res.set({ 'Cache-Control': 'no-cache', 'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "frame-ancestors 'none'" });
        return res.type('text/html').send(canvas);
    });
    async function serve(req, res) {
        res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', Vary: 'Origin' });
        const origin = req.get('Origin');
        if (origin && origin !== allowedOrigin) return res.sendStatus(403);
        if (origin) res.set({ 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'Authorization',
            'Access-Control-Allow-Methods': 'GET, OPTIONS' });
        if (req.method === 'OPTIONS') return res.status(204).end();
        const auth = /^Bearer ([\w-]{43})$/.exec(req.get('Authorization') || '');
        if (!auth) return res.sendStatus(401);
        try {
            const result = await current()?.resolve(auth[1], req.params.id);
            if (!result) return res.sendStatus(404);
            return res.type(result.type).send(result.body);
        } catch {
            return res.sendStatus(503);
        }
    }
    for (const path of ['/api/trpg/v1/log', '/api/trpg/v1/images/:id']) {
        app.options(path, serve);
        app.get(path, serve);
    }
}

module.exports = { createCharacterAuth, registerEditor, createShares, registerRoutes, readCanvas, documentFor };
