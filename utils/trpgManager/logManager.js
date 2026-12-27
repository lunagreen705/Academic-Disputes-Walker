'use strict';
const { PermissionFlagsBits: Flags } = require('discord.js');
const config = require('../../config');
const { createLogStore, LogError } = require('./logStore');
const { createJournal } = require('./logRetry');
const { exportFile, statistics, textFile, matches, partsList } = require('./logOutput');

const { createShares, registerRoutes, registerEditor, createCharacterAuth, readCanvas } = require('./logWeb');
const { attachmentsOf, captureImages, readImages } = require('./logMedia');

let store, shares, loadImages, saveImages, canvas, editorURL, characterAuth, characterDB, authOptions;

function installRoutes(app) {
    editorURL = registerEditor(app, undefined, () => characterAuth);
    characterAuth = createCharacterAuth(characterDB, editorURL, authOptions);
    canvas = readCanvas();
    registerRoutes(app, () => shares, { canvas });
}

function initialize(collections, options = {}) {
    store?.close();
    store = null;
    shares = null;
    characterDB = collections;
    authOptions = { discord: options.discord };
    characterAuth = createCharacterAuth(collections, editorURL, authOptions);
    if (!collections) return;
    shares = createShares(collections, { canvas, ...options.web });
    loadImages = row => readImages(collections.trpgLogEntryCollection, row);
    saveImages = files => captureImages(files, options.request);
    store = createLogStore(collections, { journal: options.journal || createJournal() });
    store.start(options.autoRetry !== false);
}

function scopeOf(source) {
    return { guildId: source.guildId || source.guild?.id, channelId: source.channelId || source.channel?.id };
}

function channelRule(source) {
    return store?.ruleFor(scopeOf(source)) || 'original';
}

function metadata(source) {
    const author = source.user || source.author;
    return {
        eventId: (source.user ? 'interaction:' : 'message:') + source.id,
        authorId: author.id, authorName: source.member?.displayName || author.username,
        at: source.createdAt || new Date()
    };
}

function authorize(source, state, action, legacy) {
    const owners = Array.isArray(config.ownerID) ? config.ownerID.map(String) :
        String(config.ownerID || '').split(/[\s,]+/);
    const permissions = source.memberPermissions || source.member?.permissionsIn?.(source.channel);
    const admin = owners.includes((source.user || source.author).id) || permissions?.has(Flags.Administrator);
    if (legacy && (!admin || !source.deferReply)) throw new LogError('舊版日誌僅限管理員或 Bot 擁有者透過斜線指令查閱。');
    if (admin) return;
    if (action === 'config') throw new LogError('只有伺服器管理員或 Bot 擁有者可以更改日誌設定。');
    const roles = source.member?.roles;
    if (state?.kpRoleId && (roles?.cache?.has(state.kpRoleId) || roles?.includes?.(state.kpRoleId))) return;
    if (!permissions?.has(Flags.ManageMessages)) throw new LogError('你需要本頻道的「管理訊息」權限或 KP 身分組。');
}

function validateOutput(source, channel) {
    const perms = channel?.permissionsFor?.(source.member);
    if (!channel?.send || ![0, 5].includes(channel.type) || channel.guildId !== scopeOf(source).guildId ||
        !perms?.has(Flags.ViewChannel) || !perms.has(Flags.SendMessages)) {
        throw new LogError('請指定同一伺服器中你能查看和發言的文字頻道。');
    }
    return channel;
}

function settingsFor(source, options) {
    const settings = {};
    if (options.reset) Object.assign(settings, { rule: 'original', kpRoleId: null, outputId: null });
    if (options.rule) settings.rule = options.rule;
    if (options.role) {
        const guild = scopeOf(source).guildId;
        if (options.role.id === guild || options.role.guild?.id !== guild) throw new LogError('請選擇本伺服器的特定 KP 身分組。');
        settings.kpRoleId = options.role.id;
    }
    if (options.output) settings.outputId = validateOutput(source, options.output).id;
    return settings;
}

