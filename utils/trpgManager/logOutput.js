'use strict';

const { LogError } = require('./logStore');
const { documentFor } = require('./logWeb');
const { validImage } = require('./logMedia');
const { summarize, statistics, playtime } = require('./logReport');
const clock = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium', hour12: false
});
const time = date => clock.format(new Date(date));
const labels = { action: '動作', dialogue: '對話', ooc: '場外', mark: '書籤', narrate: '旁白', npc: 'NPC' };
const sections = data => data.sections || [data];
const title = data => data.name || data.session.logName;

function chapters({ session, records, part, legacy }) {
    if (legacy) return [{ title: '舊版日誌', rows: [], text: session.content || '' }];
    const parts = new Map((session.parts || []).filter(p => !part || p.number === part)
        .map(p => [p.number, { title: p.title === `第 ${p.number} 場` ? p.title : `第 ${p.number} 場　${p.title}`,
            text: time(p.startedAt) + ' — ' + (p.interrupted ? '時間不明' : p.endedAt ? time(p.endedAt) : '記錄中'), rows: [] }]));
    const original = { title: '未分場紀錄', text: time(session.createdAt), rows: [] };
    for (const row of records) {
        if (row.type !== 'note') (parts.get(row.part) || original).rows.push(row);
    }
    return [...(original.rows.length || !parts.size ? [original] : []), ...parts.values()];
}

function speaker(row) {
    const label = row.command ? '/' + row.command : labels[row.type];
    return row.authorName + (label ? ' · ' + label : '');
}

function imageText(image) {
    if (image.spoiler) return '[劇透圖片]';
    return `[${image.available ? '圖片' : '圖片無法讀取'}：${image.name}]`;
}

function transcript(data) {
    if (data.legacy) return data.session.content || '';
    const lines = [];
    for (const section of sections(data)) {
        lines.push(`--- ${section.session.logName} ---`);
        for (const group of chapters(section)) {
            lines.push(`${group.title}　${group.text}`);
            // Keep TXT round-trips compatible with legacy transcripts.
            for (const row of group.rows) {
                const text = [row.text, ...(row.images || []).map(imageText)].filter(Boolean).join('\n');
                lines.push(`[${time(row.at)}] ${speaker(row)}:\n${text}`);
            }
        }
        if (!section.part && section.session.endedAt) lines.push('--- 日誌結束於 ' + time(section.session.endedAt) + ' ---');
    }
    return lines.join('\n\n');
}

function partsList(data) {
    return chapters(data).map(group => [group.title + '　' + group.text,
        ...group.rows.map(row => '  ' + time(row.at) + '　' + row.text)].join('\n')).join('\n\n');
}

function matches(data) {
    return data.records.map(row => `[${time(row.at)}] ${row.part ? '第 ' + row.part + ' 場　' : ''}${speaker(row)}\n${row.text}`)
        .join('\n\n') || '沒有符合的紀錄。';
}

function file(name, ext, attachment) {
    const safe = name.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 90) || 'TRPG';
    return { files: [{ attachment, name: safe + ext }] };
}

function textFile(name, text) {
    return file(name, '.txt', Buffer.from(text, 'utf8'));
}

async function exportWord(data) {
    const { Document, Packer, Paragraph, TextRun, ImageRun, HeadingLevel } = require('docx');
    const children = [];
    function append(text) {
        for (const line of text.split(/\r?\n/)) children.push(new Paragraph({ text: line }));
    }
    for (const section of sections(data)) {
        children.push(new Paragraph({ heading: HeadingLevel.HEADING_1, text: section.session.logName }));
        for (const group of chapters(section)) {
            children.push(new Paragraph({ heading: HeadingLevel.HEADING_2, text: group.title }));
            append(group.text);
            for (const row of group.rows) {
                children.push(new Paragraph({ children: [
                    new TextRun({ text: `[${time(row.at)}] `, color: '64748B' }),
                    new TextRun({ text: speaker(row), bold: true, color: row.type === 'mark' ? 'A14A12' : '185654' })
                ], spacing: { before: 180 } }));
                append(row.text);
                for (const image of row.images || []) {
                    if (image.spoiler || !image.bytes) {
                        append(imageText(image));
                        continue;
                    }
                    const scale = Math.min(1, 575 / image.width, 720 / image.height);
                    const transformation = { width: Math.max(1, Math.round(scale * image.width)),
                        height: Math.max(1, Math.round(scale * image.height)) };
                    children.push(new Paragraph({ children: [new ImageRun({
                        type: image.mime === 'image/png' ? 'png' : 'jpg', data: image.bytes, transformation
                    })] }));
                }
            }
        }
    }
    const doc = new Document({ sections: [{ properties: {}, children }] });
    return file(title(data), '.docx', await Packer.toBuffer(doc));
}

