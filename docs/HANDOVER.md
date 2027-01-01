# 行走的學術糾紛｜開發與值班交接

這份手冊給要接手功能、排班值守或負責部署的工程師。第一次接手請先跑離線測試。**帶著正式 Discord Token 啟動會重新註冊全域指令，也會開始跑排程。** 測試環境請另用一套應用程式、資料庫、私有目錄和通知頻道。

## 先找到手上的工作

| 接到的工作 | 第一個動作 | 繼續閱讀 |
| --- | --- | --- |
| 接手開發 | 乾淨安裝，確認測試與網頁建置結果 | 本頁、[架構](ARCHITECTURE.md) |
| 調整抽取費用、掉落率或交易 | 先了解扣點條件、物件編號和補發順序 | [資料與遊戲規則](DATABASE.md) |
| Bot 報錯、音樂斷線、Telegram 沒反應 | 記下時間、服務名、錯誤碼、最後正常版本 | [上線與排障](OPERATIONS.md) |
| 要改正式環境或還原玩家資料 | 先停止新寫入並核對上一份備份 | [備份、隔離還原與切換](RECOVERY.md) |
| 接手跑團功能 | 區分角色卡、團錄與限時閱讀權限 | [TRPG](TRPG.md) |
| 規劃發版 | 分清程式已具備的能力、需設定的功能及未解風險 | [變更紀錄](../CHANGELOG.md) · [限制](KNOWN_ISSUES.md) · [後續工作](ROADMAP.md) |

## 第一天能在本機做什麼

在倉庫根目錄執行。日常開發建議 Node.js 24，其他支援版號以 [package.json](../package.json) 的 `engines` 為準。先讀 [環境變數範本](../.env.example)，離線測試不需建立 `.env`。

```bash
node --version
npm --version
npm ci --engine-strict --no-audit --no-fund
npm ci --prefix telegram --engine-strict --no-audit --no-fund
npm run verify
git status --short
```

`verify` 先跑 Node 測試，再建置團錄畫布及調查員卡。預期沒有失敗，資料庫整合測試在這一輪會跳過。建置產物留在被忽略的 `data/runtime`。若鎖檔失配，先查變更原因，明確更新依賴時才一起提交兩個套件檔。

### 驗證會改玩家資料的程式

在有 Docker 的開發機執行以下兩項檢查。第一項會啟動獨立的 MongoDB 7.0.14 單節點副本集，綁定 `127.0.0.1:27463`，完成後停止容器。先確認該埠空閒。第二項需連 npm 登錄站。

```bash
bash scripts/test-mongo.sh
npm audit --audit-level=high
```

測試只在隨機命名的測試庫寫入並清理。不要把整合測試改接正式 URI。在 [檢查流程](../.github/workflows/checks.yml) 檢查 Node 20、22、24 三組結果。提交修改時附上測試方式、資料影響、設定差異及回退方式。

| 修改範圍 | 建議先跑的測試 |
| --- | --- |
| 簽到、補發、背包翻頁 | `node --test test/morning*.test.js test/inventoryPages.test.js` |
| 維運、後台、排程 | `node --test test/ops.test.js test/scheduler.test.js test/reminders.test.js` |
| 音樂與 Discord 互動 | `node --test test/lavalink.test.js test/discordFeatures.test.js` |
| 團錄、角色卡及規則 | `node --test test/trpg*.test.js test/coc*.test.js` |
| Telegram 讀者通知 | `npm ci --prefix telegram` 再執行 `npm test --prefix telegram`，見[獨立啟動方式](../telegram/README.md) |
| 餘額、回收、交易、讀者名單、還原 | `bash scripts/test-mongo.sh` |

### 第一次連上測試 Bot

1. 建立專用 Discord 應用程式，邀至隔離的測試伺服器。現行客戶端請求所有 Gateway intents，核對成員、在線狀態、訊息內容等特權設定。核對 `config.js` 的 `ownerID` 和命令目錄。開發機停用正式排程目的地和 GitHub 寫回。
2. 用 `cp -n .env.example .env` 建立本機設定。只填測試 `TOKEN`、`mongodbUri`。依[上線手冊](OPERATIONS.md)準備私有資料路徑，新的空白測試帳本可用 `{}`。私人提醒的測試狀態請預先放 `reminders.json`，內容是 `[]`，避免讀入舊提醒。
3. 在專案根目錄執行 `npm start`。檢查登入、指令註冊和資料庫狀態。未設定 Gemini、Google 或管理後台時，各自功能不提供服務。音樂預設會連外部公共節點。
4. 用兩個測試帳號走下表。記下版本和結果，結束後停止測試程序。

## 發版前手動驗收

| 情境 | 預期結果 |
| --- | --- |
| A 同日連說兩次「早上好基地」 | 首次加一點並抽一件物品，再次問候最多補發舊獎勵 |
| A 公開 `/背包 查看` 後 B 按下一頁 | B 無法翻頁，A 可操作，約一分鐘後刪除原訊息 |
| 在測試環境開啟扣點，A 剩一點，同時確認兩次一點抽取 | 只新增一件，最後零點。再抽不發物、不扣點 |
| A 提出交換，B 接受後 A 嘗試回收原物品 | 物品已移轉，A 無法取得材料。兩人的圖鑑仍有紀錄 |
| 在隔離的 Telegram 測試環境按「開始」訂閱。預覽後由一人退訂，作者連按確認兩次 | 退訂者收不到通知，其他訂閱者各收一次，發送統計與名單相符 |
| 測試照片排程，重啟後等候到期。追蹤測試 Pixiv 來源 | 照片與圖說送達一次，偵測到新作時只有作者收到提醒 |
| 暫停測試 MongoDB，等待重連後恢復 | 診斷能觀察異常和恢復，既有餘額不被舊 JSON 覆蓋 |
| 管理後台登出後再重新整理 | 需要重新輸入管理權杖，未授權請求讀不到狀態 |
| 把測試備份還原至全新目標，再試一次 | 第一次筆數及抽樣內容一致，第二次拒絕覆蓋 |

## 正式移交時當面核對

- 維護者應能讀取 GitHub 的分支、PR 與檢查結果。部署負責人應能調整 Render 的執行版本、持久磁碟和機密設定，並能辨認目前線上提交。
- 確認 Discord 應用程式、Telegram Bot、MongoDB 與第三方服務的管理權由誰保管。用受控管道交付存取權，勿把密碼、玩家內容或備份貼進工單。
- 在私有值班紀錄留下交接日期、當前 SHA、抽取開關與單價、狀態路徑、最後成功備份時間、最近還原演練結果、未解事件和下一位聯絡人。接手者實際走過一次隔離還原後再交班。
