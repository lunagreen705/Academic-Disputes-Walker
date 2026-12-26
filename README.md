# 行走的學術糾紛 | Academic Disputes Walker

> 以開源音樂機器人為基礎，擴充 AI 互動、跨平台通訊、社群娛樂及任務自動化的多功能機器人專案。

[![Node.js](https://img.shields.io/badge/Node.js-20.x-339933)](https://nodejs.org/)
[![Discord.js](https://img.shields.io/badge/discord.js-v14-5865F2)](https://discord.js.org/)
[![MongoDB](https://img.shields.io/badge/MongoDB-NoSQL-47A248)](https://www.mongodb.com/)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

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
| TRPG 輔助 | Call of Cthulhu（CoC）擲骰、角色資料及跑團紀錄 |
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
| 執行環境 | Node.js 20.x、JavaScript、npm |
| 社群平台 | discord.js、node-telegram-bot-api |
| 後端服務 | Express |
| 資料儲存 | MongoDB、JSON |
| AI 與外部服務 | Google GenAI SDK、Google APIs、OAuth 2.0、GitHub API |
| 排程 | node-cron |
| 音樂整合 | Riffy、Lavalink、Spotify API、YouTube 搜尋相關套件 |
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

專案使用 Node.js 20.x（依 package.json 設定）。

```bash
git clone https://github.com/lunagreen705/Academic-Disputes-Walker.git
cd Academic-Disputes-Walker
npm install
```

啟動前，請依照程式中的環境變數讀取方式及設定檔，配置 Discord、Telegram、MongoDB、Lavalink 與需要使用的第三方服務。請使用本機環境變數保存憑證，避免將 Token、API Key 或其他敏感資料提交至公開倉庫。

```bash
npm start
```

各功能需相應的外部服務、授權及正確設定；目前文件描述程式碼中的功能模組，並不保證所有功能皆已完成部署或通過端對端測試。

### 排程與簽到補發

- 未設定 `TG_TOKEN` 時，Discord 排程仍可運作。用 `/task edit` 編輯提醒時，時間留空可保留原排程。
- 「早上好基地」首次簽到會先保存待發紀錄。背包已滿時請先清出空間，再次問候就會重試。機器人啟動時也會檢查待發紀錄，之後每輪結束五分鐘再檢查一次。
- 待發紀錄預設寫入 `data/entertainment/affection/morning-pending.json`。這個檔案含有使用者編號，已排除在 Git 和好感度自動同步之外。單一機器人程序需能讀寫此目錄。若重新部署會清空本機檔案，請將環境變數 `MORNING_REWARD_DIR` 指向可持久保存的私有目錄。切換目錄前先停機，並移入原有待發檔案。

執行 `node --test` 即可離線測試排程、提醒編輯、簽到補發和背包功能。

## 開源來源與授權

- 上游專案：[PonnalaShiva/PrimeMusic-Lavalink](https://github.com/PonnalaShiva/PrimeMusic-Lavalink)
- 原始授權文件：MIT License，Copyright (c) 2024 GlaceYT
- 二次開發倉庫：[lunagreen705/Academic-Disputes-Walker](https://github.com/lunagreen705/Academic-Disputes-Walker)
- 詳見 [LICENSE](LICENSE)。

感謝原始開源專案與各第三方套件的貢獻者。
