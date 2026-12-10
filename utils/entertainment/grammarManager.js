
const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');

const CORPUS_PATH = path.join(
    __dirname,
    '../../data/entertainment/grammar/corpus'
);

const VALID_TYPES = new Set([
    'nouns',
    'verbs',
    'adjectives',
    'adverbs'
]);

const corpusCache = new Map();

// ========== 讀取指定詞庫 ==========

function getCorpus(type) {

    if (!VALID_TYPES.has(type)) {
        throw new Error(`未知詞庫類型：${type}`);
    }

    if (corpusCache.has(type)) {
        return corpusCache.get(type);
    }

    const file = path.join(
        CORPUS_PATH,
        `${type}.json`
    );

    const data = JSON.parse(
        fs.readFileSync(file, 'utf8')
    );

    if (
        !Array.isArray(data) ||
        data.length === 0 ||
        !data.every(entry =>
            typeof entry.word === 'string' &&
            Array.isArray(entry.synsets)
        )
    ) {
        throw new Error(`詞庫資料不正確：${type}`);
    }

    corpusCache.set(type, data);

    console.log(
        `[ GRAMMAR ] ${type} 已載入：${data.length} 詞`
    );

    return data;
}

// ========== 隨機抽取詞彙 ==========

function randomWord(type) {

    const corpus = getCorpus(type);

    return corpus[
        randomInt(corpus.length)
    ].word;
}

// ========== 詞庫統計 ==========

function getStatistics() {

    const result = {};

    for (const type of VALID_TYPES) {
        result[type] = getCorpus(type).length;
    }

    return result;
}

// ========== 清除記憶體快取 ==========

function clearCache() {
    corpusCache.clear();
}

module.exports = {
    randomWord,
    getStatistics,
    clearCache
};
