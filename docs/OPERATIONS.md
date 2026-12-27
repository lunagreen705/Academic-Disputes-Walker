# 上線、監測與值班手冊

[交接首頁](HANDOVER.md) · [事故還原](RECOVERY.md) · [已知限制](KNOWN_ISSUES.md)

## 發布到 Render

下列步驟適用於 Discord。Telegram 請另依[作品通知手冊](../telegram/README.md)部署，服務根目錄設為 `telegram`。更新 Discord 前先安排舊 Telegram 收件程序的切換，避免中斷通知。

1. 先確認服務連接的 GitHub 倉庫、分支、自動部署規則與目前上線 SHA。記下上一個正常版本和已設定的變數名稱。在隔離環境驗收後再安排正式發布。
2. 使用單一長駐 Node.js 24 程序。建置命令 `npm ci --engine-strict --no-audit --no-fund`，啟動命令 `npm start`。有網頁需求時選可接收 HTTP 的服務，使用平台的 `PORT`。只有 Google OAuth 設定可讀、設有 `TRPG_PUBLIC_BASE_URL` 或指定後台權杖時，現行程式才會開啟 HTTP 監聽。首頁由 Google OAuth 路徑提供，單開管理頁時 `/` 可能回 404。
3. 依下表核對私有目錄。**重建容器前先匯出現有狀態**，確認新目錄可寫、重啟後仍存在。測試和正式環境不得共用 Token、私有磁碟、Telegram 收件程序和 MongoDB 叢集。
4. 檢查 [Bot checks](../.github/workflows/checks.yml)，在維護時段停止舊程序再切換。若服務採滾動部署，需避免同時執行兩份排程。不要在建置命令裡啟動 Bot 或還原備份。
5. 觀察登入與全域指令註冊，執行 `/系統狀態 診斷`、`/音樂狀態`。核對測試帳號的背包和餘額、排程數、最近待發紀錄及下一次備份。記錄發版時間、SHA 和檢查結果。

## 設定對照

機密由部署平台注入。[範本](../.env.example)只列名稱和安全預設值。改設定後重啟程序，確認沒有舊實例繼續處理事件。

| 設定 | 用途與停用方式 |
| --- | --- |
| `TOKEN`、`mongodbUri` | Discord 登入和 MongoDB 連線。大小寫須完全一致。涉及交易和快照備份需支援交易的副本集或分片叢集 |
| `BOT_STATE_DIR`、`MORNING_REWARD_DIR`、`TRPG_PENDING_DIR` | 提醒與事件、簽到補發、團錄補寫。詳見[檔案清單](DATABASE.md) |
| `BASE_AFFECTION_FILE` | 已核對且存在的私有好感度 JSON 絕對路徑。指定後停止舊好感度的 GitHub 寫回 |
| `BOT_STATE_STORAGE` | 預設 `file`。使用 `mongo` 前，先依[運行手冊](RUNTIME.md)驗證餘額、待補發紀錄與提醒，維持原有抽取開關。 |
| `BASE_ECONOMY`、`BASE_DRAW_COST`、`BASE_DRAW_PAUSED` | 預設 `0`、`1`、`0`。切換流程見下節。正式環境維持 `INVENTORY_TEST_GRANT=false` |
| `TG_TOKEN`、`TG_ADMIN_ID`、`TG_MONGODB_URI`、選填 `TG_PIXIV_FEED_URL` | 僅供獨立的 Telegram 服務使用，見[設定範本](../telegram/.env.example) |
| `OPS_ALERT_CHANNEL_ID`、`OPS_ADMIN_TOKEN` | 私有維運頻道和網頁管理權杖，可分別啟用，空白則關閉對應功能 |
| `BACKUP_DIR`、`BACKUP_KEY_HEX` | 兩項都設定才排程，每天台北時間 03:00。`RESTORE_MONGODB_URI`、`RESTORE_DIR` 只在還原工作站使用 |
| `GEMINI_API_KEY`、`GEMINI_CHAT_MODEL` | 對話及晚安事件。調整模型前請在測試頻道確認輸出與配額 |
| `TRPG_PUBLIC_BASE_URL`、`TRPG_DISCORD_CLIENT_ID`、`TRPG_DISCORD_CLIENT_SECRET` | 跑團網頁、角色卡登入，回呼設定見 [TRPG](TRPG.md) |
| `spotifyClientId`、`spotifyClientSecret` | Spotify 查詢。Lavalink 節點名單及擁有者 ID 另在 `config.js` |
| `WEATHER_API`、`MOENV_API`、`RAIN_ALERT_CHANNEL_ID` | 氣象與空品。雨警頻道可設為 `off` 關閉主動推播 |
| `EMOJI_CHANNEL_IDS`、`EMOJI_DELETE_ORIGINAL` | 表情處理的頻道及原訊息處置，先用測試頻道驗證 |
| `GH_USERNAME`、`GH_REPO`、`GH_TOKEN` | 讀取共用排程。未設齊時使用本地設定。舊模式若未指定私有好感度檔案，設齊三項會嘗試推送玩家資料 |
| Google 機密檔 | OAuth 讀取 `/etc/secrets/CLIENT_SECRETS_JSON`，服務帳戶讀取 `/etc/secrets/GOOGLE_SERVICE_ACCOUNT_JSON`。需要時才提供，核對第一個 redirect URI、`/auth/google` 和 `/oauth2callback` |

