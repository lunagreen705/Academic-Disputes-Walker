// bot.js 

// ========== DC Bot ==========
const { Client, GatewayIntentBits, Collection } = require("discord.js");
const { google } = require('googleapis');
const fs = require("fs");
const path = require("path");
require("dotenv").config();
const config = require("./config.js");
const colors = require("./UI/colors/colors");

//========== 載入模組 ==========
const { createLifecycle, bindProcess, closeServer } = require('./utils/ops/lifecycle');
const db = require('./utils/db/mongodb');
const morning = require('./utils/entertainment/morningRewards');
const affection = require('./utils/entertainment/affectionManager');
const services = require('./utils/ops/services');
const logModule = require("./utils/trpgManager/logManager.js");
const { saveToken, CLIENT_SECRET_PATH } = require('./utils/auth/oauth2.js');
const schedulerManager = require('./utils/normal/schedulerManager');


//========== 連線設定 ==========

const express = require("express");
const app = express();
const port = process.env.PORT || 3000;

const client = new Client({
  intents: Object.values(GatewayIntentBits),
});
client.config = config;
let server, player;
const lifecycle = client.lifecycle = createLifecycle({
    stop: {
        http: () => closeServer(server),
        monitor: () => client.ops.close(),
        backup: () => client.backupJob?.destroy(),
        scheduler: () => schedulerManager.stopScheduler(),
        rewards: () => morning.stopRetries(),
        logs: () => logModule.stopRetries()
    },
    flush: {
        balances: () => affection.flush(),
        logs: () => logModule.drain(),
        reminders: () => schedulerManager.flushReminders()
    },
    close: {
        music: () => player?.closePlayer(client),
        discord: () => client.destroy(),
        database: () => db.close()
    }
});
module.exports = lifecycle;
if (require.main === module) bindProcess(lifecycle);
try {
    player = require('./utils/music/player.js');
    player.initializePlayer(client);
} catch (error) {
    console.warn('[ MUSIC ] 初始化失敗', error.name);
}
client.ops = services.install(client);

// ========== 載入事件 ==========

async function runEvent(name, run, ...args) {
    try { await lifecycle.run(() => client.ops.measure(name, () => run(client, ...args))); }
    catch (error) { client.ops.fail('事件 ' + name, error); }
}
const eventsPath = path.join(__dirname, "events");
const eventsLoaded = new Promise(resolve => fs.readdir(eventsPath, (err, files) => {
  if (err) {
    console.error(`${colors.red}[ ERROR ] 無法讀取事件資料夾：${err.message}${colors.reset}`);
    return resolve();
  }

  files.forEach((file) => {
    if (!file.endsWith(".js")) return;
    const eventPath = path.join(eventsPath, file);
    try {
      const event = require(eventPath);
      if (typeof event === "function") {
        const eventName = file.split(".")[0];
        client.on(eventName, (...args) => runEvent(eventName, event, ...args));
        console.log(`${colors.cyan}[ EVENT ]${colors.reset} 舊式事件載入：${colors.yellow}${eventName}${colors.reset}`);
      } else if (event.name && typeof event.execute === "function") {
        client.on(event.name, (...args) => runEvent(file.slice(0, -3), event.execute.bind(event), ...args));
        console.log(`${colors.cyan}[ EVENT ]${colors.reset} 已載入事件：${colors.yellow}${event.name}${colors.reset}`);
      } else {
        console.warn(`${colors.red}[ EVENT ] 格式錯誤，跳過：${file}${colors.reset}`);
      }
    } catch (err) {
      console.error(`${colors.red}[ ERROR ] 載入事件 ${file} 時發生錯誤：${err.message}${colors.reset}`);
    }
  });
  resolve();
}));

// ========== 載入指令  ==========

