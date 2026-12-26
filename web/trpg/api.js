const api=(()=>{
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const IMAGE_ID = /^[a-f0-9]{32}$/;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;
const MAX_OFFLINE_FILE_BYTES = 40 * 1024 * 1024;
class BotApiError extends Error {
    constructor(message){
        super(message);
        this.name = "BotApiError";
    }
}
function parseApiOrigin(value) {
    let url;
    try {
        url = new URL(value);
    } catch  {
        throw new BotApiError("Bot API 網址無效，請使用純 HTTPS origin");
    }
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== "/" && url.pathname !== "" || url.search || url.hash) {
        throw new BotApiError("Bot API 只接受無帳密、路徑、查詢或 fragment 的 HTTPS origin");
    }
    return url.origin;
}
function parseToken(value) {
    if (!value || !TOKEN.test(value)) throw new BotApiError("連結中的 token 必須是 43 字元的安全字串");
    return value;
}
function requestInit(token) {
    return {
        method: "GET",
        headers: token ? {
            Authorization: `Bearer ${token}`
        } : undefined,
        credentials: "omit",
        redirect: "error",
        referrerPolicy: "no-referrer",
        cache: "no-store"
    };
}
function httpError(status, image = false) {
    const target = image ? "圖片" : "日誌";
    if (status === 401 || status === 403) return new BotApiError(`${target}授權失效或已被撤銷，請向 Bot 取得新連結`);
    if (status === 404) return new BotApiError(`找不到${target}，可能已撤銷或刪除`);
    if (status === 410) return new BotApiError(`${target}已到期，請向 Bot 取得新連結`);
    if (status === 429) return new BotApiError("Bot 暫時忙碌，請稍後重試");
    return new BotApiError(`${target}載入失敗（HTTP ${status}），請稍後重試`);
}
function objectValue(value, label) {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new BotApiError(`${label}格式錯誤`);
    return value;
}
function stringValue(value, label) {
    if (typeof value !== "string") throw new BotApiError(`${label}必須是字串`);
    return value;
}
function booleanValue(value, label) {
    if (typeof value !== "boolean") throw new BotApiError(`${label}必須是布林值`);
    return value;
}
function numberValue(value, label) {
    if (typeof value !== "number" || !Number.isFinite(value)) throw new BotApiError(`${label}必須是有效數字`);
    return value;
}
function validIso(value, label) {
    const text = stringValue(value, label);
    if (Number.isNaN(Date.parse(text))) throw new BotApiError(`${label}不是有效 ISO 時間`);
    return text;
}
function detectMime(bytes) {
    if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
    const png = [
        0x89,
        0x50,
        0x4e,
        0x47,
        0x0d,
        0x0a,
        0x1a,
        0x0a
    ];
    if (bytes.length >= png.length && png.every((value, index)=>bytes[index] === value)) return "image/png";
    return null;
}
function validateImageBytes(bytes, expectedMime) {
    if (!bytes.length) throw new BotApiError("圖片內容為空");
    if (bytes.byteLength > MAX_IMAGE_BYTES) throw new BotApiError("單張圖片不可超過 15 MB");
    const detected = detectMime(bytes);
    if (!detected || detected !== expectedMime) throw new BotApiError("圖片實際格式與宣告的 JPEG／PNG 型別不符");
}
function dataUrlToBytes(dataUrl, expectedMime) {
    const match = dataUrl.match(/^data:(image\/(?:jpeg|png));base64,([A-Za-z0-9+/]+={0,2})$/);
    if (!match || match[1] !== expectedMime) throw new BotApiError("離線圖片必須是 base64 JPEG 或 PNG data URL");
    let binary;
    try {
        binary = atob(match[2]);
    } catch  {
        throw new BotApiError("離線圖片 base64 內容無法解碼");
    }
    const bytes = Uint8Array.from(binary, (character)=>character.charCodeAt(0));
    validateImageBytes(bytes, expectedMime);
    return bytes;
}
function parseImage(value, offline) {
    const image = objectValue(value, "圖片");
    const id = stringValue(image.id, "圖片 id");
    if (!IMAGE_ID.test(id)) throw new BotApiError("圖片 id 必須是 32 個小寫 hex 字元");
    const mime = stringValue(image.mime, "圖片 mime");
    if (mime !== "image/jpeg" && mime !== "image/png") throw new BotApiError("圖片只支援 image/jpeg 與 image/png");
    const width = numberValue(image.width, "圖片寬度");
    const height = numberValue(image.height, "圖片高度");
    if (width <= 0 || height <= 0 || width > 20000 || height > 20000) throw new BotApiError("圖片尺寸無效或超過 20000 像素");
    const parsed = {
        id,
        name: stringValue(image.name, "圖片名稱"),
        spoiler: booleanValue(image.spoiler, "圖片劇透狀態"),
        available: booleanValue(image.available, "圖片可用狀態"),
        mime,
        width,
        height
    };
    if (offline && parsed.available) {
        parsed.dataUrl = stringValue(image.dataUrl, `圖片 ${id} 的 dataUrl`);
        dataUrlToBytes(parsed.dataUrl, parsed.mime);
    }
    return parsed;
}
function parseEntry(value, offline) {
    const entry = objectValue(value, "日誌 entry");
    const images = entry.images;
    if (!Array.isArray(images)) throw new BotApiError("entry.images 必須是陣列");
    const parsed = {
        id: stringValue(entry.id, "entry.id"),
        at: validIso(entry.at, "entry.at"),
        author: stringValue(entry.author, "entry.author"),
        type: stringValue(entry.type, "entry.type"),
        text: stringValue(entry.text, "entry.text"),
        part: numberValue(entry.part, "entry.part"),
        chapter: stringValue(entry.chapter, "entry.chapter"),
        images: images.map((image)=>parseImage(image, offline))
    };
    if (entry.command !== undefined) parsed.command = stringValue(entry.command, "entry.command");
    if (entry.result !== undefined) parsed.result = stringValue(entry.result, "entry.result");
    return parsed;
}
function validateBotLog(value, offline = false) {
    const log = objectValue(value, "Bot 日誌");
    if (log.version !== 1) throw new BotApiError("只支援 version: 1 的 Bot 日誌");
    if (!Array.isArray(log.entries)) throw new BotApiError("entries 必須是陣列");
    if (log.entries.length > 20000) throw new BotApiError("單一日誌不可超過 20000 筆 entry");
    const parsed = {
        version: 1,
        name: stringValue(log.name, "日誌名稱"),
        entries: log.entries.map((entry)=>parseEntry(entry, offline))
    };
    if (offline) {
        if (log.expiresAt !== undefined) throw new BotApiError("離線 .trpg.json 不應包含 expiresAt");
    } else {
        parsed.expiresAt = validIso(log.expiresAt, "expiresAt");
    }
    const imageIds = new Set();
    for (const entry of parsed.entries){
        for (const image of entry.images){
            if (imageIds.has(image.id)) throw new BotApiError(`圖片 id 重複：${image.id.slice(0, 8)}`);
            imageIds.add(image.id);
        }
    }
    return parsed;
}
async function responseBytes(response, expectedMime) {
    const length = Number(response.headers.get("content-length") || 0);
    if (length > MAX_IMAGE_BYTES) throw new BotApiError("單張圖片不可超過 15 MB");
    const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (contentType && contentType !== expectedMime) throw new BotApiError("圖片回應型別與 metadata 不符");
    const bytes = new Uint8Array(await response.arrayBuffer());
    validateImageBytes(bytes, expectedMime);
    return bytes;
}
async function fetchBotLog(originValue, tokenValue) {
    const origin = parseApiOrigin(originValue);
    const token = parseToken(tokenValue);
    let response;
    try {
        response = await fetch(`${origin}/api/trpg/v1/log`, requestInit(token));
    } catch  {
        throw new BotApiError("無法安全連接 Bot，請檢查網址、HTTPS、CORS 與重新導向設定後重試");
    }
    if (!response.ok) throw httpError(response.status);
    let body;
    try {
        body = await response.json();
    } catch  {
        throw new BotApiError("Bot 回應不是有效 JSON");
    }
    const log = validateBotLog(body);
    if (Date.parse(log.expiresAt) <= Date.now()) throw new BotApiError("日誌已到期，請向 Bot 取得新連結");
    return {
        log,
        context: {
            origin,
            token,
            expiresAt: log.expiresAt
        }
    };
}
async function fetchProtectedImage(context, image) {
    if (!image.available) return {
        status: "unavailable",
        error: "這張圖片已由 Bot 標記為不可用"
    };
    if (!IMAGE_ID.test(image.id)) return {
        status: "error",
        error: "圖片 id 格式錯誤"
    };
    if (context.expiresAt && Date.parse(context.expiresAt) <= Date.now()) {
        return {
            status: "error",
            error: "日誌授權已到期，請向 Bot 取得新連結"
        };
    }
    try {
        const response = await fetch(`${context.origin}/api/trpg/v1/images/${image.id}`, requestInit(context.token));
        if (!response.ok) throw httpError(response.status, true);
        const bytes = await responseBytes(response, image.mime);
        return {
            status: "ready",
            bytes,
            mime: image.mime
        };
    } catch (error) {
        if (error instanceof BotApiError) return {
            status: "error",
            error: error.message
        };
        return {
            status: "error",
            error: "圖片連線失敗或被重新導向，請重試"
        };
    }
}
async function fetchExternalImage(url) {
    try {
        const parsed = new URL(url);
        if (parsed.protocol !== "https:" || !/\.(?:jpe?g|png)$/i.test(parsed.pathname)) {
            return {
                status: "error",
                error: "只允許 HTTPS JPEG／PNG 圖片直鏈"
            };
        }
        const response = await fetch(parsed.toString(), requestInit());
        if (!response.ok) return {
            status: "error",
            error: `外部圖片載入失敗（HTTP ${response.status}）`
        };
        const contentType = response.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
        if (contentType !== "image/jpeg" && contentType !== "image/png") {
            return {
                status: "error",
                error: "外部回應不是 JPEG 或 PNG 圖片"
            };
        }
        const bytes = await responseBytes(response, contentType);
        return {
            status: "ready",
            bytes,
            mime: contentType
        };
    } catch  {
        return {
            status: "error",
            error: "外部圖片無法載入；網站可能不允許跨來源讀取"
        };
    }
}
async function readOfflineLog(file) {
    if (!file.name.toLowerCase().endsWith(".trpg.json")) throw new BotApiError("請選擇副檔名為 .trpg.json 的離線日誌");
    if (!file.size || file.size > MAX_OFFLINE_FILE_BYTES) throw new BotApiError("離線檔案不可為空或超過 40 MB");
    if (file.type && ![
        "application/json",
        "text/plain"
    ].includes(file.type)) throw new BotApiError("離線檔案型別必須是 JSON");
    let body;
    try {
        body = JSON.parse(await file.text());
    } catch  {
        throw new BotApiError("離線檔案不是有效 JSON");
    }
    return validateBotLog(body, true);
}

return {BotApiError,parseApiOrigin,parseToken,validateImageBytes,dataUrlToBytes,validateBotLog,fetchBotLog,fetchProtectedImage,fetchExternalImage,readOfflineLog};})();
