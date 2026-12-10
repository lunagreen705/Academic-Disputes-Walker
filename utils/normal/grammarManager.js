
const fs = require('node:fs');
const path = require('node:path');

const {
    randomInt
} = require('node:crypto');

// ========== 資料路徑 ==========

const GRAMMAR_PATH = path.join(
    __dirname,
    '../../data/entertainment/grammar'
);

const CORPUS_PATH = path.join(
    GRAMMAR_PATH,
    'corpus'
);

const TEMPLATE_PATH = path.join(
    GRAMMAR_PATH,
    'templates'
);

// ========== 資料類型 ==========

const VALID_TYPES = new Set([
    'nouns',
    'verbs',
    'adjectives',
    'adverbs'
]);

const VALID_CATEGORIES = new Set([
    'items',
    'places',
    'animals',
    'concepts',
    'phenomena'
]);

// ========== 快取 ==========

const corpusCache = new Map();

let categoryCache = null;
let itemTemplates = null;

// ========== 基礎工具 ==========

function readJSON(file) {

    return JSON.parse(
        fs.readFileSync(file, 'utf8')
    );
}

function pick(array) {

    if (!Array.isArray(array) || !array.length) {
        throw new Error('隨機資料池為空');
    }

    return array[randomInt(array.length)];
}

// ========== 載入詞性資料 ==========

function getCorpus(type) {

    if (!VALID_TYPES.has(type)) {
        throw new Error(`未知詞庫：${type}`);
    }

    if (corpusCache.has(type)) {
        return corpusCache.get(type);
    }

    const data = readJSON(
        path.join(CORPUS_PATH, `${type}.json`)
    );

    if (
        !Array.isArray(data) ||
        !data.length ||
        !data.every(entry =>
            typeof entry.word === 'string' &&
            Array.isArray(entry.synsets)
        )
    ) {
        throw new Error(`詞庫格式錯誤：${type}`);
    }

    corpusCache.set(type, data);

    console.log(
        `[ GRAMMAR ] ${type}: ${data.length} 詞`
    );

    return data;
}

// ========== 隨機詞性抽取 ==========

function randomWord(type) {

    return pick(getCorpus(type)).word;
}

// ========== 載入語意分類 ==========

function getCategories() {

    if (categoryCache) {
        return categoryCache;
    }

    const data = readJSON(
        path.join(CORPUS_PATH, 'categories.json')
    );

    for (const category of VALID_CATEGORIES) {

        const words = data?.[category];

        if (
            !Array.isArray(words) ||
            !words.length ||
            !words.every(word =>
                typeof word === 'string' &&
                word.trim().length > 0
            )
        ) {
            throw new Error(
                `語意分類格式錯誤：${category}`
            );
        }
    }

    categoryCache = data;

    console.log('[ GRAMMAR ] 語意詞庫已載入');

    return categoryCache;
}

// ========== 隨機語意抽取 ==========

function randomCategory(category) {

    if (!VALID_CATEGORIES.has(category)) {
        throw new Error(`未知分類：${category}`);
    }

    return pick(getCategories()[category]);
}

// ========== 讀取文法模板 ==========

function getItemTemplates() {

    if (itemTemplates) {
        return itemTemplates;
    }

    const data = readJSON(
        path.join(TEMPLATE_PATH, 'items.json')
    );

    if (
        !Array.isArray(data) ||
        !data.length ||
        !data.every(t => typeof t === 'string')
    ) {
        throw new Error('物品文法格式錯誤');
    }

    itemTemplates = data;

    return itemTemplates;
}

// ========== 通用文法生成器 ==========

function generate(template) {

    if (
        typeof template !== 'string' ||
        template.length > 500
    ) {
        throw new Error('無效文法模板');
    }

    const generated = new Map();

    const result = template.replace(
        /\{([a-z]+)\}/g,

        (_, category) => {

            if (!generated.has(category)) {

                const word = randomCategory(category);

                generated.set(category, word);
            }

            return generated.get(category);
        }
    );

    if (/[{}]/.test(result)) {
        throw new Error('存在未解析的文法');
    }

    return result;
}

// ========== 生成物品名稱 ==========

function generateItemName() {

    const template = pick(getItemTemplates());

    return generate(template);
}

// ========== 詞庫統計 ==========

function getStatistics() {

    const result = {};

    for (const type of VALID_TYPES) {
        result[type] = getCorpus(type).length;
    }

    return result;
}

function getCategoryStatistics() {

    const categories = getCategories();

    return Object.fromEntries(

        [...VALID_CATEGORIES].map(category => [

            category,
            categories[category].length

        ])
    );
}

// ========== 清除快取 ==========

function clearCache() {

    corpusCache.clear();

    categoryCache = null;
    itemTemplates = null;
}

// ========== 模組匯出 ==========

module.exports = {
    randomWord,
    randomCategory,
    generate,
    generateItemName,
    getStatistics,
    getCategoryStatistics,
    clearCache
};
