'use strict';

const state = require('../runtimeState');
const source = 'https://www.cwa.gov.tw/V8/C/P/Warning/W26.html';
const rain = /大雨|豪雨|豪[（(]大[）)]雨/;
const list = value => value == null ? [] : Array.isArray(value) ? value : [value];
const collapse = value => String(value || '').replace(/\s+/g, ' ').trim();

function instant(value) {
    if (!value) return NaN;
    const text = value.trim().replace(' ', 'T');
    return Date.parse(/(?:Z|[+-]\d\d:?\d\d)$/.test(text) ? text : text + '+08:00');
}

// CWA W-C0033-002 is an event feed. A missing/invalid response must never
// be interpreted as the cancellation of an earlier warning.
function parseWarnings(data, now = Date.now()) {
    if (![true, 'true'].includes(data?.success) || !Array.isArray(data.records?.record)) {
        throw new Error('無法辨識氣象署警特報資料');
    }
    const alerts = [];
    for (const record of data.records.record) {
        const info = record?.datasetInfo;
        const title = collapse(info?.datasetDescription);
        if (!title) throw new Error('警特報缺少類別');
        const hazards = list(record.hazardConditions?.hazards?.hazard)
            .flatMap(hazard => list(hazard.info)).filter(h => rain.test(h.phenomena));
        if (!rain.test(title) && !hazards.length) continue;
        if (/解除|取消/.test(title)) continue;
        const start = instant(info.validTime?.startTime || info.issueTime);
        const end = instant(info.validTime?.endTime);
        if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) throw new Error('警特報效期不明');
        if (end <= now) continue;
        const content = list(record.contents?.content).map(row => collapse(row.contentText)).filter(Boolean).join('\n');
        const areas = hazards.map(h => {
            const names = list(h.affectedAreas?.location).map(row => row.locationName).filter(Boolean);
            return names.length ? h.phenomena + '　' + [...new Set(names)].sort().join('、') : '';
        }).filter(Boolean).sort().join('\n');
        if (!areas && !content) throw new Error('缺少警特報影響範圍');
        alerts.push({ title, start, end, areas, content });
    }
    return alerts.sort((a, b) => a.title.localeCompare(b.title) || a.start - b.start);
}

const date = new Intl.DateTimeFormat('zh-TW', {
    timeZone: 'Asia/Taipei', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
});

function bulletin(alerts, label = '目前發布') {
    const details = alerts.map(row => [
        `**${row.title}**　${date.format(row.start)} 至 ${date.format(row.end)}（台北時間）`,
        row.areas, row.content
    ].filter(Boolean).join('\n')).join('\n\n');
    let summary = details || '本次查詢未列出有效的豪大雨特報。';
    if (summary.length > 1750) summary = summary.slice(0, 1700) + '…（節錄，完整範圍請看氣象署）';
    return {
        content: `🌧️ **豪大雨特報｜${label}**\n${summary}\n中央氣象署 <${source}>`,
        allowedMentions: { parse: [] }
    };
}

function createMonitor(channelIds, fetchAlerts, send, storage = state) {
    let busy = false;
    return async function poll() {
        if (busy) return;
        busy = true;
        try {
            const alerts = await fetchAlerts();
            const status = storage.read('rain-alerts.json', {});
            const signature = JSON.stringify(alerts);
            for (const id of channelIds) {
                const last = status[id];
                if (last?.signature === signature) {
                    if (last.missing) {
                        status[id] = { signature };
                        storage.write('rain-alerts.json', status);
                    }
                    continue;
                }
                const wasActive = last && last.signature !== '[]';
                if (!alerts.length && !wasActive) continue;
                // Require two valid snapshots before reporting an alert has left the feed.
                if (!alerts.length && !last.missing) {
                    status[id] = { ...last, missing: true };
                    storage.write('rain-alerts.json', status);
                    continue;
                }
                const label = !alerts.length ? '已到期或解除' : wasActive ? '更新' : '發布';
                try {
                    await send(id, bulletin(alerts, label));
                } catch (error) {
                    console.error('[RAIN] 頻道推播失敗，下次重試', error.code || error.name);
                    continue;
                }
                status[id] = { signature };
                storage.write('rain-alerts.json', status);
            }
        } finally {
            busy = false;
        }
    };
}

function destinations(automatic, override) {
    if (override?.trim().toLowerCase() === 'off') return [];
    const ids = override?.trim() ? override.split(',').map(id => id.trim()) :
        automatic.filter(t => t.enabled && t.action === 'weatherAirQualityPush').map(t => t.args?.channelId);
    return [...new Set(ids.filter(id => typeof id === 'string' && /^\d{15,22}$/.test(id)))];
}

module.exports = { parseWarnings, createMonitor, bulletin, destinations };
