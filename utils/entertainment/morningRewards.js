'use strict';
const fs = require('node:fs');
const path = require('node:path');
const inventory = require('./inventoryManager');
const decks = require('./deckManager');

// 單一 Bot 執行個體的待發紀錄。獨立於會同步到 GitHub 的好感度檔案。
const directory = process.env.MORNING_REWARD_DIR || path.join(__dirname, '../../data/entertainment/affection');
const file = path.join(directory, 'morning-pending.json');
const active = new Set();
let pending;
let timer;

function read() {
    if (!pending) {
        const entries = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
        if (!Array.isArray(entries)) throw new Error('待發紀錄格式錯誤');
        pending = entries;
    }
    return pending;
}

function save(next) {
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(next), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
    pending = next;
}

// 首次問候先落盤，再累計好感。重試沿用原訊息編號、評分、稀有度抽值。
function reserve(userId, id, day) {
    const existing = read().find(x => x.userId === userId && x.day === day);
    if (existing) return existing.score;
    const score = Math.floor(Math.random() * 101);
    save([...pending, { userId, id, day, score, roll: Math.random() }]);
    return score;
}

async function deliver(userId) {
    if (active.has(userId)) return { busy: true };
    active.add(userId);
    const items = [];
    let confirmed = false;
    try {
        // MongoDB 以最後入帳日防重，必須先補舊日；任一筆失敗就暫停該玩家。
        const queue = read().filter(x => x.userId === userId).sort((a, b) => a.day.localeCompare(b.day));
        for (let entry of queue) {
            if (!entry.name) {
                const name = decks.drawFromDeck('異常物品');
                if (typeof name !== 'string' || !name.trim() || name.length > 100) {
                    throw new inventory.InventoryError('異常物品牌堆暫時無法使用。');
                }
                const prepared = { ...entry, name };
                save(pending.map(x => x === entry ? prepared : x));
                entry = prepared;
            }
            const item = await inventory.morningDrop(userId, entry.id, entry.day, entry.score,
                () => entry.name, () => entry.roll);
            // null 代表先前已入帳（包含寫入成功但連線中斷），也可安全移除。
            if (item) items.push(item);
            else confirmed = true;
            save(pending.filter(x => x !== entry));
        }
        return { items, confirmed };
    } catch (error) {
        console.error('[ MORNING ] 稍後重試道具結算', error.message);
        return { items, retry: error instanceof inventory.InventoryError ? error.message : '尚未確認入帳。' };
    } finally {
        active.delete(userId);
    }
}

async function retryPending() {
    const users = new Set(read().map(x => x.userId));
    for (const userId of users) await deliver(userId);
}

function startRetries() {
    if (timer) return;
    const run = async () => {
        try {
            await retryPending();
        } catch (error) {
            console.error('[ MORNING ] 無法讀取待發紀錄', error.message);
        }
        timer = setTimeout(run, 5 * 60_000);
        timer.unref();
    };
    timer = setTimeout(run, 0);
    timer.unref();
}

module.exports = { reserve, deliver, startRetries };