function status({ state, pending, offline, blocked, volatile }) {
    const active = state?.isLogging ? '記錄中' : '已暫停';
    const lines = [
        state?.sessionId ? `${state.currentLogName}　${active}${state.part ? ' · 第 ' + state.part + ' 場' : ''}` :
            offline ? '無法確認記錄狀態' : '目前沒有使用中的日誌',
        `待補寫 ${pending} 筆　·　房規：${state?.rule === 'threshold' ? '分段' : '原房規'}`,
        'KP 身分組：' + (state?.kpRoleId ? `<@&${state.kpRoleId}>` : '未設定'),
        '指定分享頻道：' + (state?.outputId ? `<#${state.outputId}>` : '本頻道')
    ];
    if (offline) lines.push('資料庫離線，僅顯示上次確認的狀態。');
    if (pending) lines.push('將自動重試，也可用 /log retry 立即補寫。');
    if (volatile) lines.push('本機寫入失敗，請先補寫再重新啟動。');
    if (blocked) lines.push('待補寫檔案損壞，請聯絡 Bot 管理員。');
    return lines.join('\n');
}

const mentions = { parse: [], repliedUser: false };
const send = (channel, payload) => channel.send({ ...payload, allowedMentions: mentions });
const longReply = (name, content) => content.length > 1900 ? textFile(name, content) : { content };

function specialEvent(source, action, options) {
    const text = options.text?.trim();
    if (!text) throw new LogError('請填入內容。');
    if (action === 'npc' && (!options.npc || /[\r\n]/.test(options.npc))) throw new LogError('請填入單行 NPC 姓名。');
    const prefix = { mark: '🔖 ', npc: `【${options.npc}】`, narrate: '【旁白】', note: '' };
    return { ...metadata(source), type: action, text: prefix[action] + text };
}

async function handleLogCommand(source, action, logName, legacy = false, options = {}) {
    const slash = typeof source.deferReply === 'function';
    const respond = payload => slash
        ? source.editReply({ ...payload, allowedMentions: mentions })
        : source.reply({ ...payload, allowedMentions: mentions });
    try {
        const scope = scopeOf(source);
        const acknowledged = slash ? source.deferReply({ ephemeral: true }) : undefined;
        if (!store || !scope.guildId || !scope.channelId) {
            await acknowledged;
            if (!scope.guildId || !scope.channelId) throw new LogError('請在伺服器頻道中使用日誌。');
            throw new LogError('資料庫尚未連線，無法使用日誌。');
        }
        const special = ['mark', 'note', 'narrate', 'npc'].includes(action);
        // Queue before waiting for Discord. Read permissions against settings at this point in the queue.
        const args = {
            ...options, authorId: (source.user || source.author).id,
            authorize(state) {
                authorize(source, state, action, legacy);
                if (action === 'config') args.settings = settingsFor(source, options);
                if (special) args.event = specialEvent(source, action, options);
                if (!slash && ['get', 'revoke', 'export', 'note', 'notes', 'search'].includes(action)) {
                    throw new LogError('請使用 /log 斜線指令私下查閱或匯出。');
                }
            },
            async announce(content) {
                try { await send(source.channel, { content }); }
                catch { throw new LogError('無法在本頻道公告，未開始記錄或新增內容。請檢查 Bot 發言權限。'); }
            }
        };
        const data = await store.command(scope, action, logName, legacy, acknowledged, args);
        if (special) {
            const content = data.pending ? `已排入補寫，目前共 ${data.pending} 筆。${data.volatile ? '請勿重啟 Bot。' : ''}` :
                action === 'note' ? '已儲存私人筆記，只有你能透過 /log notes 查閱。' : '已發布並寫入日誌。';
            return await respond({ content });
        }
        if (action === 'list' || action === 'trash') {
            const title = legacy ? '舊版伺服器日誌（唯讀）' : action === 'trash' ? '本頻道回收桶' : '本頻道日誌';
            const lines = data.logs.map(row => {
                const active = data.state?.currentLogName === row.logName;
                return row.logName + (active ? (data.state.isLogging ? '（記錄中）' : '（暫停）') : '');
            });
            return await respond(longReply(title, [title, ...lines].join('\n') + (lines.length ? '' : '\n目前沒有日誌。')));
        }
        if (action === 'config' || action === 'status') return await respond({ content: status(data) });
        if (action === 'retry') return await respond({ content: `已補寫 ${data.count} 筆。` });
        if (action === 'revoke') {
            return await respond({ content: `已撤銷「${data.name}」的限時連結。無法撤回已下載的副本與舊版全文連結。` });
        }
        if (action === 'get') {
            if (legacy) return await respond({
                content: '舊版日誌附完整文字檔，可直接匯入畫布。',
                ...textFile(data.session.logName, data.session.content || '')
            });
            if (shares) {
                let link;
                try { link = await shares.issue(data, options.includeOoc); }
                catch (error) {
                    if (error instanceof LogError) throw error;
                    throw new LogError('建立限時連結失敗，請改用 /log export 私下下載日誌。');
                }
                return await respond(link);
            }
            const archive = await exportFile(data, 'json', loadImages);
            return await respond({ ...archive, content: '請在獨立畫布匯入附檔。檔案含團錄及已保存的圖片，請妥善保管。也能用 /log export 選 HTML 離線閱讀。' });
        }
        if (action === 'parts') return await respond(longReply('場次與書籤', partsList(data)));
        if (action === 'stat') return await respond(longReply('檢定統計', statistics(data)));
        if (action === 'notes' || action === 'search') return await respond(longReply('查詢結果', matches(data)));
        if (['del', 'restore', 'rename'].includes(action)) {
            const verb = { del: '已移至回收桶', restore: '已復原', rename: '已改名為' }[action];
            return await respond({ content: `${verb}「${data.name}」。` });
        }
        if (action === 'new' || action === 'on') {
            if (slash) await respond({ content: `正在記錄「${data.name}」。` });
            return;
        }
        const crossPost = options.share && data.outputId && data.outputId !== scope.channelId;
        if (action === 'off' || action === 'halt' || (action === 'end' && crossPost)) {
            await send(source.channel, { content: `📖 ${action === 'off' ? '暫停' : '結束'}記錄「${data.name || data.session.logName}」。` });
            if (action !== 'end') {
                if (slash) await respond({ content: '已完成。' });
                return;
            }
        }
        if (options.format === 'json' && (options.share || legacy || action !== 'export')) {
            throw new LogError('畫布匯入檔只支援私下匯出單份新版日誌。');
        }
        let payload;
        try {
            payload = await exportFile(data, options.format || (action === 'end' ? 'html' : 'docx'), loadImages);
        } catch (error) {
            if (error instanceof LogError) throw error;
            throw new LogError((action === 'end' ? '已結束記錄。' : '') + '產生檔案失敗，請用 /log export 改選其他格式。');
        }
        if (legacy || action === 'merge' || (action !== 'end' && !options.share)) return await respond(payload);
        let output = source.channel;
        if (crossPost) {
            const target = await source.guild.channels.fetch(data.outputId).catch(() => null);
            output = validateOutput(source, target);
        }
        try {
            await send(output, { ...payload, content: action === 'end' ? '🔚 已結束記錄，附上日誌。' : '📖 跑團日誌' });
        } catch {
            throw new LogError('分享失敗，已保存日誌。請確認附件大小與權限，再用 /log export 匯出。');
        }
        if (slash) await respond({ content: `已分享至 <#${output.id}>。` });
    } catch (error) {
        if (!(error instanceof LogError)) console.error('[TRPG] 日誌操作失敗', error.code || error.name);
        const content = error instanceof LogError ? error.message : '無法確認操作結果，請使用 /log status 或 /log list 查看狀態。';
        if (!slash || source.deferred) await respond({ content }).catch(() => {});
    }
}

