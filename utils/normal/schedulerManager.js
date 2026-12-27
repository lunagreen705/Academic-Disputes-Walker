// schedulerManager.js
const fs = require('fs');
const path = require('path');
const cron = require('node-cron');
const { EmbedBuilder } = require('discord.js');
const colors = require("../../UI/colors/colors"); 
const affectionManager = require('../../utils/entertainment/affectionManager');
const { getWeather, getAirQuality } = require('../../utils/normal/weatherManager');

// === GitHub 環境設定 ===
const GH_TOKEN = process.env.GH_TOKEN;
const GH_USERNAME = process.env.GH_USERNAME;
const GH_REPO = process.env.GH_REPO;

// === 路徑設定 (區分自動任務和個人任務) ===
const AUTOTASKS_FILE_LOCAL = path.join(__dirname, '../../data/normal/task/autotasks.json');
const GH_AUTOTASKS_PATH = 'data/normal/task/autotasks.json';

const PERSONALTASKS_FILE_LOCAL = path.join(__dirname, '../../data/normal/task/personaltasks.json');
const state = require('../runtimeState');
const { createReminders, settleWrites } = require('./reminders');

let autoTasksConfig = [];
let reminders;
let activeCronTasks = [];

// === 輔助函式：從 GitHub 獲取檔案 ===
async function fetchFromGitHub(filePath) {
    if (!GH_TOKEN || !GH_USERNAME || !GH_REPO) return { content: null, sha: null };
    const apiUrl = `https://api.github.com/repos/${GH_USERNAME}/${GH_REPO}/contents/${filePath}`;
    try {
        const res = await fetch(apiUrl, {
            signal: AbortSignal.timeout(10000),
            headers: {
                'Authorization': `Bearer ${GH_TOKEN}`, 'User-Agent': 'Discord-Bot', 'Accept': 'application/vnd.github.v3+json',
            },
        });
        if (res.ok) {
            const data = await res.json();
            const content = data.content ? Buffer.from(data.content, 'base64').toString('utf8') : '[]';
            return { content, sha: data.sha };
        } else if (res.status === 404) {
            return { content: null, sha: null }; // 檔案不存在
        }
        throw new Error(`GitHub API 讀取錯誤 (${res.status}): ${await res.text()}`);
    } catch (err) {
        console.error(`${colors.red}[SCHEDULER MANAGER]${colors.reset} ❌ 從 GitHub 獲取 ${filePath} 失敗：${err.message}`);
        return { content: null, sha: null };
    }
}

