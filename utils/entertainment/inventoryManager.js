'use strict';

// Asset IDs remain in grantIds after transfer and recycling.
const MAX_ITEMS = 1500;
// Percentages by mission grade, highest first. The remaining probability is N.
const MORNING_RATES = [
    { min: 95, ssr: 25, sr: 50, r: 25 }, // S
    { min: 75, ssr: 10, sr: 35, r: 45 }, // A
    { min: 60, ssr: 4, sr: 20, r: 46 },  // B
    { min: 40, ssr: 1, sr: 10, r: 34 },  // C
    { min: 20, ssr: 0, sr: 4, r: 21 },   // D
    { min: 0, ssr: 0, sr: 0, r: 10 }     // F
];
const TRADE_TTL = 24 * 60 * 60 * 1000;
const TYPES = new Set(['item', 'title']);
const ID = /^\d{17,20}$/;
class InventoryError extends Error {}
function checkId(id) {
    if (typeof id !== 'string' || !ID.test(id)) throw new InventoryError('編號格式錯誤，請使用完整收藏品或交易編號。');
    return id;
}
function checkType(type) {
    if (!TYPES.has(type)) throw new InventoryError('未知收藏品種類。');
    return type;
}
function assets(profile) {
    return Array.isArray(profile?.inventory) ? profile.inventory : [];
}
function owned(profile, id) {
    const item = assets(profile).find(x => x.id === id);
    if (!item) throw new InventoryError('收藏品不存在或已不屬於該玩家。');
    return item;
}
function tradeable(profile, id) {
    const item = owned(profile, id);
    if (profile.equippedTitle === id) throw new InventoryError('已裝備的稱號必須先卸下才能交易。');
    if (item.tradeable === false) throw new InventoryError('這件收藏品不可交易。');
    return item;
}
function createInventoryManager(getStorage) {
    async function getProfile(userId) {
        checkId(userId);
        const { profiles } = getStorage();
        return await profiles.findOne({ _id: userId }) || { _id: userId, inventory: [], equippedTitle: null };
    }
    async function list(userId, type) {
        if (type) checkType(type);
        const profile = await getProfile(userId);
        return { items: assets(profile).filter(x => !type || x.type === type), equippedTitle: profile.equippedTitle || null };
    }
    async function inspect(userId, id) {
        return owned(await getProfile(userId), checkId(id));
    }
    // Only a trusted server-side caller may grant an asset. Never accept arbitrary client names/ownership.
    async function grantReward(userId, { id, type, name, source = 'test', tradeable = true }) {
        checkId(userId); checkId(id); checkType(type);
        if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new InventoryError('收藏品名稱不合法。');
        const { profiles } = getStorage();
        await profiles.updateOne({ _id: userId }, { $setOnInsert: { inventory: [], equippedTitle: null, grantIds: [] } }, { upsert: true });
        const reward = { id, type, name: name.trim(), source, tradeable: !!tradeable, createdAt: new Date() };
        // Keep grant IDs even after a trade, so replay cannot recreate a transferred item.
        const result = await profiles.updateOne({ _id: userId, grantIds: { $ne: id }, [`inventory.${MAX_ITEMS - 1}`]: { $exists: false } }, { $push: { inventory: reward }, $addToSet: { grantIds: id } });
        if (result.modifiedCount === 1) return reward;
        const profile = await getProfile(userId);
        if (profile.grantIds?.includes(id)) throw new InventoryError('這筆發放已處理，不會再次發放。');
        throw new InventoryError(`背包已滿（${MAX_ITEMS} 件）。`);
    }
    // Only one reward per Taipei day, even across workers.
    async function morningDrop(userId, id, day, score, draw, random = Math.random) {
        checkId(userId); checkId(id);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !Number.isInteger(score) || score < 0 || score > 100) {
            throw new InventoryError('簽到資料不合法。');
        }
        const name = draw('異常物品');
        if (typeof name !== 'string' || !name.trim() || name.length > 100) {
            throw new InventoryError('異常物品牌堆暫時無法使用。');
        }
        const { ssr, sr, r } = MORNING_RATES.find(row => score >= row.min);
        const roll = random();
        const rarity = roll < ssr / 100 ? 'SSR' : roll < (ssr + sr) / 100 ? 'SR' :
            roll < (ssr + sr + r) / 100 ? 'R' : 'N';
        const reward = { id, type: 'item', name: name.trim(), rarity, source: '早上好基地',
            tradeable: true, createdAt: new Date() };
        const update = { $set: { lastMorningRoll: day } };
        const filter = { _id: userId, grantIds: { $ne: id }, $or: [
            { lastMorningRoll: { $exists: false } }, { lastMorningRoll: { $lt: day } }
        ] };
        filter[`inventory.${MAX_ITEMS - 1}`] = { $exists: false };
        update.$push = { inventory: reward };
        update.$addToSet = { grantIds: id, catalog: { type: reward.type, name: reward.name, rarity } };
        const { profiles } = getStorage();
        await profiles.updateOne({ _id: userId }, { $setOnInsert: {
            inventory: [], equippedTitle: null, grantIds: []
        } }, { upsert: true });
        const result = await profiles.updateOne(filter, update);
        if (result.modifiedCount === 1) return reward;
        const profile = await getProfile(userId);
        if (profile.lastMorningRoll >= day || profile.grantIds?.includes(id)) return null;
        throw new InventoryError(`背包已滿（${MAX_ITEMS} 件）。`);
    }
    async function equip(userId, id) {
        checkId(userId); checkId(id);
        const { profiles } = getStorage();
        // Conditional ownership check is atomic with equip, including concurrent trades.
        const result = await profiles.updateOne({ _id: userId, inventory: { $elemMatch: { id, type: 'title' } } }, { $set: { equippedTitle: id } });
        if (!result.matchedCount) throw new InventoryError('你沒有這個稱號。');
        return id;
    }
    async function unequip(userId) {
        checkId(userId);
        const { profiles } = getStorage();
        await profiles.updateOne({ _id: userId }, { $set: { equippedTitle: null } });
    }
    async function createTrade({ id, from, to, giveId, wantId }) {
        [id, from, to, giveId, wantId].forEach(checkId);
        if (from === to || giveId === wantId) throw new InventoryError('不能與自己交換，或指定相同收藏品。');
        const { trades } = getStorage();
        const existing = await trades.findOne({ _id: id });
        if (existing) {
            if (existing.from !== from || existing.to !== to || existing.give.id !== giveId || existing.want.id !== wantId) throw new InventoryError('交易編號衝突。');
            return existing;
        }
        // Offers do not reserve items. Acceptance rechecks both owners inside a transaction.
        const mine = tradeable(await getProfile(from), giveId);
        const theirs = tradeable(await getProfile(to), wantId);
        const now = new Date();
        const offer = { _id: id, from, to, give: { id: mine.id, name: mine.name, type: mine.type }, want: { id: theirs.id, name: theirs.name, type: theirs.type }, status: 'pending', createdAt: now, expiresAt: new Date(+now + TRADE_TTL) };
        try { await trades.insertOne(offer); } catch (error) {
            if (error.code !== 11000) throw error;
            const saved = await trades.findOne({ _id: id });
            if (!saved || saved.from !== from || saved.to !== to || saved.give.id !== giveId || saved.want.id !== wantId) throw error;
            return saved;
        }
        return offer;
    }
    async function listTrades(userId, incomingOnly = false) {
        checkId(userId);
        const { trades } = getStorage();
        const filter = { status: 'pending', expiresAt: { $gt: new Date() }, ...(incomingOnly ? { to: userId } : { $or: [{ from: userId }, { to: userId }] }) };
        return trades.find(filter).sort({ createdAt: -1, _id: -1 }).limit(25).toArray();
    }
    async function cancelTrade(userId, id) {
        checkId(userId); checkId(id);
        const { trades } = getStorage();
        const result = await trades.updateOne({ _id: id, status: 'pending', expiresAt: { $gt: new Date() }, $or: [{ from: userId }, { to: userId }] }, { $set: { status: 'cancelled', closedAt: new Date(), cancelledBy: userId } });
        if (!result.modifiedCount) throw new InventoryError('交易已結束、逾期，或你不是交易參與者。');
    }
    async function acceptTrade(userId, id) {
        checkId(userId); checkId(id);
        const { card } = require('./economy');
        const { client, profiles, trades } = getStorage();
        // A replica set or sharded cluster is required. Never fall back to non-atomic writes.
        return client.withSession(session => session.withTransaction(async () => {
            const offer = await trades.findOne({ _id: id, to: userId }, { session });
            if (!offer) throw new InventoryError('只有指定收件人能接受交易。');
            if (offer.status === 'completed') return offer;
            if (offer.status !== 'pending' || offer.expiresAt <= new Date()) throw new InventoryError('交易已結束或逾期。');
            const from = await profiles.findOne({ _id: offer.from }, { session });
            const to = await profiles.findOne({ _id: offer.to }, { session });
            const give = tradeable(from, offer.give.id);
            const want = tradeable(to, offer.want.id);
            // Same-card IDs must never exist in both inventories.
            if (assets(from).some(x => x.id === want.id) || assets(to).some(x => x.id === give.id)) throw new InventoryError('收藏品資料衝突，請聯絡管理者。');
            const a = await profiles.updateOne({ _id: offer.from }, { $addToSet: { catalog: { $each: [card(give), card(want)] } }, $set: { inventory: assets(from).map(x => x.id === give.id ? want : x) } }, { session });
            const b = await profiles.updateOne({ _id: offer.to }, { $addToSet: { catalog: { $each: [card(give), card(want)] } }, $set: { inventory: assets(to).map(x => x.id === want.id ? give : x) } }, { session });
            const c = await trades.updateOne({ _id: id, status: 'pending', expiresAt: { $gt: new Date() } }, { $set: { status: 'completed', closedAt: new Date() } }, { session });
            if (a.modifiedCount !== 1 || b.modifiedCount !== 1 || c.modifiedCount !== 1) throw new InventoryError('交易資料已變更，請重新確認。');
            return { ...offer, status: 'completed' };
        }, { readConcern: { level: 'snapshot' }, writeConcern: { w: 'majority' }, readPreference: 'primary' }));
    }
    return { getProfile, list, inspect, grantReward, morningDrop, equip, unequip, createTrade, listTrades, acceptTrade, cancelTrade };
}
// Resolve the shared connection only when a command is executed, never at module load.
const manager = createInventoryManager(() => require('../db/mongodb').getBaseStorage());
module.exports = { ...manager, createInventoryManager, InventoryError, MAX_ITEMS };
