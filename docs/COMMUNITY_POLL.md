# 社群投票與活動出席調查

Academic Disputes Walker 的 `/poll` 指令使用 Discord 內建投票功能。建立投票時只送出一次原生互動回覆；票數、選票變更、截止時間與最終結果由 Discord 管理。**不需要 Gemini、付費 API、MongoDB、持久化磁碟、額外套件、背景排程或收集投票事件。** 已有投票不依靠 Bot 持續在線；須連上 Discord 才能建立新投票。

## 指令

- `/poll create`：設定 question、choice1、choice2（必要），choice3～choice10（選填），hours（預設 24）以及 multiple（預設否）。適合選擇下次桌遊、TRPG 時段或社群議題。
- `/poll rsvp`：輸入 event 活動名稱，以及 when 時間顯示文字、hours 截止時數。產生「會參加／可能參加／不能參加」的單選投票。when 只作顯示，hours 是投票截止時間，不是活動開始時間。

例如在 Discord 指令選單填入 `/poll create question:周六玩什麼？ choice1:農家樂 choice2:魔鎮驚魂 hours:24`；或 `/poll rsvp event:COC 跑團 when:1/2 19:00（台灣） hours:48`。

兩種指令均建立**所在頻道可見的公開投票**；投票並非匿名，不適合敏感或私人調查。不會私訊會員、標註成員／身分組、廣播 @everyone、跨頻道送出訊息、建立 Discord 排程活動、提醒出席、保留額外名單、或保證名額。投票送出後不能用本指令編輯或提前截止；期滿後 Discord 自行結算。

## 管理與權限

1. 在 Bot 重新啟動、正常註冊斜線指令後，使用伺服器文字／公告頻道或已存在可發言討論串測試。不接受私人訊息、已封存或鎖定討論串。
2. 呼叫者及 Bot 都必須具備目標頻道的查看、發送訊息（討論串為發送討論串訊息）和建立投票權限。以實際頻道權限防止用 Bot 繞過停用投票的限制；可於伺服器／頻道角色權限停用。
3. 問題限 300 字、選項各 55 字、至少兩個且最多十個不重複選項。截止限 1～768 小時。拒絕控制字元與標註語法，所有回覆關閉 mention 解析。
4. 無需增加任何 Gateway Intent、管理員權限或 Token。既有全站 Discord 路由的發言權限檢查仍有效。
5. 若 Discord 回傳網路錯誤、權限變更或其他失敗，先核對頻道確認是否已建立，避免重複。指令不會自動重送投票。

## 驗收

`node --test test/nativePoll.test.js`

涵蓋指令參數、原生 payload、選項和截止邊界、活動出席調查、Unicode 重複選項、標註防護、成員與 Bot 權限、討論串、重複互動防護、API 模擬失敗及現有 slash router。單元測試不要求有效 Discord Token、不向伺服器發送投票；部署後由有權限的管理者建立一份測試投票並使用兩個會員身分驗證可投票、改票、結果與 Bot 離線後仍可使用。也要在禁用建立投票的頻道測試拒絕行為。

參考官方文件：[Discord Poll Resource](https://docs.discord.com/developers/resources/poll)、[Discord Permissions](https://docs.discord.com/developers/topics/permissions)、[discord.js PollData](https://discord.js.org/docs/packages/discord.js/14.19.3/PollData:Interface)、[Discord Polls FAQ](https://support.discord.com/hc/en-us/articles/22163184112407-Polls-FAQ)。
