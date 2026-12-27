const { MessageFlags } = require('discord.js');

module.exports = {
    name: '音樂狀態',
    description: '查看可用的音樂節點及本伺服器目前的連線',
    options: [],
    async run(client, interaction) {
        const { riffy } = client;
        const active = riffy.players.get(interaction.guildId);
        const online = riffy.leastUsedNodes;
        const current = !active ? '尚未播放' :
            riffy.pending.has(active) ? '正在恢復連線' : active.node.name;

        const lines = riffy.nodes.map(({ name }) => {
            const node = riffy.nodeMap.get(name);
            if (online.includes(node)) return '🟢 ' + name + ' 已連線';
            return '🟡 ' + name + (node?.reconnectAttempt ? ' 等待重連' : ' 連線中');
        });
        await interaction.reply({
            flags: MessageFlags.Ephemeral,
            content: [
                `🎧 可用節點 **${online.length} / ${riffy.nodes.length}**`,
                `本伺服器 · ${current}`, ...lines
            ].join('\n')
        });
    }
};
