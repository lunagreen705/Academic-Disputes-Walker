'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { localEvent, localTarot, meaning } = require('../utils/ai/localFeatures');
const allCards = require('../data/entertainment/tarot/cards.json');
const spreads = require('../data/entertainment/tarot/spreads.json');

test('64 distinct fictional reports, explicit offline label and bounded text', () => {
    const set = new Set();
    for (let i=0;i<8;i++) for(let j=0;j<8;j++) {
        const seq = [i,j];
        const result = localEvent(n => { const p=seq.shift(); assert.ok(p<n); return p; });
        assert.match(result, /本機虛構觀測紀錄/);
        assert.equal(result.split('\n').length,7);
        assert.ok(result.length < 200);
        set.add(result);
    }
    assert.equal(set.size,64);
});
test('all 78 cards have actual offline meanings for both orientations', () => {
    assert.equal(allCards.length,78);
    for(const card of allCards) {
        const a = meaning({card,isReversed:false}), b=meaning({card,isReversed:true});
        assert.ok(a.length && b.length && a!==b, card.name_zh);
        assert.doesNotMatch(a+b,/重新觀察眼前處境|回顧目前選擇/);
    }
    for(const spread of Object.values(spreads)) {
        const cards = allCards.slice(0,spread.cards_to_draw).map((card,i)=>({card,isReversed:i%2===0}));
        const styles = localTarot(spread,cards).split('---SPLIT---');
        assert.equal(styles.length,2);
        assert.ok(styles.every(s => s.length<=1000 && /本機/.test(s)));
        assert.ok(styles[1].includes('非預測'));
        assert.ok(cards.every(c=>styles[0].includes(c.card.name_zh)));
    }
});
test('real tarot command completes entirely locally, protects stale selection and supports style switch', async () => {
    const previous = process.env.AI_MODE; process.env.AI_MODE='local';
    try {
        const command = require('../commands/entertainment/tarot');
        const id='100000000000000001';
        const user={id:'200000000000000001',username:'fixture',displayAvatarURL:()=> 'https://example.invalid/avatar.png'};
        let initial, result;
        await command.run({}, {id,user,options:{getString:()=> '測試'},reply:async x=>{initial=x;}},{});
        assert.equal(initial.ephemeral,true);
        let stale;
        await command.handleSelectMenu({}, {user,values:['one_card'],message:{interactionMetadata:{id:'old'}},reply:async x=>{stale=x;}},{});
        assert.match(stale.content,/找不到/);
        await command.handleSelectMenu({}, {user,values:['celtic_cross'],message:{interactionMetadata:{id}},update:async()=>{},editReply:async x=>{result=x;}},{});
        assert.match(result.embeds[0].toJSON().fields[0].value,/本機牌義卡/);
        const customId=result.components[0].toJSON().components[0].custom_id;
        let next;
        await command.handleButton({}, {customId,user,update:async x=>{next=x;}},{});
        assert.match(next.embeds[0].toJSON().fields[0].value,/本機反思提示/);
    } finally {if(previous===undefined) delete process.env.AI_MODE;else process.env.AI_MODE=previous;}
});
