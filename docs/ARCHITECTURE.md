# 程式架構與修改入口

[交接首頁](HANDOVER.md) · [資料模型](DATABASE.md) · [值班手冊](OPERATIONS.md)

## 啟動順序

`index.js` 載入 [bot.js](../bot.js)。進程同時承擔 Discord Gateway、定時工作、Telegram 收件及選用的 HTTP 路由。運行目錄固定為倉庫根目錄。單一部署只啟動一個程序，避免多個收件者搶同一組 Telegram 更新，或同時寫入私人檔案。

```mermaid
flowchart TD
    A["載入設定與 Discord Client"] --> B["初始化 Riffy 與監測"]
    B --> C["載入事件與指令"]
    C --> D["Discord 登入並就緒"]
    C --> E["按設定掛載 Express"]
    D --> F["註冊全域指令"]
    D --> G["連接音樂節點"]
    D --> H["檢查資料庫、牌堆與 Telegram"]
    D --> I["啟動補發與排程"]
    H --> J["資料庫連線成功"]
    J --> K["初始化團錄儲存"]
```

[clientReady.js](../events/clientReady.js) 負責全域指令更新和活動狀態。`bot.js` 另有一次性就緒處理，透過 [services.js](../utils/ops/services.js) 啟動監測。資料庫、音樂節點及外部 API 各自有就緒時間。HTTP 埠能連線時，Discord 仍可能在登入中。

## 從玩家操作追到資料

| 操作 | 入口與後續處理 | 修改時保留的行為 |
| --- | --- | --- |
| 斜線指令與按鈕 | [interactionCreate](../events/interactionCreate.js) → `commands/` | 先辨別互動型別。通用按鈕以分隔符號「&#124;」 前面的指令名稱分派，塔羅等舊路由有專用參數 |
| 早安簽到 | [affectionCreate](../events/affectionCreate.js) → [morningRewards](../utils/entertainment/morningRewards.js) → [inventoryManager](../utils/entertainment/inventoryManager.js) | 保存當日抽值，補發沿用同一筆，跨日先處理舊紀錄 |
| 抽牌、背包、交換 | [draw](../commands/entertainment/draw.js)、[inventory](../commands/entertainment/inventory.js) → [economy](../utils/entertainment/economy.js) 及 inventoryManager | 先驗證本人和到期時間，寫入時再次驗證餘額、所有權與容量 |
| 固定牌堆與隨機文字 | [deckManager](../utils/entertainment/deckManager.js) → `data/entertainment/deck`、`grammar/dynamicDecks.json` | 加入新牌堆時先驗證 JSON、詞彙類別和最大長度。自動完成最多回傳 25 個選項 |
| 晚安事件與對話 | [aiCreate](../events/aiCreate.js) → `utils/ai` | 沿用原有對話與事件界線。簽到掉落與抽取由本地規則計算，不將玩家背包送入模型 |
| 播放與續播 | `commands/music` → [player](../utils/music/player.js) → Riffy | `raw` 事件轉交語音狀態和語音伺服器更新。語音連線、節點可用性、音源可讀性須分開判斷 |
| 提醒與天氣 | [schedulerManager](../utils/normal/schedulerManager.js) → `reminders.js`、`rainAlerts.js` | 共用排程可從 GitHub 載入。私人提醒寫入私有磁碟，初始化時會停止舊計時器 |
| Telegram | [TrManager](../utils/Tg/TrManager.js) → [base](../tg-commands/base.js) → [links](../utils/Tg/links.js) | 只允許私訊查個人資料，從綁定關係取 Discord ID |
| 跑團與網頁 | `utils/trpgManager`、`web/trpg`、[TRPG 說明](TRPG.md) | 保留團錄寫入、閱讀權限與限時分享的界線 |
| 維運 | [monitor](../utils/ops/monitor.js) → [Discord](../commands/normal/operations.js)、[後台 API](../utils/ops/admin.js)、`web/admin` | 只向前端送出固定服務名稱、狀態及簡短代碼，絕不送出原始例外、私訊或連線字串 |

## 新增功能的做法

1. 在 `commands/` 對應分類放入 CommonJS 模組。提供唯一的 `name`、`description`、`options`、`run(client, interaction, lang)`。載入器以名稱為鍵，重名會覆蓋舊指令。視需要加入 `autocomplete`、`handleButton`。耗時查詢先延後回覆，完成後編輯同一則訊息。
2. 在 `events/` 可匯出函式，以檔名決定事件，或匯出 `name` 與 `execute`。後者可讓多個模組各自監聽訊息。處理文字訊息先排除 Bot、確認觸發條件。
3. 規則與儲存放進 `utils/`。像 `createEconomy(getProfiles, legacy)` 一樣保留可替換的儲存入口，測試可控制時鐘、抽值或模擬斷線。好感度操作請使用 `await`，讓 JSON 與 MongoDB 模式都能工作。
4. 新的 Telegram 指令放在 `tg-commands/`，提供名稱、說明、完整比對的 `pattern` 及 `execute`。傳回非同步結果，讓統一錯誤處理能接住失敗。涉及個人資料先檢查私訊和發送者。
5. 新增服務時，只有可安全重做的檢查才註冊 `ops.watch`。寄送通知、扣點和轉移物品需各自處理重複請求。同步檢視 `/系統狀態` 可重試清單、備份清單、權限與測試。
6. 新增持久欄位或集合時，列出舊資料的預設行為，補上舊版資料、併發和隔離還原測試，再更新資料手冊。既有資產 ID、交易狀態和已結算紀錄須跨版本保留。

## 測試定位

遇到「指令沒出現」，先查模組載入錯誤和指令註冊結果。若指令已出現但按鈕無反應，從 `customId` 對應的分派路徑追下去。若操作已成功而回覆失敗，直接查結算紀錄，避免重複發獎。具體指令與驗收表見[交接首頁](HANDOVER.md)。
