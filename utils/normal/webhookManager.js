
const { WebhookType } = require('discord.js');
const colors = require('../../UI/colors/colors');

// ========== 快取設定 ==========

const CACHE_TTL = 10 * 60 * 1000;
const MAX_CACHE_SIZE = 100;

const webhookCache = new Map();
const pendingWebhooks = new Map();

// ========== 移除快取 ==========

function removeCache(key) {
    const cached = webhookCache.get(key);

    if (!cached) return;

    clearTimeout(cached.timer);
    webhookCache.delete(key);
}

// ========== 儲存快取 ==========

function cacheWebhook(key, webhook) {

    removeCache(key);

    const timer = setTimeout(() => {
        if (webhookCache.get(key)?.timer === timer) {
            removeCache(key);
        }
    }, CACHE_TTL);

    timer.unref();

    webhookCache.set(key, {
        webhook,
        expiresAt: Date.now() + CACHE_TTL,
        timer
    });

    while (webhookCache.size > MAX_CACHE_SIZE) {
        const oldestKey = webhookCache.keys().next().value;
        removeCache(oldestKey);
    }
}

// ========== 取得或建立 Webhook ==========

async function getWebhook(client, channel, name) {

    const key = `${channel.id}:${name}`;
    const cached = webhookCache.get(key);

    // 使用有效快取
    if (cached) {
        if (cached.expiresAt > Date.now()) {
            return cached.webhook;
        }

        removeCache(key);
    }

    // 避免同時建立重複 Webhook
    if (pendingWebhooks.has(key)) {
        return pendingWebhooks.get(key);
    }

    const request = (async () => {

        const webhooks = await channel.fetchWebhooks();

        let webhook = webhooks.find(hook =>
            hook.name === name &&
            hook.type === WebhookType.Incoming &&
            hook.owner?.id === client.user.id &&
            hook.token
        );

        // 不存在才建立
        if (!webhook) {

            webhook = await channel.createWebhook({
                name,
                reason: '基地共用 Webhook 系統'
            });

            console.log(
                `${colors.cyan}[ WEBHOOK ]${colors.reset} ` +
                `已建立 ${name}：${channel.name}`
            );
        }

        cacheWebhook(key, webhook);

        return webhook;

    })().finally(() => {
        pendingWebhooks.delete(key);
    });

    pendingWebhooks.set(key, request);

    return request;
}

// ========== 通用 Webhook 發送 ==========

async function sendWebhook(
    client,
    channel,
    name,
    options
) {

    const key = `${channel.id}:${name}`;

    const webhook = await getWebhook(
        client,
        channel,
        name
    );

    try {

        return await webhook.send({
            ...options,
            allowedMentions: {
                parse: []
            }
        });

    } catch (error) {

        // 發送失敗時清除失效快取
        if (webhookCache.get(key)?.webhook === webhook) {
            removeCache(key);
        }

        throw error;
    }
}

// ========== 使用原發送者身份發送 ==========

async function sendAsUser(
    client,
    message,
    name,
    options
) {

    return sendWebhook(
        client,
        message.channel,
        name,
        {
            ...options,

            username:
                message.member?.displayName ||
                message.author.displayName ||
                message.author.username,

            avatarURL:
                message.member?.displayAvatarURL() ||
                message.author.displayAvatarURL()
        }
    );
}

// ========== 清除全部快取 ==========

function clearWebhookCache() {

    for (const key of webhookCache.keys()) {
        removeCache(key);
    }
}

// ========== 模組匯出 ==========

module.exports = {
    getWebhook,
    sendWebhook,
    sendAsUser,
    clearWebhookCache
};
