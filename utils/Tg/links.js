'use strict';
const { randomBytes } = require('node:crypto');

function createLinks(getCollection, now = Date.now) {
    // Pairing codes never leave this worker except in a private Discord reply.
    const codes = new Map();
    function issue(discordId) {
        for (const [key, entry] of codes) {
            if (entry.discordId === discordId || entry.until <= now()) codes.delete(key);
        }
        const key = randomBytes(16).toString('hex');
        codes.set(key, { discordId, until: now() + 300000 });
        return key;
    }
    async function bind(telegramId, key) {
        const entry = codes.get(key);
        codes.delete(key);
        if (!entry || now() >= entry.until) return false;
        const links = getCollection();
        await links.createIndex({ discordId: 1 }, { unique: true });
        try {
            await links.insertOne({ _id: String(telegramId), discordId: entry.discordId, linkedAt: new Date(now()) });
            return true;
        } catch (error) {
            if (error.code === 11000) return false;
            throw error;
        }
    }
    async function find(telegramId) {
        return (await getCollection().findOne({ _id: String(telegramId) }))?.discordId;
    }
    async function unlink(side, id) {
        const query = side === 'discord' ? { discordId: id } : { _id: String(id) };
        if (side === 'discord') {
            for (const [key, entry] of codes) if (entry.discordId === id) codes.delete(key);
        }
        await getCollection().deleteOne(query);
    }
    return { issue, bind, find, unlink };
}
module.exports = {
    createLinks,
    ...createLinks(() => require('../db/mongodb').getBaseStorage().client.db('Telegram-Bot').collection('Links'))
};
