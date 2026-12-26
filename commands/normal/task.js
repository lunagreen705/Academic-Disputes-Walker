const {
    EmbedBuilder,
    StringSelectMenuBuilder,
    ActionRowBuilder,
    ModalBuilder,
    TextInputBuilder,
    TextInputStyle
} = require('discord.js');
const schedulerManager = require('../../utils/normal/schedulerManager');
const config = require("../../config.js");
const chrono = require('chrono-node');
const { randomUUID } = require('crypto');

// 建立自訂中文解析器
const customChrono = chrono.zh.casual.clone();

// Keep the target instant as well as the human-facing cron. chrono receives
// Taipei's UTC offset even on a host configured for UTC.
function parseSchedule(whenStr, now = new Date()) {
    const text = whenStr.trim();
    const relative = text.match(/^(\d+)\s*(分鐘|分|小時|天)後$/);
    let nextAt;
    if (relative) {
        const factor = { 分鐘: 60000, 分: 60000, 小時: 3600000, 天: 86400000 };
        nextAt = now.getTime() + Number(relative[1]) * factor[relative[2]];
    } else {
        const weekly = text.match(/每(?:週|星期)([日天一二三四五六])/);
        const daily = text.includes('每天');
        if (!weekly && /每週|每星期/.test(text)) return null;
        const input = text.replace(/每天|每(?:週|星期)[日天一二三四五六]/, '').trim();
        const explicitTime = input.match(/^(\d{1,2}):(\d{2})$/);
        const start = explicitTime ? null :
            customChrono.parse(input, { instant: now, timezone: 480 }, { forwardDate: true })[0]?.start;
        if (!start && !explicitTime) return null;
        const hour = explicitTime ? Number(explicitTime[1]) : start.get('hour');
        const minute = explicitTime ? Number(explicitTime[2]) : start.get('minute');
        if (!Number.isInteger(hour) || hour < 0 || hour > 23 || !Number.isInteger(minute) || minute < 0 || minute > 59) return null;
        if (weekly || daily) {
            const weekday = weekly ? '日一二三四五六'.indexOf(weekly[1].replace('天', '日')) : '*';
            return { cronExpression: `${minute} ${hour} * * ${weekday}`, recurring: true };
        }
        if (explicitTime) {
            const taipei = new Date(now.getTime() + 8 * 3600000);
            taipei.setUTCHours(hour, minute, 0, 0);
            nextAt = taipei.getTime() - 8 * 3600000;
            if (nextAt <= now.getTime()) nextAt += 86400000;
        } else {
            nextAt = Date.UTC(start.get('year'), start.get('month') - 1, start.get('day'), hour - 8, minute, start.get('second') || 0);
        }
    }
    const local = new Date(nextAt + 8 * 3600000);
    if (!Number.isFinite(local.getTime()) || nextAt <= now.getTime()) return null;
    return {
        cronExpression: `${local.getUTCMinutes()} ${local.getUTCHours()} ${local.getUTCDate()} ${local.getUTCMonth() + 1} *`,
        nextAt, recurring: false
    };
}

