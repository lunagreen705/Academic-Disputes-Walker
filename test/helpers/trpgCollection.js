'use strict';
const assert = require('node:assert/strict');

// Model the MongoDB calls used by the store. Reads return independent copies.
class Collection {
    rows = [];
    next = 0;
    async createIndex(keys, options) { this.index = { keys, options }; }
    matches(row, query) {
        return Object.entries(query).every(([key, value]) => {
            if (key === 'images.id') return !!row.images?.some(image => image.id === value);
            const field = key.split('.').reduce((object, name) => object?.[name], row);
            if (value?.$exists != null) return (field !== undefined) === value.$exists;
            if (value?.$gt != null) return field > value.$gt;
            if (value?.$lt != null) return field < value.$lt;
            if (value?.$lte != null) return field <= value.$lte;
            if (value?.$nin) return !value.$nin.includes(field);
            return value?.$ne != null ? field !== value.$ne : field === value;
        });
    }
    find(query) {
        const rows = structuredClone(this.rows.filter(row => this.matches(row, query)));
        return {
            sort(spec) {
                const [key, dir] = Object.entries(spec)[0];
                rows.sort((a, b) => dir * (a[key] - b[key]));
                return this;
            },
            async toArray() { return rows; },
            async *[Symbol.asyncIterator]() { yield* rows; }
        };
    }
    async findOne(query) {
        return structuredClone(this.rows.find(row => this.matches(row, query)) || null);
    }
    async replaceOne(query, replacement) {
        const i = this.rows.findIndex(row => this.matches(row, query));
        if (i < 0) return { matchedCount: 0 };
        this.rows[i] = structuredClone(replacement);
        return { matchedCount: 1 };
    }
    async insertOne(doc) {
        if (doc._id != null) {
            if (this.rows.some(row => row._id === doc._id)) throw Object.assign(new Error('duplicate'), { code: 11000 });
            this.rows.push(structuredClone(doc));
            return { insertedId: doc._id };
        }
        if (this.index?.options?.unique && doc.channelId && this.rows.some(row =>
            Object.keys(this.index.keys).every(key => row[key] === doc[key]))) {
            throw Object.assign(new Error('duplicate'), { code: 11000 });
        }
        const insertedId = ++this.next;
        this.rows.push({ ...doc, _id: insertedId });
        return { insertedId };
    }
    async updateOne(query, change, options = {}) {
        let row = this.rows.find(item => this.matches(item, query));
        if (!row && options.upsert) {
            row = { ...query, ...change.$setOnInsert };
            this.rows.push(row);
        }
        if (!row) return { matchedCount: 0 };
        Object.assign(row, change.$set);
        for (const key in change.$unset) delete row[key];
        for (const key in change.$inc) row[key] = (row[key] ?? 0) + change.$inc[key];
        return { matchedCount: 1 };
    }
    async findOneAndUpdate(query, change, options) {
        assert.equal(options.returnDocument, 'after');
        assert.equal(options.includeResultMetadata, false);
        const matched = this.rows.find(row => this.matches(row,query));
        const result = await this.updateOne(query,change,options);
        if (!result.matchedCount) return null;
        return this.findOne(matched ? { _id:matched._id } : query);
    }
    async deleteMany(query) { this.rows = this.rows.filter(row => !this.matches(row, query)); }
    async deleteOne(query) { return this.deleteMany(query); }
}

module.exports = { Collection };
