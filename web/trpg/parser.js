const parser=(()=>{
const IMAGE_ID = /^[a-f0-9]{32}$/;
const HEADER = /^\[([^\]\n]+)\][\t ]*([^:：\n]+?)[:：][\t ]*(.*)$/;
const INLINE_IMAGE = /\[圖片:([a-f0-9]{32})\]|!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)|\[CQ:image[^\]]*\]|https:\/\/[^\s<>]+/gi;
// A pasted legacy URL contains its own text. Never navigate to it or perform a fetch.
function importLegacyLink(value) {
    const input = value.trim().replace(/^<(.+)>$/, '$1');
    let url;
    try { url = new URL(input); }
    catch { throw Error('請貼上完整的舊日誌網址。'); }
    if (!['http:', 'https:'].includes(url.protocol)) throw Error('舊日誌網址格式錯誤。');
    const offset = url.hash.indexOf('?');
    const fragment = new URLSearchParams(offset < 0 ? '' : url.hash.slice(offset + 1));
    const params = fragment.has('data') ? fragment : url.searchParams;
    if (!params.has('data')) throw Error('連結中沒有團錄全文。請使用 Bot 匯出的 TXT 或圖文檔。');
    return { text: decodeLegacyContent(params.get('data')), name: params.get('name') || '' };
}