// 設定提醒
async function handleSet(interaction, userId) {
    const { client, options } = interaction;
    await interaction.deferReply({ ephemeral: true });

    const message = options.getString('message').trim();
    if (!message || message.length > 1800) return interaction.editReply({ content: '提醒內容限 1 到 1800 字。' });
    const whenStr = options.getString('when');
    const schedule = parseSchedule(whenStr);

    if (!schedule) {
        return interaction.editReply({
            content: '❌ 無法理解您輸入的時間格式。\n請試試看：`10分鐘後`, `明天早上9點`, `每天晚上10:30` 或 `每週五 20:00`',
        });
    }

    const { recurring: isRecurring, nextAt, cronExpression } = schedule;
    const taskConfig = {
        id: randomUUID().slice(0, 8),
        name: message.length > 30 ? message.substring(0, 27) + '...' : message,
        cronExpression, nextAt,
        action: 'sendDirectMessage',
        enabled: true,
        timezone: 'Asia/Taipei',
        userId: userId,
        args: { message: `⏰ **排程提醒**：\n\n>>> ${message}` },
        ...( !isRecurring && { occurrence_count: 1, executedCount: 0 } ) // 非循環任務預設執行一次
    };

    const success = await schedulerManager.addOrUpdateTask(client, client.taskActionFunctions, taskConfig);

    if (success) {
        const successEmbed = new EmbedBuilder()
            .setColor('#57F287')
            .setTitle('✅ 提醒設定成功！')
            .setDescription(`我將會透過私訊提醒您。${!isRecurring ? '\n\n**私訊成功送達後才會刪除此提醒。**' : ''}`);
        await interaction.editReply({ embeds: [successEmbed] });
    } else {
        await interaction.editReply({ content: '❌ 操作失敗，請稍後再試。' });
    }
}

function pageOf(interaction, tasks) {
    const pages = Math.ceil(tasks.length / 20) || 1;
    const page = Math.min(interaction.options.getInteger('page') || 1, pages);
    return { rows: tasks.slice((page - 1) * 20, page * 20), label: `第 ${page}/${pages} 頁` };
}

// 列出所有提醒
async function handleList(interaction, userId) {
    const userTasks = schedulerManager.getTasksByUserId(userId);

    if (userTasks.length === 0) {
        return interaction.reply({ content: 'ℹ️ 您目前沒有設定任何個人提醒。', ephemeral: true });
    }

    const { rows, label } = pageOf(interaction, userTasks);
    const embed = new EmbedBuilder()
        .setColor(config.embedColor)
        .setAuthor({ name: `${interaction.user.username} 的個人提醒` })
        .setDescription(label + '，可使用 page 選擇頁碼。');

    rows.forEach(task => {
        let occurrenceInfo = '';
        if (task.occurrence_count) {
            occurrenceInfo = ` (已執行 ${task.executedCount || 0}/${task.occurrence_count} 次)`;
        } else if (task.end_date) {
            occurrenceInfo = ` (結束於 ${task.end_date})`;
        }

        if (task.nextAt) occurrenceInfo += `\n下次時間 <t:${Math.floor((task.retryAt || task.nextAt) / 1000)}:F>`;
        if (task.failure) occurrenceInfo += `\n⚠️ ${task.failure}（${task.failures || 0} 次）${task.enabled ? '，等待重試' : '，請修正後用 /task toggle 恢復'}`;
        embed.addFields({
            name: `${task.enabled ? '🟢' : '🔴'} ${task.name}`,
            value: `ID: \`${task.id}\`\n排程: \`${task.cronExpression}\`${occurrenceInfo}`,
        });
    });

    await interaction.reply({ embeds: [embed], ephemeral: true });
}

// 刪除、啟用/暫停、編輯提醒的共用處理函式
async function handleInteractiveMenu(interaction, userId, action) {
    const userTasks = schedulerManager.getTasksByUserId(userId);
    const actionVerb = { delete: '刪除', toggle: '切換啟用/暫停', edit: '編輯' };

    if (userTasks.length === 0) {
        return interaction.reply({ content: `ℹ️ 您目前沒有可${actionVerb[action]}的提醒。`, ephemeral: true });
    }

    const { rows, label } = pageOf(interaction, userTasks);
    const options = rows.map(task => {
        // 優先使用 task.name，若無則從 args.message 提取提醒內容
        let displayLabel = task.name;
        if (task.args?.message) {
            displayLabel = task.args.message
                .replace('⏰ **排程提醒**：\n\n>>> ', '')
                .split('\n')[0]; // 只取第一行，避免過長
        }
        // 確保標籤長度不超過 Discord 限制
        if (displayLabel.length > 100) {
            displayLabel = displayLabel.substring(0, 97) + '...';
        }

        return {
            label: displayLabel.trim() || task.id,
            description: `排程: ${task.cronExpression}`, // 描述改為顯示排程時間
            value: task.id, // value 必須是唯一的 ID
            emoji: task.enabled ? '🟢' : '🔴',
        };
    });

    const selectMenu = new StringSelectMenuBuilder()
        .setCustomId(`${action}-task-menu:${userId}`)
        .setPlaceholder(`請選擇要${actionVerb[action]}的提醒...`)
        .addOptions(options);

    const row = new ActionRowBuilder().addComponents(selectMenu);
    await interaction.reply({ content: `${label}，請選擇要${actionVerb[action]}的提醒。可使用 page 選擇頁碼。`, components: [row], ephemeral: true });
}

