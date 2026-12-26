'use strict';

function totals() {
    return {
        counts: { critical: 0, extreme: 0, hard: 0, success: 0, failure: 0, fumble: 0 },
        messages: 0, rolls: 0, sanity: 0, loss: 0
    };
}

function count(row, result) {
    if (row.type === 'check' && row.command === 'ra' && Object.hasOwn(result.counts, row.result)) {
        result.counts[row.result]++;
    } else if (row.type === 'roll') result.rolls++;
    else if (row.type === 'sanity') {
        result.sanity++;
        result.loss += row.loss || 0;
    } else if (['message', 'action', 'dialogue'].includes(row.type)) result.messages++;
}

function summarize({ session, records, part }, now = new Date()) {
    const result = totals();
    const players = new Map();
    const parts = (session.parts || []).filter(p => !part || part === p.number);
    const duration = parts.reduce((ms, p) =>
        p.interrupted ? ms : ms + Math.max(0, new Date(p.endedAt || now) - new Date(p.startedAt)), 0);
    for (const row of records) {
        if (['note', 'mark', 'npc', 'narrate', 'ooc'].includes(row.type)) continue;
        const id = row.authorId || row.authorName;
        if (!players.has(id)) players.set(id, { ...totals(), cards: [] });
        const player = players.get(id);
        player.name = row.authorName;
        const card = row.cardName || (row.type === 'sanity' && row.name);
        if (card && !player.cards.includes(card)) player.cards.push(card);
        count(row, result);
        count(row, player);
    }
    return { ...result, name: session.logName + (part ? ' · 第 ' + part + ' 場' : ''),
        players: [...players.values()], parts: parts.length, incomplete: parts.some(p => p.interrupted), duration };
}

function playtime(data) {
    if (!data.parts) return '無場次時間資料';
    const seconds = Math.floor(data.duration / 1000);
    return `${data.parts} 場，共 ${Math.floor(seconds / 3600)} 小時 ${Math.floor(seconds / 60) % 60} 分 ${seconds % 60} 秒` +
        (data.incomplete ? '（未計入中斷場次）' : '');
}

function statistics(data) {
    if (data.legacy) return '舊版日誌沒有個別檢定資料，無法提供可靠的檢定統計。';
    const { critical, extreme, hard, success, failure, fumble } = data.counts;
    const passed = critical + extreme + hard + success;
    const failed = failure + fumble;
    const lines = [
        `📊 **${data.name}**　/ra 檢定共 ${passed + failed} 次`,
        `成功 ${passed} 次（大成功 ${critical}、極限 ${extreme}、艱難 ${hard}、一般 ${success}）`,
        `失敗 ${failed} 次（一般失敗 ${failure}、大失敗 ${fumble}）`,
        `${playtime(data)}　${data.players.length} 位玩家，發言 ${data.messages} 則`,
        `一般擲骰 ${data.rolls} 次，理智檢定 ${data.sanity} 次，合計扣除 ${data.loss} SAN`
    ];
    for (const player of data.players) {
        const c = player.counts;
        const ok = c.critical + c.extreme + c.hard + c.success;
        const total = ok + c.failure + c.fumble;
        const cards = player.cards.length ? '（' + player.cards.join('、') + '）' : '';
        lines.push(`• ${player.name}${cards}　發言 ${player.messages}，擲骰 ${player.rolls}，成功 ${ok}/${total}` +
            `（大成功 ${c.critical}、大失敗 ${c.fumble}），理智檢定 ${player.sanity}，扣除 ${player.loss} SAN`);
    }
    return lines.join('\n');
}

module.exports = { summarize, statistics, playtime };
