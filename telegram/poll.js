'use strict';
const { setTimeout: wait } = require('node:timers/promises');

function codeOf(error) {
    const code = error?.response?.body?.error_code ?? error?.response?.status ??
        error?.cause?.cause?.code ?? error?.cause?.code ?? error?.code;
    return /^(?:\d{3}|E[A-Z_]{2,24}|UND_ERR_[A-Z_]+)$/.test(String(code)) ? String(code) : 'ERROR';
}

function report(error) {
    console.warn('[作品通知]', codeOf(error));
}

// One receiver owns the offset. Never remove webhooks or replay an outgoing broadcast.
async function poll({
    bot, connect, create, signal, health, sleep = wait, now = Date.now, log = report, output = console
}) {
    let service, offset = 0, failures = 0, graceUsed = false;
    const started = now();
    try {
        while (!signal.aborted) {
            try {
                if (!service) {
                    await connect();
                    if (signal.aborted) break;
                    const me = await bot.getMe();
                    if (signal.aborted) break;
                    if (!me.is_bot || !/^[a-z0-9_]{5,32}$/i.test(me.username || '')) throw Error('Missing bot identity');
                    service = await create(me.username, me.id);
                    if (signal.aborted) break;
                    output.log('[作品通知] 已連接 Telegram');
                }
                const pollStart = now();
                const updates = await bot.getUpdates({ timeout: 20, offset, allowed_updates: ['message', 'callback_query'] });
                if (signal.aborted) break;
                health.state = 'ready';
                health.lastPoll = now();
                health.pollMs = Math.max(0, health.lastPoll - pollStart);
                health.consecutiveFailures = 0;
                health.retryAt = null;
                failures = 0;
                for (const update of updates) {
                    if (signal.aborted) break;
                    if (update.update_id < offset) continue;
                    try {
                        await service.handle(update);
                    } catch (error) {
                        log(error);
                        const msg = update.message || update.callback_query?.message;
                        const sender = update.message?.from || update.callback_query?.from;
                        if (msg?.chat?.type === 'private' && msg.chat.id === sender?.id && !error.response) {
                            await bot.sendMessage(msg.chat.id, '暫時無法確認結果，請稍後用 /menu 查詢。').catch(log);
                        }
                    }
                    offset = update.update_id + 1;
                }
                // Apply pending reader opt-outs before starting overdue publications.
                if (!signal.aborted && updates.length < 100) service.ready?.();
            } catch (error) {
                if (signal.aborted) break;
                log(error);
                const code = codeOf(error);
                health.state = 'retrying';
                service?.suspend?.();
                health.lastError = code;
                health.lastErrorAt = now();
                health.consecutiveFailures = failures + 1;
                let delay = Math.min(120000, 5000 * 2 ** Math.min(failures++, 5));
                if (code === '409' && !graceUsed && now() - started < 120000 &&
                    /terminated by other getUpdates request/i.test(error.response?.body?.description || '')) {
                    graceUsed = true;
                    delay = 75000;
                } else if (['401', '403', '409'].includes(code)) {
                    output.warn('[作品通知] 輪詢暫停，請檢查 Bot 權杖、重複程序或 Webhook，修正後重新啟動。');
                    health.state = 'paused';
                    health.retryAt = null;
                    // Keep a worker alive without retrying a permanent conflict.
                    while (!signal.aborted) {
                        await wait(3600000, undefined, { signal }).catch(e => { if (!signal.aborted) throw e; });
                    }
                    break;
                }
                const retry = Number(error.response?.body?.parameters?.retry_after);
                if (code === '429' && Number.isSafeInteger(retry) && retry > 0) delay = Math.max(delay, retry * 1000);
                health.retryAt = now() + delay;
                // A very large retry_after must not overflow Node's timer and spin.
                while (!signal.aborted && delay > 2_147_483_647) {
                    await sleep(2_147_483_647, undefined, { signal }).catch(e => { if (!signal.aborted) throw e; });
                    delay -= 2_147_483_647;
                }
                if (signal.aborted) break;
                await sleep(delay, undefined, { signal }).catch(e => { if (!signal.aborted) throw e; });
            }
        }
    } finally {
        health.state = 'stopping';
        await service?.drain();
    }
}
module.exports = { poll, report, codeOf };
