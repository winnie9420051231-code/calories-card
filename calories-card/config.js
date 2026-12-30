// ===== 只需要改這個檔案 =====
window.CC_CONFIG = {
  // 貼上 Roboflow 的 Publishable API Key（rf_ 開頭，可以公開）。
  // 位置：app.roboflow.com → Settings → API Keys → Publishable API Key
  // 不要貼 Private API Key。留空白時是示範模式（模擬結果）。
  publishableKey: "",

  project: "calories-card",   // Roboflow 專案代號
  version: 4,                 // 模型版本；重新訓練後改成新的數字

  confidence: 0.45,           // 低於這個信心度就不顯示
  nuggetsConfidence: 0.70,    // 雞塊常被誤判，門檻另外設高
  demoData: true              // true：第一次打開放入 4 週示範紀錄；false：從空白開始
};
