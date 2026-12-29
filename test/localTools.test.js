'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const toolkit=require('../utils/normal/localTools');
const command=require('../commands/normal/tools');

test('calculator handles precedence, powers, parentheses, signed and scientific numbers without executing code',()=>{
    const cases=[
        ['1+2*3',7],['(1+2)*3',9],['2^3^2',512],['-2^2',-4],['(-2)^2',4],['2^-3',0.125],
        [' 1.2e3 ÷ 4 × 2 − 2 ',598],['.5 + 1.',1.5],['5%3',2],['-5%3',-2],['1--2',3],['1e-5*1e5',1]
    ];
    for(const [input,result] of cases) assert.ok(Math.abs(toolkit.calculate(input)-result)<1e-9,input);
    assert.equal(toolkit.displayNumber(toolkit.calculate('0.1+0.2')),'0.3');
    assert.equal(toolkit.displayNumber(-0),'0');
    for(const input of ['require("fs")','process.env','Math.random()','1;globalThis.a=1','constructor.constructor("x")()','2**3','2(3)','1e','2//1','1/0','1%0','0^0','0^-1','(-2)^.5','10^1001','10^101','1e-400','1e-100^1000','', '()','5+','(1+2','1+2)','(1,2)',' '.repeat(257),'('.repeat(34)+'1'+')'.repeat(34),'-'.repeat(40)+'1']) {
        assert.throws(()=>toolkit.calculate(input),toolkit.ToolInputError,input);
    }
    assert.throws(()=>toolkit.calculate(null),toolkit.ToolInputError);
});

test('unit conversions use dimensional families and explicit decimal/binary capacity',()=>{
    assert.equal(toolkit.convert(1000,'m','km'),1);
    assert.equal(toolkit.displayNumber(toolkit.convert(12,'in','ft')),'1');
    assert.equal(toolkit.convert(1,'lb','kg'),0.45359237);
    assert.equal(toolkit.convert(2,'day','h'),48);
    assert.equal(toolkit.convert(1000,'KB','MB'),1);
    assert.equal(toolkit.convert(1024,'MiB','GiB'),1);
    assert.equal(toolkit.convert(1,'MB','B'),1000000);
    assert.equal(toolkit.convert(1,'MiB','B'),1048576);
    assert.equal(toolkit.displayNumber(toolkit.convert(0,'°C','°F')),'32');
    assert.ok(Math.abs(toolkit.convert(98.6,'°F','°C')-37)<1e-10);
    assert.equal(toolkit.convert(-273.15,'°C','K'),0);
    assert.equal(toolkit.convert(-459.67,'°F','K'),0);
    assert.equal(toolkit.convert(0,'K','°F'),-459.67);
    for(const args of [[1,'kg','m'],[-274,'°C','K'],[-1,'K','°F'],[1,'__proto__','kg'],['1','m','cm'],[Infinity,'kg','g'],[1e16,'kg','g']]) {
        assert.throws(()=>toolkit.convert(...args),toolkit.ToolInputError,String(args));
    }
    assert.equal(toolkit.unitChoices().length,25);
    assert.equal(new Set(toolkit.unitChoices().map(c=>c.value)).size,25);
});

test('text counting distinguishes grapheme, code point, code unit, UTF-8 and line count',()=>{
    const text='你e\u0301👩‍🚀\r\nabc ';
    const stats=toolkit.textStats(text);
    assert.equal(stats.graphemes,8); // 你 / é / 👩‍🚀 / CRLF / a / b / c / space
    assert.equal(stats.codePoints,[...text].length);
    assert.equal(stats.units,text.length);
    assert.equal(stats.bytes,Buffer.byteLength(text,'utf8'));
    assert.equal(stats.lines,2);
    assert.equal(stats.tokens,2);
    assert.deepEqual(toolkit.textStats(''),{graphemes:0,codePoints:0,units:0,bytes:0,tokens:0,lines:0});
    assert.equal(toolkit.textStats('a\n').lines,2);
    assert.throws(()=>toolkit.textStats('a'.repeat(4001)),toolkit.ToolInputError);
});