// 下拉選單互動處理
async function handleSelectMenu(client, interaction, actionType, userIdFromCustomId) {
    if (interaction.user.id !== userIdFromCustomId) {
        return interaction.reply({ content: '❌ 您無權操作此提醒。', ephemeral: true });
    }
    const selectedTaskId = interaction.values?.[0];
    if (!selectedTaskId) {
        return interaction.reply({ content: '❌ 您未選擇任何提醒。', ephemeral: true });
    }
    const userTasks = schedulerManager.getTasksByUserId(userIdFromCustomId);
    const currentTask = userTasks.find(t => t.id === selectedTaskId);
    if (!currentTask) {
        return interaction.reply({ content: '❌ 找不到該提醒。', ephemeral: true });
    }

    if (actionType === 'edit-task-menu') {
        const modal = new ModalBuilder()
            .setCustomId(`edit-task-modal:${selectedTaskId}:${userIdFromCustomId}`)
            .setTitle(`編輯提醒: ${currentTask.name}`);
        const msgInput = new TextInputBuilder()
            .setCustomId('editMessageInput')
            .setLabel('新的提醒內容')
            .setStyle(TextInputStyle.Paragraph)
            .setRequired(true)
            .setValue(currentTask.args.message.replace('⏰ **排程提醒**：\n\n>>> ', ''));
        const whenInput = new TextInputBuilder()
            .setCustomId('editWhenInput')
            .setLabel('新的提醒時間 (留空表示不變)')
            .setStyle(TextInputStyle.Short)
            .setRequired(false) // 改為非必要，允許只改內容
            .setPlaceholder('例如: 明天早上9點, 每週五20:00');
        modal.addComponents(
            new ActionRowBuilder().addComponents(msgInput),
            new ActionRowBuilder().addComponents(whenInput)
        );
        return interaction.showModal(modal);
    }

    await interaction.deferReply({ ephemeral: true });

    if (actionType === 'delete-task-menu') {
        const success = await schedulerManager.deleteTask(client, client.taskActionFunctions, selectedTaskId, userIdFromCustomId);
        const msg = success ? '✅ 提醒已成功刪除。' : '❌ 操作失敗，找不到提醒或您無權刪除。';
        return interaction.editReply({ content: msg });
    }

    if (actionType === 'toggle-task-menu') {
        const newEnabled = !currentTask.enabled;
        const success = await schedulerManager.addOrUpdateTask(client, client.taskActionFunctions, {
            ...currentTask,
            enabled: newEnabled,
            ...(newEnabled && { failures: 0, failure: null, retryAt: null }),
        });
        const msg = success ? `✅ 提醒已成功${newEnabled ? '啟用' : '暫停'}。` : '❌ 操作失敗，請稍後再試。';
        return interaction.editReply({ content: msg });
    }
    
    return interaction.editReply({ content: '❌ 未知的提醒操作。' });
}

