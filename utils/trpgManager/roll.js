'use strict';

// Keep parsing and game rules independent of Discord so rolls can be replayed in tests.
class RollError extends Error {}

function rollSingle(input, random = Math.random) {
    const text = String(input).trim();
    const faces = Number(text);
    if (!/^\d+$/.test(text) || faces < 1 || faces > 10000) {
        throw new RollError('面數必須是 1 到 10000 的整數。');
    }
    return { faces, total: Math.floor(random() * faces) + 1 };
}

function evaluate(expression, random = Math.random) {
    if (typeof expression !== 'string' || expression.length > 200) throw new RollError('算式最多 200 字。');
    const tokens = expression.toLowerCase().match(/\d+|[^\s]/gu) || [];
    const groups = [];
    let pos = 0;
    let count = 0;

    function number() {
        const token = tokens[pos++];
        if (!/^\d+$/.test(token) || !Number.isSafeInteger(Number(token))) {
            throw new RollError('請輸入有效整數，例如 2d6+3。');
        }
        return Number(token);
    }

    function checked(value) {
        if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) {
            throw new RollError('計算結果超出範圍。');
        }
        return value;
    }

    function factor(depth) {
        if (depth > 20) throw new RollError('括號與正負號嵌套過深。');
        if (tokens[pos] === '+' || tokens[pos] === '-') {
            const sign = tokens[pos++] === '-' ? -1 : 1;
            return sign * factor(depth + 1);
        }
        if (tokens[pos] === '(') {
            pos++;
            const value = sum(depth + 1);
            if (tokens[pos++] !== ')') throw new RollError('缺少右括號。');
            return value;
        }
        const n = tokens[pos] === 'd' ? 1 : number();
        if (tokens[pos] !== 'd') return n;
        pos++;
        const faces = number();
        if (n < 1 || n > 100 || count + n > 500) throw new RollError('每組限 1 到 100 顆，整個算式最多 500 顆。');
        if (faces < 2 || faces > 1000) throw new RollError('面數必須是 2 到 1000 的整數。');
        count += n;
        const rolls = Array.from({ length: n }, () => Math.floor(random() * faces) + 1);
        const total = rolls.reduce((acc, value) => acc + value, 0);
        groups.push({ faces, rolls, total });
        return total;
    }

    function product(depth) {
        let value = factor(depth);
        while (['*', 'x', '×', '/', '÷'].includes(tokens[pos])) {
            const op = tokens[pos++];
            const rhs = factor(depth);
            const divide = op === '/' || op === '÷';
            if (divide && rhs === 0) throw new RollError('不能除以零。');
            value = checked(divide ? value / rhs : value * rhs);
        }
        return value;
    }

    function sum(depth) {
        let value = product(depth);
        while (tokens[pos] === '+' || tokens[pos] === '-') {
            const op = tokens[pos++];
            const rhs = product(depth);
            value = checked(op === '+' ? value + rhs : value - rhs);
        }
        return value;
    }

    const total = sum(0);
    if (pos !== tokens.length) throw new RollError('算式含有未支援的符號或缺少運算符號。');
    if (!groups.length) throw new RollError('請至少包含一組骰子，例如 1d20。');
    return { expression: tokens.join(''), groups, total };
}

// V1.0 keeps the existing house rule, including 96–100 for all targets.
function check(roll, target) {
    if (!Number.isInteger(target) || target < 0 || target > 100) throw new RollError('目標數值必須是 0 到 100 的整數。');
    if (roll === 1) return 'critical';
    if (roll >= 96) return 'fumble';
    if (roll <= Math.floor(target / 5)) return 'extreme';
    if (roll <= Math.floor(target / 2)) return 'hard';
    if (roll <= target) return 'success';
    return 'failure';
}

module.exports = { RollError, evaluate, rollSingle, check };