function escape(text) {
    return String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
        .replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function picture(image) {
    if (!image.bytes) return `<p>${escape(imageText(image))}</p>`;
    const img = `<img loading="lazy" src="data:${image.mime};base64,${image.bytes.toString('base64')}" ` +
        `alt="${escape(image.spoiler ? '劇透圖片' : image.name)}">`;
    const figure = `<label class="picture"><input type="checkbox" aria-label="放大圖片">${img}</label>`;
    return image.spoiler ? `<details><summary>劇透圖片，點擊顯示</summary>${figure}</details>` : figure;
}

function identity(name) {
    let hue = 0;
    for (const ch of name) hue = (hue * 31 + ch.codePointAt(0)) % 360;
    return `<span class="avatar" aria-hidden="true" style="background:hsl(${hue},45%,32%)">${escape([...name][0] || '?')}</span>`;
}

function html(data) {
    const nav = [], body = [];
    let id = 0;
    function anchor(text) {
        const name = 'entry-' + ++id;
        nav.push(`<a href="#${name}">${escape(text)}</a>`);
        return name;
    }
    for (const section of sections(data)) {
        const name = section.session.logName;
        body.push(`<h2 id="${anchor(name)}">${escape(name)}</h2>`);
        if (!section.legacy) {
            const stats = summarize(section);
            body.push(`<p>${playtime(stats)}　·　${stats.players.length} 位玩家　·　發言 ${stats.messages} 則　·　損失 ${stats.loss} SAN</p>`);
        }
        for (const group of chapters(section)) {
            body.push(`<h3 id="${anchor(group.title)}">${escape(group.title)}</h3><p>${escape(group.text)}</p>`);
            for (const row of group.rows) {
                const mark = row.type === 'mark';
                const attr = mark ? ` id="${anchor('◆ ' + row.text)}"` : '';
                const style = mark ? 'mark' : ['failure', 'fumble'].includes(row.result) ? 'fail' :
                    row.command ? 'dice' : row.type === 'ooc' ? 'aside' : '';
                body.push(`<article${attr} class="${style}"><time>${time(row.at)}</time>` +
                    `${identity(row.authorName)}<strong>${escape(speaker(row))}</strong><p>${escape(row.text)}</p>` +
                    (row.images || []).map(picture).join('') + '</article>');
            }
        }
    }
    return `<!doctype html><html lang="zh-Hant"><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${escape(title(data))}</title>
<style>
*{box-sizing:border-box}body{margin:0;background:#f6f4ee;color:#173637;font:16px/1.75 system-ui,sans-serif;overflow-wrap:anywhere}
header{background:#153c3c;color:#fff;padding:2.6rem max(5vw,calc(50% - 32rem))}
small{letter-spacing:.2em;color:#f1ca88}h1,h2,h3{font-family:Georgia,"Noto Serif TC",serif;margin:.35em 0}
main{display:grid;grid-template-columns:13rem 1fr;gap:3rem;max-width:68rem;padding:2rem;margin:auto}
nav{position:sticky;top:1rem;max-height:90vh;overflow:auto;align-self:start}
a{display:block;padding:.45rem;border-bottom:1px solid #dcded5;color:#17534f;text-decoration:none}
a:hover,:target{background:#ffe6ae}main>div,section{min-width:0}h3{margin-top:2rem;border-top:1px solid #bdc8bd;padding-top:1rem}
article{background:white;border-left:4px solid #dfe6df;padding:.85rem 1rem;margin:.65rem 0;break-inside:avoid}
time{float:right;color:#566767;font-size:.8rem}p{white-space:pre-wrap;margin:.3rem 0}.dice{border-color:#28817a}
.fail{border-color:#bc5443}.mark{background:#fff0cc;border-color:#bb791e}.aside{color:#526368;background:#ededeb}
.avatar{display:inline-grid;place-items:center;border-radius:50%;width:2em;height:2em;color:white;margin-right:.6em}
.picture,summary{display:block;cursor:pointer}.picture input{position:absolute;opacity:0}
.picture img{display:block;max-width:100%;max-height:22rem;margin:.6em 0;cursor:zoom-in;border-radius:.4rem}
.picture input:focus-visible+img{outline:3px solid teal}.picture input:checked+img{max-height:none;cursor:zoom-out}
#hide:checked~section :is(.picture,details){display:none}
@media(max-width:700px),print{main{display:block;padding:1rem}nav{position:static;max-height:none}time{float:none;display:block}}
@media print{nav{display:none}body,header{background:white;color:black}}
</style><header><small>TRPG　/　跑團日誌</small><h1>${escape(title(data))}</h1></header>
<main><nav aria-label="場次與書籤">${nav.join('')}</nav><div><input id="hide" type="checkbox"><label for="hide">隱藏圖片</label><section>${body.join('\n')}</section></div></main></html>`;
}

function checkSize(size) {
    if (size > 9 * 1024 * 1024) throw new LogError('檔案超過 9 MiB。請用 /log export 加上 part 分場匯出，或改選 TXT。');
}

// Only load media for the selected rows, and only when the output format needs it.
async function hydrate(data, format, loadImages) {
    let total = 0;
    const result = [];
    for (const section of sections(data)) {
        const records = [];
        for (const row of section.records || []) {
            if (row.type === 'note') continue;
            if (!row.images?.length) { records.push(row); continue; }
            const wanted = image => validImage(image) && !(format === 'docx' && image.spoiler);
            let raw = {};
            if (row.images.some(wanted)) {
                try { raw = await loadImages(row); }
                catch { /* Missing media should not drop text or the rest of the export. */ }
            }
            const images = row.images.map(image => {
                const value = wanted(image) && raw[image.id];
                if (!value) return { ...image, available: false, bytes: undefined };
                const bytes = Buffer.from(value, 'base64');
                total += format === 'docx' ? bytes.length : value.length;
                checkSize(total);
                return { ...image, bytes };
            });
            records.push({ ...row, images });
        }
        result.push({ ...section, records });
    }
    return data.sections ? { ...data, sections: result } : result[0];
}

async function exportFile(data, format, loadImages = row => row.imageData || {}) {
    if (format === 'txt') return textFile(title(data), transcript(data));
    const ready = await hydrate(data, format, loadImages);
    let payload;
    if (format === 'json') {
        payload = file(title(data), '.trpg.json', Buffer.from(JSON.stringify(documentFor(ready, true))));
    } else if (format === 'html') {
        payload = file(title(data), '.html', Buffer.from(html(ready)));
    } else {
        payload = await exportWord(ready);
    }
    checkSize(payload.files[0].attachment.length);
    return payload;
}

module.exports = { exportFile, exportWord, statistics, textFile, transcript, matches, partsList };
