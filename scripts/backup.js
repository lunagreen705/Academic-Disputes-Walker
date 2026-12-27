'use strict';
require('dotenv').config({ quiet: true });
const { MongoClient } = require('mongodb');
const fs = require('node:fs/promises');
const { backup, open, restore } = require('../utils/ops/backup');

async function main([action, file, flag]) {
    let client;
    const env = process.env;
    try {
        if (action === 'create') {
            if (!env.mongodbUri) throw Error('missing source');
            client = new MongoClient(env.mongodbUri);
            console.log('已建立並驗證', await backup(client));
            return;
        }
        if (!['verify', 'restore'].includes(action) || !file) throw Error('invalid arguments');
        const data = await open(await fs.readFile(file), env.BACKUP_KEY_HEX);
        console.log('備份驗證成功', data.created, '本機檔案數', Object.keys(data.files).length);
        for (const [name, rows] of Object.entries(data.tables)) console.log(name, rows.length);
        if (action !== 'restore' || flag !== '--apply') {
            console.log('僅檢查，沒有寫入目標。');
            return;
        }
        if (!env.RESTORE_MONGODB_URI || env.RESTORE_MONGODB_URI === env.mongodbUri) {
            throw Error('missing isolated destination');
        }
        client = new MongoClient(env.RESTORE_MONGODB_URI);
        await restore(client, data, env.RESTORE_DIR);
        console.log('還原至隔離環境完成，請核對檔案與資料筆數。');
    } finally {
        await client?.close();
    }
}
main(process.argv.slice(2)).catch(error => {
    console.error('作業中止，請檢查金鑰、備份檔、權限及空白目標。', error.code || error.name);
    process.exitCode = 1;
});
