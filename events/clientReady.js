'use strict';
const config = require('../config.js');
const { ActivityType, Routes } = require('discord.js');
const colors = require('../UI/colors/colors.js');

async function syncCommands(client) {
    // Keep the loader's wire format. Never replace a good registry with a partial one.
    if (client.commandLoadFailed || !client.commands.size) throw Error('Incomplete command set');
    const body = JSON.parse(JSON.stringify([...client.commands.values()]));
    const registered = await client.application.commands.fetch({ cache: false, withLocalizations: true });
    const current = new Map([...registered.values()].map(cmd => [cmd.name, cmd]));
    if (registered.size === body.length && body.every(cmd => {
        const live = current.get(cmd.name);
        // Discord supplies application defaults not present in command definitions.
        return live?.equals({ integrationTypes: live.integrationTypes, contexts: live.contexts, ...cmd }, true);
    })) return;
    await client.rest.put(Routes.applicationCommands(client.user.id), { body });
}

const installed = new WeakSet();
function watchActivity(client) {
    if (installed.has(client)) return;
    installed.add(client);
    const playing = new WeakMap();
    let last, timer, after = 0;
    function update() {
        timer = null;
        if (client.lifecycle?.stopping) return;
        const player = [...client.riffy.players.values()].find(p => p.playing);
        const title = player?.current?.info?.title;
        if (player && !title) return;
        const next = title ? { name: '🎸 ' + title, type: ActivityType.Playing }
            : { name: config.activityName, type: ActivityType.Listening };
        if (last?.name === next.name && last.type === next.type) return;
        try {
            client.user.setActivity(next);
            last = next;
            after = Date.now() + 5000;
        } catch (error) {
            client.ops?.fail('Discord API', error);
        }
    }
    function changed() {
        if (timer || client.lifecycle?.stopping) return;
        // Coalesce rapid skips; read the final queue after Riffy removes players.
        timer = setTimeout(update, Math.max(0, after - Date.now()));
        timer.unref();
    }
    for (const event of ['trackStart', 'trackEnd', 'queueEnd', 'playerDisconnect', 'playerMigrated']) {
        client.riffy.on(event, changed);
    }
    client.riffy.on('playerUpdate', player => {
        if (playing.get(player) === player.playing) return;
        playing.set(player, player.playing);
        changed();
    });
    client.on('shardResume', () => { last = undefined; changed(); });
    update();
}

module.exports = async client => {
    if (client.riffy) watchActivity(client);
    client.errorLog = config.errorLog;
    try {
        await syncCommands(client);
        console.log(colors.cyan + '[ COMMANDS ]' + colors.reset + ' ' + colors.green + 'Commands Loaded Successfully ✅' + colors.reset);
    } catch (err) {
        client.ops?.fail('Discord API', err);
        console.error('❌ Failed to load commands:', err.code || err.name);
    }
};
