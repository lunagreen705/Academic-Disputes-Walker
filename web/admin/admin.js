'use strict';
const el = id => document.getElementById(id);
const make = (tag, value, cls = '') => {
    const element = document.createElement(tag);
    element.textContent = value;
    element.className = cls;
    return element;
};
let key = '', generation = 0, timer;
const clock = time => new Date(time).toLocaleTimeString('zh-TW', { hour12: false, timeZone: 'Asia/Taipei' });
function logout() {
    ++generation;
    key = '';
    clearInterval(timer);
    timer = null;
    el('console').hidden = el('logout').hidden = true;
    el('entry').hidden = false;
    for (const id of ['services', 'events', 'metrics', 'updated', 'nodes', 'notice']) el(id).replaceChildren();
    el('token').focus();
}
function render(data) {
    el('entry').hidden = true;
    el('console').hidden = el('logout').hidden = false;
    el('updated').textContent = '台北 ' + clock(data.time);
    const metrics = [
        ['上線時間', Math.floor(data.uptime / 3600) + 'h ' + Math.floor(data.uptime / 60 % 60) + 'm'],
        ['記憶體 RSS', data.memory + ' MB'], ['音樂節點', data.music.length + ' / ' + data.totalNodes],
        ['異常 / 恢復', data.failures + ' / ' + data.recovered]
    ];
    el('metrics').replaceChildren(...metrics.map(([label, value]) => {
        const block = make('div', '', 'metric');
        block.append(make('small', label), make('strong', value));
        return block;
    }));
    for (const id of ['services', 'events']) {
        el(id).replaceChildren(...data[id].map(item => {
            const row = make('div', '', 'row');
            if (id === 'events') row.append(make('time', clock(item.time)));
            const tone = ['正常', '已恢復'].includes(item.state) ? 'ok' :
                ['暫停', '異常', '斷線'].includes(item.state) ? 'warn' : 'dim';
            row.append(make('b', item.name), make('span', [item.state, item.code].filter(Boolean).join(' '), tone));
            if (item.retryable) {
                const button = make('button', '重試');
                button.setAttribute('aria-label', '重試 ' + item.name);
                button.onclick = () => update(item.name);
                row.append(button);
            }
            return row;
        }));
    }
    if (!data.events.length) el('events').append(make('div', '目前沒有近期異常', 'empty'));
    el('nodes').textContent = '可用節點　' + (data.music.join('　·　') || '無');
}
async function update(service = '') {
    const version = ++generation;
    const request = (path, method) => fetch('/admin/api/' + path, {
        method, headers: { Authorization: 'Bearer ' + key }, cache: 'no-store', redirect: 'error',
        signal: AbortSignal.timeout(8000)
    });
    try {
        if (service) {
            const r = await request('retry/' + encodeURIComponent(service), 'POST');
            if (version !== generation) return;
            el('notice').textContent = r.ok ? '已安排檢查' : '服務忙碌、冷卻中或未啟用';
        }
        const r = await request('status', 'GET');
        if (version !== generation) return;
        if (r.status === 401) { logout(); el('notice').textContent = '管理金鑰無效。'; return; }
        if (!r.ok) throw Error();
        const data = await r.json();
        if (version !== generation) return;
        if (!service) el('notice').textContent = '';
        render(data);
        if (!timer) timer = setInterval(() => update(), 30000);
    } catch {
        if (version === generation) el('notice').textContent = '更新失敗，請檢查網路後重試。';
    }
}
el('login').onsubmit = event => {
    event.preventDefault();
    key = el('token').value.trim();
    el('token').value = '';
    update();
};
el('logout').onclick = logout;
el('refresh').onclick = () => update();
window.addEventListener('pagehide', logout);
