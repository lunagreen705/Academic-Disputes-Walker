'use strict';

const { InventoryError, MAX_ITEMS } = require('./inventoryManager');
const decks = new Map([['異常物品', 'item'], ['隨機稱號', 'title']]);
const values = { N: 1, R: 2, SR: 4, SSR: 8 };
const enabled = () => process.env.BASE_ECONOMY === '1';

function price() {
    const raw = process.env.BASE_DRAW_COST ?? '1';
    if (!/^[1-9]\d{0,5}$/.test(raw)) throw new InventoryError('抽取費用設定無效，暫停抽取。');
    return Number(raw);
}

function card({ type, name, rarity }) {
    return { type, name, rarity: Object.hasOwn(values, rarity) ? rarity : 'N' };
}

function collection(profile) {
    const all = [...(profile.catalog || []), ...(profile.inventory || []).map(card)];
    const entries = [...new Map(all.map(x => [JSON.stringify(card(x)), card(x)])).values()];
    const achievements = [
        ['初次收容', entries.length > 0],
        ['雙重身分', entries.some(x => x.type === 'title') && entries.some(x => x.type === 'item')],
        ['檔案管理員', entries.length >= 10],
        ['特級觀測', entries.some(x => x.rarity === 'SSR')],
        ['物盡其用', profile.recycled > 0]
    ];
    return { entries, achievements, scrap: profile.scrap || 0 };
}

function createEconomy(getProfiles, legacy) {
    // Seed each balance exactly once. An existing zero is a real balance.
    async function profile(userId) {
        if (process.env.BOT_STATE_STORAGE === 'mongo') await require('../db/mongodb').ensureRuntime();
        if (!/^\d{17,20}$/.test(userId)) throw new InventoryError('玩家編號不合法。');
        const profiles = getProfiles();
        let row = await profiles.findOne({ _id: userId });
        if (row?.affection === undefined) {
            const old = legacy(userId);
            // Missing players start at zero. Malformed existing records need review.
            const points = old === undefined ? 0 : old?.affection;
            if (!Number.isSafeInteger(points) || points < 0) throw new InventoryError('請管理員核對舊餘額。');
            if (!row) await profiles.updateOne({ _id: userId }, { $setOnInsert: {
                inventory: [], grantIds: [], equippedTitle: null
            } }, { upsert: true });
            await profiles.updateOne({ _id: userId, affection: { $exists: false } }, { $set: {
                affection: points, lastGreetDate: old?.lastGreetDate || '', greetCountToday: old?.greetCountToday || 0
            } });
            row = await profiles.findOne({ _id: userId });
        }
        if (!Number.isSafeInteger(row?.affection) || row.affection < 0) throw new InventoryError('餘額暫時無法使用。');
        return row;
    }

    async function greet(userId, day, first, reservation) {
        await profile(userId);
        const filter = first ? { $or: [{ lastGreetDate: { $lt: day } },
            { lastGreetDate: day, greetCountToday: 0 }, { lastGreetDate: { $exists: false } }] }
            : { lastGreetDate: day, greetCountToday: { $gt: 0 } };
        const update = first ? { $set: { lastGreetDate: day, greetCountToday: 1 }, $inc: { affection: 1 } }
            : { $inc: { greetCountToday: 1 } };
        // Credit and recovery record share the same conditional document update.
        if (first && reservation && typeof reservation === 'object') {
            if (reservation.day !== day || reservation.userId !== userId) throw Error('簽到資料不符');
            update.$push = { pendingMorning: reservation };
        }
        const row = await getProfiles().findOneAndUpdate({ _id: userId, ...filter }, update,
            { returnDocument: 'after', projection: { affection: 1 } });
        return row ? { newAffection: row.affection } : false;
    }

    async function draw(userId, id, deck, generator, random = Math.random) {
        const cost = price();
        const type = decks.get(deck);
        if (!type || !/^\d{17,20}$/.test(id)) throw new InventoryError('抽取資料無效。');
        const before = await profile(userId);
        if (before.grantIds?.includes(id)) throw new InventoryError('這次抽取已完成，不會重複扣點。');
        if (before.affection < cost) throw new InventoryError(`好感度不足，需要 ${cost} 點。尚未扣點。`);
        if (before.inventory?.length >= MAX_ITEMS) throw new InventoryError('背包已滿，尚未扣點。');
        const name = generator(deck);
        if (typeof name !== 'string' || !name.trim() || name.length > 100) throw new InventoryError('牌堆暫時無法抽取，尚未扣點。');
        const roll = random();
        const rarity = roll < .03 ? 'SSR' : roll < .15 ? 'SR' : roll < .45 ? 'R' : 'N';
        const reward = { id, type, name: name.trim(), rarity, source: deck, tradeable: true, createdAt: new Date() };
        const row = await getProfiles().findOneAndUpdate({
            _id: userId, affection: { $gte: cost }, grantIds: { $ne: id },
            [`inventory.${MAX_ITEMS - 1}`]: { $exists: false }
        }, {
            $inc: { affection: -cost }, $push: { inventory: reward },
            $addToSet: { grantIds: id, catalog: card(reward) }
        }, { returnDocument: 'after', projection: { affection: 1 } });
        if (!row) throw new InventoryError('抽取已處理或餘額、容量剛有變動，請查看背包。');
        return { reward, cost, balance: row.affection };
    }

    async function recycle(userId, item) {
        if (item.type !== 'item' || item.tradeable === false || item.source === 'test') {
            throw new InventoryError('僅能回收可交易的正式物品。');
        }
        const amount = values[card(item).rarity];
        const row = await getProfiles().findOneAndUpdate({
            _id: userId, equippedTitle: { $ne: item.id },
            inventory: { $elemMatch: { id: item.id, type: 'item', name: item.name,
                rarity: item.rarity ?? null, tradeable: { $ne: false }, source: { $ne: 'test' } } }
        }, { $pull: { inventory: { id: item.id } }, $inc: { scrap: amount, recycled: 1 },
            $addToSet: { catalog: card(item) }
        }, { returnDocument: 'after', projection: { scrap: 1 } });
        if (!row) throw new InventoryError('物品已回收、轉手或狀態改變。');
        return { amount, total: row.scrap };
    }
    return { profile, greet, draw, recycle };
}

const economy = createEconomy(() => require('../db/mongodb').getBaseStorage().profiles,
    id => require('./affectionManager').legacyProfile(id));

module.exports = { ...economy, createEconomy, card, collection, decks, enabled, price, values };