test('JSON validates syntax and formats lexemes without rounding big integers or overwriting duplicate keys',()=>{
    const value=' { "id" : 90071992547409931234, "n": 1e+300, "s": "\\u53f0\\t", "a": [ { }, [ ], true, null ], "id": -0 } ';
    const minified='{"id":90071992547409931234,"n":1e+300,"s":"\\u53f0\\t","a":[{},[],true,null],"id":-0}';
    assert.equal(toolkit.formatJson(value,'壓縮'),minified);
    const pretty=toolkit.formatJson(value,'格式化');
    assert.equal(toolkit.formatJson(pretty,'壓縮'),minified);
    assert.match(pretty,/\n  "a": \[\n    \{\},\n    \[\],/);
    assert.equal(toolkit.formatJson('42','格式化'),'42');
    assert.equal(toolkit.formatJson('""','壓縮'),'""');
    assert.equal(toolkit.formatJson('1e999','格式化'),'1e999');
    assert.equal(toolkit.formatJson(value,'驗證').valid,true);
    // __proto__ remains data; no merge into an object prototype.
    assert.equal(toolkit.formatJson('{"__proto__":{"polluted":true}}','壓縮'),'{"__proto__":{"polluted":true}}');
    assert.equal(Object.prototype.polluted,undefined);
    for(const invalid of ['{a:1}', '{"a":}', '[1,]', '01', 'null x', '{"a":"\n"}','', '['.repeat(65)+'0'+']'.repeat(65)]) {
        assert.throws(()=>toolkit.formatJson(invalid,'驗證'),toolkit.ToolInputError,invalid);
    }
    const excessive='['.repeat(64)+'0,'.repeat(1900)+'0'+']'.repeat(64);
    assert.throws(()=>toolkit.formatJson(excessive,'格式化'),toolkit.ToolInputError);
});

test('URL component encoding is reversible, does not fetch links, and rejects malformed sequences',()=>{
    const text='臺灣 果汁?x=1+2&z=!*';
    const encoded=toolkit.urlTransform(text,'編碼');
    assert.match(encoded,/%20/);
    assert.match(encoded,/%2B/);
    assert.ok(!encoded.includes('*'));
    assert.equal(toolkit.urlTransform(encoded,'解碼'),text);
    assert.equal(toolkit.urlTransform('a+b','解碼'),'a+b');
    for(const value of ['%','%ZZ','%FF','%E9']) assert.throws(()=>toolkit.urlTransform(value,'解碼'),toolkit.ToolInputError);
    assert.throws(()=>toolkit.urlTransform('\ud800','編碼'),toolkit.ToolInputError);
});

test('Discord time uses explicit calendar validation and timezone rather than machine timezone',()=>{
    const t=toolkit.discordTime('2027-01-01 09:30');
    assert.equal(t.unix, Date.UTC(2027,0,1,1,30)/1000);
    assert.equal(t.zone,'+08:00');
    assert.equal(t.utc,'2027-01-01T01:30:00.000Z');
    assert.equal(toolkit.discordTime('2027-01-01T01:30Z').unix,t.unix);
    assert.equal(toolkit.discordTime('2026-12-31T20:30-05:00').unix,t.unix);
    assert.equal(toolkit.discordTime('2024-02-29').utc,'2024-02-28T16:00:00.000Z');
    for(const value of ['2023-02-29','2027-04-31','2027-13-01','2027-01-01 24:00','2027-01-01T00:00:60Z','2027-01-01T00:00+14:01','2027-01-01T00:00+15:00','2027/01/01','tomorrow','1969-01-01','2101-01-01','2027-01-01Z']) {
        assert.throws(()=>toolkit.discordTime(value),toolkit.ToolInputError,value);
    }
});

function mockInteraction(action,fields={}) {
    const replies=[];
    return {
        replies,
        options:{getSubcommand:()=>action,getString:(key)=>fields[key],getNumber:(key)=>fields[key]},
        async reply(payload){replies.push(payload);}
    };
}
async function run(action,fields) {
    const interaction=mockInteraction(action,fields);
    await command.run(null,interaction);
    assert.equal(interaction.replies.length,1);
    const [payload]=interaction.replies;
    assert.equal(payload.ephemeral,true);
    assert.deepEqual(payload.allowedMentions,{parse:[],users:[],roles:[],repliedUser:false});
    assert.ok(payload.content.length<=2000);
    for(const file of payload.files||[]) {
        assert.ok(Buffer.isBuffer(file.attachment));
        assert.ok(file.attachment.length<=toolkit.LIMITS.outputBytes);
        assert.ok(file.name.endsWith('.txt'));
    }
    return payload;
}

test('Discord command metadata follows loader shape, choices, string length and required parameters',()=>{
    assert.equal(command.name,'工具');
    assert.equal(command.options.length,6);
    for(const option of command.options) {
        assert.equal(option.type,1);
        assert.ok(/^[\p{L}\p{N}_-]{1,32}$/u.test(option.name));
        assert.ok(option.description.length<=100);
        for(const arg of option.options) {
            assert.equal(arg.required,true);
            assert.ok(arg.name.length<=32 && arg.description.length<=100);
            assert.ok(!arg.choices || arg.choices.length<=25);
            assert.ok(!arg.max_length || arg.max_length<=6000);
        }
    }
});

test('mock Discord interactions respond privately once, with fixed safe mentions, and no input spill on errors',async()=>{
    assert.match((await run('計算',{'算式':'2^3'})).content,/`8`/);
    assert.match((await run('換算',{'數值':1024,'原單位':'MiB','目標單位':'GiB'})).content,/1 GiB/);
    assert.match((await run('文字',{'內容':'你'})).content,/UTF-8 位元組：3/);
    assert.match((await run('json',{'操作':'驗證','內容':'{"a":1}'})).content,/有效/);
    assert.match((await run('json',{'操作':'格式化','內容':'{"n":90071992547409933}'})).content,/90071992547409933/);
    assert.match((await run('網址',{'操作':'解碼','內容':'hello%20world'})).content,/hello world/);
    assert.match((await run('時間',{'日期時間':'2027-01-01T01:30Z'})).content,/<t:\d+:R>/);
    const invalid=await run('計算',{'算式':'private-secret-token-@everyone'});
    assert.match(invalid.content,/⚠️/);
    assert.ok(!invalid.content.includes('private-secret-token'));
    const badJson=await run('json',{'操作':'驗證','內容':'[private-secret-token]'});
    assert.ok(!badJson.content.includes('private-secret-token'));
    assert.match((await run('不存在',{})).content,/⚠️/);
    assert.match((await run('文字',{'內容':'x'.repeat(4001)})).content,/⚠️/);
});

test('long or fence-containing reply is an exact bounded .txt rather than public mention/Markdown',async()=>{
    const fenceText='prefix\n```\n@everyone <@123>';
    const payload=await run('網址',{'操作':'解碼','內容':encodeURIComponent(fenceText)});
    assert.equal(payload.files[0].attachment.toString('utf8'),fenceText);
    assert.ok(!payload.content.includes('@everyone'));
    const long=await run('網址',{'操作':'編碼','內容':'你'.repeat(4000)});
    assert.equal(long.files[0].attachment.toString('utf8'),encodeURIComponent('你'.repeat(4000)));
    assert.match((await run('json',{'操作':'壓縮','內容':'{"x":"@everyone <@123>"}'})).content,/everyone/);
});

test('real interactionCreate router dispatches /工具 after permission check using mocked Discord transport',async()=>{
    const filename=require.resolve('../events/interactionCreate');
    const module={exports:{}};
    const marked=[];
    vm.runInNewContext(fs.readFileSync(filename,'utf8'),{
        module, __dirname:path.dirname(filename), console:{log(){},warn(){},error(){}},
        require(id){
            if(id==='../config.js')return {language:'tw'};
            if(id==='discord.js')return {InteractionType:{ApplicationCommand:2,ApplicationCommandAutocomplete:4}};
            if(id==='path')return path;
            if(id===path.join(path.dirname(filename),'../languages/tw.js'))return {errors:{}};
            throw Error('unexpected dependency '+id);
        }
    },{filename});
    const interaction=mockInteraction('計算',{'算式':'(5+5)/2'});
    Object.assign(interaction,{
        guild:{id:'g'},type:2,commandName:'工具',member:{permissions:{has:()=>true}},
        isButton:()=>false,isStringSelectMenu:()=>false,isModalSubmit:()=>false
    });
    const client={commands:new Map([['工具',command]]),ops:{mark:(...args)=>marked.push(args),fail:()=>assert.fail('unexpected failure')}};
    await module.exports(client,interaction);
    assert.equal(interaction.replies.length,1);
    assert.match(interaction.replies[0].content,/`5`/);
    assert.equal(interaction.replies[0].ephemeral,true);
    assert.equal(marked.length,1);
    interaction.member.permissions.has=()=>false;
    await module.exports(client,interaction);
    assert.match(interaction.replies[1].content,/權限/);
    assert.equal(marked.length,1);
});
