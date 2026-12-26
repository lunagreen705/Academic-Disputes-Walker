'use strict';
const { handleLogCommand, recordMessage } = require('../utils/trpgManager/logManager');

module.exports = {
    name: 'messageCreate',
    async execute(client, message) {
        if (message.author.bot || !message.inGuild()) return;

        // Keep the old text shortcuts and exclude control messages from the transcript.
        const text = message.content.trim();
        const log = /^[./]?log\s+(new|on|off|halt|end|list|get|del|stat|export)(?:\s+(.+))?$/i.exec(text);
        if (log) return handleLogCommand(message, log[1].toLowerCase(), log[2]?.trim());
        const stat = /^[./]stat\s+log(?:\s+(.+))?$/i.exec(text);
        if (stat) return handleLogCommand(message, 'stat', stat[1]?.trim());
        return recordMessage(message);
    }
};
