'use strict';

const fs = require('node:fs');
const path = require('node:path');

// One writable, persistent directory per bot instance. Never publish runtime state.
const root = process.env.BOT_STATE_DIR || path.join(__dirname, '../data/runtime');

function read(name, fallback) {
    try {
        return JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
    } catch (error) {
        if (error.code === 'ENOENT') return fallback;
        throw error;
    }
}

function write(name, value) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file + '.tmp', JSON.stringify(value), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
}

module.exports = { read, write };
