'use strict';

/*
 * Native Discord polls are stored, counted and finalized by Discord.
 * No vote events, collectors, database, scheduler, external API or paid AI.
 * API constants: https://docs.discord.com/developers/topics/permissions
 * Poll payload: https://discord.js.org/docs/packages/discord.js/14.19.3/PollData:Interface
 */
const T = { Subcommand: 1, String: 3, Integer: 4, Boolean: 5 };
const Permission = {
    ViewChannel: 1n << 10n,
    SendMessages: 1n << 11n,
    SendMessagesInThreads: 1n << 38n,
    SendPolls: 1n << 49n
};
const EPHEMERAL = 64;
const THREAD_TYPES = new Set([10, 11, 12]); // announcement/public/private existing threads
const CHANNEL_TYPES = new Set([0, 5, ...THREAD_TYPES]); // text/announcement + existing posts
const RSVP_ANSWERS = ['會參加', '可能參加／待確認', '不能參加'];
const DURATION = { type: T.Integer, name: 'hours', description: '投票截止（小時），預設 24', min_value: 1, max_value: 768 };
class PollInputError extends Error {}

function plainText(value, label, max) {
    if (typeof value !== 'string') throw new PollInputError(`請輸入${label}。`);
    // Reject multiline/control/bidi/zero-width word-separators; allow ordinary Unicode and emoji ZWJ.
    if (/[\u0000-\u001f\u007f-\u009f\u200b\u200e\u200f\u202a-\u202e\u2060-\u206f\ufeff]/u.test(value)) {
        throw new PollInputError(`${label}不可包含控制字元或換行。`);
    }
    const text = value.normalize('NFC').trim();
    if (!text || text.length > max) throw new PollInputError(`${label}限 1～${max} 字（含 emoji）。`);
    // Disallow mention markup even though allowedMentions below suppresses notifications.
    if (/@(?:everyone|here)\b|<@(?:!?|&)\d+>/iu.test(text.normalize('NFKC'))) {
        throw new PollInputError('投票問題及選項不可標記成員、身分組、@everyone 或 @here。');
    }
    return text;
}

function durationOf(value) {
    const duration = value ?? 24;
    if (!Number.isInteger(duration) || duration < 1 || duration > 768) {
        throw new PollInputError('截止時間必須是 1～768 小時的整數。');
    }
    return duration;
}

function answersOf(raw) {
    if (!Array.isArray(raw) || raw.length < 2 || raw.length > 10) {
        throw new PollInputError('投票需要 2～10 個選項。');
    }
    const answers = raw.map((text, index) => plainText(text, `選項 ${index + 1}`, 55));
    // Treat repeated whitespace/case/compatibility glyphs as duplicate answers, but preserve display text.
    const normalized = answers.map(text => text.normalize('NFKC').replace(/\s+/gu, ' ').toLowerCase());
    if (new Set(normalized).size !== answers.length) throw new PollInputError('選項不可重複。');
    return answers;
}

function payloadFor(options) {
    const action = options.getSubcommand();
    let question;
    let answers;
    let multiselect = false;
    if (action === 'create') {
        question = plainText(options.getString('question'), '問題', 300);
        const raw = [options.getString('choice1'), options.getString('choice2')];
        // An omitted optional option is not an empty string; reject malformed supplied values.
        for (let n = 3; n <= 10; n++) {
            const value = options.getString('choice' + n);
            if (value != null) raw.push(value);
        }
        answers = answersOf(raw);
        multiselect = options.getBoolean('multiple') ?? false;
        if (typeof multiselect !== 'boolean') throw new PollInputError('多選設定無效。');
    } else if (action === 'rsvp') {
        const title = plainText(options.getString('event'), '活動名稱', 150);
        const when = plainText(options.getString('when'), '活動時間', 120);
        question = plainText(`活動出席｜${title}｜${when}`, '問題', 300);
        answers = RSVP_ANSWERS;
    } else {
        throw new PollInputError('未知的投票操作。');
    }
    return {
        poll: {
            question: { text: question },
            answers: answers.map(text => ({ text })),
            duration: durationOf(options.getInteger('hours')),
            allowMultiselect: multiselect,
            layoutType: 1
        },
        allowedMentions: { parse: [], repliedUser: false }
    };
}

function checkPermission(interaction) {
    if (!interaction.guildId || !interaction.guild) return '此指令僅限伺服器頻道使用。';
    const type = interaction.channel?.type;
    if (!CHANNEL_TYPES.has(type)) return '請在文字、公告或既有討論串中建立投票。';
    if (THREAD_TYPES.has(type) && (interaction.channel.archived || interaction.channel.locked)) {
        return '請在可發言的討論串中建立投票。';
    }
    const send = THREAD_TYPES.has(type) ? Permission.SendMessagesInThreads : Permission.SendMessages;
    const required = [Permission.ViewChannel, send, Permission.SendPolls];
    // Effective per-channel permissions, rather than server-level member role permissions.
    for (const [subject, perms] of [['您', interaction.memberPermissions], ['機器人', interaction.appPermissions]]) {
        if (typeof perms?.has !== 'function' || !required.every(permission => perms.has(permission))) {
            return `${subject}缺少此頻道的查看、發送訊息或建立投票權限。`;
        }
    }
    return null;
}

const str = (name, description, max, required = false) =>
    ({ type: T.String, name, description, max_length: max, min_length: 1, required });

module.exports = {
    name: 'poll',
    description: 'Discord 原生投票與活動出席調查，不使用 AI',
    options: [
        {
            type: T.Subcommand, name: 'create', description: '建立公開的單選／多選投票',
            options: [
                str('question', '投票問題', 300, true),
                str('choice1', '選項 1', 55, true),
                str('choice2', '選項 2', 55, true),
                ...Array.from({ length: 8 }, (_, i) => str('choice' + (i + 3), '選項 ' + (i + 3), 55)),
                { ...DURATION },
                { type: T.Boolean, name: 'multiple', description: '允許每人選多個答案（預設否）' }
            ]
        },
        {
            type: T.Subcommand, name: 'rsvp', description: '建立活動出席調查（非 Discord 排程活動）',
            options: [str('event', '活動名稱', 150, true), str('when', '活動日期時間（顯示文字，不解析排程）', 120, true), { ...DURATION }]
        }
    ],
    async run(_client, interaction) {
        // Native slash interaction acknowledgement is single-use; no collector or resend.
        if (interaction.replied || interaction.deferred) return;
        const deny = checkPermission(interaction);
        const privateReply = content => interaction.reply({
            content, flags: EPHEMERAL, allowedMentions: { parse: [], repliedUser: false }
        });
        if (deny) return privateReply(deny);
        let payload;
        try { payload = payloadFor(interaction.options); }
        catch (error) {
            if (error instanceof PollInputError) return privateReply(error.message);
            throw error;
        }
        // Public interaction reply only on explicit invocation. Discord handles all later votes.
        // Errors propagate to existing interactionCreate generic private/uncertain-result handler.
        // Do not re-create a poll after an ambiguous network failure.
        return interaction.reply(payload);
    }
};
