'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.join(__dirname, '..');

test('static relative imports stay acyclic and Telegram remains standalone', () => {
    const graph = new Map();
    for (const name of ['bot.js', 'index.js', 'config.js', 'commands', 'events', 'utils', 'telegram', 'UI']) {
        visit(path.join(root, name));
    }
    function visit(file) {
        if (fs.statSync(file).isDirectory()) {
            for (const name of fs.readdirSync(file)) {
                if (!['test', 'node_modules'].includes(name)) visit(path.join(file, name));
            }
        } else if (file.endsWith('.js')) {
            const source = fs.readFileSync(file, 'utf8');
            const deps = new Set();
            for (const match of source.matchAll(/\brequire\(['"](\.[^'"]+)['"]\)/g)) {
                const target = require.resolve(path.resolve(path.dirname(file), match[1]));
                if (target.endsWith('.js')) deps.add(target);
            }
            graph.set(file, deps);
        }
    }
    const done = new Set(), visiting = new Set();
    const telegram = file => file.startsWith(path.join(root, 'telegram') + path.sep);
    function check(file) {
        if (done.has(file)) return;
        assert.ok(!visiting.has(file), 'circular dependency at ' + path.relative(root, file));
        visiting.add(file);
        for (const dep of graph.get(file) || []) {
            assert.equal(telegram(file), telegram(dep), path.relative(root, file) + ' -> ' + path.relative(root, dep));
            check(dep);
        }
        visiting.delete(file);
        done.add(file);
    }
    for (const file of graph.keys()) check(file);
});

test('all six load orders preserve the same error type, catalog and balance reader', () => {
    const names = ['economy', 'affectionManager', 'inventoryManager'];
    for (const first of names) for (const last of names) {
        if (first === last) continue;
        const order = [first, names.find(n => n !== first && n !== last), last];
        execFileSync(process.execPath, ['-e', `
            const assert = require('node:assert/strict');
            const load = name => require('./utils/entertainment/' + name);
            process.argv.slice(1).forEach(load);
            const eco = load('economy'), bag = load('inventoryManager');
            assert.equal(bag.InventoryError, load('catalog').InventoryError);
            assert.equal(bag.MAX_ITEMS, 1500);
            assert.equal(eco.card, load('catalog').card);
            assert.deepEqual(eco.card({ type: 'title', name: 'fixture' }),
                { type: 'title', name: 'fixture', rarity: 'N' });
            assert.equal(load('affectionManager').legacyProfile, load('legacyBalances').ledger().legacyProfile);
            assert.ok(!require.cache[require.resolve('./utils/db/mongodb')]);
        `, ...order], { cwd: root, env: { BOT_STATE_STORAGE: 'mongo' } });
    }
});

test('legacy reader preserves zero and fails closed on a broken snapshot', () => {
    const { openLedger } = require('../utils/entertainment/legacyBalances');
    const fs = { existsSync: () => true, readFileSync: () => '{"old":{"affection":0}}' };
    assert.equal(openLedger(fs, {}).legacyProfile('old').affection, 0);
    fs.readFileSync = () => '[]';
    assert.throws(() => openLedger(fs, {}).legacyProfile('old'), /無法核對/);
    assert.equal(openLedger(fs, { BOT_STATE_STORAGE: 'mongo' }).legacyProfile('old'), undefined);
});
