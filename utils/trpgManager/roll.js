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

// Roll a base D100 and reroll only its tens digit. Double zero always means 100.
function percentile(modifier = 0, random = Math.random) {
    if (!Number.isInteger(modifier) || Math.abs(modifier) > 2) throw new RollError('獎懲骰限 -2 到 2 的整數。');
    const first = rollSingle(100, random).total;
    const candidates = [first];
    for (let i = 0; i < Math.abs(modifier); i++) {
        const value = Math.floor(random() * 10) * 10 + first % 10;
        candidates.push(value || 100);
    }
    return { modifier, candidates, total: modifier < 0 ? Math.max(...candidates) : Math.min(...candidates) };
}

function evaluate(expression, random = Math.random, limit = 500) {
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
        if (tokens[pos] === 'b' || tokens[pos] === 'p') {
            const sign = tokens[pos++] === 'b' ? 1 : -1;
            const extra = /^\d+$/.test(tokens[pos]) ? number() : 1;
            if (extra < 1 || extra > 2) throw new RollError('獎懲骰只能寫 b、b2、p 或 p2。');
            count += extra + 1;
            if (count > limit) throw new RollError('所有輪次合計最多 500 顆骰子。');
            const group = percentile(sign * extra, random);
            groups.push(group);
            return group.total;
        }
        const n = tokens[pos] === 'd' ? 1 : number();
        if (tokens[pos] !== 'd') return n;
        pos++;
        const percent = tokens[pos] === '%';
        if (percent) pos++;
        const faces = percent ? 100 : number();
        if (n < 1 || n > 100 || count + n > limit) throw new RollError('每組限 1 到 100 顆，所有輪次合計最多 500 顆。');
        if (faces < 2 || faces > 1000) throw new RollError('面數必須是 2 到 1000 的整數。');
        count += n;
        const rolls = Array.from({ length: n }, () => Math.floor(random() * faces) + 1);
        let kept = rolls;
        if (tokens[pos] === 'k') {
            pos++;
            const low = tokens[pos] === 'l';
            if (low || tokens[pos] === 'h') pos++;
            const keep = number();
            if (keep < 1 || keep > n) throw new RollError('保留顆數必須介於 1 和本組骰數之間。');
            kept = [...rolls].sort((a, b) => low ? a - b : b - a).slice(0, keep);
        }
        const total = kept.reduce((acc, value) => acc + value, 0);
        groups.push(kept === rolls ? { faces, rolls, total } : { faces, rolls, kept, total });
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

function rollExpression(input, random = Math.random) {
    if (typeof input !== 'string' || input.length > 200) throw new RollError('算式最多 200 字。');
    const match = /^\s*(\d+)\s*#/.exec(input);
    const times = match ? Number(match[1]) : 1;
    if (times < 1 || times > 10) throw new RollError('重複擲骰限 1 到 10 次。');
    const expression = input.slice(match?.[0].length || 0);
    // Each iteration rolls the exact same number of dice, even for keep-high/low.
    const results = Array.from({ length: times }, () => evaluate(expression, random, Math.floor(500 / times)));
    return { expression: (times > 1 ? times + '#' : '') + results[0].expression, results };
}

const rules = {
    original: '原房規（96–100 大失敗）',
    threshold: '分段房規（目標 ≥ 50 時僅 100 大失敗）'
};

function check(roll, target, rule = 'original') {
    if (!Object.hasOwn(rules, rule)) throw new RollError('未知的檢定房規。');
    if (!Number.isInteger(roll) || roll < 1 || roll > 100) throw new RollError('檢定骰值必須是 1 到 100 的整數。');
    if (!Number.isInteger(target) || target < 0 || target > 100) throw new RollError('目標數值必須是 0 到 100 的整數。');
    if (roll === 1) return 'critical';
    const fumble = rule === 'threshold' && target >= 50 ? 100 : 96;
    if (roll >= fumble) return 'fumble';
    if (roll <= Math.floor(target / 5)) return 'extreme';
    if (roll <= Math.floor(target / 2)) return 'hard';
    if (roll <= target) return 'success';
    return 'failure';
}

module.exports = { RollError, evaluate, rollSingle, rollExpression, percentile, rules, check };