client.commands = new Collection(); 
function loadCommands(dir) {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      loadCommands(path.join(dir, entry.name));
    } else if (entry.name.endsWith(".js")) {
      try {
        const command = require(path.join(dir, entry.name));
        client.commands.set(command.name, {
          name: command.name,
          description: command.description,
          options: command.options,
          autocomplete: command.autocomplete || null,  
          run: command.run,
          handleButton: command.handleButton || null,
          handleSelectMenu: command.handleSelectMenu || null,
          handleModalSubmit: command.handleModalSubmit || null,
        });
        console.log(`${colors.cyan}[ COMMAND ]${colors.reset} 已載入指令：${colors.yellow}${command.name}${colors.reset}`);
      } catch (err) {
        client.commandLoadFailed = true;
        console.error(`${colors.red}[ ERROR ] 無法載入指令 ${entry.name}：${err.message}${colors.reset}`);
      }
    }
  }
}
loadCommands(path.join(__dirname, config.commandsDir));


// ========== Bot Ready  ==========

client.once("clientReady", () => lifecycle.run(async () => {
  console.log('\n' + '─'.repeat(40));
  console.log(`${colors.magenta}${colors.bright}🤖 DISCORD BOT STATUS${colors.reset}`);
  console.log('─'.repeat(40));
  console.log(`${colors.cyan}[ SYSTEM ]${colors.reset} ${colors.green}Client logged as ${colors.yellow}${client.user.tag}${colors.reset}`);
  if (client.riffy) console.log(`${colors.cyan}[ MUSIC ]${colors.reset} ${colors.green}Riffy 已初始化，正在連接音樂節點${colors.reset}`);
  console.log(`${colors.cyan}[ TIME ]${colors.reset} ${colors.green}${new Date().toISOString().replace('T', ' ').split('.')[0]}${colors.reset}`);
  try { client.riffy?.init(client.user.id); }
  catch (error) { client.ops.fail('Lavalink', error); }

  
    try {
        services.start(client);
        morning.startRetries();

        // ===            初始化排程器              ===
        // =========================================================
        console.log(`${colors.cyan}[ SCHEDULER ]${colors.reset} ${colors.yellow}正在初始化排程任務...${colors.reset}`);
        
        // 在 client ready 後定義 taskActionFunctions，確保 client 物件可用
        const taskActionFunctions = {
         /**
     * 發送好感度排行榜到指定頻道
     * @param {Object} task - 任務設定 (包含 args、id、name 等)
     * @param {Client} client - Discord 客戶端
     */
    'affectionLeaderboardPush': (task, client) => {
        // 從任務設定中取得頻道 ID
        const channelId = task.args?.channelId;

        // 調用 schedulerManager 裡的函式發送排行榜
        // limit 用來指定顯示前幾名
        return schedulerManager.postAffectionLeaderboard(client, channelId, task.args?.limit);
    },

    /**
     * 發送三個城市的天氣與空氣品質資訊
     * @param {Object} task - 任務設定
     * @param {Client} client - Discord 客戶端
     */
    'weatherAirQualityPush': (task, client) => {
        // 從任務設定中取得頻道 ID
        const channelId = task.args?.channelId;

        // 調用 schedulerManager 裡的函式發送天氣和空品
        return schedulerManager.postWeatherAndAirQuality(client, channelId);
            },

            /**
             * 發送私訊給建立任務的使用者 
             */
            'sendDirectMessage': async (task, client) => {
                const user = await client.users.fetch(task.userId);
                if (!user || !task.args?.message) throw new Error('無法傳送此提醒');
                // Let the scheduler decide when to retry. Do not log private text.
                return user.send({
                    content: task.args.message,
                    allowedMentions: { parse: [] },
                    nonce: task.id + '-' + task.nextAt,
                    enforceNonce: true
                });
            }
        };
        
        client.taskActionFunctions = taskActionFunctions; 
        
        await client.ops.watch('排程', () => schedulerManager.initializeScheduler(client, taskActionFunctions), null);

    } catch (err) {
        console.error(`${colors.red}[ ERROR ] 準備就緒過程中發生錯誤：${err.message}${colors.reset}`);
    }
}));

// ========== Voice Packets  ==========

client.on("raw", (d) => {
  const { GatewayDispatchEvents } = require("discord.js");
  if (![GatewayDispatchEvents.VoiceStateUpdate, GatewayDispatchEvents.VoiceServerUpdate].includes(d.t)) return;
  if (!client.riffy) return;
  lifecycle.run(() => client.riffy.updateVoiceState(d)).catch(error => {
    console.warn('[ LAVALINK ] Discord 語音狀態更新失敗', error.name);
  });
});

