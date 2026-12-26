'use strict';

const { CardError, enhanced, normalize, label, generate, edit, adjust, setSkill, sanity, train, targetFor } = require('./investigator');

class CardConflict extends CardError {
    constructor() { super('角色清單已有變更，這次沒有覆寫。請重新讀取並核對差異。'); }
}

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
        throw new CardConflict();
    }

    // The caller supplies a verified Discord scope, never guild/user IDs from a web form.
    async function sync(action, input = {}) {
        if (action === 'read' && Number.isSafeInteger(input.revision) && typeof input.id === 'string') {
            const unchanged = await collection.findOne({ _id, revision: input.revision }, { projection: { _id: 1 } });
            if (unchanged) return { same: true, revision: input.revision };
        }
        const data = await read();
        const file = require('../../web/trpg/character/file');
        const summary = () => ({
            revision: data.revision, activeId: activeId(data) ?? null,
            cards: data.cards.map(c => ({ id: c.id, name: c.name, occupation: c.occupation,
                enhanced: enhanced(c) }))
        });
        if (action === 'list') return summary();
        const { id, revision } = input;
        const create = action === 'save' && id === null;
        if (!create && (typeof id !== 'string' || !id)) throw new CardError('請指定角色。');
        const index = data.cards.findIndex(c => c.id === id);
        const old = data.cards[index];
        if (!create && !old) throw new CardConflict();
        if (old && !enhanced(old)) throw new CardError('此為舊卡。請在 Discord 選用後執行 /pc set upgrade:true。');
        if (action === 'read') {
            if (revision === data.revision) return { same: true, revision };
            return { ...summary(), id, doc: file.output(old) };
        }
        if (!Number.isSafeInteger(revision) || revision !== data.revision) throw new CardConflict();
        let target = old;
        if (action === 'save') {
            if (typeof input.activate !== 'boolean') throw new CardError('請確認是否選用角色。');
            if (create && data.cards.length >= 20) throw new CardError('每位玩家在此伺服器最多可有 20 張卡。');
            if (input.doc?.format !== 'coc-investigator/2') throw new CardError('請用新版手冊讀取後再同步。');
            target = file.input(input.doc);
            unique(data, target.name, old?.id);
            if (old) {
                target.id = old.id;
                data.cards[index] = target;
            } else data.cards.push(target);
        } else if (action !== 'select') throw new CardError('未知的同步指令。');
        if (action === 'select' || input.activate) {
            data.bindings = data.bindings.filter(b => b.channelId !== channelId);
            data.bindings.push({ channelId, id: target.id });
        }
        await save(data);
        return { ...summary(), id: target.id, doc: file.output(target) };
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
    return { run, sync };
}

// Keep manual checks usable even when MongoDB is not configured.
function forPlayer(interaction) {
    const { getCollections } = require('../db/mongodb');
    return roster(getCollections().cocCharacterCollection, interaction);
}

module.exports = { roster, forPlayer, CardConflict };
