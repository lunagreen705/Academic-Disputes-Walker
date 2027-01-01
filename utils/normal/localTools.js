'use strict';

// All processing is deterministic and local. No expression evaluator, database, network, or model.
const LIMITS = Object.freeze({ expression: 256, depth: 32, operations: 128, text: 4000, jsonDepth: 64, outputBytes: 48 * 1024 });
class ToolInputError extends Error {
    constructor(message) { super(message); this.name = 'ToolInputError'; }
}
const bad = message => { throw new ToolInputError(message); };

function requireString(value, limit = LIMITS.text) {
    if (typeof value !== 'string' || value.length > limit) bad('文字格式不符或超過 ' + limit + ' 字元（UTF-16）上限。');
    return value;
}

function finite(number) {
    if (!Number.isFinite(number) || Math.abs(number) > 1e100) bad('結果不是有限實數，或超過數字範圍（±10^100）。');
    if (number !== 0 && Math.abs(number) < 1e-100) bad('非零數值過小（小於 10^-100），不做下溢計算。');
    return number;
}
function displayNumber(number) {
    finite(number);
    return Object.is(number, -0) ? '0' : String(Number(number.toPrecision(12)));
}

// Recursive descent over a fixed arithmetic grammar.
// ^ right associative; power binds more strongly than unary, e.g. -2^2 = -4.
function calculate(input) {
    const text = requireString(input, LIMITS.expression).replace(/[×÷−]/g, ch => ({ '×':'*','÷':'/','−':'-' }[ch]));
    let pos = 0, operations = 0;
    const space = () => { while (pos < text.length && /\s/u.test(text[pos])) pos++; };
    const peek = () => { space(); return text[pos]; };
    const take = () => text[pos++];
    const depthCheck = depth => { if (depth > LIMITS.depth) bad('算式嵌套太深。'); };
    const operation = () => { if (++operations > LIMITS.operations) bad('算式運算次數超過限制。'); };
    function primary(depth) {
        depthCheck(depth);
        if (peek() === '(') {
            take();
            const value = sum(depth + 1);
            if (peek() !== ')') bad('缺少右括號。');
            take();
            return value;
        }
        const match = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(pos));
        if (!match || match[0].length > 64) bad('請輸入數字與支援的運算符號，不接受函式或其他程式碼。');
        pos += match[0].length;
        const number = Number(match[0]);
        if (number === 0 && /[1-9]/.test(match[0].split(/[eE]/)[0])) bad('非零數值過小，不做下溢計算。');
        return finite(number);
    }
    function power(depth) {
        let value = primary(depth);
        if (peek() === '^') {
            operation(); take();
            const exponent = unary(depth + 1);
            if (Math.abs(exponent) > 1000) bad('指數絕對值不得超過 1000。');
            if (value === 0 && exponent === 0) bad('不處理 0^0 的未定義情形。');
            const raised = Math.pow(value, exponent);
            if (value !== 0 && raised === 0) bad('乘方結果下溢。');
            value = finite(raised);
        }
        return value;
    }
    function unary(depth) {
        depthCheck(depth);
        const op = peek();
        if (op === '+' || op === '-') {
            operation(); take();
            const value = unary(depth + 1);
            return op === '-' ? -value : value;
        }
        return power(depth);
    }
    function product(depth) {
        let value = unary(depth);
        while (['*','/','%'].includes(peek())) {
            operation();
            const op = take(), right = unary(depth);
            if ((op === '/' || op === '%') && right === 0) bad('不能除以 0 或對 0 取餘數。');
            value = finite(op === '*' ? value * right : op === '/' ? value / right : value % right);
        }
        return value;
    }
    function sum(depth) {
        depthCheck(depth);
        let value = product(depth);
        while (peek() === '+' || peek() === '-') {
            operation();
            const op = take(), right = product(depth);
            value = finite(op === '+' ? value + right : value - right);
        }
        return value;
    }
    const result = sum(0);
    if (peek() !== undefined) bad('存在未支援的符號或多餘文字。');
    return finite(result);
}

// Exactly 25 choices for Discord; data units distinguish SI decimal from IEC binary.
const UNIT_TABLE = Object.freeze([
    ['mm','毫米','length',0.001], ['cm','公分','length',0.01], ['m','公尺','length',1], ['km','公里','length',1000],
    ['in','英寸','length',0.0254], ['ft','英尺','length',0.3048],
    ['g','公克','mass',0.001], ['kg','公斤','mass',1], ['lb','磅','mass',0.45359237],
    ['s','秒','time',1], ['min','分鐘','time',60], ['h','小時','time',3600], ['day','日（24 小時）','time',86400],
    ['°C','攝氏','temp'], ['°F','華氏','temp'], ['K','克耳文','temp'],
    ['B','位元組','data',1], ['KB','千位元組（1000 B）','data',1000], ['MB','百萬位元組','data',1e6], ['GB','十億位元組','data',1e9], ['TB','兆位元組','data',1e12],
    ['KiB','1024 B','data',1024], ['MiB','1024 KiB','data',1024**2], ['GiB','1024 MiB','data',1024**3], ['TiB','1024 GiB','data',1024**4],
].map(row => Object.freeze(row)));
const UNITS = new Map(UNIT_TABLE.map(row => [row[0],row]));
const unitChoices = () => UNIT_TABLE.map(([value,label]) => ({ name: value+'｜'+label,value }));
function toKelvin(value, unit) {
    if (unit === '°C') return value + 273.15;
    if (unit === '°F') return (value + 459.67) * 5 / 9;
    return value;
}
function fromKelvin(value, unit) {
    if (unit === '°C') return value - 273.15;
    if (unit === '°F') return value * 9 / 5 - 459.67;
    return value;
}
function convert(value, from, to) {
    if (typeof value !== 'number' || !Number.isFinite(value) || Math.abs(value) > 1e15) bad('請輸入 ±10^15 內的有限數值。');
    finite(value);
    const source = UNITS.get(from), target = UNITS.get(to);
    if (!source || !target) bad('請從支援的單位清單選擇。');
    if (source[2] !== target[2]) bad('不同種類的量不能直接換算，例如公斤與公尺。');
    if (source[2] === 'temp') {
        const k = toKelvin(value, from);
        if (k < 0) bad('溫度不能低於絕對零度。');
        return finite(from === to ? value : fromKelvin(k, to));
    }
    return finite(from === to ? value : value * source[3] / target[3]);
}