// === 連動好感度模組排程  ===
async function postAffectionLeaderboard(client, channelId, limit = 10) {
    if (!channelId) {
        console.error(`${colors.red}[SCHEDULER]${colors.reset} 錯誤：未提供有效的頻道 ID 來發送排行榜。`);
        return;
    }
    try {
        const channel = await client.channels.fetch(channelId);
        if (!channel || !channel.isTextBased() || !channel.guild) {
            console.error(`${colors.red}[SCHEDULER]${colors.reset} 錯誤：找不到頻道、頻道不是文字頻道或頻道不在伺服器中。`);
            return;
        }

        const leaderboard = await affectionManager.getAffectionLeaderboard(limit);
        if (leaderboard.length === 0) return;

        const sortedUsers = leaderboard;
        const embed = new EmbedBuilder().setTitle('💖 好感度排行榜 💖').setColor('#FF69B4').setTimestamp();
        
        // 從頻道取得伺服器物件
        const guild = channel.guild;

        const leaderboardEntries = await Promise.all(
            sortedUsers.map(async (user, index) => {
                let displayName = `未知的使用者`;
                try {
                    // *** 修改點：從 guild.members 而不是 client.users 獲取成員 ***
                    const member = await guild.members.fetch(user.userId);
                    // 現在的 displayName 會優先顯示伺服器暱稱
                    displayName = member.displayName;
                } catch {
                    // 如果找不到成員 (例如已離開伺服器)，嘗試抓取全域使用者名稱作為備用
                    try {
                        const fetchedUser = await client.users.fetch(user.userId);
                        displayName = fetchedUser.displayName || fetchedUser.username;
                    } catch {
                        displayName = `使用者 (ID: ...${user.userId.slice(-4)})`;
                    }
                }
                const rankIcons = ['🥇', '🥈', '🥉'];
                const rankIcon = index < 3 ? rankIcons[index] : `${index + 1}.`;
                return `${rankIcon} **${displayName}** - ${user.affection} 點好感度`;
            })
        );
        embed.setDescription(leaderboardEntries.join('\n\n'));

        await channel.send({ embeds: [embed] });

    } catch (error) {
        throw error;
    }
}
//=== 連動天氣模組排程  ===
async function postWeatherAndAirQuality(client, channelId) {
  if (!channelId) {
    console.error(`${colors.red}[SCHEDULER]${colors.reset} 錯誤：未提供頻道 ID。`);
    return;
  }

  try {
    const channel = await client.channels.fetch(channelId);
    if (!channel?.isTextBased() || !channel.guild) {
      console.error(`${colors.red}[SCHEDULER]${colors.reset} 錯誤：頻道不存在或非文字頻道。`);
      return;
    }

    // 要查詢的三個城市
    const cities = ["臺北市", "臺中市", "高雄市"];

    const results = await Promise.all(
      cities.map(async (city) => {
        const weather = await getWeather(city);
        const airQualityList = await getAirQuality(city);

        // 只取第一個監測站
        const air = airQualityList && airQualityList.length > 0 ? airQualityList[0] : null;

        return { city, weather, air };
      })
    );

    // 建 Embed
    const embed = new EmbedBuilder()
      .setTitle("🌤 三大城市 天氣 & 空品速報")
      .setColor("#1E90FF")
      .setTimestamp();

    const desc = results.map(({ city, weather, air }) => {
      if (!weather) return `**${city}**\n❌ 天氣資料取得失敗`;

      const w = `天氣：${weather.description}，氣溫 ${weather.minTemp}°C ~ ${weather.maxTemp}°C，降雨機率 ${weather.rain}%`;
      const a = air
        ? `空品（${air.site}）：AQI ${air.AQI}（${air.status}），PM2.5 ${air.PM25}`
        : `空品：❌ 資料取得失敗`;

      return `**${city}**\n${w}\n${a}`;
    }).join("\n\n");

    embed.setDescription(desc);

    await channel.send({ embeds: [embed] });
    console.log(`${colors.green}[SCHEDULER]${colors.reset} 已發送三市天氣＋空品資訊`);
  } catch (err) {
    throw err;
  }
}

function loadPersonal() {
    const existing = state.read('reminders.json', null);
    if (existing !== null) return existing;
    return fs.existsSync(PERSONALTASKS_FILE_LOCAL)
        ? JSON.parse(fs.readFileSync(PERSONALTASKS_FILE_LOCAL, 'utf8')) : [];
}

async function stopScheduler() {
    const jobs = activeCronTasks.splice(0);
    await settleWrites(jobs.map(async job => job.destroy ? job.destroy() : job.stop()));
}

