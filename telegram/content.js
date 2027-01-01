'use strict';

const button = (text, callback_data) => ({ text, callback_data });
const keyboard = rows => ({
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: rows }
});

function readingUrl(raw) {
    if (!/^https?:\/\/[^\s\\]+$/i.test(raw)) throw Error('Invalid URL');
    const url = new URL(raw);
    if (url.username || url.password || url.href.length > 2048) throw Error('Invalid URL');
    return url.href;
}

function notice(content, photo) {
    const lines = content.trim().split(/\r?\n/);
    const last = lines.at(-1).trim();
    const rows = [];
    if (/^https?:\/\//i.test(last)) {
        rows.push([{ text: '📖 閱讀最新章節', url: readingUrl(last) }]);
        lines.pop();
    }
    const body = lines.join('\n').trim();
    if (!body || body.length > (photo ? 900 : 3800)) throw Error('Invalid length');
    if (photo && !/^[A-Za-z0-9_-]{1,512}$/.test(photo)) throw Error('Invalid photo ID');
    return { text: '📚 作品更新\n\n' + body, rows, ...(photo && { photo }) };
}

function work(input) {
    const [title, link, ...rest] = input.trim().split(/\r?\n/).map(line => line.trim());
    const description = rest.join('\n').trim();
    if (!title || title.length > 80 || description.length > 300) throw Error('Invalid book');
    return { title, url: readingUrl(link), description };
}

// All future Taiwan calendar times use UTC+8. Round-trip to reject impossible dates.
const taipei = ms => new Date(ms + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ');
function schedule(input, now) {
    const match = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2})\s+([\s\S]+)$/.exec(input);
    if (!match) throw Error('Invalid schedule');
    const due = Date.parse(match[1].replace(' ', 'T') + ':00+08:00');
    if (!Number.isFinite(due) || due <= now || taipei(due) !== match[1]) throw Error('Invalid date');
    return { due, content: match[2] };
}

function pageRows(page, more, prefix) {
    const row = [];
    if (page) row.push(button('‹ 上一頁', prefix + (page - 1)));
    if (more) row.push(button('下一頁 ›', prefix + (page + 1)));
    return row.length ? [row] : [];
}

function catalog(items, page) {
    const books = items.slice(0, 5);
    const lines = books.map((book, i) => `${page * 5 + i + 1}. ${book.title}${book.description ? '\n' + book.description : ''}`);
    const rows = books.map((book, i) => [{
        text: `📖 ${page * 5 + i + 1}. ${Array.from(book.title).slice(0, 35).join('')}`, url: book.url
    }]);
    return {
        text: `📚 作品目錄 · 第 ${page + 1} 頁\n\n` + (lines.join('\n\n') || '這一頁還沒有作品。'),
        rows: [...rows, ...pageRows(page, items.length > 5, 'works:'), [button('回到選單', 'menu')]]
    };
}

function jobList(items, page) {
    const jobs = items.slice(0, 5);
    const lines = jobs.map(job => `${taipei(job.due)}　${job.entry.photo ? '🖼 ' : ''}${job.entry.text.split('\n')[2].slice(0, 60)}`);
    const rows = jobs.map((job, i) => [button(`取消第 ${i + 1} 則 · ${taipei(job.due)}`, 'unschedule:' + job.key)]);
    return {
        text: `⏰ 待發布 · 台灣時間 · 第 ${page + 1} 頁\n\n` + (lines.map((s, i) => `${i + 1}. ${s}`).join('\n\n') || '目前沒有待發布的通知。'),
        rows: [...rows, ...pageRows(page, items.length > 5, 'jobs:'), [button('回到選單', 'menu')]]
    };
}

module.exports = { button, keyboard, readingUrl, notice, work, schedule, taipei, catalog, jobList, pageRows };
