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
test('grade thresholds', async () => {
    for (const [score, chance] of [[95,1],[75,.6],[60,.35],[40,.2],[20,.1],[0,.05]]) {
        assert.ok(await setup().drop(score, chance - .001));
        if (chance < 1) assert.equal(await setup().drop(score, chance), null);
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
test('miss consumes today only', async () => {
    const { drop } = setup();
    assert.equal(await drop(0,.5), null);
    assert.equal(await drop(100,0,uid+'1'), null);
    assert.equal((await drop(100,.9,uid+'2','2026-12-27')).source, '早上好基地');
});
test('full inventory', async () => {
    const { profile, drop } = setup();
    profile.inventory.length = MAX_ITEMS;
    await assert.rejects(drop(100,0), /背包已滿/);
});