// Modal 提交處理
async function handleModalSubmit(client, interaction, actionType, taskId, userIdFromCustomId) {
    if (interaction.user.id !== userIdFromCustomId) {
        return interaction.reply({ content: '❌ 您無權操作此提醒。', ephemeral: true });
    }
    
    await interaction.deferReply({ ephemeral: true });

    const currentTask = schedulerManager.getTasksByUserId(userIdFromCustomId).find(task => task.id === taskId);
    if (!currentTask) {
        return interaction.editReply({ content: '❌ 找不到要編輯的提醒。' });
    }

    const newMessage = interaction.fields.getTextInputValue('editMessageInput').trim();
    if (!newMessage.trim() || newMessage.length > 1800) return interaction.editReply({ content: '提醒內容限 1 到 1800 字。' });
    const newWhenStr = interaction.fields.getTextInputValue('editWhenInput').trim();
    let schedule;
    let isRecurring = !currentTask.occurrence_count;

    // 只有在使用者輸入了新時間時才進行解析
    if (newWhenStr) {
        schedule = parseSchedule(newWhenStr);
        if (!schedule) {
            return interaction.editReply({
                content: '❌ 無法理解您輸入的新時間格式。\n請試試看：`10分鐘後`, `明天早上9點`, `每天晚上10:30` 或 `每週五 20:00`',
            });
        }
        isRecurring = schedule.recurring;
    }

    const updatedTaskConfig = {
        ...currentTask,
        name: newMessage.length > 30 ? newMessage.substring(0, 27) + '...' : newMessage,
        ...(schedule && { cronExpression: schedule.cronExpression, nextAt: schedule.nextAt,
            failures: 0, failure: null, retryAt: null }),
        args: { message: `⏰ **排程提醒**：\n\n>>> ${newMessage}` },
    };

    // 只改文案時保留原本的執行次數。
    if (newWhenStr) {
        if (isRecurring) {
            delete updatedTaskConfig.occurrence_count;
            delete updatedTaskConfig.executedCount;
        } else {
            updatedTaskConfig.occurrence_count = 1;
            updatedTaskConfig.executedCount = 0;
        }
    }

    const success = await schedulerManager.addOrUpdateTask(client, client.taskActionFunctions, updatedTaskConfig);

    if (success) {
        const successEmbed = new EmbedBuilder()
            .setColor('#57F287')
            .setTitle('✅ 提醒編輯成功！')
            .setDescription(`提醒 \`${taskId}\` 已更新。${!isRecurring ? '\n\n**私訊成功送達後才會刪除此提醒。**' : ''}`);
        await interaction.editReply({ embeds: [successEmbed] });
    } else {
        await interaction.editReply({ content: '❌ 編輯失敗，請稍後再試。' });
    }
}

const pageOptions = [{ name: 'page', description: '頁碼，每頁 20 筆', type: 4, min_value: 1, required: false }];

// 指令主體
module.exports = {
    name: "task",
    description: "設定管理個人排程提醒",
    permissions: "0x0000000000000800",
    options: [
        { name: 'set', description: '設定個人提醒', type: 1, options: [ { name: 'message', description: '提醒內容', type: 3, required: true, max_length: 1800 }, { name: 'when', description: '什麼時候提醒？例如: "明天早上9點", "10分鐘後"', type: 3, required: true } ] },
        { name: 'list', description: '列出所有提醒', type: 1, options: pageOptions },
        { name: 'delete', description: '刪除提醒', type: 1, options: pageOptions },
        { name: 'toggle', description: '暫停或啟用提醒', type: 1, options: pageOptions },
        { name: 'edit', description: '編輯提醒', type: 1, options: pageOptions }
    ],
    async run(client, interaction) {
        const subcommand = interaction.options.getSubcommand();
        const { user } = interaction;
        const handler = {
            'set': () => handleSet(interaction, user.id),
            'list': () => handleList(interaction, user.id),
            'delete': () => handleInteractiveMenu(interaction, user.id, 'delete'),
            'toggle': () => handleInteractiveMenu(interaction, user.id, 'toggle'),
            'edit': () => handleInteractiveMenu(interaction, user.id, 'edit'),
        }[subcommand];

        if (handler) {
            await handler();
        } else {
            await interaction.reply({ content: '❌ 未知的子指令。', ephemeral: true });
        }
    },
    handleSelectMenu,
    handleModalSubmit,
};