// ========== 登入 BOT  ==========

eventsLoaded.then(() => !lifecycle.stopping && client.login(config.TOKEN || process.env.TOKEN)).catch((e) => {
  console.log('\n' + '─'.repeat(40));
  console.log(`${colors.magenta}${colors.bright}🔐 TOKEN VERIFICATION${colors.reset}`);
  console.log('─'.repeat(40));
  console.log(`${colors.cyan}[ TOKEN ]${colors.reset} ${colors.red}Authentication Failed ❌${colors.reset}`);
  console.log(`${colors.gray}Error: Turn On Intents or Reset New Token${colors.reset}`);
});

// ========== Express 網頁伺服器 ==========
if (process.env.TRPG_PUBLIC_BASE_URL) logModule.installRoutes(app);
const adminEnabled = !!process.env.OPS_ADMIN_TOKEN;
if (adminEnabled) require('./utils/ops/admin').install(app, client.ops, process.env.OPS_ADMIN_TOKEN);

try {
  // 讀取並解析 client_secret.json
  const clientSecretContent = fs.readFileSync(CLIENT_SECRET_PATH, 'utf8');
  const credentials = JSON.parse(clientSecretContent);
  const { client_id, client_secret, redirect_uris } = credentials.web || credentials.installed;
  const REDIRECT_URI = redirect_uris[0];
  const oAuth2Client = new google.auth.OAuth2(client_id, client_secret, REDIRECT_URI);

  // 授權範圍
  const scopes = [
    'https://www.googleapis.com/auth/drive',
    'https://www.googleapis.com/auth/userinfo.profile',
  ];

  // 產生授權連結
  const authUrl = oAuth2Client.generateAuthUrl({
    access_type: 'offline',
    scope: scopes,
    prompt: 'consent',
  });

  // 根目錄回傳 index.html
  app.get("/", (req, res) => {
    const filePath = path.join(__dirname, "index.html");
    res.sendFile(filePath);
  });

  // OAuth 授權連結路由
  app.get('/auth/google', (req, res) => {
    res.send(`請訪問以下 URL 進行 Google Drive 權限授權：<a href="${authUrl}">點擊這裡</a>。`);
  });

  // 授權回調處理
  app.get('/oauth2callback', async (req, res) => {
    const { code } = req.query;
    if (!code) {
      return res.status(400).send('Google OAuth2 授權失敗：未收到授權碼。');
    }
    try {
      const { tokens } = await oAuth2Client.getToken(code);
      oAuth2Client.setCredentials(tokens);
      // 你自己的儲存函式，存 token 到資料庫或檔案
      await saveToken(tokens);
      res.send('Google Drive 授權成功！令牌已儲存至資料庫。您可以關閉此頁面。');
    } catch (error) {
      console.error('[ERROR] 交換 Google Drive 令牌失敗:', error.message);
      res.status(500).send(`交換 Google Drive 令牌失敗：${error.message}`);
    }
  });

  // 啟動伺服器，印出授權網址
  server = app.listen(port, () => {
    console.log('\n' + '─'.repeat(40));
    console.log(`${colors.magenta}${colors.bright}🌐 SERVER STATUS${colors.reset}`);
    console.log('─'.repeat(40));
    console.log(`${colors.cyan}[ SERVER ]${colors.reset} ${colors.green}Online ✅${colors.reset}`);
    console.log(`${colors.cyan}[ PORT ]${colors.reset} ${colors.yellow}http://localhost:${port}${colors.reset}`);
    console.log(`${colors.cyan}[ OAUTH2 ]${colors.reset} 請使用以下網址進行 Google Drive 授權：\n${colors.yellow}${authUrl}${colors.reset}`);
  });

} catch (error) {
  console.warn(`${colors.yellow}[OAUTH2]${colors.reset} ⚠️ 未找到 client_secret.json，Google Drive 相關功能將停用。`);
  // The TRPG reader does not require Google credentials.
  if (process.env.TRPG_PUBLIC_BASE_URL || adminEnabled) server = app.listen(port);
}
