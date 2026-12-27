# 程式架構與修改入口

[交接首頁](HANDOVER.md) · [運行分析與遷移](RUNTIME.md) · [資料模型](DATABASE.md) · [值班手冊](OPERATIONS.md)

## 啟動順序

倉庫根目錄的 `index.js` 載入 [bot.js](../bot.js)，負責 Discord Gateway、定時工作及選用的 HTTP 路由。單一部署只啟動一個程序，避免同時寫入私人檔案。

[Telegram 作品通知](../telegram/README.md) 另從 `telegram/index.js` 啟動，獨立連接訂閱資料庫並接收私訊。兩個服務可分別安裝、啟動與停止。

```mermaid
flowchart TD
    A["載入設定與 Discord Client"] --> B["初始化 Riffy 與監測"]
    B --> C["載入事件與指令"]
    C --> D["Discord 登入並就緒"]
    C --> E["按設定掛載 Express"]
    D --> F["註冊全域指令"]
    D --> G["連接音樂節點"]
    D --> H["檢查資料庫與牌堆"]
    D --> I["啟動補發與排程"]
    H --> J["資料庫連線成功"]
    J --> K["初始化團錄儲存"]
```

[clientReady.js](../events/clientReady.js) 負責全域指令更新和活動狀態。`bot.js` 另有一次性就緒處理，透過 [services.js](../utils/ops/services.js) 啟動監測。資料庫、音樂節點及外部 API 各自有就緒時間。HTTP 埠能連線時，Discord 仍可能在登入中。

## 模組邊界與關機

[共用收藏規則](../utils/entertainment/catalog.js) 集中卡片轉換、稀有度回收值、容量上限和錯誤類別，不連線也不讀檔。背包轉手與抽取直接取用這些規則。[舊餘額讀取器](../utils/entertainment/legacyBalances.js) 讓好感度及抽取共用同一份資料，保留零餘額。資料格式不正確時拒絕使用，MongoDB 專用模式跳過舊帳本。

新增會寫入資料的背景工作時，讓回呼透過 `client.lifecycle.run(work)` 回傳完整的 Promise。一般 Discord 事件已由載入器包裝，處理器內仍須等待資料寫入完成。將停止計時器、排空寫入佇列、釋放連線分別接到 [bot.js](../bot.js) 的 `stop`、`flush`、`close`。前兩組各自在組內並行，最後一組依序執行。收尾時避免再次發訊息或發獎。故障處理見[停機與復原](RUNTIME.md#停機與復原)。

## 從玩家操作追到資料

| 操作 | 入口與後續處理 | 修改時保留的行為 |
| --- | --- | --- |
| 斜線指令與按鈕 | [interactionCreate](../events/interactionCreate.js) → `commands/` | 先辨別互動型別。通用按鈕以分隔符號「&#124;」 前面的指令名稱分派，塔羅等舊路由有專用參數 |
| 早安簽到 | [affectionCreate](../events/affectionCreate.js) → [morningRewards](../utils/entertainment/morningRewards.js) → [inventoryManager](../utils/entertainment/inventoryManager.js) | 保存當日抽值，補發沿用同一筆，跨日先處理舊紀錄 |
| 抽牌、背包、交換 | [draw](../commands/entertainment/draw.js)、[inventory](../commands/entertainment/inventory.js) → [economy](../utils/entertainment/economy.js) 及 inventoryManager | 先驗證本人和到期時間，寫入時再次驗證餘額、所有權與容量 |
| 固定牌堆與隨機文字 | [deckManager](../utils/entertainment/deckManager.js) → `data/entertainment/deck`、`grammar/dynamicDecks.json` | 加入新牌堆時先驗證 JSON、詞彙類別和最大長度。自動完成最多回傳 25 個選項 |
| 晚安事件與對話 | [aiCreate](../events/aiCreate.js) → `utils/ai` | 沿用原有對話與事件界線。簽到掉落與抽取由本地規則計算，不將玩家背包送入模型 |
| 播放與續播 | `commands/music` → [player](../utils/music/player.js) → Riffy | `raw` 事件轉交語音狀態和語音伺服器更新。語音連線、節點可用性、音源可讀性須分開判斷 |
| 提醒與天氣 | [schedulerManager](../utils/normal/schedulerManager.js) → `reminders.js`、`rainAlerts.js` | 共用排程可從 GitHub 載入。私人提醒預設寫入私有磁碟，可選用 MongoDB，初始化時會停止舊計時器 |
| Telegram | [輪詢](../telegram/poll.js) → [私訊與通知](../telegram/notices.js) → [訂閱](../telegram/readers.js)、[發布](../telegram/broadcast.js)、[排程儲存](../telegram/publications.js)、[作品偵測](../telegram/pixiv.js)、[回饋](../telegram/feedback.js) | 只接受讀者私訊，作者 ID 與預覽均須驗證 |
| 跑團與網頁 | `utils/trpgManager`、`web/trpg`、[TRPG 說明](TRPG.md) | 保留團錄寫入、閱讀權限與限時分享的界線 |
| 維運 | [monitor](../utils/ops/monitor.js) → [Discord](../commands/normal/operations.js)、[後台 API](../utils/ops/admin.js)、`web/admin` | 只向前端送出固定服務名稱、狀態及簡短代碼，絕不送出原始例外、私訊或連線字串 |

## 新增功能的做法

1. 在 `commands/` 對應分類放入 CommonJS 模組。提供唯一的 `name`、`description`、`options`、`run(client, interaction, lang)`。載入器以名稱為鍵，重名會覆蓋舊指令。視需要加入 `autocomplete`、`handleButton`。耗時查詢先延後回覆，完成後編輯同一則訊息。
2. 在 `events/` 可匯出函式，以檔名決定事件，或匯出 `name` 與 `execute`。後者可讓多個模組各自監聽訊息。處理文字訊息先排除 Bot、確認觸發條件。
3. 規則與儲存放進 `utils/`。像 `createEconomy(getProfiles, legacy, ensureReady)` 一樣保留可替換的儲存入口，測試可控制時鐘、抽值或模擬斷線。好感度操作請使用 `await`，讓 JSON 與 MongoDB 模式都能工作。
4. 作品通知相關程式與測試放在 `telegram/`。所有操作確認私訊和發送者。廣播必須由作者預覽並確認，無法判斷送達狀態時不自動重送。
5. 新增服務時，只有可安全重做的檢查才註冊 `ops.watch`。寄送通知、扣點和轉移物品需各自處理重複請求。同步檢視 `/系統狀態` 可重試清單、備份清單、權限與測試。
6. 新增持久欄位或集合時，列出舊資料的預設行為，補上舊版資料、併發和隔離還原測試，再更新資料手冊。既有資產 ID、交易狀態和已結算紀錄須跨版本保留。

## 測試定位

遇到「指令沒出現」，先查模組載入錯誤和指令註冊結果。若指令已出現但按鈕無反應，從 `customId` 對應的分派路徑追下去。若操作已成功而回覆失敗，直接查結算紀錄，避免重複發獎。具體指令與驗收表見[交接首頁](HANDOVER.md)。
