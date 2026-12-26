'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { RollError, evaluate, rollSingle, check, percentile, rollExpression } = require('../utils/trpgManager/roll');

test('compound rolls count each die once and preserve subtraction, precedence and parentheses', () => {
    const roll = text => evaluate(text, () => 0.42);
    assert.equal(roll('1d6+1d4').total, 5);
    assert.equal(roll('1D6 - 1d4').total, 1);
    assert.equal(roll('d6 + d4 * 2').total, 7);
    assert.equal(roll('(d6+d4)×2').total, 10);
    assert.equal(roll('-(2d6+6)x5').total, -60);
    assert.equal(roll('d6/2').total, 1.5);
    assert.equal(roll('2d6+3-2').total, 7);
    const sequence = [0, 0.999, 0.25];
    const result = evaluate('2d6 - d4', () => sequence.shift());
    assert.deepEqual(result.groups, [
        { faces: 6, rolls: [1, 6], total: 7 }, { faces: 4, rolls: [2], total: 2 }
    ]);
    assert.equal(result.total, 5);
});

test('reject malformed, partial, unsafe and excessively large expressions', () => {
    for (const input of ['', '20', 'd', 'd6d4', 'd6 2', '2d6+', '(1d6', 'd6)', 'd4junk', 'd6/0',
        'd6/(1-1)', '1.2d6', '0d6', '101d6', 'd1', 'd1001', '100d6+'.repeat(5) + 'd6',
        '('.repeat(21) + 'd6' + ')'.repeat(21), 'd6+' + '1'.repeat(198), '1d6+9007199254740991']) {
        assert.throws(() => evaluate(input), RollError, input);
    }
    assert.equal(evaluate(Array(5).fill('100d1000').join('+'), () => 0.999999).total, 500000);
});

test('rd accepts whole face counts only, including both endpoints', () => {
    assert.equal(rollSingle('1', () => 0).total, 1);
    assert.equal(rollSingle(' 10000 ', () => 0.99999).total, 10000);
    for (const input of ['10x', '1e2', '10.5', '-2', '', '0', '10001']) {
        assert.throws(() => rollSingle(input), RollError);
    }
});

test('ra retains the existing house rule and uses rounded-down thresholds', () => {
    assert.deepEqual([1, 2, 10, 11, 26, 27, 53, 54, 95, 96, 100].map(roll => check(roll, 53)),
        ['critical', 'extreme', 'extreme', 'hard', 'hard', 'success', 'success', 'failure', 'failure', 'fumble', 'fumble']);
    assert.equal(check(1, 0), 'critical');
    assert.equal(check(2, 0), 'failure');
    assert.equal(check(96, 100), 'fumble');
    for (const target of [-1, 101, NaN, 1.5]) assert.throws(() => check(50, target), RollError);
});

test('keep highest and lowest use the rolled dice once, including ties and percentage dice', () => {
    const values = [0, 0.99, 0.5, 0.99];
    const high = evaluate('4D6kh3+2', () => values.shift());
    assert.deepEqual(high.groups[0].rolls, [1, 6, 4, 6]);
    assert.deepEqual(high.groups[0].kept, [6, 6, 4]);
    assert.equal(high.total, 18);
    const low = [0.9, 0.1];
    assert.equal(evaluate('2d20kl1', () => low.shift()).total, 3);
    assert.equal(evaluate('4d6k3', () => 0.5).total, 12);
    assert.equal(evaluate('d%', () => 0.999).total, 100);
});

test('repeat complete expressions independently and enforce the combined dice limit', () => {
    const values = [0, 0.42, 0.99];
    assert.deepEqual(rollExpression('3#(d6+1)*2', () => values.shift()).results.map(x => x.total), [4, 8, 14]);
    assert.equal(rollExpression('10#50d6').results.length, 10);
    for (const expr of ['0#d6', '11#d6', '2#2#d6', '10#51d6', 'd6k2', 'd6kl0', 'd%k', '4d6kh1kl2',
        'p0', 'b3', 'b2d6', 'b-','1d100%', '5#99d6+p', '3#']) {
        assert.throws(() => rollExpression(expr), RollError, expr);
    }
});

test('bonus and penalty share units, treating double zero as 100 before comparison', () => {
    const tens = [0.999, 0.09, 0.14];
    const bonus = percentile(2, () => tens.shift());
    assert.deepEqual(bonus.candidates, [100, 100, 10]);
    assert.equal(bonus.total, 10);
    const penalty = [0.095, 0];
    assert.equal(evaluate('p', () => penalty.shift()).total, 100);
    const digits = [0.611, 0.2, 0.99];
    assert.equal(evaluate('b2+1', () => digits.shift()).total, 23);
    for (const modifier of [-3, 3, 0.5]) assert.throws(() => percentile(modifier), RollError);
});

test('threshold house rule changes fumbles at 50 only when selected', () => {
    assert.equal(check(96, 49, 'threshold'), 'fumble');
    assert.equal(check(96, 50, 'threshold'), 'failure');
    assert.equal(check(99, 99, 'threshold'), 'success');
    assert.equal(check(100, 100, 'threshold'), 'fumble');
    assert.equal(check(99, 99), 'fumble');
    assert.throws(() => check(1, 50, 'other'), RollError);
    assert.throws(() => check(0, 50), RollError);
});
