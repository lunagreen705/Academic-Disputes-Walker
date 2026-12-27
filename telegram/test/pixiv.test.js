'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { scan, parseFeed, authorId, checkPixiv, inbox } = require('../pixiv');

test('RSS and Atom accept only canonical Pixiv work links, no DTD or deceptive hosts', () => {
    const rss = '<rss><channel>' +
        '<item><title><![CDATA[開頭 & 結尾]]></title><link>https://www.pixiv.net/novel/show.php?id=12&amp;ref=a</link></item>' +
        '<item><link>https://www.pixiv.net.fake.com/artworks/9</link></item>' +
        '<item><link>https://www.pixiv.net/artworks/7</link></item>' +
        '<item><link>https://www.pixiv.net/en/artworks/7</link></item>' +
        '</channel></rss>';
    const items = parseFeed(rss);
    assert.deepEqual(items.map(i => i.id), ['novel:12', 'art:7']);
    assert.equal(items[0].title, '開頭 & 結尾');
    assert.equal(items[0].url, 'https://www.pixiv.net/novel/show.php?id=12');
    assert.equal(parseFeed('<feed><entry><link href="https://www.pixiv.net/artworks/42"/></entry></feed>')[0].id, 'art:42');
    assert.throws(() => parseFeed('<html></html>'));
    assert.throws(() => parseFeed('<!DOCTYPE rss><rss/>'));
    assert.throws(() => parseFeed('<rss><item><link>https://example.com/</link></item></rss>'));
    assert.equal(authorId('https://www.pixiv.net/en/users/67/novels'), '67');
    assert.equal(authorId('https://www.pixiv.net.bad.example/users/67'), undefined);
});

test('public profile starts silently, then matches author, content visibility and work type', async () => {
    const all = { novels: { 11: null }, manga: {}, illusts: {} };
    const calls = [];
    const request = async (url, opts) => {
        assert.equal(opts.redirect, 'error');
        const req = new URL(url);
        assert.equal(req.origin, 'https://www.pixiv.net');
        const kind = req.pathname.split('/').at(-1);
        calls.push(kind);
        const works = {};
        for (const id of req.searchParams.getAll('ids[]')) {
            works[id] = { id, userId: id === '15' ? '999' : '42', title: '第' + id + '話', xRestrict: id === '14' ? 1 : 0 };
        }
        return Response.json({ error: false, body: kind === 'all' ? all : { works } });
    };
    const baseline = await scan('42', null, undefined, request);
    assert.deepEqual(baseline, { seen: ['novel:11'], updates: [] });
    assert.deepEqual(calls, ['all']);
    all.novels = { 11: null, 12: null, 14: null, 15: null };
    all.illusts = { 9: null };
    const next = await scan('42', null, baseline.seen, request);
    assert.deepEqual(next.updates.map(x => x.id), ['novel:12', 'art:9']);
    assert.equal(next.updates[0].title, '第12話');
    assert.deepEqual((await scan('42', null, next.seen, request)).updates, []);
    await assert.rejects(scan('42', null, undefined, async () => Response.json({ error: false, body: {} })));
});

test('failed checks preserve progress, do not spam, recover once and never broadcast to readers', async () => {
    let time = 0, down = false, count = 1;
    const state = { source: 'feed', failures: 0, pending: [] };
    const notes = [];
    const run = () => checkPixiv({
        now: () => time, feed: 'https://example.org/feed', report() {},
        store: {
            claimCheck: async () => state,
            checked: async (_, patch, additions = []) => {
                Object.assign(state, patch);
                state.pending.push(...additions);
                return true;
            }
        },
        request: async () => down ? new Response('', { status: 403 }) : new Response(
            '<rss><channel>' + Array.from({ length: count }, (_, i) =>
                `<item><title>第${i + 1}話</title><link>https://www.pixiv.net/novel/show.php?id=${i + 1}</link></item>`
            ).join('') + '</channel></rss>'
        ),
        notify: async text => notes.push(text)
    });
    await run();
    assert.deepEqual(state.pending, []);
    time += 900000;
    down = true;
    await run();
    await run();
    assert.equal(notes.length, 2);
    assert.match(notes[1], /403/);
    assert.deepEqual(state.seen, ['novel:1']);
    down = false;
    count = 3;
    await run();
    await run();
    assert.equal(state.pending.length, 2);
    assert.equal(notes.length, 3);
    assert.equal(state.failures, 0);
    const first = inbox(state, 0, true);
    assert.match(first.text, /第3話/);
    assert.ok(first.rows.flat().every(b => Buffer.byteLength(b.callback_data) <= 64));
    await assert.rejects(scan('feed', 'http://localhost/feed', [], async () => assert.fail('must use HTTPS')));
});