const graphemes = new Intl.Segmenter('zh-Hant', { granularity:'grapheme' });
function textStats(value) {
    const text = requireString(value);
    const lines = text.length ? text.split(/\r\n|\r|\n/).length : 0;
    return {
        graphemes: [...graphemes.segment(text)].length,
        codePoints: [...text].length,
        units: text.length,
        bytes: Buffer.byteLength(text,'utf8'),
        tokens: text.trim() ? text.trim().split(/\s+/u).length : 0,
        lines,
    };
}

// Validate JSON syntax with the native parser, then format only token whitespace.
// Preserve exact number lexemes, string escapes, key order and even duplicate keys.
function jsonTokens(value) {
    const text = requireString(value);
    if (!text.trim()) bad('JSON 不能空白。');
    const tokens = text.match(/"(?:\\[\s\S]|[^"\\])*"|[{}\[\],:]|[^{}\[\],:"\s]+/g) || [];
    // JSON.parse rejects valid-looking token sequences with invalid or omitted punctuation.
    let depth = 0;
    for (const token of tokens) {
        if (token === '[' || token === '{') {
            if (++depth > LIMITS.jsonDepth) bad('JSON 嵌套深度超過 64 層。');
        } else if (token === ']' || token === '}') depth--;
    }
    try { JSON.parse(text); }
    catch { bad('JSON 語法不合法。請確認雙引號、逗號、括號與資料格式。'); }
    return tokens;
}
function formatJson(input, mode) {
    const tokens = jsonTokens(input);
    if (mode === '驗證') return { valid:true, tokenCount:tokens.length };
    if (mode === '壓縮') return tokens.join('');
    if (mode !== '格式化') bad('未知的 JSON 操作。');
    let out = '', depth = 0;
    const line = () => '\n'+'  '.repeat(depth);
    for (let i = 0; i < tokens.length; i++) {
        const token = tokens[i], previous = tokens[i-1], next = tokens[i+1];
        if (token === '[' || token === '{') {
            out += token;
            depth++;
            if (!(token === '[' && next === ']') && !(token === '{' && next === '}')) out += line();
        } else if (token === ']' || token === '}') {
            depth--;
            if (!(token === ']' && previous === '[') && !(token === '}' && previous === '{')) out += line();
            out += token;
        } else if (token === ',') out += ',' + line();
        else if (token === ':') out += ': ';
        else out += token;
        // Prevent deeply indented JSON from expanding past our maximum.
        if (out.length > LIMITS.outputBytes) bad('格式化後的 JSON 太長，請拆成較小的資料。');
    }
    if (Buffer.byteLength(out,'utf8') > LIMITS.outputBytes) bad('格式化後的 JSON 超過附件安全上限。');
    return out;
}

function urlTransform(value, mode) {
    const text = requireString(value);
    try {
        if (mode === '編碼') {
            return encodeURIComponent(text).replace(/[!'()*]/g, ch => '%'+ch.charCodeAt(0).toString(16).toUpperCase());
        }
        if (mode === '解碼') return decodeURIComponent(text);
    } catch { bad('不合法的 Unicode 或百分比 URL 編碼。'); }
    bad('未知的網址操作。');
}

// Date-only, precise ISO/calendar input or Taiwan-style local clock. Fixed UTC+08 if omitted.
// Do not let JS's permissive Date.parse normalize impossible dates or choose host timezone.
function discordTime(value) {
    const text = requireString(value,64).trim();
    const m = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:\d{2})?)?$/.exec(text);
    if (!m) bad('請用 YYYY-MM-DD HH:mm 或 ISO 日期時間（可加 Z、+08:00）。');
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const hour = Number(m[4] || 0), minute = Number(m[5] || 0), second = Number(m[6] || 0);
    if (y < 1970 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31 || hour > 23 || minute > 59 || second > 59)
        bad('日期或時間超出範圍（1970～2100 年）。');
    const local = Date.UTC(y, mo-1, d, hour, minute, second);
    const checked = new Date(local);
    if (checked.getUTCFullYear() !== y || checked.getUTCMonth() !== mo-1 || checked.getUTCDate() !== d) bad('日曆日期不存在。');
    const zone = m[7] || '+08:00';
    let offset = 0;
    if (zone !== 'Z') {
        const zh = Number(zone.slice(1,3)), zm = Number(zone.slice(4,6));
        if (zh > 14 || zm > 59 || (zh === 14 && zm !== 0)) bad('時區偏移應介於 -14:00 到 +14:00。');
        offset = (zh*60 + zm) * (zone[0] === '-' ? -1 : 1);
    }
    const timestamp = local - offset*60*1000;
    return { unix: timestamp/1000, utc: new Date(timestamp).toISOString(), zone };
}

module.exports = { LIMITS, ToolInputError, calculate, displayNumber, convert, unitChoices, textStats, formatJson, urlTransform, discordTime };
