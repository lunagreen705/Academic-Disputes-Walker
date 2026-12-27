'use strict';

// Shared value rules only. No database, Discord or filesystem initialization.
const MAX_ITEMS = 1500;
class InventoryError extends Error {}
const values = { N: 1, R: 2, SR: 4, SSR: 8 };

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

module.exports = { card, collection, values, InventoryError, MAX_ITEMS };
