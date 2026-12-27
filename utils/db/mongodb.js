// mongodb.js
const { MongoClient } = require('mongodb');
require('dotenv').config(); // 確保你可以從 .env 檔案讀取環境變數
const config = require("../../config.js"); // 你的本地設定檔
const colors = require('../../UI/colors/colors');

const mongoURI = process.env.mongodbUri || config.mongodbUri; // 從環境變數或本地設定檔獲取 MongoDB URI
let client; // MongoDB 連線客戶端實例
let closing;

// --- 音樂功能相關變數 ---
let musicDb;
let playlistCollection;
let autoplayCollection;
// ------------------------------------

// --- TRPG CoC 跑團相關變數 ---
let trpgDb;
let cocCharacterCollection;
let cocWebSessionCollection;
let trpgSessionLogCollection;
let trpgLogStateCollection;
let trpgLogEntryCollection;
let trpgLogShareCollection;
// ------------------------------------

// --- Google OAuth2 Token 相關變數 ---
let googleDb;
let googleTokensCollection;
// ------------------------------------

/**
 * 連接到 MongoDB 資料庫，並初始化所有必要的集合。
 * 如果 MongoDB URI 未定義或連接失敗，將發出警告並允許應用程式繼續運行（不帶資料庫功能）。
 */
async function connectToDatabase() {
    if (closing) throw Error('MongoDB 已停止');
    if (!mongoURI) {
        console.warn("\x1b[33m[ WARNING ]\x1b[0m MongoDB URI is not defined in the configuration. Please set 'mongodbUri' in your .env file or config.js.");
        return;
    }

    try {
        // connect() 會重用連線，無需讀取驅動程式內部的 topology。
        if (!client) client = new MongoClient(mongoURI, { serverSelectionTimeoutMS: 8000 });
        await client.connect();

        // --- 初始化音樂功能資料庫和集合 ---
        musicDb = client.db("Academic-Disputes-music");
        playlistCollection = musicDb.collection("SongPlayLists");
        autoplayCollection = musicDb.collection("AutoplaySettings");

        // --- 初始化 TRPG CoC 跑團相關資料庫和集合 ---
        trpgDb = client.db("TRPG-CoC-Records");
        cocCharacterCollection = trpgDb.collection("CoCCharacters");
        cocWebSessionCollection = trpgDb.collection("CoCWebSessions");
        trpgSessionLogCollection = trpgDb.collection("TRPGSessions");
        trpgLogStateCollection = trpgDb.collection("TRPGLogStates");
        trpgLogEntryCollection = trpgDb.collection("TRPGLogEntries");
        trpgLogShareCollection = trpgDb.collection("TRPGLogShares");

        // --- 初始化 Google OAuth2 Token 相關資料庫和集合 ---
        googleDb = client.db("google");
        googleTokensCollection = googleDb.collection("token");

        // --- 連線成功日誌 ---
        console.log('\n' + '─'.repeat(40));
        console.log(`${colors.magenta}${colors.bright}🕸️  DATABASE CONNECTION${colors.reset}`);
        console.log('─'.repeat(40));
        console.log('\x1b[36m[ DATABASE ]\x1b[0m', '\x1b[32mConnected to MongoDB ✅\x1b[0m');
        console.log('\x1b[36m[ DATABASE ]\x1b[0m', `  - Music DB: "${musicDb.databaseName}"`);
        console.log('\x1b[36m[ DATABASE ]\x1b[0m', `  - TRPG DB:  "${trpgDb.databaseName}"`);
        console.log('\x1b[36m[ DATABASE ]\x1b[0m', `  - Google Auth DB:  "${googleDb.databaseName}"`);

    } catch (err) {
        console.warn("\x1b[33m[ WARNING ]\x1b[0m Could not connect to MongoDB. Continuing without database functionality.");
        console.error("MongoDB Connection Error:", err.code || err.name);
        const failed = client;
        client = null;
        await failed?.close().catch(() => {});
    }
}

/**
 * 取得所有已初始化的 MongoDB 集合。
 * 如果任何集合未初始化，將拋出錯誤。
 * @returns {Object} 包含所有集合的物件
 */
function getCollections() {
    if (closing) throw Error('MongoDB 已停止');
    if (!playlistCollection || !autoplayCollection || !cocCharacterCollection || !trpgSessionLogCollection || !googleTokensCollection || !trpgLogStateCollection || !trpgLogEntryCollection) {
        throw new Error("❌ One or more collections not initialized. Did you forget to call connectToDatabase() or did the connection fail?");
    }
    return {
        // 匯出音樂相關集合
        playlistCollection,
        autoplayCollection,

        // 匯出 TRPG 相關集合
        cocCharacterCollection,
        cocWebSessionCollection,
        trpgSessionLogCollection,
        trpgLogStateCollection,
        trpgLogEntryCollection,
        trpgLogShareCollection,
        // 匯出 Google 相關集合
        googleTokensCollection,
    };
}

function getBaseStorage() {
    if (closing) throw Error('MongoDB 已停止');
    // 啟動連線失敗時，讓下一次背包操作透過 MongoClient 重新連線。
    if (!client && mongoURI) client = new MongoClient(mongoURI, { serverSelectionTimeoutMS: 8000 });
    if (!client) {
        throw new Error('MongoDB 尚未連線');
    }

    const baseDb = client.db(
        'Academic-Disputes-base'
    );

    return {
        client,
        runtime: baseDb.collection('Runtime'),
        profiles: baseDb.collection('Profiles'),
        trades: baseDb.collection('Trades')
    };
}

let runtimeReady;
async function ensureRuntime() {
    if (process.env.BOT_STATE_STORAGE !== 'mongo') return;
    runtimeReady ??= getBaseStorage().runtime.findOne({ _id: 'runtime-v1' }).then(row => {
        if (!row) throw Error('請先完成資料遷移');
    }).catch(error => { runtimeReady = null; throw error; });
    await runtimeReady;
}

async function ping() {
    if (!client) throw Error('MongoDB not initialized');
    await client.db('Academic-Disputes-base').command({ ping: 1 }, { timeoutMS: 8000 });
}

function close() {
    closing ??= Promise.resolve().then(() => client?.close());
    return closing;
}

module.exports = {
    close,
    ping,
    ensureRuntime,
    connectToDatabase,
    getCollections,
    getBaseStorage
};