async function record(source, pending) {
    const scope = scopeOf(source);
    if (!store || !scope.guildId || !scope.channelId || !source.id) return;
    try {
        const info = metadata(source);
        const withAuthor = entry => entry && { ...entry, ...info };
        const task = typeof pending === 'function' ? async () => withAuthor(await pending()) :
            Promise.resolve(pending).then(withAuthor);
        const result = await store.append(scope, task);
        if (result?.first) {
            const content = '⚠️ 日誌暫時無法寫入，已開始排隊。請用 /log status 查看。' +
                (result.volatile ? '本機無法保存，請勿重啟 Bot。' : '');
            await send(source.channel, { content });
        }
    } catch (error) {
        // A database failure must never trigger a second Discord reply or a reroll.
        console.error('[TRPG] 無法記錄事件', error.code || error.name);
    }
}

function recordMessage(message) {
    if (message.author.bot) return;
    const files = attachmentsOf(message);
    const text = (message.content || '').trim();
    if (!text && !files.length) return;
    const type = /^(\(\([\s\S]*\)\)|（（[\s\S]*））)$/.test(text) ? 'ooc' :
        /^「[\s\S]+」$/.test(text) ? 'dialogue' : /^\*[^*][\s\S]*\*$/.test(text) ? 'action' : 'message';
    const entry = { type, text: message.content || '' };
    if (!files.length) return record(message, entry);
    const capture = saveImages;
    return record(message, async () => ({ ...entry, ...await capture(files) }));
}

module.exports = {
    stopRetries: () => store?.close(),
    drain: () => store?.drain(),
    initialize, installRoutes, getEditorURL: () => editorURL, getEditorAuth: () => characterAuth, handleLogCommand, channelRule, recordMessage, recordRoll: record };
