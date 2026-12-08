
const {
    ChannelType,
    PermissionFlagsBits,
    MessageType
} = require('discord.js');

const colors = require('../UI/colors/colors');

const {
    combineEmoji
} = require('../utils/entertainment/emojiManager');

const {
    sendAsUser
} = require('../utils/normal/webhookManager');

// ========== 基礎設定 ==========

const WEBHOOK_NAME = 'EmojiMix';

const COOLDOWN = 3000;
const MAX_CONCURRENT = 4;

const DELETE_ORIGINAL =
    process.env.EMOJI_DELETE_ORIGINAL !== 'false';

const ALLOWED_CHANNELS = new Set(
    (process.env.EMOJI_CHANNEL_IDS || '')
        .split(',')
        .map(id => id.trim())
        .filter(Boolean)
);

// ========== 狀態管理 ==========

const cooldownUsers = new Set();

let activeRequests = 0;

// ========== Emoji 辨識 ==========

const EMOJI_PATTERN =
    /^\s*(\p{RGI_Emoji})\s*\+\s*(\p{RGI_Emoji})\s*$/v;

// ========== 訊息安全檢查 ==========

function isEligibleMessage(message) {

    return (
        message.type === MessageType.Default &&
        !message.reference &&
        !message.pinned &&
        !message.hasThread &&
        !message.poll &&
        message.attachments.size === 0 &&
        message.stickers.size === 0
    );
}

// ========== 事件監聽 ==========

module.exports = {

    name: 'messageCreate',

    async execute(client, message) {

        // 忽略 Bot 與 Webhook
        if (message.author.bot || message.webhookId) {
            return;
        }

        // 忽略私人訊息
        if (!message.inGuild()) return;

        // 限制一般文字頻道
        if (
            message.channel.type !== ChannelType.GuildText
        ) return;

        // 檢查允許使用的頻道
        if (
            ALLOWED_CHANNELS.size > 0 &&
            !ALLOWED_CHANNELS.has(message.channel.id)
        ) return;

        // 檢查訊息類型
        if (!isEligibleMessage(message)) return;

        const originalContent = message.content;

        const match = originalContent.match(
            EMOJI_PATTERN
        );

        if (!match) return;

        // ========== 權限檢查 ==========

        const botMember = message.guild.members.me;

        if (!botMember) return;

        const permissions =
            message.channel.permissionsFor(botMember);

        if (!permissions?.has([
            PermissionFlagsBits.ViewChannel,
            PermissionFlagsBits.SendMessages,
            PermissionFlagsBits.AttachFiles,
            PermissionFlagsBits.ManageWebhooks,
            PermissionFlagsBits.ReadMessageHistory
        ])) return;

        // ========== 防洗頻 ==========

        const userId = message.author.id;

        if (cooldownUsers.has(userId)) return;
        if (activeRequests >= MAX_CONCURRENT) return;

        cooldownUsers.add(userId);
        activeRequests++;

        const firstEmoji = match[1];
        const secondEmoji = match[2];

        try {

            // 取得融合圖片
            const result = await combineEmoji(
                firstEmoji,
                secondEmoji
            );

            if (!result) return;

            // 確認原始訊息未被修改
            const currentMessage =
                await message.channel.messages.fetch({
                    message: message.id,
                    force: true
                });

            if (
                currentMessage.content !== originalContent ||
                !isEligibleMessage(currentMessage)
            ) return;

            // 呼叫共用 Webhook Manager
            await sendAsUser(
                client,
                currentMessage,
                WEBHOOK_NAME,
                {
                    files: [{
                        attachment: result.buffer,
                        name: result.filename
                    }]
                }
            );

            // 發送成功才刪除原始訊息
            if (
                DELETE_ORIGINAL &&
                currentMessage.deletable
            ) {

                try {

                    const latestMessage =
                        await message.channel.messages.fetch({
                            message: message.id,
                            force: true
                        });

                    if (
                        latestMessage.content === originalContent &&
                        isEligibleMessage(latestMessage)
                    ) {
                        await latestMessage.delete();
                    }

                } catch (error) {

                    console.warn(
                        '[ EMOJI DELETE ] 刪除失敗',
                        error.code || error.name
                    );
                }
            }

            console.log(
                `${colors.green}[ EMOJI SUCCESS ]${colors.reset} ` +
                `${firstEmoji} + ${secondEmoji}`
            );

        } catch (error) {

            // 發生錯誤時保留原始訊息
            console.error(
                '[ EMOJI ERROR ]',
                error.code || error.name
            );

        } finally {

            activeRequests--;

            setTimeout(() => {
                cooldownUsers.delete(userId);
            }, COOLDOWN).unref();
        }
    }
};
