'use strict';

// Legacy subscriptions store numeric chatId values. Never include groups or Discord links.
const isReader = id => Number.isSafeInteger(id) && id > 0;

function createReaders(collection) {
    return {
        // Re-check opt-outs before every send, including installations with
        // duplicate legacy chat IDs. A unique constraint would break them.
        async prepare() {
            try { await collection.createIndex({ chatId: 1 }); }
            catch (error) {
                if (![85, 86].includes(error.code)) throw error;
                const indexes = await collection.listIndexes().toArray();
                if (!indexes.some(index => Object.keys(index.key)[0] === 'chatId')) throw error;
            }
        },
        async join(chatId) {
            if (!isReader(chatId)) throw Error('Invalid reader');
            try {
                const result = await collection.updateOne({ chatId }, {
                    $setOnInsert: { _id: String(chatId), chatId, subscribedAt: new Date() }
                }, { upsert: true });
                return result.upsertedCount === 1;
            } catch (error) {
                // Simultaneous first subscriptions use the same primary key.
                if (error.code === 11000 && await collection.findOne({ chatId })) return false;
                throw error;
            }
        },
        async leave(chatId) {
            if (!isReader(chatId)) throw Error('Invalid reader');
            // Some older installations have multiple records for the same reader.
            await collection.deleteMany({ chatId });
        },
        async has(chatId) {
            return isReader(chatId) && !!await collection.findOne({ chatId }, { projection: { _id: 1 } });
        },
        async list() {
            const ids = await collection.distinct('chatId', { chatId: { $gt: 0 } });
            return ids.filter(isReader);
        }
    };
}

module.exports = { createReaders, isReader };
