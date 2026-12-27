// affectionManager.js
const fs = require('fs');
const path = require('path');
const colors = require("../../UI/colors/colors");

// === GitHub 環境設定 ===
const GH_TOKEN    = process.env.GH_TOKEN;
const GH_USERNAME = process.env.GH_USERNAME;
const GH_REPO     = process.env.GH_REPO;

// === 路徑設定 ===
const DATA_FILE      = process.env.BASE_AFFECTION_FILE || path.join(__dirname, '../../data/entertainment/affection/user_affection.json');
const GH_FILE_PATH   = 'data/entertainment/affection/user_affection.json';
const RESPONSE_FILE  = path.join(__dirname, '../../data/entertainment/affection/affectionResponses.json');

// === 資料容器 ===
let userAffectionData   = {};
let loadFailed = false;
const useProfiles = process.env.BASE_ECONOMY === '1' || process.env.BOT_STATE_STORAGE === 'mongo';
function legacyProfile(id) {
    if (loadFailed) throw new Error('無法核對舊好感度檔案');
    return userAffectionData[id];
}
let affectionResponses  = {};


// === 載入回應語句 ===
try {
    const responseDir = path.dirname(RESPONSE_FILE);
    if (!fs.existsSync(responseDir)) fs.mkdirSync(responseDir, { recursive: true });

    if (fs.existsSync(RESPONSE_FILE)) {
        affectionResponses = JSON.parse(fs.readFileSync(RESPONSE_FILE, 'utf8'));
  console.log(`${colors.cyan}[ AFFECTION ]${colors.reset} ${colors.green}好感回應語句載入成功 ✅${colors.reset}`);
    } else {
        console.warn('[AFFECTION MANAGER] ⚠️ 未找到回應語句檔案，已初始化為空。');
    }
} catch (err) {
    console.error('[AFFECTION MANAGER] ❌ 載入回應語句失敗：', err.message);
}

// === 初始化好感度資料 ===
function initializeAffectionData() {
    const dataDir = path.dirname(DATA_FILE);
    try {
        if (!fs.existsSync(dataDir)) fs.mkdirSync(dataDir, { recursive: true });

        if (fs.existsSync(DATA_FILE)) {
            const raw = fs.readFileSync(DATA_FILE, 'utf8');
            userAffectionData = JSON.parse(raw);
            if (!userAffectionData || typeof userAffectionData !== 'object' || Array.isArray(userAffectionData)) {
                throw Error('好感度檔案格式錯誤');
            }
        } else {
            if (process.env.BASE_AFFECTION_FILE) throw Error('找不到指定的好感度檔案');
            userAffectionData = {};
            fs.writeFileSync(DATA_FILE, JSON.stringify(userAffectionData, null, 2), 'utf8');
        }

    console.log(`${colors.cyan}[ AFFECTION ]${colors.reset} ${colors.green}好感度資料初始化完成 ✅${colors.reset}`);
    } catch (err) {
        loadFailed = true;
        console.error('[AFFECTION MANAGER] ❌ 初始化好感度資料失敗：', err.message);
    }
}
if (process.env.BOT_STATE_STORAGE !== 'mongo') initializeAffectionData();

// === 儲存並同步資料 ===
// At most one active write plus one coalesced snapshot. The caller awaits
// local durability. GitHub propagation has its own ordered, bounded queue.
function latest(write) {
    let active = Promise.resolve(), queued;
    return value => {
        if (queued) {
            queued.value = value;
            return queued.done;
        }
        const next = queued = { value };
        next.done = active.then(() => {
            queued = undefined;
            return write(next.value);
        });
        active = next.done.catch(() => {});
        return next.done;
    };
}
const publish = latest(pushToGitHub);
const persist = latest(async () => {
    const json = JSON.stringify(userAffectionData, null, 2);
    await fs.promises.writeFile(DATA_FILE + '.tmp', json, { mode: 0o600 });
    await fs.promises.rename(DATA_FILE + '.tmp', DATA_FILE);
    if (!process.env.BASE_AFFECTION_FILE) {
        publish(json).catch(err => console.error('[AFFECTION MANAGER] GitHub', err.code || err.name));
    }
});
function saveData() {
    if (useProfiles || loadFailed) return;
    return persist();
}

