'use strict';

const { createHash, randomBytes, randomInt } = require('node:crypto');
const { roster } = require('./investigatorStore');

const minute = 60000;
const ticketTTL = 5 * minute;
const sessionTTL = 8 * 60 * minute;
const nonce = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('base64url');
const valid = s => typeof s === 'string' && /^[a-zA-Z0-9_-]{43}$/.test(s);

class AccessError extends Error {
    constructor(status, message) { super(message); this.status = status; }
}
function expired() {
    throw new AccessError(401, '連線已過期或已撤銷，請在原頻道重新使用 /pc editor。');
}
function badLink() {
    throw new AccessError(401, '連結或配對碼無效、已使用或已逾時。請確認私人回覆，必要時重新執行 /pc editor。');
}

function createCharacterAuth(collections, editorURL, options = {}) {
    const sessions = collections?.cocWebSessionCollection;
    const cards = collections?.cocCharacterCollection;
    if (!sessions || !cards || !editorURL) return null;
    const { now = Date.now, request = globalThis.fetch, discord,
        clientId = process.env.TRPG_DISCORD_CLIENT_ID, secret = process.env.TRPG_DISCORD_CLIENT_SECRET } = options;
    const redirect = new URL('callback', editorURL).href;
    const origin = new URL(editorURL).origin;
    let ready;
    const until = ttl => new Date(now() + ttl);
    const live = () => ({ $gt: new Date(now()) });
    // TTL is for physical cleanup only. All authentication reads check expiry explicitly.
    async function init() {
        ready ??= sessions.createIndex({ proof:1 }, { sparse:true })
            .then(() => sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }))
            .catch(e => { ready = null; throw e; });
        await ready;
    }
    function identity(interaction) {
        const { guildId, channelId, user } = interaction;
        if (!guildId || !channelId || !user?.id) throw new AccessError(403, '請在伺服器內使用這項指令。');
        return { guildId, channelId, userId: user.id, userName: user.username,
            guild: interaction.guild?.name || guildId, channel: interaction.channel?.name || channelId };
    }
    async function issue(interaction) {
        const scope = identity(interaction);
        if (clientId && interaction.applicationId && clientId !== interaction.applicationId) {
            throw new AccessError(503, 'Discord 登入應用程式設定不符，請聯絡管理員。');
        }
        await init();
        const ticket = nonce();
        const pin = clientId ? null : String(randomInt(0, 100000000)).padStart(8,'0');
        const mode = clientId ? 'oauth' : 'pair';
        await sessions.insertOne({ _id: 'invite:'+digest(ticket), kind: mode, origin, scope, tries: 0,
            proof: pin ? digest(ticket + ':' + pin) : null, expiresAt: until(ticketTTL) });
        const url = editorURL + '#' + mode + '=' + ticket;
        const note = pin ? '請在開啟的手冊輸入配對碼 ||' + pin + '||' : '請以發出指令的 Discord 帳號登入。';
        return '調查員手冊　<' + url + '>\n' + note +
            '\n限本人使用，連結 5 分鐘內有效一次。請勿分享或轉貼。可用 /pc logout 撤銷本伺服器的網頁登入。';
    }
    async function revoke(interaction) {
        const scope = identity(interaction);
        await sessions.deleteMany({ 'scope.userId': scope.userId, 'scope.guildId': scope.guildId });
    }
    async function verifyMember(scope) {
        if (!discord) return;
        const guild = discord.guilds.cache.get(scope.guildId);
        if (!guild) expired();
        try {
            const member = await guild.members.fetch({ user: scope.userId, force: true });
            if (member?.id !== scope.userId) expired();
        } catch (e) {
            if (e instanceof AccessError || e.code === 10007 || e.code === 10013) expired();
            throw new AccessError(503, '暫時無法確認伺服器成員資格，請稍後再試。');
        }
    }
    // Keep a single row throughout verification. A simultaneous /pc logout deletes
    // that row, so a delayed Discord response cannot bring back a revoked login.
    function claim(query) {
        return sessions.findOneAndUpdate(query, {
            $set:{kind:'pending'}, $unset:{proof:'',challenge:''}
        }, { returnDocument:'after', includeResultMetadata:false });
    }
    async function advance(row, fields) {
        const result = await sessions.updateOne({ _id:row._id, kind:'pending', origin, expiresAt:live() },
            { $set:fields });
        if (!result.matchedCount) expired();
    }
    async function consume(ticket, pin) {
        if (!valid(ticket)) badLink();
        const base = { _id:'invite:'+digest(ticket), origin, expiresAt: live(), tries:{ $lt:5 } };
        const query = { ...base, kind: clientId ? 'oauth' : 'pair' };
        if (!clientId) {
            if (typeof pin !== 'string' || !/^\d{8}$/.test(pin)) badLink();
            query.proof = digest(ticket+':'+pin);
        }
        const invite = await claim(query);
        if (!invite) {
            if (!clientId) await sessions.updateOne({ ...base, kind:'pair' }, { $inc:{ tries:1 } });
            badLink();
        }
        return invite;
    }
    async function login(row) {
        const { scope } = row;
        await verifyMember(scope);
        const token = nonce(), context = nonce(), expiresAt = until(sessionTTL);
        await advance(row, { proof:digest(token), kind:'session', context,
            checkedAt:new Date(now()), expiresAt });
        return { token, ttl:sessionTTL, info:{ context, ...publicScope(scope), expiresAt } };
    }
    function publicScope(scope) {
        return { user: scope.userName, guild: scope.guild, channel: scope.channel };
    }
    async function start({ ticket, pin }) {
        const row = await consume(ticket, pin);
        if (!clientId) return login(row);
        // PKCE verifier stays in an HttpOnly cookie. Bind the server state to this browser.
        const state = nonce(), verifier = nonce();
        await advance(row, { proof:digest(state), kind:'oauth-state',
            challenge:digest(verifier), expiresAt:until(ticketTTL) });
        const params = new URLSearchParams({ client_id:clientId, redirect_uri:redirect, response_type:'code',
            state, scope:'identify', code_challenge:digest(verifier), code_challenge_method:'S256' });
        return { verifier, ttl:ticketTTL, authorize:'https://discord.com/oauth2/authorize?'+params };
    }
    async function callback({ state, code, iss }, verifier) {
        if (!clientId || !valid(state) || !valid(verifier) || (iss!=null && iss!=='https://discord.com')) badLink();
        const row = await claim({ proof:digest(state), kind:'oauth-state', origin,
            challenge:digest(verifier), expiresAt:live() });
        if (!row || typeof code !== 'string' || !code || code.length > 1024) badLink();
        const body = new URLSearchParams({ grant_type:'authorization_code', client_id:clientId,
            redirect_uri:redirect, code, code_verifier:verifier });
        if (secret) body.set('client_secret',secret);
        const tokens = await request('https://discord.com/api/oauth2/token', {
            method:'POST', body, redirect:'error', signal:AbortSignal.timeout(8000),
            headers:{'content-type':'application/x-www-form-urlencoded'}
        });
        if (!tokens.ok) badLink();
        const { access_token } = await tokens.json();
        if (!access_token) badLink();
        const profile = await request('https://discord.com/api/v10/users/@me', {
            headers:{ Authorization:'Bearer '+access_token }, redirect:'error', signal:AbortSignal.timeout(8000)
        });
        if (!profile.ok) badLink();
        const user = await profile.json();
        if (user.id !== row.scope.userId) throw new AccessError(403,'Discord 帳號不符。');
        // Do not persist OAuth access tokens, refresh tokens, emails or the returned user object.
        return login(row);
    }
    async function remove(token) {
        if (valid(token)) await sessions.deleteOne({ proof:digest(token), kind:'session', origin });
    }
    async function dispatch(token, action, data) {
        if (!valid(token)) expired();
        const key = { proof:digest(token), kind:'session', origin, expiresAt:live() };
        const record = await sessions.findOne(key);
        if (!record) expired();
        const { scope, context, expiresAt } = record;
        // This also stops a tab for a previous account from saving under a newly set cookie.
        if (action !== 'session' && context !== data.context) expired();
        if (action === 'logout') {
            await remove(token);
            return { loggedOut:true };
        }
        if (now()-record.checkedAt.getTime() >= minute) {
            await verifyMember(scope);
            const result = await sessions.updateOne(key,{ $set:{checkedAt:new Date(now())} });
            if (!result.matchedCount) expired();
        }
        if (action === 'session') return { context, ...publicScope(scope), expiresAt };
        const player = roster(cards, { guildId:scope.guildId, channelId:scope.channelId, user:{ id:scope.userId } });
        return player.sync(action,data);
    }
    return { issue, revoke, start, callback, dispatch, remove };
}
module.exports = { createCharacterAuth, AccessError };
