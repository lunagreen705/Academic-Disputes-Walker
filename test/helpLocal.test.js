'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const command = require('../commands/normal/help');
const lang = require('../languages/tw');
const collection = new Map();
collection.reduce = (_, result) => result;
const client = {user:{username:'Fixture',displayAvatarURL:()=> 'https://example.invalid/a.png'},guilds:{cache:collection},ws:{ping:50}};
async function run(keyword) {
    let reply;
    await command.run(client, {options:{getString:()=>keyword},reply:async value=>{reply=value;}}, lang);
    return reply;
}
test('help exposes zero-API shortcuts and preserves Discord embed bounds', async () => {
    const response = await run(null);
    assert.equal(response.ephemeral,false);
    const data=response.embeds[0].toJSON();
    assert.match(data.description,/零 API 快捷入口/);
    assert.ok(data.fields.length<=25);
    assert.ok(data.fields.every(f=>f.value.length<=1024));
    assert.ok(data.fields.map(x=>x.value).join('\n').includes('/workflow'));
});
test('keyword search is private and returns only matching commands', async () => {
    const response = await run('筆記');
    assert.equal(response.ephemeral,true);
    const fields=response.embeds[0].toJSON().fields;
    assert.equal(fields.length,1);
    assert.match(fields[0].value,/\/筆記/);
    assert.doesNotMatch(fields[0].value,/\/play/);
    const missing=await run('不存在的字詞123456');
    assert.equal(missing.ephemeral,true);
    assert.match(missing.content,/找不到/);
});
