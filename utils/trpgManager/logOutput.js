'use strict';

const clock = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'medium', hour12: false
});
const time = date => clock.format(new Date(date));

function transcript({ session, records, legacy }) {
    if (legacy) return session.content || '';
    const lines = [`--- 日誌開始於 ${time(session.createdAt)} ---`];
    for (const record of records) {
        const label = record.command ? ` /${record.command}` : '';
        lines.push(`[${time(record.at)}] ${record.authorName}${label}:\n${record.text}`);
    }
    if (session.endedAt) lines.push(`--- 日誌結束於 ${time(session.endedAt)} ---`);
    return lines.join('\n\n');
}

function fileName(name, extension) {
    return (name.replace(/[^\p{L}\p{N}_-]/gu, '_').slice(0, 90) || 'TRPG') + extension;
}

function textFile(name, text) {
    return { files: [{ attachment: Buffer.from(text, 'utf8'), name: fileName(name, '.txt') }] };
}

// The existing renderer takes the whole transcript in the URL fragment.
// Fall back to an attachment for long logs and never reuse stale links.
function renderLog(data) {
    const { logName, guildId } = data.session;
    const text = transcript(data);
    const asFile = () => ({ content: '日誌過長，已改附完整文字檔。', ...textFile(logName, text) });
    if (text.length > 1700) return asFile();
    const encoded = Buffer.from(encodeURIComponent(text.trim())).toString('base64');
    const url = `https://logtrpg.lovable.app/#/log/${Date.now()}?data=${encoded}&name=${encodeURIComponent(logName)}&guild=${guildId}`;
    if (url.length <= 1700) return { content: `📖 ${logName.slice(0, 100)} 的日誌連結\n<${url}>` };
    return asFile();
}

async function exportWord(data) {
    const { Document, Packer, Paragraph, TextRun, HeadingLevel } = require('docx');
    const { session, records, legacy } = data;
    const children = [new Paragraph({ heading: HeadingLevel.HEADING_1, text: session.logName })];
    function append(text) {
        for (const line of text.split(/\r?\n/)) children.push(new Paragraph({ text: line }));
    }
    if (legacy) {
        // Keep old free-form logs intact, including multiline messages and system notices.
        append(transcript(data));
    } else {
        append(`日誌開始於 ${time(session.createdAt)}`);
        for (const record of records) {
            const tag = record.command ? ` /${record.command}` : '';
            children.push(new Paragraph({ children: [
                new TextRun({ text: `[${time(record.at)}] `, color: '64748B' }),
                new TextRun({ text: record.authorName + tag, bold: true })
            ], spacing: { before: 180 } }));
            append(record.text);
        }
        if (session.endedAt) append(`日誌結束於 ${time(session.endedAt)}`);
    }
    const doc = new Document({ sections: [{ properties: {}, children }] });
    return { files: [{ attachment: await Packer.toBuffer(doc), name: fileName(session.logName, '.docx') }] };
}

function statistics(data) {
    if (data.legacy) return '舊版日誌沒有個別檢定資料，無法提供可靠的檢定統計。';
    const { critical, extreme, hard, success, failure, fumble } = data.counts;
    const passed = critical + extreme + hard + success;
    const failed = failure + fumble;
    return [
        `📊 **${data.name}**　/ra 檢定共 ${passed + failed} 次`,
        `成功 ${passed} 次（大成功 ${critical}、極限 ${extreme}、艱難 ${hard}、一般 ${success}）`,
        `失敗 ${failed} 次（一般失敗 ${failure}、大失敗 ${fumble}）`
    ].join('\n');
}

module.exports = { exportWord, renderLog, statistics, textFile, transcript };
