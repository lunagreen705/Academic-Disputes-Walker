'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {
    generate, edit, limits, adjust, setSkill, targetFor, sanity, CardError
} = require('../utils/trpgManager/investigator');

test('automatic and manual investigator creation derive resources and honor zero values', () => {
    const minimum = generate(' A ', {}, () => 0);
    assert.equal(minimum.name, 'A');
    assert.equal(minimum.stats.str, 15);
    assert.equal(minimum.stats.int, 40);
    assert.equal(minimum.stats.hp, 5);
    assert.equal(minimum.stats.mp, 3);
    assert.equal(minimum.stats.san, 15);
    const maximum = generate('B', {}, () => 0.999);
    assert.equal(maximum.stats.edu, 90);
    assert.equal(maximum.stats.luck, 90);
    assert.equal(maximum.stats.hp, 18);
    const manual = generate('C', { pow: 100, con: 55, siz: 64, hp: 0, luck: 0 });
    assert.deepEqual(limits(manual), { hp: 11, mp: 20, san: 99, luck: 100 });
    assert.equal(manual.stats.san, 99);
    assert.equal(manual.stats.hp, 0);
    assert.equal(manual.stats.luck, 0);
});

test('resource changes clamp to current limits, invalid stats and labels are rejected', () => {
    const card = generate('小王', { con: 50, siz: 50, pow: 50 });
    adjust(card, 'hp', -3);
    assert.equal(card.stats.hp, 7);
    edit(card, { con: 70, pow: 20 });
    assert.equal(card.stats.hp, 7);
    assert.equal(card.stats.mp, 4);
    assert.equal(card.stats.san, 50);
    adjust(card, 'hp', 100);
    assert.equal(card.stats.hp, 12);
    adjust(card, 'san', -100);
    assert.equal(card.stats.san, 0);
    for (const input of [{ hp: 13 }, { dex: 0 }, { edu: 101 }, { mp: -1 }, { san: 100 }, { age: 0 }]) {
        assert.throws(() => generate('A', { con: 70, siz: 50, ...input }), CardError);
    }
    for (const name of ['  ', 'A\nB', 'A'.repeat(33)]) assert.throws(() => generate(name), CardError);
});

test('skill lookup supports Chinese, attribute codes, case and width folding and explicit overrides', () => {
    const card = generate('A', { dex: 65, edu: 70 });
    assert.equal(targetFor(card, 'ＤｅＸ'), 65);
    assert.equal(targetFor(card, '敏捷'), 65);
    assert.equal(targetFor(card, '閃避'), 32);
    assert.equal(targetFor(card, '母語'), 70);
    setSkill(card, '閃避', 0);
    assert.equal(targetFor(card, '閃避'), 0);
    setSkill(card, '閃避', null);
    assert.equal(targetFor(card, '閃避'), 32);
    setSkill(card, '偵察', 30);
    setSkill(card, '偵查', 60);
    assert.equal(card.skills.length, 1);
    assert.equal(targetFor(card, '偵察'), 60);
    setSkill(card, 'constructor', 45);
    assert.equal(targetFor(card, 'constructor'), 45);
    assert.throws(() => setSkill(card, 'SAN', 90), CardError);
    assert.throws(() => setSkill(card, '幸運', 90), CardError);
    assert.throws(() => targetFor(card, '聆聽'), CardError);
    assert.throws(() => setSkill(card, '聆聽', 101), CardError);
});

test('SAN checks validate both costs before rolling, apply only the chosen cost and cannot underflow', () => {
    const card = generate('A', { san: 50 });
    const passed = sanity(card, '0', '1d6', () => 0.495);
    assert.equal(passed.roll, 50);
    assert.equal(passed.passed, true);
    assert.equal(passed.loss, 0);
    const failed = sanity(card, '0', '1d6+1', () => 0.999);
    assert.equal(failed.loss, 7);
    assert.equal(card.stats.san, 43);
    for (const bad of ['3#2d6', '0d6', '1d0', 'd1', 'p', '1/0', '-5', '0.5', '1000000d6']) {
        assert.throws(() => sanity(card, '0', bad, () => assert.fail('invalid cost rolled')), CardError);
    }
    assert.equal(card.stats.san, 43);
    assert.equal(sanity(card, '0', '99', () => 0.999).loss, 43);
    assert.equal(card.stats.san, 0);
    assert.throws(() => sanity(card, '0', '1'), CardError);
});
