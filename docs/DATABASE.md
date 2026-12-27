# 玩家資料、結算規則與儲存位置

[交接首頁](HANDOVER.md) · [備份還原](RECOVERY.md)

## 權威資料來源

簽到和背包以 Discord 使用者為單位，跨伺服器共用。Discord 的使用者、訊息和互動編號必須保持十進位字串，避免轉成 JavaScript 數值造成精度損失。下表適用於預設檔案模式。完成[資料遷移](RUNTIME.md)並選用 `BOT_STATE_STORAGE=mongo` 時，所有餘額以 Profiles 為準，抽取收費仍由 `BASE_ECONOMY` 決定。

| 模式 | 餘額讀寫 | 使用 `/draw` 抽異常物品與隨機稱號 |
| --- | --- | --- |
| `0` 或未設定 | 既有 JSON | 保留原抽牌顯示，不扣點也不存入背包 |
| `1` | 讀取帳戶時，只有缺少 `affection` 的玩家會從舊檔初始化一次，之後 MongoDB 優先 | 先顯示費用，60 秒內由本人確認才結算 |
| `1` 且 `BASE_DRAW_PAUSED=1` | 繼續使用 MongoDB | 暫停這兩個牌堆的抽取，仍可簽到和查餘額 |

舊餘額檔為以玩家編號作鍵的物件，每筆含 `affection`、`lastGreetDate`、`greetCountToday`。新帳號無紀錄時由零開始。有紀錄卻出現負數或非整數時需先查原因。已寫入的零點不能被舊檔覆蓋。排行榜先讀舊帳本，再以 MongoDB 已初始化的餘額覆蓋同一人。未完成全員遷移前必須保留正確的舊檔。

## MongoDB

連線與主要集合見 [mongodb.js](../utils/db/mongodb.js)。資料庫名稱由程式指定。單改 URI 裡的預設資料庫名稱無法隔離兩個部署，請另用測試叢集。

| 資料庫 | 集合 | 用途與備份 |
| --- | --- | --- |
| `Academic-Disputes-base` | `Profiles`、`Trades` | 基地玩家與交易，兩者均備份。Mongo 儲存模式下，Profiles.pendingMorning 保存尚待入帳的道具 |
| `Academic-Disputes-base` | `Runtime` | 遷移標記和每則私人提醒的執行時間、版本與租約，納入第二版備份 |
| `Academic-Disputes-music` | `SongPlayLists`、`AutoplaySettings` | 播放清單、自動播放設定，均備份。播放中的佇列只在記憶體 |
| `Telegram-Bot` | `Subscribers`、舊版 `Links` | [讀者通知](../telegram/README.md) 只用訂閱表的正整數 `chatId`。原叢集備份保留兩個集合以相容舊檔。獨立叢集須另備份 |
| `Telegram-Bot` | `Works`、`Publications`、`PixivWatch` | 作品目錄、排程和 Pixiv 進度。按 Bot 與作者區分，同叢集由第二版備份涵蓋，獨立叢集需另備份。回饋文字不寫入資料庫 |
| `TRPG-CoC-Records` | `CoCCharacters`、`TRPGSessions`、`TRPGLogStates`、`TRPGLogEntries` | 角色、場次與團錄，均備份 |
| `TRPG-CoC-Records` | `CoCWebSessions`、`TRPGLogShares` | 排除網頁會話與分享，還原後重新登入、發行連結 |
| `google` | `token` | 排除 OAuth 授權資料，必要時重新授權 |

### Profiles 的主要欄位

| 欄位 | 意義與不變條件 |
| --- | --- |
| `_id` | Discord 使用者 ID。只允許當下操作者查自己的背包 |
| `affection` | 非負安全整數。缺少欄位代表尚未初始化 |
| `lastGreetDate`、`greetCountToday` | 台北日期 `YYYY-MM-DD` 與當日次數。首次問候好感度加一 |
| `lastMorningRoll` | 最近已完成道具發放的台北日期。與點數入帳分開記錄 |
| `inventory` | 最多 1,500 件，每件含 `id`、`type`、`name`、`source`、`tradeable`、`createdAt`。稀有度 `rarity` 在舊資料可能缺少 |
| `equippedTitle` | 自己持有的稱號 ID 或 `null` |
| `grantIds` | 已處理的發放編號。轉手和回收後仍需保留，防止同一請求再發一次 |
| `catalog` | 按類型、名稱、稀有度去重。展示時合併現有收藏，缺少稀有度時按 N 處理 |
| `scrap`、`recycled` | 已累積的材料份數、成功回收件數。未出現時視為零 |

