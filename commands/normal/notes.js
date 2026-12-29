'use strict';
const notes = require('../../utils/normal/notes');

const statusChoices = [
    { name: '筆記', value: 'note' }, { name: '待辦', value: 'todo' }, { name: '完成', value: 'done' }
];
const filterChoices = [
    { name: '未封存', value: 'active' }, { name: '待辦', value: 'todo' }, { name: '已完成', value: 'done' },
    { name: '已封存', value: 'archived' }, { name: '全部（含封存）', value: 'all' }
];
const str = (name, description, max, required = false, choices) =>
    ({ name, description, type: 3, required, ...(max ? { max_length: max } : {}), ...(choices ? { choices } : {}) });
const id = () => str('id', '清單中的筆記 ID', 16, true);
const title = (required) => str('標題', '筆記標題（最多 80 字）', notes.LIMITS.title, required);
const body = (required) => str('內容', '筆記文字（最多 1400 字）', notes.LIMITS.body, required);
const tags = () => str('標籤', '以逗號分隔，最多五個；編輯時輸入 - 清空', 105);
const status = () => str('狀態', '筆記、待辦或完成', null, false, statusChoices);
const filter = () => str('篩選', '預設只列未封存筆記', null, false, filterChoices);
const page = () => ({ name: '頁碼', description: '每頁 8 筆', type: 4, min_value: 1, max_value: 100, required: false });
const sub = (name, description, options = []) => ({ name, description, type: 1, options });
const STATUS = { note: '筆記', todo: '待辦', done: '完成' };
const mentions = () => ({ parse: [], users: [], roles: [], repliedUser: false });
const safeLine = value => value.replace(/[\\`*_~|>\[\]]/g, '\\$&').replace(/[\r\n\t\u2028\u2029]/gu, ' ');
const labels = note => (note.archived ? '封存 · ' : '') + STATUS[note.status];
function renderNote(note) {
    const heading = [
        '私人筆記｜' + labels(note),
        'ID：' + note.id,
        '標題：' + note.title,
        '標籤：' + (note.tags.join('、') || '無'),
        '更新：' + note.updatedAt,
        '',
        note.body,
    ].join('\n');
    // Limits above leave a margin below Discord's 2000 UTF-16 code units.
    if (heading.length > 2000) throw Error('Note response exceeded bound');
    return heading;
}
function renderList(result) {
    if (!result.total) return '沒有符合條件的私人筆記。可使用 /筆記 新增 建立筆記。';
    const lines = result.rows.map(n => '`' + n.id + '`｜' + labels(n) + '｜' + safeLine(n.title));
    return ['私人筆記｜共 ' + result.total + ' 筆，第 ' + result.page + '/' + result.pages + ' 頁', ...lines,
        '以 /筆記 查看 搭配 ID 開啟，或使用搜尋與頁碼篩選。'].join('\n');
}
const notFound = '找不到這份筆記。請用 /筆記 清單 或 搜尋 確認 ID。';

// The Discord handler only trusts interaction.user.id. No caller-supplied user,
// guild or channel may change which data is read, updated or exported.
function createCommand(store = notes) {
    return {
        name: '筆記',
        description: '自己的私人筆記、待辦、搜尋及匯出（不使用 AI）',
        options: [
            sub('新增', '新增私人筆記或待辦', [title(true), body(true), tags(), status()]),
            sub('清單', '顯示自己的筆記清單', [filter(), page()]),
            sub('搜尋', '在自己的標題、內容及標籤搜尋文字', [str('關鍵字', '直接搜尋文字，不需 AI', 100, true), filter(), page()]),
            sub('查看', '查看一份自己的筆記', [id()]),
            sub('編輯', '修改自己的標題、內容、標籤或狀態', [id(), title(false), body(false), tags(), status()]),
            sub('封存', '封存而不刪除自己的筆記', [id()]),
            sub('還原', '從封存還原自己的筆記', [id()]),
            sub('刪除', '永久刪除自己的筆記（須明確確認）', [id(), { name: '確認', description: '確定永久刪除？無法由機器人還原', type: 5, required: true }]),
            sub('匯出', '下載自己的全部筆記 JSON（含封存）')
        ],
        async run(_client, interaction) {
            await interaction.deferReply({ ephemeral: true, allowedMentions: mentions() });
            const send = payload => interaction.editReply({ ...payload, allowedMentions: mentions(), flags: 4 });
            const user = interaction.user?.id;
            const o = interaction.options;
            const action = o.getSubcommand();
            try {
                switch (action) {
                case '新增': {
                    const result = await store.create(user, interaction.id, {
                        title: o.getString('標題', true), body: o.getString('內容', true),
                        tags: o.getString('標籤'), status: o.getString('狀態')
                    });
                    return send({ content: (result.created ? '已儲存私人筆記。' : '這份筆記已儲存。') + '\nID：`' + result.note.id + '`' });
                }
                case '清單':
                case '搜尋': {
                    const result = await store.list(user, {
                        filter: o.getString('篩選') || 'active',
                        query: action === '搜尋' ? o.getString('關鍵字', true) : null,
                        page: o.getInteger('頁碼') ?? 1
                    });
                    return send({ content: renderList(result) });
                }
                case '查看': {
                    const note = await store.view(user, o.getString('id', true));
                    return send({ content: note ? renderNote(note) : notFound });
                }
                case '編輯': {
                    const ok = await store.edit(user, o.getString('id', true), {
                        title: o.getString('標題'), body: o.getString('內容'),
                        tags: o.getString('標籤'), status: o.getString('狀態')
                    });
                    return send({ content: ok ? '私人筆記已更新。' : notFound });
                }
                case '封存':
                case '還原': {
                    const archived = action === '封存';
                    const ok = await store.archive(user, o.getString('id', true), archived);
                    return send({ content: ok ? (archived ? '已封存，可使用 /筆記 還原 重新顯示。' : '已還原筆記。') : notFound });
                }
                case '刪除': {
                    const ok = await store.remove(user, o.getString('id', true), o.getBoolean('確認', true));
                    return send({ content: ok ? '已永久刪除這份私人筆記。' : notFound });
                }
                case '匯出': {
                    const result = await store.exportOwn(user);
                    return send({
                        content: '你的私人筆記：' + result.count + ' 筆（含封存）。附件含原文，請妥善保管。',
                        files: [{ attachment: result.buffer, name: 'walker-notes.json' }]
                    });
                }
                default: return send({ content: '未知的筆記子指令。' });
                }
            } catch (error) {
                // Do not log private text, query values, Mongo connection errors or document contents.
                const message = error instanceof notes.NoteError ? error.message :
                    '私人筆記暫時無法處理。請先查看清單確認操作結果，稍後再試。';
                return send({ content: message });
            }
        }
    };
}
module.exports = { ...createCommand(), createCommand, renderNote, renderList };
