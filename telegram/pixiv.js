'use strict';

const { randomBytes, createHash } = require('node:crypto');
const { button, pageRows, taipei } = require('./content');

const validId = /^[1-9]\d{0,14}$/;
const site = 'https://www.pixiv.net';
const interval = 15 * 60000;
const limit = 2 * 1024 * 1024;
const label = s => typeof s === 'string' ? Array.from(s.replace(/\s+/g, ' ').trim()).slice(0, 80).join('') : '';

function authorId(input) {
    if (validId.test(input)) return input;
    try {
        const url = new URL(input);
        if (url.origin !== site || url.username || url.password) return;
        return /^\/(?:[a-z-]+\/)?users\/([1-9]\d{0,14})(?:\/|$)/i.exec(url.pathname)?.[1];
    } catch { return; }
}

function item(kind, id, title) {
    const url = kind === 'novel' ? site + '/novel/show.php?id=' + id : site + '/artworks/' + id;
    return { id: kind + ':' + id, title: label(title) || 'Pixiv ' + (kind === 'novel' ? '小說 ' : '作品 ') + id, url };
}

// Only publish canonical Pixiv links, never links to an arbitrary feed origin.
function fromLink(link, title) {
    try {
        const url = new URL(link);
        if (url.origin !== site || url.username || url.password) return;
        const path = url.pathname.replace(/^\/[a-z]{2}(?:-[a-z]{2})?\//i, '/');
        const id = url.searchParams.get('id');
        if (path === '/novel/show.php' && validId.test(id)) return item('novel', id, title);
        const art = /^\/artworks\/([1-9]\d{0,14})\/?$/.exec(path);
        if (art) return item('art', art[1], title);
    } catch { return; }
}

function parseFeed(text) {
    const { SaxesParser } = require('saxes');
    const parser = new SaxesParser();
    const items = new Map();
    let row, field, depth = 0, root, count = 0;
    parser.on('doctype', () => { throw Error('Unexpected DTD'); });
    parser.on('opentag', tag => {
        const name = tag.name.toLowerCase();
        if (++depth === 1) root = name;
        if (!row && (name === 'item' || name === 'entry')) {
            row = { depth, title: '', link: '', guid: '' };
            count++;
        } else if (row && depth === row.depth + 1 && ['link', 'title', 'guid'].includes(name)) {
            field = name;
            if (name === 'link' && tag.attributes.href && (!tag.attributes.rel || tag.attributes.rel === 'alternate')) {
                row.link = tag.attributes.href;
            }
        }
    });
    const collect = value => { if (row && field) row[field] += value; };
    parser.on('text', collect);
    parser.on('cdata', collect);
    parser.on('closetag', () => {
        if (row && depth === row.depth + 1) field = null;
        if (row && depth === row.depth) {
            const entry = fromLink(row.link.trim(), row.title) || fromLink(row.guid.trim(), row.title);
            if (entry) items.set(entry.id, entry);
            row = null;
        }
        depth--;
    });
    parser.write(text).close();
    if (!['rss', 'feed', 'rdf:rdf'].includes(root) || (count && !items.size)) throw Error('Invalid Pixiv feed');
    return [...items.values()];
}

async function download(url, request) {
    const response = await request(url, {
        signal: AbortSignal.timeout(12000), redirect: 'error',
        headers: { Accept: 'application/json, application/rss+xml, application/atom+xml, application/xml, text/xml' }
    });
    if (!response.ok || !response.body) {
        await response.body?.cancel();
        throw Object.assign(Error('Cannot read public works'), { code: response.status });
    }
    const parts = [];
    let size = 0;
    for await (const part of response.body) {
        if ((size += part.length) > limit) throw Error('Feed too large');
        parts.push(part);
    }
    return Buffer.concat(parts).toString('utf8');
}

async function profile(uid, known, request) {
    if (!validId.test(uid)) throw Error('Invalid Pixiv author');
    async function get(kind, ids = []) {
        const url = new URL(`${site}/ajax/user/${uid}/profile/${kind}`);
        for (const id of ids) url.searchParams.append('ids[]', id);
        if (kind === 'illusts') url.searchParams.set('work_category', 'illustManga');
        url.searchParams.set('lang', 'zh-tw');
        const result = JSON.parse(await download(url.href, request));
        if (result.error !== false || !result.body) throw Error('Invalid profile response');
        return result.body;
    }
    const all = await get('all');
    const keys = [];
    for (const name of ['novels', 'illusts', 'manga']) {
        const group = all[name];
        if (!group || typeof group !== 'object') throw Error('Missing work list');
        const kind = name === 'novels' ? 'novel' : 'art';
        for (const id of Object.keys(group)) {
            if (!validId.test(id)) throw Error('Invalid work ID');
            keys.push(kind + ':' + id);
        }
    }
    if (!known) return { seen: keys, updates: [] };
    const seen = new Set(known);
    const updates = [];
    for (const kind of ['novel', 'art']) {
        const ids = [...new Set(keys)].filter(key => key.startsWith(kind + ':') && !seen.has(key))
            .map(k => k.split(':')[1]).slice(0, 10);
        if (!ids.length) continue;
        const { works } = await get(kind === 'novel' ? 'novels' : 'illusts', ids);
        if (!works || typeof works !== 'object') throw Error('Invalid work details');
        for (const id of ids) {
            const data = works[id];
            if (!data || String(data.userId) !== uid || String(data.id) !== id) continue;
            seen.add(kind + ':' + id);
            if (Number(data.xRestrict) === 0 && data.isUnlisted !== true && data.title) {
                updates.push(item(kind, id, data.title));
            }
        }
    }
    return { seen: [...seen], updates };
}

async function scan(source, feed, known, request = fetch) {
    if (source !== 'feed') return profile(source, known, request);
    // The deployment owner supplies the URL. Telegram messages can never set it.
    const url = new URL(feed);
    if (url.protocol !== 'https:' || url.username || url.password) throw Error('Invalid feed URL');
    const entries = parseFeed(await download(url.href, request));
    const seen = new Set(known);
    const updates = known ? entries.filter(entry => !seen.has(entry.id)) : [];
    for (const entry of entries) seen.add(entry.id);
    return { seen: [...seen], updates };
}

async function checkPixiv({ store, feed, now, request, notify, report }) {
    const current = await store.claimCheck(now());
    if (!current) return;
    const source = current.source;
    const identity = source === 'feed' ? createHash('sha256').update(feed || '').digest('hex') : source;
    const known = current.identity === identity ? current.seen : undefined;
    let result;
    try {
        result = await scan(source, feed, known, request);
    } catch (error) {
        report(error);
        const failures = current.failures + 1;
        const delay = Math.min(6 * 3600000, interval * 2 ** Math.min(failures - 1, 5));
        const code = /^[45]\d\d$/.test(String(error.code)) ? 'HTTP ' + error.code : '連線或格式錯誤';
        const saved = await store.checked(current, { failures, error: code, nextCheck: now() + delay });
        if (saved && failures === 1) await notify(`Pixiv 檢查失敗（${code}）。已保留進度，稍後自動重試。用 /pixiv 查看狀態。`);
        return;
    }
    const additions = result.updates.map(entry => ({ ...entry, key: randomBytes(8).toString('hex') }));
    const saved = await store.checked(current, {
        identity, seen: result.seen, lastCheck: now(), nextCheck: now() + interval, failures: 0, error: ''
    }, additions);
    if (!saved) return;
    if (additions.length) await notify(`偵測到 ${additions.length} 則 Pixiv 更新，尚未通知讀者。`, true);
    else if (!known) await notify(`Pixiv 已記錄 ${result.seen.length} 部既有作品，之後只提醒新作品。`);
    else if (current.failures) await notify('Pixiv 檢查已恢復。');
}

function inbox(state, page, feed) {
    const usage = '\n/pixiv 作者編號或個人頁網址' + (feed ? '\n/pixiv feed 使用已設定的訂閱來源' : '') + '\n/pixiv off 停止追蹤';
    if (!state) return { text: '尚未追蹤 Pixiv。' + usage, rows: [] };
    const source = state.source === 'feed' ? '訂閱來源' : '作者 ' + state.source;
    const status = state.error ? `${state.error}，稍後重試` : state.lastCheck ? '上次成功 ' + taipei(state.lastCheck) : '準備首次檢查';
    const items = state.pending.slice().reverse();
    const index = Math.max(0, Math.min(page, items.length - 1));
    const entry = items[index];
    const title = `Pixiv · ${source}\n${status}\n`;
    if (!entry) return { text: title + '目前沒有待處理作品。' + usage, rows: [] };
    return {
        text: title + `待處理 ${index + 1} / ${items.length}\n\n${entry.title}\n${entry.url}` + usage,
        rows: [
            [button('建立公告預覽', 'pv:preview:' + entry.key), button('加入目錄', 'pv:save:' + entry.key)],
            [button('移出待處理', 'pv:skip:' + entry.key)],
            ...pageRows(index, index + 1 < items.length, 'pixiv:')
        ]
    };
}

module.exports = { authorId, parseFeed, scan, checkPixiv, inbox };
