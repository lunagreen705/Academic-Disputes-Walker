'use strict';

// Only explicit /feedback content or a direct reply to our prompt is forwarded.
function createFeedback({ bot, admin, now, report }) {
    const prompts = new Map();
    const cooldown = new Map();
    function clean() {
        for (const [id, prompt] of prompts) if (prompt.expires <= now()) prompts.delete(id);
        for (const [id, until] of cooldown) if (until <= now()) cooldown.delete(id);
    }
    async function submit(id, text = '') {
        clean();
        if (cooldown.has(id)) return bot.sendMessage(id, '每分鐘可以送一則回饋，請稍候。');
        if (!text) {
            const prompt = await bot.sendMessage(id,
                '💌 請在 10 分鐘內回覆這則訊息。機器人只會把文字交給作者，請勿填寫個資。最多 1000 字。', {
                    reply_markup: { force_reply: true, input_field_placeholder: '寫下對作品的想法…' }
                });
            prompts.set(id, { message: prompt.message_id, expires: now() + 600000 });
            return;
        }
        if (text.length > 1000) return bot.sendMessage(id, '回饋最多 1000 字，請縮短後再送出。');
        prompts.delete(id);
        cooldown.set(id, now() + 60000);
        try {
            await bot.sendMessage(admin, '💌 讀者回饋\n\n' + text, { link_preview_options: { is_disabled: true } });
        } catch (error) {
            report(error);
            return bot.sendMessage(id, '暫時無法確認作者是否收到回饋，請稍後再試。');
        }
        return bot.sendMessage(id, '回饋已送給作者，謝謝你讀到這裡！');
    }
    function reply(id, msg) {
        const prompt = prompts.get(id);
        if (!prompt || msg.reply_to_message?.message_id !== prompt.message) return;
        if (prompt.expires <= now()) return bot.sendMessage(id, '這次回覆已逾時，請重新使用 /feedback。');
        return submit(id, msg.text.trim());
    }
    return { submit, reply };
}

module.exports = { createFeedback };