async function initializeScheduler(client, actions) {
    await stopScheduler();
    const guard = work => () => client.lifecycle ? client.lifecycle.run(work) : work();
    if (client.lifecycle?.stopping) return;
    try {
        const send = task => actions.sendDirectMessage(task, client);
        if (process.env.BOT_STATE_STORAGE === 'mongo') {
            const db = require('../db/mongodb');
            await db.ensureRuntime();
            reminders = await require('./mongoReminders').openReminders(db.getBaseStorage().runtime, send);
        } else {
            const initial = loadPersonal();
            const save = tasks => state.write('reminders.json', tasks);
            reminders = createReminders(initial, save, send);
            if (initial.some(t => t.nextAt == null)) save(reminders.list());
        }
        if (client.lifecycle?.stopping) return;
        const tick = guard(() => reminders.tick()
            .then(() => client.ops?.mark('私人提醒', '正常'))
            .catch(err => {
                client.ops?.fail('私人提醒', err);
                console.error('[TASK] 無法更新提醒狀態', err.code || err.name);
            }));
        activeCronTasks.push(cron.schedule('*/15 * * * * *', tick));
        void tick();
        client.ops?.mark('私人提醒', '正常');
    } catch (error) {
        reminders = null;
        console.error('[TASK] 無法載入個人提醒，保留原始檔案', error.code || error.name);
        client.ops?.fail('私人提醒', error);
    }

    // Only shared, non-personal schedules are read from GitHub.
    const remote = await fetchFromGitHub(GH_AUTOTASKS_PATH);
    if (client.lifecycle?.stopping) return;
    try {
        autoTasksConfig = remote.content ? JSON.parse(remote.content) : null;
    } catch { autoTasksConfig = null; }
    if (!Array.isArray(autoTasksConfig)) {
        autoTasksConfig = fs.existsSync(AUTOTASKS_FILE_LOCAL) ? JSON.parse(fs.readFileSync(AUTOTASKS_FILE_LOCAL, 'utf8')) : [];
    }
    if (process.env.WEATHER_API) {
        const { destinations, createMonitor } = require('./rainAlerts');
        const ids = destinations(autoTasksConfig, process.env.RAIN_ALERT_CHANNEL_ID);
        if (ids.length) {
            const poll = createMonitor(ids, require('./weatherManager').getHeavyRain, async (id, payload) => {
                const channel = await client.channels.fetch(id);
                if (!channel?.guild || !channel.isTextBased()) throw new Error('無效的推播頻道');
                await channel.send(payload);
            });
            const run = guard(() => poll().catch(err => console.error('[RAIN] 無法更新警特報', err.code || err.name)));
            activeCronTasks.push(cron.schedule('*/5 * * * *', run));
            void run();
        }
    }
    for (const task of autoTasksConfig) {
        if (!task.enabled || !['affectionLeaderboardPush', 'weatherAirQualityPush'].includes(task.action)) continue;
        try {
            activeCronTasks.push(cron.schedule(task.cronExpression, guard(async () => {
                try { await actions[task.action](task, client); client.ops?.mark(task.action, '正常'); }
                catch (error) { client.ops?.fail(task.action, error); console.error('[SCHEDULER] 自動任務執行失敗', error.name); }
            }), { timezone: task.timezone || 'Asia/Taipei', noOverlap: true }));
        } catch (error) {
            console.error('[SCHEDULER] 自動排程格式錯誤', error.message);
        }
    }
    if (!reminders && process.env.BOT_STATE_STORAGE === 'mongo') throw Error('無法初始化個人提醒');
}

function getTasksByUserId(userId) {
    return (reminders?.list() || []).filter(task => task.userId === userId);
}

function getAllTasks(userId) {
    return [...autoTasksConfig, ...getTasksByUserId(userId)];
}

function getTask(taskId) {
    return [...autoTasksConfig, ...(reminders?.list() || [])].find(task => task.id === taskId);
}

function change(operation) {
    try {
        if (!reminders) return false;
        const result = operation();
        return result?.catch ? result.catch(error => {
            console.error('[TASK] 無法儲存提醒', error.code || error.name);
            return false;
        }) : result;
    }
    catch (error) {
        console.error('[TASK] 無法儲存提醒', error.code || error.name);
        return false;
    }
}

function addOrUpdateTask(client, actions, task) {
    return change(() => reminders.upsert(task));
}

function deleteTask(client, actions, id, userId) {
    return change(() => reminders.remove(id, userId));
}

module.exports = {
    stopScheduler, flushReminders: () => reminders?.flush(),
    initializeScheduler, getAllTasks, getTask, getTasksByUserId, addOrUpdateTask, deleteTask,
    postAffectionLeaderboard, postWeatherAndAirQuality
};