// === 推送至 GitHub ===
async function pushToGitHub(content) {
    if (!GH_TOKEN || !GH_USERNAME || !GH_REPO) {
        console.warn('[AFFECTION MANAGER] ⚠️ GitHub 憑證資訊不完整，已跳過推送。');
        return;
    }

    const apiUrl = `https://api.github.com/repos/${GH_USERNAME}/${GH_REPO}/contents/${GH_FILE_PATH}`;
    let currentSha = null;
    let remoteContent = null;

    try {
        const res = await fetch(apiUrl, {
            signal: AbortSignal.timeout(10000),
            headers: {
                'Authorization': `Bearer ${GH_TOKEN}`,
                'User-Agent':    'Discord-Bot',
                'Accept':        'application/vnd.github.v3+json',
            },
        });

        if (res.ok) {
            const fileData = await res.json();
            currentSha     = fileData.sha;
            remoteContent  = Buffer.from(fileData.content, 'base64').toString('utf8');
        } else if (res.status !== 404) {
            throw new Error(await res.text());
        }
    } catch (err) {
        console.error('[AFFECTION MANAGER] ❌ 擷取 GitHub 資料失敗：', err.message);
        return;
    }

    let final = content;

    if (remoteContent) {
        try {
            const remoteData = JSON.parse(remoteContent);
            const localData  = JSON.parse(content);
            final = JSON.stringify({ ...remoteData, ...localData }, null, 2);
        } catch (err) {
            console.error('[AFFECTION MANAGER] ❌ 合併資料時發生錯誤：', err.message);
            return;
        }
    }

    try {
        const body = JSON.stringify({
            message: `Update user_affection.json at ${new Date().toISOString()}`,
            content: Buffer.from(final).toString('base64'),
            sha:     currentSha,
        });

        const res = await fetch(apiUrl, {
            signal: AbortSignal.timeout(10000),
            method:  'PUT',
            headers: {
                'Authorization': `Bearer ${GH_TOKEN}`,
                'User-Agent':    'Discord-Bot',
                'Content-Type':  'application/json',
            },
            body,
        });

        if (!res.ok) throw new Error(await res.text());

        console.log('[AFFECTION MANAGER] 🚀 好感度資料已成功同步至 GitHub。');
    } catch (err) {
        console.error('[AFFECTION MANAGER] ❌ 推送至 GitHub 失敗：', err.message);
    }
}

// === 工具函式 ===
function getTodayDateStr() {
    const now   = new Date();
    const utc   = now.getTime() + now.getTimezoneOffset() * 60000;
    const local = new Date(utc + 8 * 60 * 60000); // UTC+8

    return `${local.getFullYear()}-${(local.getMonth() + 1).toString().padStart(2, '0')}-${local.getDate().toString().padStart(2, '0')}`;
}

function ensureUserData(userId, today = getTodayDateStr()) {
    if (loadFailed) throw Error('好感度檔案讀取失敗');
    let changed = false;

    if (!userAffectionData[userId]) {
        userAffectionData[userId] = {
            affection:       0,
            lastGreetDate:   today,
            greetCountToday: 0,
        };
        changed = true;
    }

    if (userAffectionData[userId].lastGreetDate !== today) {
        userAffectionData[userId].lastGreetDate   = today;
        userAffectionData[userId].greetCountToday = 0;
        changed = true;
    }

    if (typeof userAffectionData[userId].greetCountToday !== 'number') {
        userAffectionData[userId].greetCountToday = 0;
        changed = true;
    }

    return changed;
}

// === 好感度操作 ===
function hasGreetedToday(userId) {
    if (useProfiles) return getGreetCount(userId).then(n => n > 0);
    ensureUserData(userId);
    return userAffectionData[userId].greetCountToday > 0;
}

function getGreetCount(userId, today = getTodayDateStr()) {
    if (useProfiles) return require('./economy').profile(userId).then(row => row.lastGreetDate === today ? row.greetCountToday : 0);
    ensureUserData(userId, today);
    return userAffectionData[userId].greetCountToday;
}

