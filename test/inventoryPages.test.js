'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// Load the command without credentials, MongoDB or a live Discord client.
function fixture() {
    class Embed {
        setTitle(t) { this.title = t; return this; }
        setColor() { return this; }
        setDescription(d) { this.description = d; return this; }
        setFooter(f) { this.footer = f; return this; }
    }
    const items = Array.from({ length: 21 }, (_, i) => ({ name: '道具' + i, id: String(i), type: 'item' }));
    const inventory = {
        list: async (id, type) => {
            assert.equal(id, '123');
            assert.equal(type, 'item');
            return { items };
        },
        inspect: async (id) => {
            assert.equal(id, '123');
            return { ...items[0], createdAt: new Date() };
        }
    };
    const mocks = {
        'discord.js': { EmbedBuilder: Embed, MessageFlags: { Ephemeral: 64 },
            ApplicationCommandOptionType: {}, ComponentType: { Button: 2, ActionRow: 1 }, ButtonStyle: { Secondary: 2 } },
        '../../utils/entertainment/inventoryManager': inventory
    };
    const module = {};
    let timer;
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../commands/entertainment/inventory.js'), 'utf8'), {
        module, require: name => mocks[name] || {}, console,
        setTimeout(fn, ms) { timer = { fn, ms }; return {}; }
    });
    const interaction = {
        user: { id: '123', username: '測試' },
        options: { getSubcommand: () => '物品', getUser: () => ({ id: '999' }), getString: () => '0' },
        deferReply: async data => assert.equal(data?.flags, undefined),
        deferUpdate: async () => {},
        editReply: async data => { interaction.result = data; },
        deleteReply: async () => { interaction.deleted = true; },
        respond: async data => { interaction.choices = data; }
    };
    return { cmd: module.exports, interaction, items, timer: () => timer };
}

test('personal views remove target/page and ignore stale target options', async () => {
    const { cmd, interaction } = fixture();
    for (const name of ['查看','物品','稱號','詳情']) {
        assert.ok(!cmd.options.find(x => x.name === name).options.some(x => ['對象','頁碼'].includes(x.name)));
    }
    interaction.options.getSubcommand = () => '詳情';
    await cmd.run({}, interaction);
    assert.equal(interaction.result.embeds[0].title, '道具0');
    const want = cmd.options.find(x => x.name === '交易').options.find(x => x.name === '索取');
    assert.ok(!want.autocomplete);
    interaction.options.getSubcommand = () => '交易';
    interaction.options.getFocused = () => ({ name: '索取', value: '' });
    await cmd.autocomplete(interaction);
    assert.equal(interaction.choices.length, 0);
});

test('public pagination, owner guard, shrinking list and timeout', async () => {
    const { cmd, interaction, items, timer } = fixture();
    await cmd.run({}, interaction);
    const buttons = () => interaction.result.components[0].components;
    const click = async index => {
        interaction.customId = buttons()[index].custom_id;
        await cmd.handleButton(interaction);
    };
    assert.equal(buttons()[0].disabled, true);
    assert.equal(buttons()[1].disabled, false);
    let denied = false;
    await cmd.handleButton({ customId: buttons()[1].custom_id, user: { id: '999' },
        reply: async data => { denied = data.flags === 64; } });
    assert.ok(denied);
    await click(1);
    assert.match(interaction.result.embeds[0].description, /道具10/);
    await click(1);
    assert.ok(buttons()[1].disabled);
    assert.match(interaction.result.embeds[0].footer.text, /3\/3/);
    await click(0);
    assert.match(interaction.result.embeds[0].footer.text, /2\/3/);
    items.length = 0;
    await click(0);
    assert.equal(interaction.result.components.length, 0);
    assert.equal(interaction.result.embeds[0].description, '目前沒有資料。');
    assert.equal(timer().ms, 60000);
    await timer().fn();
    assert.ok(interaction.deleted);
});
