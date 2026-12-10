
const fs = require('node:fs');
const path = require('node:path');
const { randomInt } = require('node:crypto');

const colors = require('../../UI/colors/colors');

// ========== 資料路徑 ==========

const BASE_DIR = path.join(
    __dirname,
    '../../data/entertainment'
);

const DECK_DIR = path.join(BASE_DIR, 'deck');

const GRAMMAR_DIR = path.join(BASE_DIR, 'grammar');

const DYNAMIC_CONFIG = path.join(
    GRAMMAR_DIR,
    'dynamicDecks.json'
);

// ========== 牌堆管理 ==========

const decks = new Map();

const CATEGORIES = new Set([
    'items',
    'places',
    'animals',
    'concepts',
    'phenomena'
]);

// ========== 共用工具 ==========

function readJSON(file) {
    return JSON.parse(
        fs.readFileSync(file, 'utf8')
    );
}

function log(message, color = colors.green) {
    console.log(
        `${colors.cyan}[ DECK MANAGER ]${colors.reset} ` +
        `${color}${message}${colors.reset}`
    );
}

function pick(array) {
    return array[randomInt(array.length)];
}

// ========== 文法驗證 ==========

function isValidTemplate(template) {

    if (
        typeof template !== 'string' ||
        !template.trim() ||
        template.length > 500
    ) {
        return false;
    }

    const tokens = [
        ...template.matchAll(/\{([a-z]+)\}/g)
    ];

    return tokens.length > 0 &&
        tokens.every(
            ([, name]) => CATEGORIES.has(name)
        ) &&
        !/[{}]/.test(
            template.replace(/\{[a-z]+\}/g, '')
        );
}

// ========== 載入固定牌堆 ==========

function loadStaticDecks(selected) {

    try {

        const files = fs.readdirSync(
            DECK_DIR,
            { withFileTypes: true }
        );

        for (const file of files) {

            if (
                !file.isFile() ||
                !file.name.endsWith('.json')
            ) continue;

            const name = file.name.slice(0, -5);

            if (
                selected &&
                !selected.has(name)
            ) continue;

            if (
                !name.trim() ||
                name.length > 100
            ) continue;

            try {

                const cards = readJSON(
                    path.join(DECK_DIR, file.name)
                );

                if (
                    !Array.isArray(cards) ||
                    !cards.length
                ) {
                    throw new Error('牌堆格式錯誤或為空');
                }

                decks.set(name, () => pick(cards));

                log(`固定牌堆已載入：${name} ✅`);

            } catch (error) {

                log(
                    `${name} 載入失敗：${error.message}`,
                    colors.red
                );
            }
        }

    } catch (error) {

        log(
            `固定牌堆載入失敗：${error.message}`,
            colors.red
        );
    }
}

// ========== 載入動態牌堆 ==========

function loadDynamicDecks(selected) {

    try {

        const config = readJSON(DYNAMIC_CONFIG);

        if (
            !config ||
            typeof config !== 'object' ||
            Array.isArray(config)
        ) {
            throw new Error('動態牌堆設定錯誤');
        }

        if (!fs.existsSync(
            path.join(
                GRAMMAR_DIR,
                'corpus',
                'categories.json'
            )
        )) {
            throw new Error('缺少 categories.json');
        }

        const grammar = require(
            '../normal/grammarManager'
        );

        for (
            const [name, definition]
            of Object.entries(config)
        ) {

            if (
                selected &&
                !selected.has(name)
            ) continue;

            // 固定牌堆名稱優先

            if (
                !name.trim() ||
                name.length > 100 ||
                decks.has(name)
            ) continue;

            try {

                let draw;

                // 物品名稱生成器

                if (
                    definition?.generator === 'itemName'
                ) {

                    const templates = readJSON(
                        path.join(
                            GRAMMAR_DIR,
                            'templates',
                            'items.json'
                        )
                    );

                    if (
                        !Array.isArray(templates) ||
                        !templates.length ||
                        !templates.every(isValidTemplate)
                    ) {
                        throw new Error('物品文法錯誤');
                    }

                    if (
                        typeof grammar.generateItemName
                        !== 'function'
                    ) {
                        throw new Error('缺少物品生成器');
                    }

                    draw = () =>
                        grammar.generateItemName();

                // 通用文法生成器

                } else if (
                    definition?.generator === 'template'
                ) {

                    const templates = definition.templates;

                    if (
                        !Array.isArray(templates) ||
                        !templates.length ||
                        !templates.every(isValidTemplate)
                    ) {
                        throw new Error('文法模板錯誤');
                    }

                    if (
                        typeof grammar.generate !== 'function'
                    ) {
                        throw new Error('缺少文法生成器');
                    }

                    draw = () =>
                        grammar.generate(pick(templates));

                } else {

                    throw new Error('未知生成器');
                }

                decks.set(name, draw);

                log(`動態牌堆已載入：${name} ✨`);

            } catch (error) {

                log(
                    `${name} 載入失敗：${error.message}`,
                    colors.red
                );
            }
        }

    } catch (error) {

        log(
            `動態牌堆停用：${error.message}`,
            colors.red
        );
    }
}

// ========== 統一載入入口 ==========

function loadDecks(deckNames = null) {

    decks.clear();

    const selected =
        Array.isArray(deckNames) && deckNames.length

            ? new Set(deckNames)
            : null;

    loadStaticDecks(selected);

    loadDynamicDecks(selected);

    log(`全部載入完成，共 ${decks.size} 個牌堆 📦`);
}

// ========== 統一抽取入口 ==========

function drawFromDeck(deckName) {

    const draw = decks.get(deckName);

    return draw ? draw() : null;
}

// ========== 取得可用牌堆 ==========

function getAvailableDeckNames() {

    return [...decks.keys()];
}

// ========== 模組匯出 ==========

module.exports = {
    loadDecks,
    drawFromDeck,
    getAvailableDeckNames
};
