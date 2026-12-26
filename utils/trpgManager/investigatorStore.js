'use strict';

const { CardError, normalize, label, generate, edit, adjust, setSkill, sanity, train, targetFor } = require('./investigator');

// One versioned roster per player and guild. Channel bindings store IDs, so a
// rename works across channels and an unrelated card can never inherit a binding.
function roster(collection, { guildId, channelId, user }) {
    if (!guildId || !channelId || !user?.id) throw new CardError('請在伺服器頻道中使用調查員卡。');
    const _id = `pc:v1:${guildId}:${user.id}`;

    async function read() {
        const data = await collection.findOne({ _id });
        return data ?? { _id, guildId, userId: user.id, revision: 0, cards: [], bindings: [], recent: [] };
    }

    function activeId(data) {
        return data.bindings.find(binding => binding.channelId === channelId)?.id;
    }

    function select(data, name) {
        const card = name == null ? data.cards.find(row => row.id === activeId(data)) :
            data.cards.find(row => normalize(row.name) === normalize(label(name)));
        if (!card) throw new CardError(name == null ? '本頻道尚未選卡，請用 /pc new 建卡或 /pc use 選卡。' : '找不到指定的調查員。');
        return card;
    }

    function unique(data, name, except) {
        if (data.cards.some(c => c.id !== except && normalize(c.name) === normalize(name))) {
            throw new CardError('已有同名調查員，請換個名字。');
        }
    }

    async function save(data, eventId) {
        // Retain only recent Discord IDs, never hidden roll details.
        if (eventId) data.recent = [eventId, ...data.recent.slice(0, 49)];
        const revision = data.revision;
        data.revision++;
        if (!revision) {
            try {
                await collection.insertOne(data);
                return;
            } catch (error) {
                if (error.code !== 11000) throw error;
            }
        } else {
            const result = await collection.replaceOne({ _id, revision }, data);
            if (result.matchedCount === 1) return;
        }
        throw new CardError('角色卡已在其他操作中變更，這次沒有覆寫。請用 /pc show 確認後再試。');
    }

    async function run(action, input = {}, eventId) {
        const data = await read();
        if (action === 'list') return { cards: data.cards, activeId: activeId(data) };
        if (action === 'show') return select(data, input.name);
        if (action === 'inspect') {
            const selected = select(data);
            return { name: selected.name, skill: input.skill, value: targetFor(selected, input.skill) };
        }
        if (action === 'sc' && !eventId) throw new CardError('缺少檢定編號。');
        if (eventId && data.recent.includes(eventId)) throw new CardError('此操作已處理過，沒有重複變更。');
        let card;
        if (action === 'new') {
            if (data.cards.length >= 20) throw new CardError('每位玩家在此伺服器最多可有 20 張卡。');
            const name = label(input.name);
            unique(data, name);
            card = generate(name, { ...input, upgrade: true });
            data.cards.push(card);
        } else {
            const named = action === 'use' || action === 'delete';
            card = select(data, named ? label(input.name) : null);
        }
        switch (action) {
            case 'new':
            case 'use':
                data.bindings = data.bindings.filter(row => row.channelId !== channelId);
                data.bindings.push({ channelId, id: card.id });
                break;
            case 'rename': {
                const name = label(input.name);
                unique(data, name, card.id);
                card.name = name;
                break;
            }
            case 'delete':
                if (input.confirm !== true) throw new CardError('刪除會移除所有頻道對此卡的選用，確定時請設定 confirm:true。');
                data.cards = data.cards.filter(row => row.id !== card.id);
                data.bindings = data.bindings.filter(row => row.id !== card.id);
                break;
            case 'set':
                if (!Object.values(input).some(value => value != null)) throw new CardError('請至少填寫一個要修改的欄位。');
                edit(card, input);
                break;
            case 'adjust':
                adjust(card, input.stat, input.change);
                break;
            case 'train':
                train(card, input);
                break;
            case 'skill':
                setSkill(card, input.skill, input.value);
                break;
            case 'forget':
                setSkill(card, input.skill, null);
                break;
            case 'sc': {
                const result = { cardId: card.id, name: card.name, ...sanity(card, input.success, input.failure) };
                await save(data, eventId);
                return result;
            }
            default: throw new CardError('未知的調查員指令。');
        }
        await save(data, eventId);
        return card;
    }
    return { run };
}

// Keep manual checks usable even when MongoDB is not configured.
function forPlayer(interaction) {
    const { getCollections } = require('../db/mongodb');
    return roster(getCollections().cocCharacterCollection, interaction);
}

module.exports = { roster, forPlayer };