## 啟用扣點的操作順序

1. 停止舊程序寫入。核對部署磁碟和舊帳本的更新時間、玩家筆數、總點數，抽查零點、曾簽到和未簽到帳號。將確認後的完整檔案保存至私有磁碟並設定 `BASE_AFFECTION_FILE`。原有玩家的正式帳本不可用空檔代替。
2. 以同一組來源路徑和資料庫完成[備份驗證與隔離還原](RECOVERY.md)。保留唯讀原檔。確認測試帳號能在還原副本上正確初始化。
3. 首次啟動用 `BASE_ECONOMY=1`、`BASE_DRAW_PAUSED=1`，核對單價及 `/checkaffection`、排行榜、簽到補發。**查餘額本身就可能寫入初始值**。查到不符時先停下，保留兩份狀態。
4. 驗收後設 `BASE_DRAW_PAUSED=0` 並重啟。抽取前會顯示金額。任何異常先恢復暫停，保留 `BASE_ECONOMY=1`。不要用切回舊 JSON 的方式停止扣點。

## 診斷與可執行操作

Discord 的 `/系統狀態 診斷`、`/系統狀態 錯誤紀錄`、`/系統狀態 重試` 僅限 `config.js` 的 `ownerID`，回覆僅本人可見。擁有某一個伺服器的管理權並不自動取得全站權限。

後台預設關閉。要啟用時，在可信任的本機產生獨立權杖，存入 `OPS_ADMIN_TOKEN`。不應與備份金鑰或 Bot Token 共用。以下命令的輸出視為機密。

```bash
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

透過受控 HTTPS 入口開啟 `/admin`，限制來源並讓反向代理覆寫 `X-Forwarded-Proto`，避免公開後端直連埠。本機可使用 `http://127.0.0.1:3000/admin`。登入頁可公開載入，所有狀態與重試 API 另驗證 Bearer。權杖只放在當前頁面記憶體，請勿放入網址。工作完成按登出。遺失或懷疑外洩時更換權杖並重啟服務。

- 頁面每 30 秒更新。記錄只在本程序保留，最多 200 次狀態變化，顯示最近 24 小時內的事件。後台最多顯示 30 筆，Discord 最多顯示 15 筆。重啟前先保存不含個資的故障摘要。
- `GET /admin/api/status` 讀取狀態。`POST /admin/api/retry/:service` 僅接受已登記的服務。回傳 202 表示已要求重查，須再看狀態確認是否恢復。401 先核對權杖，409 先查是否仍在執行、冷卻、受限或未啟用。
- 各服務同時最多執行一個檢查。重試間隔從 5 秒加倍至最多 120 秒，遇到明確限流時間會等更久。手動重試間隔至少 15 秒。告警按服務與狀態分組，十分鐘內抑制重複通知。Discord 故障時告警也可能送不到。
- 後台無權修改玩家資料、執行任意指令、還原資料或部署版本。管理權杖只有一種權限，建議限值班管理者使用。

## 常見事故

| 現象 | 先看哪裡 | 可以採取的動作 |
| --- | --- | --- |
| Telegram `ETIMEDOUT`、`EFATAL` | 查看作品通知程序的錯誤碼、部署機網路及 DNS | 收件失敗會退避重試，單憑逾時無法定位是哪段路由 |
| Telegram 收件 401、403、409 | 查權杖、第二個收件程序及既有 Webhook | 啟動期間輪詢重疊可等待一次。持續衝突時會暫停，排除後重啟獨立程序 |
| Telegram 429 | 查看限流時間 | 遵照限流等待。收件每次長等 20 秒，HTTP 逾時設為 35 秒 |
| 無節點或播放中斷 | `/音樂狀態` 查可用節點及語音連線 | 現有播放器會嘗試轉移。全斷時先保留程序和佇列。節點已就緒仍失敗時，另查來源、權限及語音狀態事件 |
| MongoDB 中斷 | 檢查網路、權限、叢集與 `mongodbUri` | 每分鐘檢查，失敗後重試。復原後先查原本的背包與交易紀錄，勿盲目補發 |
| 牌堆異常或簽到未掉落 | 查兩個動態牌堆、目錄寫入權限、背包容量、待發檔 | 每五分鐘檢查核心牌堆並嘗試補發。釋出容量後再次問候，勿刪待發檔 |
| 排程沒跑 | 查共用 JSON、私人提醒狀態、目的頻道及時區 | 修正後重試「排程」重新初始化。已發送通知不會整批重播 |
| Gemini 429 | 查配額與模型名 | 對話入口冷卻一分鐘，等下一次呼叫驗證，不自動重送原文 |
| 備份失敗 | 查磁碟、目錄、容量、來源與金鑰 | 保留上次已驗證的檔案，按[還原手冊](RECOVERY.md)手動建立並驗證 |

## Telegram 讀者訂閱驗收

只在測試 Bot 和隔離名單驗收。讀者直接開啟 Bot 連結並按「開始」，再用 `/menu` 核對狀態。作者用 `/count` 查人數，透過 `/announce` 預覽並確認章節通知。讀者可按「取消訂閱」或用 `/stop` 退訂。

**舊版 `/announce` 直接廣播。** 切換前先核對版本並停止舊輪詢程序。Discord 的 `/系統狀態` 不管理獨立的讀者通知。
