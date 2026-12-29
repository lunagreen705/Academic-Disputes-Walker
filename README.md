# 行走的學術糾紛 | Academic Disputes Walker

> 以開源音樂機器人為基礎，擴充 AI 互動、跨平台通訊、社群娛樂及任務自動化的多功能機器人專案。

[![Node.js](https://img.shields.io/badge/Node.js-20%20%7C%2022%20%7C%2024-339933)](https://nodejs.org/)
[![Discord.js](https://img.shields.io/badge/discord.js-v14-5865F2)](https://discord.js.org/)
[![MongoDB](https://img.shields.io/badge/MongoDB-NoSQL-47A248)](https://www.mongodb.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

## 開發與維運入口

第一次接手請從[開發者交接手冊](docs/HANDOVER.md)開始。值班時可直接查[上線與排障](docs/OPERATIONS.md)、[備份及還原](docs/RECOVERY.md)和[已知限制](docs/KNOWN_ISSUES.md)。近期功能見[變更紀錄](CHANGELOG.md)。

- `/背包 圖鑑`、`/背包 成就` 和 `/背包 回收` 使用自己的收藏。公開清單只有本人能翻頁，約一分鐘後刪除。回收會永久消耗物品，需本人再確認一次。
- `/draw` 的異常物品與隨機稱號可選擇消耗好感度。預設關閉，啟用前請先讀[帳本切換與遊戲規則](docs/DATABASE.md)，備份並核對舊帳本。其他牌堆與早安任務維持免費。
- `/電報 綁定` 可透過一次性代碼在 Telegram 私訊查詢自己的背包。維運人員可用 `/系統狀態` 查看服務。網頁後台及每日備份需分別設定。

## 零付費 API 優先使用

新版預設 **`AI_MODE=local`**，即使已有 Gemini 金鑰亦不會呼叫生成式 AI。除非維護者明確選擇 `AI_MODE=gemini` 並設定金鑰；開啟後供應商可能收費，請自行管理額度。原有音樂、TRPG、提醒與社群功能保留，各自仍需原本的 Discord/MongoDB 等環境。

| 新功能 | 指令 | 用途 |
| --- | --- | --- |
| [個人筆記與待辦](docs/PRIVATE_NOTES.md) | `/筆記` | 私密筆記、新增、搜尋、待辦狀態、封存與匯出；沿用現有 MongoDB |
| [本機工具箱](docs/LOCAL_TOOLS.md) | `/工具` | 計算、單位換算、文字統計、JSON、URI、時間標記 |
| [個人工作流](docs/personal-workflow.md) | `/workflow preview` | 會議、面試、期限與學習流程，預覽本人確認後建立一則提醒 |
| [社群投票與出席](docs/COMMUNITY_POLL.md) | `/poll create`、`/poll rsvp` | Discord 原生計票，Bot 停機亦保留投票 |
| 本機觀測與塔羅 | 晚上好基地、`/塔羅` | 本機虛構事件、78 張牌義的兩種反思提示，非 AI 生成 |

新功能不需新增依賴或付費模型。私人筆記限本人使用、可自行匯出；新版加密備份包含筆記（保留舊版備份的驗證與還原能力）。伺服器內私密操作以 ephemeral 回覆；Discord 允許 Bot 私訊指令時，`/筆記`、`/工具` 也可在私訊使用。

## 專案介紹

Academic Disputes Walker 是基於 [PrimeMusic-Lavalink](https://github.com/PonnalaShiva/PrimeMusic-Lavalink) 進行二次開發的社群機器人專案。在既有的 Discord 音樂播放功能之上，逐步導入跨平台通訊、生成式 AI、社群互動、資料管理及自動化服務，探索如何將多種日常需求整合至同一套模組化系統。

本專案並非從零開發音樂引擎，而是以既有開源架構為起點，透過功能擴充、模組調整與 API 整合，累積實際的軟體開發及系統維護經驗。

## 主要功能

| 功能領域 | 內容 |
| --- | --- |
| 音樂服務 | 音樂播放、佇列、音量、播放清單、自動播放及音效設定 |
| AI 互動 | Gemini API 整合、AI 對話與角色設定管理 |
| 跨平台通訊 | Discord 機器人、Telegram 指令、訂閱及公告模組 |
| 社群娛樂 | 塔羅牌占卜、抽牌、好感度互動 |
| [TRPG 輔助](docs/TRPG.md) | Call of Cthulhu（CoC）調查員卡、進階擲骰、技能與理智檢定、分場圖文日誌、書籤、玩家統計、限時閱讀連結及 HTML／Word／TXT／畫布檔匯出 |
| 日常工具 | 天氣查詢、任務設定、資料與圖書管理相關模組 |
| 排程與自動化 | 定時任務、個人任務及 GitHub API 資料同步 |
| 資料與授權 | MongoDB 資料管理、Google OAuth 2.0 授權整合 |
| 多語系 | 內含繁體中文、英文、日文等 11 種語言檔案 |

## 二次開發重點

相較於上游音樂機器人，目前版本增加或擴充了以下功能模組：

- **AI 與角色互動**：新增 AI 及角色設定管理模組。
- **Telegram 平台整合**：建立 Telegram 指令處理、公告與訂閱資料管理。
- **TRPG 與社群娛樂**：加入擲骰、跑團紀錄、塔羅與抽牌等互動功能。
- **任務自動化**：建立排程管理、定時任務及資料同步相關流程。
- **資料管理**：擴充 MongoDB 集合與管理模組，支援播放清單、跑團資料、訂閱者與授權資料。
- **程式架構調整**：以指令、事件、資料及工具模組分類，便於維護及後續擴充。

原有音樂播放架構及部分共用功能源自上游專案；上述內容描述本倉庫現有的擴充方向，不代表所有程式皆由本專案從零撰寫。

## 技術架構

| 類別 | 技術 |
| --- | --- |
| 執行環境 | Node.js 20 / 22 / 24、JavaScript、npm |
| 社群平台 | discord.js、node-telegram-bot-api |
| 後端服務 | Express |
| 資料儲存 | MongoDB、JSON |
| AI 與外部服務 | Google GenAI SDK、Google APIs、OAuth 2.0、GitHub API |
| 排程 | node-cron |
| 音樂整合 | Riffy、Lavalink、Spotify API |
| 網頁 | HTML、CSS |
| 版本控制 | Git、GitHub |

## 專案結構

```text
Academic-Disputes-Walker/
├── bot.js             # 機器人主程式與模組初始化
├── index.js           # 程式進入點
├── index.html         # 專案網頁
├── commands/          # Discord 指令（AI、娛樂、音樂、一般工具、TRPG）
├── tg-commands/       # Telegram 指令
├── events/            # 事件處理
├── utils/             # 各功能管理器、API、資料庫及授權整合
├── data/              # 功能設定與資料檔案
├── languages/         # 語言檔案
├── UI/                # 顯示樣式與圖示
└── package.json       # 套件依賴與啟動設定
```

## 本機開發

建議使用 Node.js 24。也支援 20.19 以上的 20.x 與 22.13 以上的 22.x。MongoDB 驅動程式已升級至 7.10，請先確認伺服器為 [MongoDB 4.4 或以上](https://www.mongodb.com/docs/drivers/node/current/reference/upgrade/)。

```bash
git clone https://github.com/lunagreen705/Academic-Disputes-Walker.git
cd Academic-Disputes-Walker
npm ci
npm run verify
```

部署時請使用 `npm ci` 依照 `package-lock.json` 安裝。更新套件後一起提交套件清單和鎖檔，並在乾淨環境執行 `npm ci --engine-strict`、`npm run verify` 和 `npm audit`。

`npm run verify` 會執行離線測試並在 `data/runtime` 建置團錄畫布及人物卡。這些檢查不需要正式憑證。只想測試程式時可用 `npm test`。

- Riffy 1.0.12 的自動播放功能使用 jsdom。專案僅對 Riffy 指定 jsdom 27.4.0，讓鎖檔使用已修正的 parse5 8.1.1。升級 Riffy 時請重新檢查這項設定並測試自動播放。
- docx 固定在 9.7.1，保留 Node.js 20 相容性。更新時需同時檢查 nanoid 的執行環境需求。

啟動前，請依照程式中的環境變數讀取方式及設定檔，配置 Discord、Telegram、MongoDB、Lavalink 與需要使用的第三方服務。請使用本機環境變數保存憑證，避免將 Token、API Key 或其他敏感資料提交至公開倉庫。

```bash
npm start
```

各功能需相應的外部服務、授權及正確設定；目前文件描述程式碼中的功能模組，並不保證所有功能皆已完成部署或通過端對端測試。

### 免費音樂節點與備援

- `config.js` 預設使用 TriniumHost、CrateHost、Vinster 公開的 Lavalink v4 TLS 節點。使用 `/音樂狀態` 可私下查看連線數及本伺服器使用的節點。已連線代表收到 Lavalink 的 ready 訊息，音源仍可能限流。
- 新播放器會優先使用負載較低的可用節點。握手超過 20 秒或超過 150 秒未收到統計時會重連。重試間隔從 5 秒逐次加倍，上限 120 秒，連線穩定一分鐘後重設。
- 節點斷線時嘗試將播放器切到其他節點。全部離線時保留記憶體中的佇列，等第一個節點恢復。切換可能短暫中斷。直播、失效的語音連線及不相容的音源無法保證續播，Bot 重新啟動也會清空記憶體。
- 公開節點會收到查詢或播放所需的資料。請避免提交私人連結。更換節點時請使用不同的名稱、支援 YouTube 的 v4 服務及 TLS。私人節點密碼應從環境變數讀取。
- 測試可執行 `node --test test/lavalink.test.js`，無需 Discord 帳密或外部音源。

### 排程與簽到補發

- 未設定 `TG_TOKEN` 時，Discord 排程仍可運作。用 `/task edit` 編輯提醒時，時間留空可保留原排程。
- 「早上好基地」首次簽到會先保存待發紀錄。背包已滿時請先清出空間，再次問候就會重試。機器人啟動時也會檢查待發紀錄，之後每輪結束五分鐘再檢查一次。
- 待發紀錄預設寫入 `data/entertainment/affection/morning-pending.json`。這個檔案含有使用者編號，已排除在 Git 和好感度自動同步之外。單一機器人程序需能讀寫此目錄。若重新部署會清空本機檔案，請將環境變數 `MORNING_REWARD_DIR` 指向可持久保存的私有目錄。切換目錄前先停機，並移入原有待發檔案。

### Discord 頻道與私人資料

- AI 對話按伺服器和頻道或討論串分開，頻道內的成員共用上下文。私訊按私訊頻道分開。人格設定仍以伺服器為單位。閒置一小時後重新開始，擁有管理訊息權限或 Bot 擁有者可執行 `/清除記憶`。可透過 `GEMINI_CHAT_MODEL` 指定可用的聊天模型。
- 在頻道說「晚上好基地」可產生一份當日異常事件。每人在每個伺服器每天一次，台北時間午夜重置。生成或發送失敗可在原頻道重試，重啟後仍會檢查發送狀態。`/事件紀錄` 私下查看自己在本頻道的最近一則，或傳入 `日期:2026-12-27`。每人每服保留最近 30 份，事件生成不使用頻道聊天記憶。
- `/queue` 每頁最多十首，播放中的歌曲佔一個位置，待播編號與 `/remove` 一致。翻頁會讀取最新佇列，僅開啟清單的人可以操作。

### 私人提醒與儲存

`BOT_STATE_DIR` 預設為 `data/runtime`，用於私人提醒、每日事件和豪大雨推播狀態。此目錄已加入 Git 忽略清單。請在單一 Bot 程序上使用可持久保存的私有磁碟，尤其是重新部署會重建容器的環境。若更換路徑，先停機並將目錄內容移至新位置。

- 第一次啟動會在 `reminders.json` 不存在時匯入本機 `data/normal/task/personaltasks.json`。既有個人提醒若另存於遠端，部署前請先備份並確認本機是最新版本。舊單次提醒缺少年份，會依下個符合的台北日期建立時間，請用 `/task list` 確認。
- 之後個人提醒只在本機讀寫，停止同步到 GitHub。自動排程仍可從 GitHub 載入。既有 Git 歷史仍保留。好感度預設沿用原檔，請以 `BASE_AFFECTION_FILE` 指向核對過的私有副本，避免在舊模式將玩家資料寫回 GitHub。
- 每 15 秒檢查到期提醒。新單次提醒保留完整日期。離線後重啟會補發到期任務，循環任務只補一次，再排到下一個未來時段。已過期的任務不發送。
- 送達成功才計次。私訊失敗後隔 1 分鐘、5 分鐘重試，連續 3 次失敗時保留並暫停任務。用 `/task list` 查看原因，確認已允許私訊後使用 `/task toggle` 重新啟用。清單及操作選單每頁 20 筆，使用 `page` 切換頁碼。
- 私訊發送和本機存檔分開執行，兩者之間若程序異常停止，重啟時仍可能重送。請確保持久磁碟可寫入。

### 豪大雨特報

設定 `WEATHER_API` 後可用 `/氣象 豪大雨` 查詢中央氣象署的 [W-C0033-002 天氣特報](https://opendata.cwa.gov.tw/dataset/all/W-C0033-002)。啟動時與每 5 分鐘檢查一次全臺豪大雨特報。

| `RAIN_ALERT_CHANNEL_ID` | 推播目的地 |
| --- | --- |
| 未設定 | 沿用已啟用的 `weatherAirQualityPush` 頻道 |
| Discord 頻道 ID | 僅送至指定文字頻道，多個 ID 用逗號分隔 |
| `off` | 停止自動推播，保留查詢 |

公告範圍、等級、內文或有效時間改變時會更新。連續兩次有效查詢都沒有豪大雨特報才通知到期或解除。查詢失敗不當作解除，傳送失敗的頻道會在下次輪詢時重試。完整資訊請以[中央氣象署公告](https://www.cwa.gov.tw/V8/C/P/Warning/W26.html)為準。

執行 `node --test` 可離線驗證提醒、早晚事件、AI 隔離、播放清單、氣象推播與背包功能。

## 開源來源與授權

- 上游專案：[PonnalaShiva/PrimeMusic-Lavalink](https://github.com/PonnalaShiva/PrimeMusic-Lavalink)
- 原始授權文件：MIT License，Copyright (c) 2024 GlaceYT
- 二次開發倉庫：[lunagreen705/Academic-Disputes-Walker](https://github.com/lunagreen705/Academic-Disputes-Walker)
- 詳見 [LICENSE](LICENSE)。

感謝原始開源專案與各第三方套件的貢獻者。
