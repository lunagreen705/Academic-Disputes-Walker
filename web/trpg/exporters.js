const exporter=(()=>{
const { AlignmentType, Document, HeadingLevel, ImageRun, Packer, Paragraph, TextRun } = globalThis.docx;
const { parseInlineParts } = parser;
const PLAYER_COLORS = [
    "1675B8",
    "7357A6",
    "A14F70",
    "247B67",
    "A26322",
    "4D63A9",
    "8A4F3D",
    "5D6D35"
];
const INLINE_STYLE = /(`[^`\n]+`|\([^\)\n]+\)|（[^）\n]+）|\b\d+d\d+(?:[+-]\d+)?\b)/gi;
function playerColor(author) {
    let hash = 0;
    for (const character of author)hash = hash * 31 + (character.codePointAt(0) || 0) >>> 0;
    return PLAYER_COLORS[hash % PLAYER_COLORS.length];
}
function styledText(text, options) {
    const output = [];
    let cursor = 0;
    INLINE_STYLE.lastIndex = 0;
    let match;
    while((match = INLINE_STYLE.exec(text)) !== null){
        if (match.index > cursor) output.push({
            type: "text",
            text: text.slice(cursor, match.index)
        });
        const value = match[0];
        if (value.startsWith("`") && options.framework) {
            output.push({
                type: "text",
                text: value.slice(1, -1),
                style: {
                    code: true,
                    color: "7357A6"
                }
            });
        } else if ((value.startsWith("(") || value.startsWith("（")) && options.ooc) {
            output.push({
                type: "text",
                text: value,
                style: {
                    italics: true,
                    color: "B36A13"
                }
            });
        } else if (/^\d+d\d+/i.test(value) && options.dice) {
            output.push({
                type: "text",
                text: value,
                style: {
                    bold: true,
                    color: "C14F27"
                }
            });
        } else {
            output.push({
                type: "text",
                text: value
            });
        }
        cursor = match.index + value.length;
    }
    if (cursor < text.length) output.push({
        type: "text",
        text: text.slice(cursor)
    });
    return output;
}
function textNote(text) {
    return {
        type: "text",
        text,
        style: {
            italics: true,
            color: "777777"
        }
    };
}
async function imagePart(part, context, warnings) {
    if (!context.options.online || !context.showImages) return [
        {
            type: "text",
            text: part.raw
        }
    ];
    if (part.source === "external") {
        if (!context.allowedExternal.has(part.url)) return [
            {
                type: "text",
                text: part.raw
            }
        ];
        const resource = await context.resolveExternal(part.url);
        if (resource.status === "ready" && resource.bytes && resource.mime) {
            return [
                {
                    type: "image",
                    name: part.alt,
                    bytes: resource.bytes,
                    mime: resource.mime,
                    width: 800,
                    height: 600
                }
            ];
        }
        const message = `[外部圖片未匯出：${resource.error || "讀取失敗"}]`;
        warnings.add(message);
        return [
            textNote(message)
        ];
    }
    const asset = context.assets[part.id];
    if (!asset) {
        const message = `[找不到圖片標記對應的附件：${part.id.slice(0, 8)}]`;
        warnings.add(message);
        return [
            textNote(message)
        ];
    }
    if (asset.spoiler && !context.revealedSpoilers.has(asset.id)) {
        return [
            textNote(`[劇透圖片「${asset.name}」未揭露，未輸出原圖]`)
        ];
    }
    if (!asset.available) {
        const message = `[圖片「${asset.name}」不可用，未輸出原圖]`;
        warnings.add(message);
        return [
            textNote(message)
        ];
    }
    const resource = await context.resolveInternal(asset.id);
    if (resource.status === "ready" && resource.bytes && resource.mime) {
        return [
            {
                type: "image",
                name: asset.name,
                bytes: resource.bytes,
                mime: resource.mime,
                width: asset.width,
                height: asset.height
            }
        ];
    }
    const message = `[圖片「${asset.name}」讀取失敗：${resource.error || "未知錯誤"}]`;
    warnings.add(message);
    return [
        textNote(message)
    ];
}
function partsToLines(parts) {
    const lines = [
        []
    ];
    for (const part of parts){
        if (part.type === "image") {
            lines[lines.length - 1].push(part);
            continue;
        }
        const pieces = part.text.split("\n");
        pieces.forEach((piece, index)=>{
            if (index > 0) lines.push([]);
            if (piece) lines[lines.length - 1].push({
                ...part,
                text: piece
            });
        });
    }
    return lines;
}
async function prepareBlocks(blocks, context) {
    const prepared = [];
    const warnings = new Set();
    for (const block of blocks){
        if (block.kind === "chapter" || block.kind === "bookmark") {
            prepared.push({
                kind: block.kind,
                entryKind: block.entryKind,
                plainText: block.text,
                lines: []
            });
            continue;
        }
        const parts = [];
        for (const part of parseInlineParts(block.text)){
            if (part.type === "text") parts.push(...styledText(part.value, context.options));
            else parts.push(...await imagePart(part, context, warnings));
        }
        prepared.push({
            kind: block.kind,
            entryKind: block.entryKind,
            timestamp: block.timestamp,
            author: block.author,
            lines: partsToLines(parts)
        });
    }
    return {
        blocks: prepared,
        warnings: [
            ...warnings
        ]
    };
}
function textRun(part) {
    return new TextRun({
        text: part.text,
        bold: part.style?.bold,
        italics: part.style?.italics,
        color: part.style?.color,
        font: part.style?.code ? "Consolas" : "Microsoft JhengHei"
    });
}
function fittedSize(width, height) {
    const scale = Math.min(1, 520 / width, 360 / height);
    return {
        width: Math.max(1, Math.round(width * scale)),
        height: Math.max(1, Math.round(height * scale))
    };
}
function appendLines(children, lines) {
    for (const line of lines){
        let textParts = [];
        const flush = ()=>{
            if (textParts.length || !line.some((part)=>part.type === "image")) {
                children.push(new Paragraph({
                    children: textParts.length ? textParts.map(textRun) : [
                        new TextRun("")
                    ],
                    spacing: {
                        after: 80
                    }
                }));
            }
            textParts = [];
        };
        for (const part of line){
            if (part.type === "text") textParts.push(part);
            else {
                flush();
                children.push(new Paragraph({
                    children: [
                        new ImageRun({
                            type: part.mime === "image/png" ? "png" : "jpg",
                            data: part.bytes,
                            transformation: fittedSize(part.width, part.height),
                            altText: {
                                name: part.name,
                                title: part.name,
                                description: part.name
                            }
                        })
                    ],
                    spacing: {
                        before: 100,
                        after: 60
                    }
                }));
                children.push(new Paragraph({
                    children: [
                        new TextRun({
                            text: part.name,
                            italics: true,
                            color: "777777",
                            size: 18
                        })
                    ],
                    spacing: {
                        after: 100
                    }
                }));
            }
        }
        flush();
    }
}
async function buildDocx(name, sourceBlocks, context) {
    const { blocks, warnings } = await prepareBlocks(sourceBlocks, context);
    const children = [
        new Paragraph({
            heading: HeadingLevel.TITLE,
            alignment: AlignmentType.CENTER,
            children: [
                new TextRun({
                    text: name || "神話日誌",
                    bold: true,
                    color: "1675B8"
                })
            ],
            spacing: {
                after: 300
            }
        })
    ];
    for (const block of blocks){
        if (block.kind === "chapter") {
            children.push(new Paragraph({
                heading: HeadingLevel.HEADING_1,
                children: [
                    new TextRun({
                        text: block.plainText || "",
                        bold: true,
                        color: "7357A6"
                    })
                ],
                spacing: {
                    before: 240,
                    after: 160
                }
            }));
            continue;
        }
        if (block.kind === "bookmark") {
            children.push(new Paragraph({
                children: [
                    new TextRun({
                        text: `🔖 ${block.plainText || ""}`,
                        bold: true,
                        color: "A26322"
                    })
                ],
                spacing: {
                    before: 160,
                    after: 160
                }
            }));
            continue;
        }
        if (block.kind === "entry") {
            const header = [];
            if (context.options.time && block.timestamp) header.push(new TextRun({
                text: `[${block.timestamp}] `,
                color: "8A4F91",
                size: 18
            }));
            header.push(new TextRun({
                text: block.author || "",
                bold: true,
                color: playerColor(block.author || "")
            }));
            children.push(new Paragraph({
                children: header,
                spacing: {
                    before: 180,
                    after: 80
                }
            }));
        } else {
            children.push(new Paragraph({
                children: [
                    new TextRun({
                        text: "旁白",
                        bold: true,
                        color: "247B67"
                    })
                ],
                spacing: {
                    before: 160,
                    after: 80
                }
            }));
        }
        appendLines(children, block.lines);
    }
    const document1 = new Document({
        creator: "TRPG 神話日誌畫布",
        title: name || "神話日誌",
        description: "由 TRPG 神話日誌畫布匯出的離線文件",
        styles: {
            default: {
                document: {
                    run: {
                        font: "Microsoft JhengHei",
                        size: 22
                    }
                }
            }
        },
        sections: [
            {
                properties: {},
                children
            }
        ]
    });
    return {
        blob: await Packer.toBlob(document1),
        warnings
    };
}
function escapeHtml(value) {
    return value.replace(/[&<>"']/g, (character)=>({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        })[character]);
}
function bytesToBase64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for(let offset = 0; offset < bytes.length; offset += chunk){
        binary += String.fromCharCode(...bytes.subarray(offset, offset + chunk));
    }
    return btoa(binary);
}
function htmlText(part) {
    const classes = [
        part.style?.code ? "code" : "",
        part.style?.italics ? "italic" : "",
        part.style?.bold ? "bold" : ""
    ].filter(Boolean).join(" ");
    return `<span class="${classes}"${part.style?.color ? ` style="color:#${part.style.color}"` : ""}>${escapeHtml(part.text)}</span>`;
}
function htmlLines(lines) {
    return lines.map((line)=>`<div class="line">${line.map((part)=>{
            if (part.type === "text") return htmlText(part);
            const source = `data:${part.mime};base64,${bytesToBase64(part.bytes)}`;
            return `<figure><img src="${source}" alt="${escapeHtml(part.name)}"><figcaption>${escapeHtml(part.name)}</figcaption></figure>`;
        }).join("") || "<br>"}</div>`).join("");
}
async function buildOfflineHtml(name, sourceBlocks, context) {
    const { blocks, warnings } = await prepareBlocks(sourceBlocks, context);
    const body = blocks.map((block)=>{
        if (block.kind === "chapter") return `<h2>${escapeHtml(block.plainText || "")}</h2>`;
        if (block.kind === "bookmark") return `<div class="bookmark">🔖 ${escapeHtml(block.plainText || "")}</div>`;
        const header = block.kind === "entry" ? `<header>${context.options.time && block.timestamp ? `<time>${escapeHtml(`[${block.timestamp}]`)}</time>` : ""}<strong style="color:#${playerColor(block.author || "")}">${escapeHtml(block.author || "")}</strong></header>` : "<header><strong class=\"narration-label\">旁白</strong></header>";
        return `<article class="${block.kind} ${block.entryKind || ""}">${header}<div class="content">${htmlLines(block.lines)}</div></article>`;
    }).join("\n");
    const title = escapeHtml(name || "神話日誌");
    const html = `<!doctype html>
<html lang="zh-Hant"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'">
<title>${title}</title><style>
:root{color-scheme:light}*{box-sizing:border-box}body{margin:0;background:#f4f7f9;color:#27343d;font-family:system-ui,-apple-system,"Microsoft JhengHei",sans-serif;line-height:1.75}main{max-width:900px;margin:auto;padding:32px 18px}h1{text-align:center;color:#1675b8;font-size:clamp(24px,5vw,38px)}h2{color:#7357a6;border-bottom:1px solid #dcd6e7;padding-bottom:8px;margin-top:36px}article,.bookmark{background:#fff;border:1px solid #dce4e9;border-radius:12px;padding:18px;margin:14px 0;box-shadow:0 3px 14px #19384d0c}article.dice{border-left:4px solid #d26935}article.ooc{border-left:4px solid #c68728}article.narration{border-left:4px solid #38897a}.bookmark{color:#8b5c1f;background:#fffaf0}header{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:8px}time{color:#8a4f91;font:13px ui-monospace,monospace}.line{white-space:pre-wrap;overflow-wrap:anywhere}.code{font-family:ui-monospace,monospace;background:#f0ebf7;padding:2px 5px;border-radius:4px}.italic{font-style:italic}.bold{font-weight:700}.narration-label{color:#247b67}figure{margin:14px 0}img{display:block;max-width:100%;max-height:80vh;object-fit:contain;border-radius:9px;border:1px solid #dce4e9}figcaption{font-size:12px;color:#6f7d86;margin-top:5px}.footer{text-align:center;color:#7a8992;font-size:12px;margin-top:28px}@media print{body{background:#fff}main{max-width:none;padding:0}article,.bookmark{box-shadow:none;break-inside:avoid}}
</style></head><body><main><h1>${title}</h1>${body}<p class="footer">TRPG 神話日誌畫布・自包含離線文件</p></main></body></html>`;
    return {
        blob: new Blob([
            html
        ], {
            type: "text/html;charset=utf-8"
        }),
        warnings
    };
}
function downloadBlob(blob, fileName) {
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = fileName;
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(()=>URL.revokeObjectURL(url), 0);
}

return {buildDocx,buildOfflineHtml,downloadBlob};})();
