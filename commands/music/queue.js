'use strict';
const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
const config = require('../../config.js');
const musicIcons = require('../../UI/icons/musicicons.js');

function trackLine(track, prefix) {
    const { title, uri, requester } = track.info;
    const name = String(title || '未命名曲目').slice(0, 120);
    const link = uri && uri.length <= 180 ? `[${name}](${uri})` : name;
    return `${prefix} ${link}` + (requester ? ' · ' + String(requester).slice(0, 45) : '');
}

function pageFor(player, owner, requested, lang) {
    const queue = player?.queue ?? [];
    const current = player?.current || queue.current;
    const offset = current ? 1 : 0;
    const pages = Math.ceil((queue.length + offset) / 10);
    const page = Math.min(pages, Math.max(1, requested));
    const embed = new EmbedBuilder().setColor(config.embedColor).setAuthor({
        name: pages ? lang.queue.embed.currentQueue : lang.queue.embed.queueEmpty,
        iconURL: pages ? musicIcons.beatsIcon : musicIcons.alertIcon, url: config.SupportServer
    });
    if (!pages) {
        return { embeds: [embed.setDescription(lang.queue.embed.queueEmptyDescription)], components: [] };
    }

    // Current playback takes a display slot but has no /remove position.
    const lines = [];
    if (page === 1 && current) lines.push(trackLine(current, '🎵 **Now Playing:**'));
    const start = Math.max(0, (page - 1) * 10 - offset);
    for (let i = start; i < Math.min(queue.length, page * 10 - offset); i++) {
        lines.push(trackLine(queue[i], `**${i + 1}.**`));
    }
    embed.setDescription(lines.join('\n'))
        .setFooter({ text: `Page ${page} of ${pages} | ${lang.footer}`, iconURL: musicIcons.heartIcon });
    const button = (label, target) => new ButtonBuilder()
        .setCustomId(`queue|${owner}|${target}`).setLabel(label).setStyle(ButtonStyle.Primary)
        .setDisabled(target < 1 || target > pages);
    const components = pages > 1 ? [new ActionRowBuilder().addComponents(
        button('⬅ Previous', page - 1), button('Next ➡', page + 1)
    )] : [];
    return { embeds: [embed], components };
}

module.exports = {
    name: 'queue', description: '顯示當前播放歌單', permissions: '0x0000000000000800', options: [],
    async run(client, interaction, lang) {
        const player = client.riffy.players.get(interaction.guildId);
        const view = pageFor(player, interaction.user.id, 1, lang);
        await interaction.reply({ ...view, ephemeral: !player?.current && !player?.queue?.current && !player?.queue?.length });
        if (view.components.length) {
            setTimeout(() => interaction.editReply({ components: [] }).catch(() => {}), 60000).unref();
        }
    },
    // The global interaction router is the only handler for queue buttons.
    async handleButton(interaction) {
        const [, owner, page] = interaction.customId.split('|');
        if (owner !== interaction.user.id) {
            return interaction.reply({ content: '請用 /queue 開啟自己的播放清單。', ephemeral: true });
        }
        const lang = require(`../../languages/${config.language}.js`);
        const player = interaction.client.riffy.players.get(interaction.guildId);
        await interaction.update(pageFor(player, owner, Number(page), lang));
    }
};
