'use strict';
const path = require('node:path');
const colors = require('../../UI/colors/colors');

// A single backing object lets balance reads and in-process file edits agree.
// Mongo-only installations must never re-import an earlier snapshot.
function openLedger(fs, env) {
    const DATA_FILE = env.BASE_AFFECTION_FILE || path.join(__dirname, '../../data/entertainment/affection/user_affection.json');
    let userAffectionData = {};
    let loadFailed = false;
    function legacyProfile(id) {
        if (loadFailed) throw new Error('無法核對舊好感度檔案');
        return userAffectionData[id];
    }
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
                if (env.BASE_AFFECTION_FILE) throw Error('找不到指定的好感度檔案');
                userAffectionData = {};
                fs.writeFileSync(DATA_FILE, JSON.stringify(userAffectionData, null, 2), 'utf8');
            }

            console.log(`${colors.cyan}[ AFFECTION ]${colors.reset} ${colors.green}好感度資料初始化完成 ✅${colors.reset}`);
        } catch (err) {
            loadFailed = true;
            console.error('[AFFECTION MANAGER] ❌ 初始化好感度資料失敗：', err.message);
        }
    }
    if (env.BOT_STATE_STORAGE !== 'mongo') initializeAffectionData();
    return { DATA_FILE, userAffectionData, loadFailed, legacyProfile };
}

let current;
function ledger() {
    return current ??= openLedger(require('node:fs'), process.env);
}
module.exports = { ledger, openLedger };
