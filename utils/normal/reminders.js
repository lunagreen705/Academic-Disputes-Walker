'use strict';

const DAY = 86_400_000;
const TAIPEI = 8 * 3600_000;

// These are the three five-field schedules produced by /task. Old single
// reminders have no year, so migrate them to the next matching Taipei date.
function nextOccurrence(expression, after) {
    const [minute, hour, day, month, weekday] = expression.split(' ');
    const time = (+hour * 60 + +minute) * 60_000;
    if (!(time >= 0 && time < DAY) || !(+minute >= 0 && +minute < 60)) return null;
    let candidate = Math.floor((after + TAIPEI) / DAY) * DAY + time;
    if (candidate - TAIPEI <= after) candidate += DAY;
    if (weekday !== '*') {
        if (!/^[0-7]$/.test(weekday)) return null;
        candidate += ((Number(weekday) - new Date(candidate).getUTCDay() + 7) % 7) * DAY;
    }
    if (day === '*' && month === '*') return candidate - TAIPEI;
    const year = new Date(candidate).getUTCFullYear();
    for (let y = year; y <= year + 8; y++) {
        const stamp = Date.UTC(y, +month - 1, +day) + time;
        const date = new Date(stamp);
        if (stamp >= candidate && date.getUTCMonth() + 1 === +month && date.getUTCDate() === +day) {
            return stamp - TAIPEI;
        }
    }
    return null;
}

function prepare(task, now) {
    const nextAt = task.nextAt ?? nextOccurrence(task.cronExpression || '', now);
    if (!Number.isFinite(nextAt)) return { ...task, enabled: false, failure: '時間格式錯誤，請重新編輯' };
    return { ...task, nextAt };
}

// Wait for every receipt even if one write fails early.
async function settleWrites(operations) {
    const results = await Promise.allSettled(operations);
    const failed = results.find(row => row.status === 'rejected');
    if (failed) throw failed.reason;
}

function createReminders(initial, write, send, now = Date.now) {
    if (!Array.isArray(initial)) throw new Error('個人提醒格式錯誤');
    let tasks = initial.map(task => prepare(task, now()));
    let dirty = false;
    const busy = new Set();
    const matches = (task, id, userId) => task.id === id && task.userId === userId;
    const key = task => task.userId + ':' + task.id;

    function commit(next) {
        write(next);
        tasks = next;
        dirty = false;
    }

    // An acknowledged delivery must not be resent every tick if the disk fills.
    function checkpoint(next) {
        tasks = next;
        dirty = true;
        commit(tasks);
    }

    function upsert(input) {
        if (busy.has(key(input)) || input.action !== 'sendDirectMessage') return false;
        const index = tasks.findIndex(t => matches(t, input.id, input.userId));
        const next = tasks.slice();
        const task = prepare(input, now());
        if (input.enabled && !task.enabled) return false;
        if (index < 0) next.push(task);
        else next[index] = task;
        commit(next);
        return true;
    }

    function remove(id, userId) {
        const task = tasks.find(t => matches(t, id, userId));
        if (!task || busy.has(key(task))) return false;
        commit(tasks.filter(t => t !== task));
        return true;
    }

    async function deliver(task) {
        const id = key(task);
        if (busy.has(id) || !task.enabled || !tasks.includes(task)) return;
        const stamp = now();
        if ((task.end_date && Date.parse(task.end_date) < stamp) ||
            (task.occurrence_count && task.executedCount >= task.occurrence_count)) {
            remove(task.id, task.userId);
            return;
        }
        if (stamp < (task.retryAt ?? task.nextAt)) return;
        busy.add(id);
        try {
            let updated;
            try {
                await send(task);
            } catch (error) {
                const failures = (task.failures || 0) + 1;
                const failure = error.code === 50007 ? '無法私訊，請檢查隱私設定' : '私訊傳送失敗';
                const retryAt = now() + (failures === 1 ? 60_000 : 300_000);
                updated = { ...task, failures, failure, enabled: failures < 3,
                    retryAt: failures < 3 ? retryAt : null };
            }
            if (!updated) {
                const executedCount = (task.executedCount || 0) + 1;
                if (!task.occurrence_count || executedCount < task.occurrence_count) {
                    const nextAt = nextOccurrence(task.cronExpression, now());
                    updated = { ...task, executedCount, nextAt, failure: null, failures: 0, retryAt: null };
                    if (!nextAt) updated.enabled = false;
                }
            }
            checkpoint(tasks.flatMap(row => row !== task ? [row] : updated ? [updated] : []));
        } finally {
            busy.delete(id);
        }
    }

    async function tick() {
        if (dirty) commit(tasks);
        const time = now();
        const due = tasks.filter(t => t.enabled && !busy.has(key(t)) &&
            ((t.retryAt ?? t.nextAt) <= time || (t.end_date && Date.parse(t.end_date) < time) ||
                (t.occurrence_count && t.executedCount >= t.occurrence_count)));
        // Each reminder can be in flight at most once. Re-read the current list
        // before replacing a row so concurrent completions preserve other edits.
        await settleWrites(due.map(deliver));
    }

    return { list: () => tasks.map(t => ({ ...t })), tick, upsert, remove, flush() { if (dirty) commit(tasks); } };
}

module.exports = { createReminders, nextOccurrence, settleWrites };
