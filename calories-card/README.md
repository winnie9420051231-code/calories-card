# 飲食熱量辨識系統（第六組期末專題）

用手機或電腦鏡頭辨識 8 種食物，自動記錄熱量與營養素，並提供飲食日記與歷史回顧。

- 辨識模型：Roboflow（calories-card），用 [inferencejs](https://www.npmjs.com/package/inferencejs) 直接在瀏覽器執行，照片不會上傳。
- 設定：只需要修改 `config.js`。金鑰只能用 `rf_` 開頭的 **Publishable API Key**，不要放 Private API Key。
- 紀錄存在每個人自己的瀏覽器裡，不會跨裝置同步。
- 第一次開啟時的 4 週紀錄是示範資料；把 `config.js` 的 `demoData` 改成 `false` 就會從空白開始。
- 份量以「個數 × 標準重量」估算；健康提醒僅供參考，不能取代醫療建議。
