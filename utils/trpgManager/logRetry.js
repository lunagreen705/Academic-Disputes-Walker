'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// One writer per bot. The queue stores no credentials and stays outside the repo.
function createJournal(directory = process.env.TRPG_PENDING_DIR ||
    path.join(process.env.BOT_STATE_DIR || path.join(os.homedir(), '.academic-disputes-walker'), 'trpg-pending')) {
    const queues = new Map();
    const memoryOnly = new Set();
    const blocked = new Set();
    const file = key => path.join(directory, encodeURIComponent(key) + '.json');

    if (directory && fs.existsSync(directory)) {
        let names;
        try { names = fs.readdirSync(directory); }
        catch { throw new Error('無法讀取 TRPG 待補寫目錄，請檢查權限。'); }
        for (const name of names) {
            if (!name.endsWith('.json')) continue;
            let key;
            try { key = decodeURIComponent(name.slice(0, -5)); }
            catch { continue; }
            if (!/^[\w-]+:[\w-]+$/.test(key)) continue;
            try {
                const queue = JSON.parse(fs.readFileSync(file(key), 'utf8'));
                if (!Array.isArray(queue) || queue.some(row => !row.session || !row.event?.eventId)) {
                    throw new Error('invalid queue');
                }
                if (queue.length) queues.set(key, queue);
            } catch {
                // Never replace a damaged file with an empty queue.
                blocked.add(key);
                console.error('[TRPG] 待補寫檔案無法載入', key);
            }
        }
    }

    function save(key, rows) {
        if (rows.length) queues.set(key, rows);
        else queues.delete(key);
        if (!directory || blocked.has(key)) return;
        try {
            fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
            const target = file(key);
            if (rows.length) {
                fs.writeFileSync(target + '.tmp', JSON.stringify(rows), { mode: 0o600 });
                fs.renameSync(target + '.tmp', target);
            } else {
                fs.rmSync(target, { force: true });
            }
            memoryOnly.delete(key);
        } catch {
            memoryOnly.add(key);
            console.error('[TRPG] 待補寫檔案無法更新', key);
        }
    }
    return {
        keys: () => [...queues.keys()],
        rows: key => queues.get(key) || [],
        blocked: key => blocked.has(key),
        volatile: key => memoryOnly.has(key),
        save
    };
}

module.exports = { createJournal };