function decodeLegacyContent(encoded) {
    if (!encoded.trim()) throw new Error("日誌內容為空");
    const normalized = encoded.trim().replace(/ /g, "+").replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
    let binary;
    try {
        binary = atob(padded);
    } catch  {
        throw new Error("日誌編碼不是有效的 Base64 或 Base64URL");
    }
    try {
        return decodeURIComponent(binary);
    } catch  {
        try {
            const bytes = Uint8Array.from(binary, (character)=>character.charCodeAt(0));
            return new TextDecoder("utf-8", {
                fatal: true
            }).decode(bytes);
        } catch  {
            throw new Error("日誌編碼無法還原為繁體中文文本");
        }
    }
}
function trimOuterBlankLines(lines) {
    const copy = [
        ...lines
    ];
    while(copy[0] === "")copy.shift();
    while(copy[copy.length - 1] === "")copy.pop();
    return copy.join("\n");
}
function getEntryKind(author = "", text = "", hint = "") {
    const normalizedHint = hint.toLowerCase();
    if ([
        "bookmark",
        "書籤"
    ].includes(normalizedHint)) return "bookmark";
    if ([
        "ooc",
        "場外",
        "場外發言"
    ].includes(normalizedHint)) return "ooc";
    if ([
        "dice",
        "roll",
        "擲骰",
        "骰子"
    ].includes(normalizedHint)) return "dice";
    if ([
        "narration",
        "旁白",
        "敘事"
    ].includes(normalizedHint)) return "narration";
    if (/^(旁白|敘事|主持人|系統|gm|kp)$/i.test(author.trim())) return "narration";
    if (/擲骰(?:指令|結果)|\b\d+d\d+\b|\b(?:cc|roll)\b/i.test(text)) return "dice";
    if (/^(?:\(|（)[\s\S]*(?:\)|）)$/.test(text.trim())) return "ooc";
    return "dialogue";
}
function parseLogContent(content) {
    const lines = content.replace(/\r\n?/g, "\n").split("\n");
    const blocks = [];
    let narration = [];
    let current = null;
    const flushNarration = ()=>{
        const text = trimOuterBlankLines(narration);
        if (text) blocks.push({
            id: `block-${blocks.length}`,
            kind: "narration",
            text,
            entryKind: "narration"
        });
        narration = [];
    };
    const flushEntry = ()=>{
        if (!current) return;
        const text = trimOuterBlankLines(current.lines);
        blocks.push({
            id: `block-${blocks.length}`,
            kind: "entry",
            timestamp: current.timestamp,
            author: current.author.trim(),
            text,
            entryKind: getEntryKind(current.author, text)
        });
        current = null;
    };
    for (const line of lines){
        const header = line.match(HEADER);
        if (header) {
            flushNarration();
            flushEntry();
            current = {
                timestamp: header[1].trim(),
                author: header[2].trim(),
                lines: header[3] ? [
                    header[3]
                ] : []
            };
            continue;
        }
        const chapter = line.match(/^\s*(?:【章節】|【章节】|#{1,6}\s+)(.+?)\s*$/);
        const bookmark = line.match(/^\s*(?:【書籤】|---\s*(日誌(?:開始|結束)[^-]*)\s*---)\s*(.*)$/);
        if (chapter || bookmark) {
            flushNarration();
            flushEntry();
            if (chapter) {
                blocks.push({
                    id: `block-${blocks.length}`,
                    kind: "chapter",
                    text: chapter[1].trim()
                });
            } else if (bookmark) {
                const text = `${bookmark[1] || ""}${bookmark[2] || ""}`.trim();
                blocks.push({
                    id: `block-${blocks.length}`,
                    kind: "bookmark",
                    text,
                    entryKind: "bookmark"
                });
            }
            continue;
        }
        if (current) current.lines.push(line);
        else narration.push(line);
    }
    flushNarration();
    flushEntry();
    return blocks;
}
function directImageUrl(value) {
    const cleaned = value.replace(/[，。！？、]+$/g, "");
    try {
        const url = new URL(cleaned.replace(/&amp;/g, "&"));
        if (url.protocol !== "https:") return null;
        if (!/\.(?:jpe?g|png)$/i.test(url.pathname)) return null;
        return url.toString();
    } catch  {
        return null;
    }
}
function parseInlineParts(text) {
    const parts = [];
    let cursor = 0;
    INLINE_IMAGE.lastIndex = 0;
    let match;
    while((match = INLINE_IMAGE.exec(text)) !== null){
        if (match.index > cursor) parts.push({
            type: "text",
            value: text.slice(cursor, match.index)
        });
        const raw = match[0];
        if (match[1]) {
            parts.push({
                type: "image",
                source: "internal",
                id: match[1],
                raw,
                alt: `圖片 ${match[1].slice(0, 8)}`
            });
        } else if (match[3]) {
            const url = directImageUrl(match[3]);
            if (url) parts.push({
                type: "image",
                source: "external",
                url,
                raw,
                alt: match[2] || "外部圖片"
            });
            else parts.push({
                type: "text",
                value: raw
            });
        } else if (raw.startsWith("[CQ:image")) {
            const cqUrl = raw.match(/(?:^|,)url=(https:[^,\]]+)/i)?.[1];
            const url = cqUrl ? directImageUrl(cqUrl) : null;
            if (url) parts.push({
                type: "image",
                source: "external",
                url,
                raw,
                alt: "QQ 圖片"
            });
            else parts.push({
                type: "text",
                value: raw
            });
        } else {
            const url = directImageUrl(raw);
            if (url) parts.push({
                type: "image",
                source: "external",
                url,
                raw,
                alt: "外部圖片"
            });
            else parts.push({
                type: "text",
                value: raw
            });
        }
        cursor = match.index + raw.length;
    }
    if (cursor < text.length) parts.push({
        type: "text",
        value: text.slice(cursor)
    });
    return parts.length ? parts : [
        {
            type: "text",
            value: text
        }
    ];
}
function formatTimestamp(value) {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return value;
    const parts = new Intl.DateTimeFormat("zh-TW", {
        timeZone: "Asia/Taipei",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false
    }).formatToParts(date);
    const get = (type)=>parts.find((part)=>part.type === type)?.value || "";
    return `${get("year")}/${get("month")}/${get("day")} ${get("hour")}:${get("minute")}:${get("second")}`;
}
function entryText(entry) {
    const lines = [];
    const hint = entry.type.toLowerCase();
    if ([
        "bookmark",
        "書籤"
    ].includes(hint)) return entry.text;
    if (entry.text) lines.push(entry.text);
    if (entry.command && !entry.text.includes(entry.command)) lines.push(`擲骰指令：${entry.command}`);
    if (entry.result && !entry.text.includes(entry.result)) lines.push(`擲骰結果：${entry.result}`);
    for (const image of entry.images)lines.push(`[圖片:${image.id}]`);
    return lines.join("\n");
}
function serializeBotLog(log) {
    const output = [];
    let chapter = "";
    for (const entry of log.entries){
        if (entry.chapter && entry.chapter !== chapter) {
            chapter = entry.chapter;
            output.push(`【章節】${chapter}`);
        }
        const hint = entry.type.toLowerCase();
        if ([
            "bookmark",
            "書籤"
        ].includes(hint)) {
            output.push(`【書籤】${entryText(entry)}`);
            for (const image of entry.images)output.push(`[圖片:${image.id}]`);
            continue;
        }
        const body = entryText(entry);
        output.push(`[${formatTimestamp(entry.at)}] ${entry.author}：\n${body}`);
    }
    return output.join("\n\n");
}
function collectImageAssets(log, source) {
    const assets = {};
    for (const entry of log.entries){
        for (const image of entry.images)assets[image.id] = {
            ...image,
            source
        };
    }
    return assets;
}
function playerColorClass(author) {
    let hash = 0;
    for (const character of author)hash = hash * 31 + (character.codePointAt(0) || 0) >>> 0;
    return `player-color-${hash % 8}`;
}
function authorInitial(author) {
    return Array.from(author.trim())[0]?.toUpperCase() || "？";
}
function safeFileName(name) {
    return (name.trim() || "神話日誌").replace(/[\\/:*?"<>|\u0000-\u001f]/g, "_").slice(0, 100);
}
function isImageId(value) {
    return IMAGE_ID.test(value);
}

return {importLegacyLink,decodeLegacyContent,getEntryKind,parseLogContent,parseInlineParts,serializeBotLog,collectImageAssets,playerColorClass,authorInitial,safeFileName,isImageId};})();
