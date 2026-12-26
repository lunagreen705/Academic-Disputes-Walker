'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createInventoryManager, MAX_ITEMS } = require('../utils/entertainment/inventoryManager');
const uid = '123456789012345678';
const day = '2026-12-26';
function setup() {
    const profile = { inventory: [], grantIds: [] };
    const profiles = {
        findOne: async () => profile,
        async updateOne(filter, update) {
            if (update.$setOnInsert) return;
            const date = filter.$or[1].lastMorningRoll.$lt;
            if (profile.lastMorningRoll >= date || profile.grantIds.includes(filter.grantIds.$ne)
                || (update.$push && profile.inventory.length >= MAX_ITEMS)) return { modifiedCount: 0 };
            Object.assign(profile, update.$set);
            if (update.$push) {
                profile.inventory.push(update.$push.inventory);
                profile.grantIds.push(update.$addToSet.grantIds);
            }
            return { modifiedCount: 1 };
        }
    };
    const inventory = createInventoryManager(() => ({ profiles }));
    const drop = (score, roll, id = uid, date = day) =>
        inventory.morningDrop(uid, id, date, score, deck => {
            assert.equal(deck, '異常物品');
            return '懷錶';
        }, () => roll);
    return { profile, drop };
}
test('every score awards an item with the intended rarity distribution', async () => {
    for (let score = 0; score <= 100; score++) {
        const counts = { N: 0, R: 0, SR: 0, SSR: 0 };
        for (let n = 0; n < 100; n++) {
            const item = await setup().drop(score, n / 100);
            counts[item.rarity]++;
        }
        const expected = score < 20 ? [90,10,0,0] : score < 40 ? [75,21,4,0] :
            score < 60 ? [55,34,10,1] : score < 75 ? [30,46,20,4] :
            score < 95 ? [10,45,35,10] : [0,25,50,25];
        assert.deepEqual(Object.values(counts), expected, 'score ' + score);
    }
});
test('concurrent greetings award once and replay cannot recreate traded item', async () => {
    const { profile, drop } = setup();
    const results = await Promise.all([drop(95,0), drop(95,0,uid+'1')]);
    assert.equal(results.filter(Boolean).length, 1);
    assert.equal(profile.inventory.length, 1);
    assert.equal(profile.inventory.pop().rarity, 'SSR');
    assert.equal(await drop(95,0,uid+'2'), null);
});
test('daily limit resets tomorrow', async () => {
    const { drop } = setup();
    assert.equal((await drop(0,.99999)).rarity, 'N');
    assert.equal(await drop(100,0,uid+'1'), null);
    assert.equal((await drop(100,.9,uid+'2','2026-12-27')).source, '早上好基地');
});
test('full inventory', async () => {
    const { profile, drop } = setup();
    profile.inventory.length = MAX_ITEMS;
    await assert.rejects(drop(100,0), /背包已滿/);
});