### 同時操作時怎麼結算

- **預設檔案模式簽到**　先在本機保存當日訊息編號、分數與抽值，接著加好感度、準備名稱、結算物品。待發紀錄依日期排序，補發以 `lastMorningRoll` 和 `grantIds` 防重。滿包時先清出空間。這些步驟橫跨兩個儲存位置，停機恰好落在步驟之間時，點數和物品須分開核對。
- **扣點**　單價取 `BASE_DRAW_COST`，預設 1，允許 1 至 999999 的整數。確認時重新核對身分、費用、時效與開關。在一次 `findOneAndUpdate` 同時確認餘額足夠、編號未處理、背包有空位，扣點並寫入收藏、圖鑑和防重編號。剛好足額可扣至零。無效牌堆、空結果或餘額不足不會扣款。其餘牌堆維持原行為。
- **交易**　`Trades._id` 為交易編號。`from`、`to` 為雙方，`give` 和 `want` 是當時的收藏摘要。`pending` 有效 24 小時，提案不鎖定物品。雙方可取消，只有收件人可接受。在同一筆交易中重查所有權、裝備、期限與可交易狀態，再交換物件並更新雙方圖鑑，最後標記 `completed`。取消標記 `cancelled`。逾期以 `expiresAt` 判斷，紀錄仍可能存在。
- **回收**　本人在 30 秒內確認，限可交易的正式物品。重新比對物品、持有人及狀態後，一次更新移除物件並增加材料。已轉手、已回收、測試物品和稱號不適用。回收後無直接復原按鈕，材料尚無兌換功能。

### 稀有度和成就

下表為每次機率。付費抽取使用同一組分布，早安任務按評價選用各列。程式依據見 [inventoryManager.js](../utils/entertainment/inventoryManager.js) 和 [economy.js](../utils/entertainment/economy.js)。

| 來源 | N | R | SR | SSR |
| --- | ---: | ---: | ---: | ---: |
| 早安 S，95–100 | 0% | 25% | 50% | 25% |
| 早安 A，75–94 | 10% | 45% | 35% | 10% |
| 早安 B，60–74 | 30% | 46% | 20% | 4% |
| 早安 C，40–59 | 55% | 34% | 10% | 1% |
| 早安 D，20–39 | 75% | 21% | 4% | 0% |
| 早安 F，0–19 | 90% | 10% | 0% | 0% |
| 消耗好感度抽取 | 55% | 30% | 12% | 3% |
| 每件回收材料 | 1 | 2 | 4 | 8 |

`/背包 圖鑑` 及 `/背包 成就` 依收藏現況與歷史紀錄計算。初次收容需至少一種，雙重身分需同時收錄稱號和物品，檔案管理員需十種，特級觀測需收錄 SSR，物盡其用需成功回收。成就沒有額外發獎。舊版已轉出且沒有歷史紀錄的物品無法回推。

## 私人檔案

| 來源 | 預設位置或內容 | 備份內名稱 |
| --- | --- | --- |
| `BOT_STATE_DIR` | `data/runtime` 下的提醒、氣象送達狀態及每日事件 | `reminders.json`、`rain-alerts.json`、`events/*.json` |
| `MORNING_REWARD_DIR` | `data/entertainment/affection` 下的待發佇列 | `morning-pending.json` |
| `TRPG_PENDING_DIR` | 設有 `BOT_STATE_DIR` 時用其 `trpg-pending` 子目錄，否則用使用者家目錄下的 `.academic-disputes-walker/trpg-pending` | `trpg-pending/*.json` |
| `BASE_AFFECTION_FILE` | 預設 `data/entertainment/affection/user_affection.json`，建議移到倉庫外 | `affection.json` |
| 伺服器人格設定 | `data/ai/guild.json` | `guild.json` |

私人檔案若原本不存在，通常不會出現在備份。明確指定的好感度檔案缺失時，建立備份會失敗。請核對各目錄實際掛載位置。單看資料庫筆數無法驗證檔案是否齊全。