function addAffection(userId, amount = 1, today = getTodayDateStr(), reservation) {
    if (useProfiles) return require('./economy').greet(userId, today, amount === 1, reservation).then(result => {
        if (result && result.newAffection > 0 && result.newAffection % 5 === 0) {
            result.optionalSecretReveal = getRandomResponse(0, true);
        }
        return result;
    });
    const changed = ensureUserData(userId, today);
    const user = userAffectionData[userId];
    let changedDuringAdd = false;
    let secret = null;

    if (amount > 0 && user.lastGreetDate === today && user.greetCountToday >= 1) {
        return false;
    }

    if (amount > 0) {
        user.affection += amount;
        changedDuringAdd = true;
    }

    if (user.lastGreetDate !== today || user.greetCountToday === 0) {
        user.lastGreetDate = today;
        user.greetCountToday += 1;
        changedDuringAdd = true;
    } else if (amount === 0) {
        user.greetCountToday += 1;
        changedDuringAdd = true;
    }

    if (user.affection > 0 && user.affection % 5 === 0) {
        secret = getRandomResponse(0, true);
    }

    const result = {
        greetDate: today,
        newAffection:         user.affection,
        optionalSecretReveal: secret,
    };
    return changed || changedDuringAdd ? saveData().then(() => result) : result;
}

function getAffection(userId) {
    if (useProfiles) return require('./economy').profile(userId).then(row => row.affection);
    // Reading a balance must not reset a daily claim, even across midnight.
    return legacyProfile(userId)?.affection ?? 0;
}

function getAffectionLevel(affection) {
    return affection > 100 ? 11 : Math.min(Math.ceil(affection / 10), 10);
}

function getRandomResponse(level, isSecretReveal = false) {
    let responses;

    if (isSecretReveal) {
        responses = affectionResponses['secret_reveals'];
    } else {
        responses = affectionResponses[level.toString()];
    }

    if (!Array.isArray(responses) || responses.length === 0) {
        return isSecretReveal
            ? '（一陣低語在你耳邊迴響，但你無法聽清它的內容...）'
            : '（無法解析的回應，仿佛來自未知維度）';
    }

    return responses[Math.floor(Math.random() * responses.length)];
}
// === (新增) 排行榜功能 ===
/**
 * 獲取好感度排行榜資料
 * @param {number} limit - 要回傳的用戶數量上限
 * @returns {Array<{userId: string, affection: number}>} - 已排序的用戶好感度陣列
 */
async function getAffectionLeaderboard(limit) {
    if (loadFailed) throw Error('無法核對舊好感度檔案');
    if (process.env.BOT_STATE_STORAGE === 'mongo') await require('../db/mongodb').ensureRuntime();
    // Stable ties retain legacy insertion order, then Mongo cursor order.
    // Only keep the best candidates from each batch and unmerged legacy balances.
    const legacy = new Map();
    if (useProfiles) {
        for (const id of Object.keys(userAffectionData)) legacy.set(id, userAffectionData[id].affection || 0);
    }
    const top = [];
    const size = Number.isSafeInteger(limit) && limit >= 0 ? limit : Infinity;
    if (!size) return [];
    const trim = () => {
        top.sort((a, b) => b.affection - a.affection);
        if (top.length > size) top.length = size;
    };
    const offer = (userId, affection) => {
        top.push({ userId, affection });
        if (top.length >= size + 256) trim();
    };
    if (useProfiles) {
        const { profiles } = require('../db/mongodb').getBaseStorage();
        for await (const row of profiles.find({ affection: { $exists: true } }, { projection: { affection: 1 } })) {
            if (legacy.has(row._id)) legacy.set(row._id, row.affection);
            else offer(row._id, row.affection);
        }
    }
    trim();
    const newer = top.splice(0);
    if (useProfiles) {
        for (const [id, value] of legacy) offer(id, value);
    } else {
        for (const id in userAffectionData) {
            if (Object.hasOwn(userAffectionData, id)) offer(id, userAffectionData[id].affection || 0);
        }
    }
    for (const row of newer) top.push(row);
    trim();
    return top.slice(0, limit);
}

// === 匯出模組 ===
module.exports = {
    legacyProfile,
    saveData,
    getTodayDateStr,
    hasGreetedToday,
    getGreetCount,
    addAffection,
    getAffection,
    getAffectionLevel,
    getRandomResponse,
    getAffectionLeaderboard,
};
