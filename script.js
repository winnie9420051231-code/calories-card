// ===================== Calories Card｜前端 =====================
// 影像辨識：鏡頭每秒辨識 → 同一個食物穩定出現 3 次 → 自動記入今天的飲食日記（不用另外拍照）
// 飲食日記：當天即時紀錄；飲食歷史回顧：長期趨勢與分析；兩頁都向後端拿同一份紀錄算出的數字

const NUT = {   // 營養素：標籤、單位、顏色（所有頁面共用）
  carb: ['碳水', 'g', 'var(--carb)'], protein: ['蛋白質', 'g', 'var(--protein)'], fat: ['脂肪', 'g', 'var(--fat)'],
  sugar: ['糖', 'g', 'var(--sugar)'], sodium: ['鈉', 'mg', 'var(--sodium)'],
  potassium: ['鉀', 'mg', '#7FA36B'], phosphorus: ['磷', 'mg', '#B08A5B']
};
const MEAL_IC = { '早餐': 'sunrise', '午餐': 'sun', '晚餐': 'moon', '點心': 'cookie' };
const SOURCE = { camera: '鏡頭辨識', photo: '照片辨識', manual: '手動補記', demo: '示範資料' };
const GROUP_C = { '麵包甜點': '#E9B23A', '主食': '#D9A55B', '蛋白質': '#E8835A', '油炸蛋白質': '#C8463A' };
const WEEKDAYS = '日一二三四五六';
const LIVE_MS = 1000;           // 每 1 秒辨識一次
const STABLE_HITS = 3;          // 同一個食物辨識到幾次才自動記錄（避免一閃而過的誤判）
const SESSION_GAP = 10000;      // 畫面中沒有食物超過 10 秒，這一餐的辨識告一段落
const SURE_SHARE = 0.7;         // 多次辨識中同一種食物要占七成以上才算確定（避免相似麵包混淆）
const RETRY_MS = 6000;          // 辨識失敗（例如網路中斷）後，隔幾秒自動再試
const REUSE_MS = 120000;        // 2 分鐘內又辨識到，算同一餐（不會重複記錄）

let FOODS = {}, AUTO_CONF = 0.6, PROFILE = null, TARGET_SRC = '';
let photoSize = { w: 1280, h: 960 }, photoItems = [];
let stream = null, liveTimer = null, liveBusy = false, retryTimer = null, demoMode = false;
let tracks = [], animId = null;
let facing = 'environment', mirrored = false, camSeq = 0;   // 預設後置鏡頭；前置鏡頭的預覽左右相反（自拍習慣）
let photoFrom = 'file', lowConf = false;
let dayDate = todayStr();
let lastDay = null;
let today = null;                // 今天的日記摘要（辨識頁的「今日累計」用）
let session = restoreSession();

const $ = id => document.getElementById(id);
const isMobile = () => matchMedia('(max-width: 999px)').matches;
// 手機先看到「這一餐／今日累計」，今日辨識紀錄排在最後
function placeTodayLog() {
  const log = document.querySelector('.today-log');
  if (isMobile()) $('view-scan').append(log); else document.querySelector('.stage-card').append(log);
}
function todayStr(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function parseDate(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function shiftDate(s, n) { const d = parseDate(s); d.setDate(d.getDate() + n); return todayStr(d); }
function md(s) { const d = parseDate(s); return `${d.getMonth() + 1}/${d.getDate()}`; }
const fmt = v => (v == null ? '—' : v >= 100 ? Math.round(v).toLocaleString() : Math.round(v * 10) / 10);
function setHtml(el, html) { if (el._html !== html) { el._html = html; el.innerHTML = html; } }
const ic = name => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const thou = v => Math.round(v).toLocaleString('en-US');

// 由 app.py 提供網頁時走 /api；直接點開單一 HTML 檔時改用內建版（local.js）
const LOCAL = window.CaloriesLocal || null;
const api = (url, body, method) => LOCAL ? Promise.resolve(LOCAL.handle(url, body, method)) : fetch(url, body === undefined ? {} : {
  method: method || 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
}).then(r => r.json());
function detect(blob, width, height, live) {
  if (LOCAL) return Promise.resolve(LOCAL.detect({ blob, width, height }));
  const fd = new FormData();
  fd.append('image', blob, 'meal.jpg'); fd.append('width', width); fd.append('height', height);
  if (live) fd.append('live', '1');
  return fetch('/api/detect', { method: 'POST', body: fd }).then(r => r.json()).catch(() => ({ success: false, error: '連不到伺服器' }));
}

document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.tab').forEach(t => t.onclick = () => switchView(t.dataset.view));
  await loadMeta();
  $('btnFlip').onclick = flipCamera;
  $('btnShoot').onclick = shoot;
  $('video').addEventListener('resize', () => { fitCamera(); drawBoxes(); });
  $('btnNewMeal').onclick = () => { session = newSession(); saveSession(); renderScan(); toast('下一次辨識會記成新的一餐'); };
  $('btnBackCam').onclick = backToCamera;
  $('btnGoDiary').onclick = () => { dayDate = session.meal?.date || todayStr(); switchView('diary'); };
  $('btnPhoto').onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('fileInput').click(); } };
  $('fileInput').onchange = e => e.target.files[0] && useFile(e.target.files[0]);
  document.addEventListener('visibilitychange', () => (document.hidden ? stopLive() : startLive()));
  $('dayPrev').onclick = () => openDay(shiftDate(dayDate, -1));
  $('dayNext').onclick = () => dayDate < todayStr() && openDay(shiftDate(dayDate, 1));
  $('dayToday').onclick = () => openDay(todayStr());
  $('dayPicker').onchange = e => e.target.value && openDay(e.target.value > todayStr() ? todayStr() : e.target.value);
  $('btnAdd').onclick = addManual;
  const on = (sel, fn) => document.querySelectorAll(sel).forEach(b => { b.onclick = fn; });
  on('[data-open-profile]', openProfile);
  on('[data-open-data]', () => $('dataModal').showModal());
  on('[data-open-me]', () => switchView('me'));
  document.querySelectorAll('dialog').forEach(d => {
    d.querySelectorAll('[data-close]').forEach(b => { b.onclick = () => d.close(''); });
    d.addEventListener('click', e => { if (e.target === d) d.close(''); });
  });
  document.querySelectorAll('#weekSeg button').forEach(b => { b.onclick = () => {
    document.querySelectorAll('#weekSeg button').forEach(x => x.classList.toggle('active', x === b));
    $('reviewBody').dataset.seg = b.dataset.seg;
    if (lastReview && !lastReview.empty) layoutReview();
  }; });
  $('avatarInput').onchange = e => e.target.files[0] && readAvatar(e.target.files[0]);
  $('meEdit').onclick = () => editMe(true);
  $('meCancel').onclick = () => editMe(false);
  $('meSave').onclick = saveMe;
  $('meForm').onsubmit = e => { e.preventDefault(); if ($('meForm').classList.contains('editing')) saveMe(); };
  $('profileForm').addEventListener('change', syncCondUi);
  $('profileModal').addEventListener('close', saveProfile);
  placeTodayLog();
  window.addEventListener('resize', () => {
    placeTodayLog();
    fitScan(); drawBoxes();
    if ($('view-week').classList.contains('active') && lastReview && !lastReview.empty) layoutReview();
  });
  $('addType').value = defaultMealType();
  fitCamera();
  renderScan();
  refreshToday();
  startCamera();
});

function defaultMealType() {
  const m = new Date().getHours() * 60 + new Date().getMinutes();
  return m >= 240 && m < 630 ? '早餐' : m >= 630 && m < 870 ? '午餐' : m >= 1020 && m < 1290 ? '晚餐' : '點心';
}

// ---------- 基本資料 ----------
async function loadMeta() {
  const [meta, status, profile] = await Promise.all([api('/api/foods'), api('/api/status'), api('/api/profile')]);
  FOODS = meta.foods; TARGET_SRC = meta.targets_source; PROFILE = profile; AUTO_CONF = status.auto_conf;
  demoMode = status.mode === 'demo';
  $('demoTag').hidden = !demoMode;
  renderUser();
  $('addFood').innerHTML = Object.entries(FOODS).map(([k, f]) => `<option value="${k}">${f.name}</option>`).join('');
  renderDataTable();
}

function switchView(view) {
  window.scrollTo(0, 0);
  document.body.dataset.view = view;
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x.dataset.view === view));
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  if (view === 'diary') openDay(dayDate);
  if (view === 'week') renderReview();
  if (view === 'me') editMe(false);
  if (view === 'scan') { fitCamera(); drawBoxes(); refreshToday(); }
}

// ---------- 相機（開啟頁面就自動開，不需要關閉按鈕）----------
function mediaSize() {
  if (!$('photo').hidden) return photoSize;
  const v = $('video');
  return v.videoWidth ? { w: v.videoWidth, h: v.videoHeight } : { w: 4, h: 3 };
}
function fitCamera() {
  const stage = $('stage'), box = $('cameraBox');
  if (isMobile()) {                 // 手機：依鏡頭實際比例決定高度，直拍、橫拍都完整顯示
    const m = mediaSize();
    stage.style.height = Math.round(Math.min(stage.clientWidth * m.h / m.w, innerHeight * 0.6)) + 'px';
  } else stage.style.height = '';
  const W = stage.clientWidth, H = stage.clientHeight;
  if (!W || !H) return;
  const { w, h } = mediaSize();
  let bw = W, bh = W / (w / h);
  if (bh > H) { bh = H; bw = H * (w / h); }
  box.style.width = Math.floor(bw) + 'px';
  box.style.height = Math.floor(bh) + 'px';
}

async function startCamera() {
  const seq = ++camSeq;             // 連續點擊時只採用最後一次
  releaseCamera();                  // 先停掉原本的鏡頭，再開新的，避免鏡頭被占用
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return cameraFailed('這個網址不能開鏡頭\n請用 https:// 開頭的網址打開\n也可以按「用照片辨識」');
  }
  $('camStatus').textContent = '開啟鏡頭中…';
  const size = { width: { ideal: 1280 }, height: { ideal: 960 } };
  // 先指定要的鏡頭；裝置沒有那一支（例如筆電）時，改用現有的鏡頭
  const tries = [{ ...size, facingMode: { exact: facing } }, { ...size, facingMode: facing }, true];
  let got = null, error = null;
  for (let i = 0; i < tries.length && !got; i++) {
    try {
      got = await navigator.mediaDevices.getUserMedia({ video: tries[i], audio: false });
    } catch (err) {
      error = err;
      if (err.name === 'NotAllowedError' || err.name === 'NotFoundError') break;
      if (err.name === 'NotReadableError') await new Promise(r => setTimeout(r, 400));   // 有些手機要等一下才會釋放前一支鏡頭
    }
    if (seq !== camSeq) { got?.getTracks().forEach(t => t.stop()); return; }
  }
  if (!got) {
    return cameraFailed({
      NotAllowedError: '鏡頭權限被拒絕\n請到瀏覽器的網站設定，把「相機」改成允許後重新整理',
      NotFoundError: '找不到鏡頭\n請按「用照片辨識」',
      NotReadableError: '鏡頭正在被其他程式使用\n請先關掉其他使用相機的程式後重新整理'
    }[error?.name] || '無法開啟鏡頭\n' + (error?.message || ''));
  }
  stream = got;
  const v = $('video');
  mirrored = (got.getVideoTracks()[0]?.getSettings().facingMode || (facing === 'user' ? 'user' : '')) === 'user';
  v.classList.toggle('mirror', mirrored);
  v.srcObject = got;
  v.play().catch(() => {});
  $('camMsg').hidden = true;
  $('camStatus').textContent = '鏡頭已開啟';
  const ready = () => { fitCamera(); startLive(); };
  if (v.readyState >= 1) ready(); else v.onloadedmetadata = ready;
  const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput').length;
  $('btnFlip').hidden = cams < 2 || !$('photo').hidden;      // 只有一支鏡頭時不需要切換
}
// 點一次換前置，再點一次換回後置
async function flipCamera() {
  const b = $('btnFlip');
  if (b.disabled) return;
  b.disabled = true;
  facing = facing === 'environment' ? 'user' : 'environment';
  try { await startCamera(); } finally { b.disabled = false; }
}
function releaseCamera() {
  stopLive();
  tracks = [];
  if (stream) stream.getTracks().forEach(t => t.stop());
  stream = null;
  $('video').srcObject = null;
}
function cameraFailed(msg) {
  releaseCamera();
  $('camStatus').textContent = '鏡頭未開啟';
  $('camMsg').textContent = msg;
  $('camMsg').hidden = false;
  updateLiveUi();
  renderScan();
}

// ---------- 影像品質：改善不同手機、光線造成的誤差 ----------
// 量亮度、對比和清晰度，用來決定要不要校正，以及給使用者的提示
function imageQuality(c) {
  const t = document.createElement('canvas'), n = 128;
  t.width = t.height = n;
  const x = t.getContext('2d', { willReadFrequently: true }), s = Math.min(c.width, c.height) * 0.7;
  x.drawImage(c, (c.width - s) / 2, (c.height - s) / 2, s, s, 0, 0, n, n);
  const d = x.getImageData(0, 0, n, n).data, g = new Float32Array(n * n);
  let sum = 0;
  for (let i = 0; i < g.length; i++) { g[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114; sum += g[i]; }
  let lap = 0;
  for (let r = 1; r < n - 1; r++) for (let k = 1; k < n - 1; k++) {
    const i = r * n + k, e = 4 * g[i] - g[i - 1] - g[i + 1] - g[i - n] - g[i + n];
    lap += e * e;
  }
  return { mean: sum / g.length, sharp: lap / g.length };
}
function qualityHint(q) {
  return q.mean < 55 ? '光線太暗，請補光再拍' : q.mean > 228 ? '畫面過亮，請避開強光' : q.sharp < 12 ? '畫面模糊，請拿穩並靠近食物' : '';
}
// 光線校正：拉開對比、調整亮度、修正色偏（幅度有上限，不會改變食物原本的顏色特徵）
function correctLight(c) {
  const o = document.createElement('canvas');
  o.width = c.width; o.height = c.height;
  const x = o.getContext('2d', { willReadFrequently: true });
  x.drawImage(c, 0, 0);
  const im = x.getImageData(0, 0, o.width, o.height), d = im.data, hist = new Uint32Array(256), avg = [0, 0, 0];
  let n = 0;
  for (let i = 0; i < d.length; i += 16) {
    hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++; n++;
    avg[0] += d[i]; avg[1] += d[i + 1]; avg[2] += d[i + 2];
  }
  let lo = 0, hi = 255, a = 0, mid = 128;
  for (; lo < 80 && (a += hist[lo]) < n * 0.01; lo++);
  for (a = 0; hi > 170 && (a += hist[hi]) < n * 0.01; hi--);
  for (a = 0, mid = 0; mid < 255 && (a += hist[mid]) < n * 0.5; mid++);
  const m = Math.min(0.95, Math.max(0.05, (mid - lo) / (hi - lo)));
  const gamma = Math.min(1.35, Math.max(0.6, Math.log(0.47) / Math.log(m)));
  const gray = (avg[0] + avg[1] + avg[2]) / 3 || 1;
  const lut = avg.map(v => {
    const gain = Math.min(1.12, Math.max(0.9, gray / (v || 1)));
    return Uint8ClampedArray.from({ length: 256 }, (_, i) => 255 * Math.pow(Math.min(1, Math.max(0, (i * gain - lo) / (hi - lo))), gamma));
  });
  for (let i = 0; i < d.length; i += 4) { d[i] = lut[0][d[i]]; d[i + 1] = lut[1][d[i + 1]]; d[i + 2] = lut[2][d[i + 2]]; }
  x.putImageData(im, 0, 0);
  return o;
}
function flipCanvas(c) {
  const o = document.createElement('canvas');
  o.width = c.width; o.height = c.height;
  const x = o.getContext('2d');
  x.translate(c.width, 0); x.scale(-1, 1); x.drawImage(c, 0, 0);
  return o;
}
const toBlob = c => new Promise(r => c.toBlob(r, 'image/jpeg', 0.92));

// 照片辨識：同一張照片用「原圖、光線校正、左右翻轉」各辨識一次再比對，三次看法一致才算有把握
async function detectPhoto(c) {
  const variants = demoMode ? [c] : [c, correctLight(c), flipCanvas(c)];
  const groups = [];
  let done = 0, uncertain = 0, error = '';
  for (let v = 0; v < variants.length; v++) {
    const data = await detect(await toBlob(variants[v]), c.width, c.height);
    if (!data.success) { error = data.error; if (!done) return data; continue; }
    done++;
    uncertain += data.uncertain || 0;
    data.items.filter(d => d.box).forEach(d => {
      const box = v === 2 ? { ...d.box, x: c.width - d.box.x } : d.box;
      let g = groups.find(k => !k.seen.has(v) && iou(k.box, box) > 0.45);
      if (!g) groups.push(g = { box, seen: new Set(), sum: {}, n: {} });
      g.seen.add(v);
      g.sum[d.food] = (g.sum[d.food] || 0) + d.confidence; g.n[d.food] = (g.n[d.food] || 0) + 1;
      if (d.alt) g.sum[d.alt] = (g.sum[d.alt] || 0) + d.altConfidence;
    });
  }
  const items = [];
  groups.forEach(g => {
    const food = Object.keys(g.n).sort((a, b) => g.sum[b] - g.sum[a])[0];
    const all = Object.values(g.sum).reduce((a, b) => a + b, 0);
    const confidence = g.sum[food] / Math.max(1, g.n[food]) , share = g.sum[food] / all;
    if (done > 1 && g.seen.size < 2) { uncertain++; return; }      // 三次裡只看到一次：不採用，避免亂猜
    items.push({ food, box: g.box, confidence: Math.min(1, confidence),
      sure: confidence >= AUTO_CONF && share >= SURE_SHARE && (done < 2 || g.n[food] >= 2) });
  });
  return { success: true, items, uncertain };
}

// ---------- 即時辨識 ----------
function startLive() {
  stopLive();
  if (!stream || !$('photo').hidden || document.hidden) return updateLiveUi();
  liveTick();
  liveTimer = setInterval(liveTick, LIVE_MS);
  updateLiveUi();
}
function stopLive() { clearInterval(liveTimer); clearTimeout(retryTimer); liveTimer = retryTimer = null; }
function updateLiveUi(error) {
  const st = $('liveState');
  const photo = !$('photo').hidden;
  st.className = 'live-state' + (error ? ' error' : liveTimer ? '' : ' paused');
  st.innerHTML = '<i></i>' + (error ? '重新連線中' : photo ? '照片辨識' : liveTimer ? '辨識中' : stream ? '準備中' : '鏡頭未開啟');
}

async function liveTick() {
  const v = $('video');
  if (liveBusy || !stream || !v.videoWidth || !$('photo').hidden) return;
  liveBusy = true;
  try {
    const c = $('capture');
    c.width = v.videoWidth; c.height = v.videoHeight;
    c.getContext('2d').drawImage(v, 0, 0);
    const q = imageQuality(c);
    const data = await detect(await toBlob(q.mean < 85 || q.mean > 200 ? correctLight(c) : c), c.width, c.height, true);
    if (!$('photo').hidden || !stream) return;
    if (!data.success) {
      tracks = []; drawBoxes(); stopLive();
      updateLiveUi(data.error); renderScan();
      if (data.nokey) return;
      toast(data.error);
      retryTimer = setTimeout(startLive, RETRY_MS);   // 不用手動按繼續，連線恢復後自動接續
      return;
    }
    updateTracks(data.items);
    lowConf = !data.items.length && (data.uncertain > 0 || !!qualityHint(q)) ? (qualityHint(q) || '辨識信心不足，請靠近食物或換個角度') : '';
    startAnim();
    await autoRecord();
    renderScan();
  } catch (e) {
    console.warn('即時辨識失敗', e);
  } finally {
    liveBusy = false;
  }
}

// ---------- 穩定框：框不亂跳、一個食物一個框 ----------
const SMOOTH = 0.5, GLIDE = 0.25, SHOW_AFTER = 2, KEEP_MISSES = 2;
function iou(a, b) {
  const ax1 = a.x - a.width / 2, ay1 = a.y - a.height / 2, ax2 = a.x + a.width / 2, ay2 = a.y + a.height / 2;
  const bx1 = b.x - b.width / 2, by1 = b.y - b.height / 2, bx2 = b.x + b.width / 2, by2 = b.y + b.height / 2;
  const iw = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const ih = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  const inter = iw * ih;
  return inter / (a.width * a.height + b.width * b.height - inter || 1);
}
function vote(votes, d) {
  votes[d.food] = (votes[d.food] || 0) + d.confidence;
  if (d.alt) votes[d.alt] = (votes[d.alt] || 0) + d.altConfidence;
  return votes;
}
function isSure(t) {
  return t.conf >= AUTO_CONF && t.votes[t.food] / Object.values(t.votes).reduce((a, b) => a + b, 0) >= SURE_SHARE;
}
function updateTracks(dets) {
  dets = dets.filter(d => d.box);
  tracks.forEach(t => { t.matched = false; });
  const used = new Set();
  dets.sort((p, q) => q.confidence - p.confidence).forEach(d => {
    let best = null, bestScore = 0;
    tracks.forEach(t => {
      if (t.matched) return;
      const near = iou(t.target, d.box);
      const dist = Math.hypot(t.target.x - d.box.x, t.target.y - d.box.y);
      const close = dist < 0.5 * Math.max(d.box.width, d.box.height) ? 0.15 : 0;
      const score = Math.max(near, close) + (t.food === d.food ? 0.05 : 0);
      if (score > bestScore) { best = t; bestScore = score; }
    });
    if (best && bestScore >= 0.1) {
      // 多張畫面加權投票：相似的食物（例如牛角麵包、菠蘿麵包）來回跳時，占比不夠就不會當成確定
      Object.keys(best.votes).forEach(k => { best.votes[k] *= 0.8; });
      vote(best.votes, d);
      const top = Object.keys(best.votes).sort((a, b) => best.votes[b] - best.votes[a])[0];
      if (top !== best.food && best.votes[top] > (best.votes[best.food] || 0) * 1.4) { best.food = top; best.hits = 0; best.conf = d.food === top ? d.confidence : best.conf; }
      if (d.food === best.food) {
        best.conf = best.conf * (1 - SMOOTH) + d.confidence * SMOOTH;
        best.hits += 1;
        best.shown = best.shown || best.hits >= SHOW_AFTER;
      }
      for (const k of ['x', 'y', 'width', 'height']) best.target[k] = best.target[k] * (1 - SMOOTH) + d.box[k] * SMOOTH;
      best.misses = 0; best.matched = true;
      used.add(d);
    }
  });
  dets.filter(d => !used.has(d)).forEach(d => {
    tracks.push({ votes: vote({}, d), food: d.food, conf: d.confidence, hits: 1, misses: 0, matched: true,
                  shown: d.confidence >= 0.85, box: { ...d.box }, target: { ...d.box } });
  });
  tracks.forEach(t => {
    if (t.matched) return;
    t.misses += 1;
    if (tracks.some(o => o !== t && o.matched && iou(o.target, t.target) > 0.3)) t.misses = KEEP_MISSES + 1;
  });
  tracks = tracks.filter(t => t.misses <= KEEP_MISSES && (t.shown || t.matched));
}
function startAnim() {
  if (animId) return;
  const step = () => {
    let moving = false;
    tracks.forEach(t => {
      for (const k of ['x', 'y', 'width', 'height']) {
        const diff = t.target[k] - t.box[k];
        if (Math.abs(diff) > 0.5) { t.box[k] += diff * GLIDE; moving = true; } else t.box[k] = t.target[k];
      }
    });
    drawBoxes();
    animId = moving && $('photo').hidden ? requestAnimationFrame(step) : null;
  };
  animId = requestAnimationFrame(step);
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
}
function drawBoxes() {
  const o = $('overlay'), box = $('cameraBox');
  const dpr = window.devicePixelRatio || 1;
  o.width = box.clientWidth * dpr; o.height = box.clientHeight * dpr;
  const ctx = o.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, box.clientWidth, box.clientHeight);
  const isPhoto = !$('photo').hidden;
  const src = mediaSize();
  const list = isPhoto ? photoItems.map(i => ({ food: i.food, conf: i.confidence, box: i.box, stable: true, sure: i.sure }))
    : tracks.filter(t => t.shown).map(t => ({ food: t.food, conf: t.conf, box: t.box, stable: t.hits >= STABLE_HITS, sure: isSure(t) }));
  $('frameGuide').classList.toggle('off', list.length > 0);
  if (!src.w || !list.length) return;
  const W = box.clientWidth, H = box.clientHeight;
  const s = Math.max(W / src.w, H / src.h);
  const ox = (W - src.w * s) / 2, oy = (H - src.h * s) / 2;
  const flip = isPhoto ? $('photo').classList.contains('mirror') : mirrored;   // 預覽有左右相反時，框也要跟著相反
  list.forEach(it => {
    if (!it.box || !FOODS[it.food]) return;
    const f = FOODS[it.food];
    const cx = flip ? src.w - it.box.x : it.box.x;
    const x = ox + (cx - it.box.width / 2) * s, y = oy + (it.box.y - it.box.height / 2) * s;
    const w = it.box.width * s, h = it.box.height * s;
    const sure = it.sure;
    const color = !it.stable ? '#5B9BC8' : sure ? '#E8835A' : '#C98A12';
    ctx.lineWidth = 3; ctx.strokeStyle = color; ctx.setLineDash(sure && it.stable ? [] : [9, 6]);
    roundRect(ctx, x, y, w, h, 12); ctx.stroke();
    ctx.setLineDash([]);
    const small = W < 480;
    ctx.font = `bold ${small ? 12 : 14}px "Noto Sans TC", "Microsoft JhengHei", sans-serif`;
    let label = !it.stable ? '辨識中…' : sure ? `${f.name}  ${f.kcal} kcal` : `${f.name}？信心不足`;
    if (ctx.measureText(label).width + 20 > w) label = !it.stable ? '辨識中' : sure ? f.name : '信心不足';      // 框太窄時只寫名稱，避免標籤互相蓋住
    const tw = ctx.measureText(label).width;
    const ly = Math.max(4, y - 30);
    const lx = Math.max(4, Math.min(x, W - tw - 24));
    ctx.fillStyle = color;
    roundRect(ctx, lx, ly, tw + 20, 26, 13); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(label, lx + 10, ly + 18);
  });
}

// ---------- 自動記錄：辨識成功就寫入當天紀錄 ----------
function newSession() {
  return { mealId: null, meal: null, recorded: {}, dismissed: new Set(), lastStableAt: 0, posting: false, date: todayStr() };
}
function saveSession() {
  try {
    localStorage.setItem('cc_session', JSON.stringify({ mealId: session.mealId, lastStableAt: session.lastStableAt,
      date: session.date, dismissed: [...session.dismissed] }));
  } catch (e) { /* 瀏覽器不允許儲存時，只是重新整理後會開新的一餐 */ }
}
function restoreSession() {
  const s = newSession();
  try {
    const saved = JSON.parse(localStorage.getItem('cc_session') || 'null');
    if (saved && saved.mealId && saved.date === todayStr() && Date.now() - saved.lastStableAt < REUSE_MS) {
      Object.assign(s, { mealId: saved.mealId, lastStableAt: saved.lastStableAt, dismissed: new Set(saved.dismissed || []) });
    }
  } catch (e) { /* 忽略 */ }
  return s;
}
function stableCounts() {
  const counts = {};
  tracks.filter(t => t.shown && t.hits >= STABLE_HITS).forEach(t => {
    const c = counts[t.food] || (counts[t.food] = { count: 0, conf: 0, sure: false });
    c.count += 1; c.conf += t.conf; c.sure = c.sure || isSure(t);
  });
  Object.values(counts).forEach(c => { c.conf /= c.count; });
  return counts;
}
async function autoRecord() {
  const now = Date.now();
  const counts = stableCounts();
  const foods = Object.keys(counts).filter(k => !session.dismissed.has(k));
  if (!foods.length) return;
  // 隔太久或換日：算新的一餐
  if (session.mealId && (now - session.lastStableAt > REUSE_MS || session.date !== todayStr())) session = newSession();
  session.lastStableAt = now;
  saveSession();
  const items = foods.map(k => ({ food: k, count: counts[k].count, conf: counts[k].conf,
                                  status: counts[k].sure ? 'ok' : 'pending' }));
  // 同一個食物後來看清楚了：把之前沒把握、還沒計入的猜測拿掉
  for (const t of tracks.filter(x => x.hits >= STABLE_HITS)) {
    if (t.rec && t.rec !== t.food && isSure(t) && !counts[t.rec] && session.recorded[t.rec]?.status === 'pending' && !session.posting) await editItem(session.mealId, t.rec, { count: 0 }, true);
    t.rec = t.food;
  }
  const changed = items.some(it => {
    const r = session.recorded[it.food];
    return !r || it.count > r.count || (it.status === 'ok' && r.status !== 'ok');
  });
  if (!changed || session.posting) return;
  await postSession(items, 'camera');
}
async function postSession(items, source) {
  session.posting = true;
  try {
    const res = await api('/api/meals/auto', { meal_id: session.mealId, date: todayStr(), source, items });
    if (!res.success) return toast(res.error);
    applySession(res.meal);
    today = res.day;
    dayDate = res.meal.date;          // 之後打開飲食日記就是剛記錄的這一天
    flashSynced(res.meal);
  } finally {
    session.posting = false;
  }
}
function applySession(meal) {
  if (session.mealId !== meal.id) session.lastStableAt = session.lastStableAt || Date.now();
  session.mealId = meal.id;
  session.meal = meal;
  session.recorded = {};
  meal.items.forEach(it => { session.recorded[it.food] = { count: it.count, status: it.status }; });
  saveSession();
}
function flashSynced(meal) {
  const note = $('syncNote');
  note.className = 'synced';
  note.textContent = `已同步到${meal.meal_type}日記`;
  clearTimeout(note._h);
  note._h = setTimeout(() => { note.className = ''; note.textContent = ''; }, 5000);
}
async function refreshToday() {
  today = await api('/api/day?date=' + todayStr());
  if (session.mealId) {
    const m = today.meals.find(x => x.id === session.mealId);
    if (m) applySession(m); else if (session.date === todayStr()) session = newSession();
  }
  renderScan();
}

// 辨識頁右側：本次記錄（不會因食物離開畫面而消失）＋ 正在辨識中的食物
function renderScan() {
  const visible = {};
  tracks.filter(t => t.shown).forEach(t => { visible[t.food] = Math.max(visible[t.food] || 0, t.hits); });
  if (!$('photo').hidden) photoItems.forEach(i => { visible[i.food] = STABLE_HITS; });
  const meal = session.meal;
  const rows = [];
  (meal?.items || []).forEach(it => rows.push(recRow(it, visible[it.food] !== undefined)));
  Object.entries(visible).filter(([k]) => !session.recorded[k] && !session.dismissed.has(k)).forEach(([k, hits]) => {
    const f = FOODS[k];
    rows.push(`<div class="rec-row seeing"><img class="food-img" src="${f.img}" alt="">
      <div class="rn"><div class="rn-top"><b>${f.name}</b><span class="tag seeing">辨識中 ${Math.min(hits, STABLE_HITS)}/${STABLE_HITS}</span></div>
      </div><div class="rk"><b>${f.kcal}<small>kcal/${f.unit}</small></b></div></div>`);
  });
  setHtml($('recList'), rows.length ? rows.join('') : `<div class="rec-empty"><div class="scan-ic">${ic('scan')}</div>
    <b>${stream ? '把餐點放進鏡頭畫面' : $('photo').hidden ? '鏡頭尚未開啟' : '照片裡沒有辨識到食物'}</b>
    <span>辨識成功會自動記入飲食日記</span></div>`);
  $('recList').querySelectorAll('[data-confirm]').forEach(b => b.onclick = () => editItem(session.mealId, b.dataset.confirm, { status: 'ok' }, true));
  bindFix($('recList'));
  $('recList').querySelectorAll('[data-drop]').forEach(b => b.onclick = () => {
    session.dismissed.add(b.dataset.drop);
    editItem(session.mealId, b.dataset.drop, { count: 0 }, true);
  });

  $('mealKcal').textContent = thou(meal ? meal.total.kcal : 0);
  $('mealWhere').textContent = meal
    ? `${meal.meal_type}・${meal.time}` + (meal.pending ? `・${meal.pending} 項待確認` : '')
    : '尚未記錄';
  const tk = today?.total.kcal || 0, tt = today?.targets.kcal || PROFILE.kcal_target;
  $('todayKcal').textContent = thou(tk);
  $('todayTarget').textContent = `/ ${thou(tt)} kcal`;
  $('todayBar').style.width = Math.min(100, tk / tt * 100) + '%';
  $('todayBar').classList.toggle('over', tk > tt);
  renderTodayLog();
  const st = !meal && !Object.keys(visible).length ? 1 : !meal ? 2 : Object.keys(visible).some(k => !session.recorded[k]) || !meal.items.some(i => i.status === 'ok') ? 3 : 4;
  document.querySelectorAll('#stepper li').forEach(li => {
    li.classList.toggle('active', +li.dataset.step === st);
    li.classList.toggle('done', +li.dataset.step < st);
  });
  if (stream && $('photo').hidden) {
    const n = Object.keys(visible).length;
    const seen = Object.keys(visible), unsure = seen.length > 0 && seen.every(k => session.recorded[k]?.status === 'pending');
    $('camStatus').textContent = unsure ? '信心不足：請靠近食物，或在下方確認' : n ? `畫面中有 ${n} 種食物${meal ? `・已記錄 ${meal.items.filter(i => i.status === 'ok').length} 種` : ''}` : window.CC_NOTE || lowConf || '尋找食物中，請對準餐點';
  }
}
// 今日辨識紀錄：同一種食物的多次辨識合併成一格（次數、餐別、熱量都加總），最多 8 格，
// 所以整天的紀錄都能直接排在頁面上，不需要在區塊內捲動
function renderTodayLog() {
  const meals = (today?.meals || []).filter(m => m.source === 'camera' || m.source === 'photo');
  const by = new Map();
  let times = 0, total = 0;
  meals.slice().reverse().forEach(m => m.items.forEach(it => {
    const g = by.get(it.food) || by.set(it.food, { count: 0, kcal: 0, wait: 0, recs: [] }).get(it.food);
    times += 1;
    g.recs.unshift(m);
    if (it.status === 'ok') { g.count += it.count; g.kcal += it.nutrition.kcal; total += it.nutrition.kcal; } else g.wait += it.count;
  }));
  $('tlSummary').textContent = times ? `${times} 筆・共 ${thou(total)} kcal` : '';
  setHtml($('tlStrip'), times ? [...by].map(([food, g]) => {
    const f = FOODS[food], n = {};
    g.recs.forEach(m => { n[m.meal_type] = (n[m.meal_type] || 0) + 1; });
    const when = g.recs.length === 1 ? `${g.recs[0].meal_type} ${g.recs[0].time}`
      : Object.entries(n).map(([t, c]) => c > 1 ? `${t} ${c} 次` : t).join('、');
    return `<div class="tl-item ${g.wait ? 'pending' : ''}" title="${g.recs.map(m => `${m.meal_type} ${m.time}`).join('、')}">
      <img src="${f.img}" alt=""><b>${f.name}</b><span class="tk">${g.count ? thou(g.kcal) : '—'}<i>kcal</i></span>
      <small>${g.count ? `<em>×${g.count}</em>` : ''}${when}${g.wait ? `<u>待確認 ${g.wait}</u>` : ''}</small></div>`;
  }).join('') : '<div class="tl-empty">今天還沒有辨識紀錄</div>');
  fitScan();
}
// 高度不夠時先收緊右側清單的列高，盡量讓整頁一次看完
function fitScan() {
  const L = $('recList');
  L.classList.remove('tight');
  if (!isMobile() && L.scrollHeight > L.clientHeight + 1) L.classList.add('tight');
  fitCamera();
}

function recRow(it, inView) {
  const f = FOODS[it.food], n = it.nutrition, ok = it.status === 'ok';
  return `<div class="rec-row ${ok ? '' : 'pending'}"><img class="food-img" src="${f.img}" alt="">
    <div class="rn">
      <div class="rn-top"><b>${f.name}</b><em>×${it.count}</em><small>${it.count}${f.unit}・${f.weight_g * it.count} g</small>
        ${inView ? '<span class="live-dot" title="在畫面中"></span>' : ''}
        <span class="tag ${ok ? 'ok' : 'pending'}">${ok ? '已記錄' : '信心不足・未計入'}</span></div>
      ${nutChips(n)}
    </div>
    <div class="rk"><b>${n.kcal}<small>kcal</small></b>
      ${ok ? '' : `<div class="acts"><button class="mini-btn ok" data-confirm="${it.food}">確認</button><button class="mini-btn" data-drop="${it.food}">刪除</button>${fixSelect(`${session.mealId}|${it.food}`)}</div>`}
    </div></div>`;
}
function nutChips(n) {
  return `<div class="nut-chips">${['carb', 'protein', 'fat', 'sugar'].map(k =>
    `<span style="--c:${NUT[k][2]}" class="${n[k] == null ? 'na' : ''}">${NUT[k][0]} ${n[k] == null ? '資料不足' : fmt(n[k]) + NUT[k][1]}</span>`).join('')}</div>`;
}

// ---------- 用照片辨識（沒有鏡頭時的替代方式）----------
function useFile(file) {
  const img = new Image();
  img.onload = () => { analyze(img, img.naturalWidth, img.naturalHeight, 'file'); URL.revokeObjectURL(img.src); };
  img.onerror = () => toast('無法讀取這張照片，請換 JPG 或 PNG');
  img.src = URL.createObjectURL(file);          // 瀏覽器會依照片的 EXIF 自動轉正
  $('fileInput').value = '';
}
// 拍照辨識：直接擷取目前的鏡頭畫面；鏡頭沒開時改為選照片
function shoot() {
  const v = $('video');
  if (!stream || !v.videoWidth) return $('fileInput').click();
  analyze(v, v.videoWidth, v.videoHeight, 'live');
}
async function analyze(src, w, h, from) {
  stopLive(); tracks = []; photoItems = []; photoFrom = from; lowConf = '';
  const scale = Math.min(1, 1600 / Math.max(w, h));      // 縮到適合辨識的大小，保留表面紋路
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale); c.height = Math.round(h * scale);
  const x = c.getContext('2d');
  x.imageSmoothingQuality = 'high';
  x.drawImage(src, 0, 0, c.width, c.height);
  photoSize = { w: c.width, h: c.height };
  $('photo').src = c.toDataURL('image/jpeg', 0.85);
  $('photo').classList.toggle('mirror', from === 'live' && mirrored);
  $('photo').hidden = false; $('video').hidden = true; $('camMsg').hidden = true;
  $('btnBackCam').hidden = false; $('btnShoot').hidden = true; $('btnFlip').hidden = true;
  fitCamera(); drawBoxes(); updateLiveUi(); renderScan();
  $('camStatus').textContent = 'AI 辨識中…';
  const data = await detectPhoto(c);
  if ($('photo').hidden) return;                 // 辨識途中已經回到鏡頭
  if (!data.success) { $('camStatus').textContent = data.error; return renderScan(); }
  photoItems = data.items;
  drawBoxes();
  const counts = {};
  photoItems.forEach(i => { const k = counts[i.food] || (counts[i.food] = { count: 0, conf: 0, sure: false }); k.count++; k.conf += i.confidence; k.sure = k.sure || i.sure; });
  const items = Object.entries(counts).map(([food, v]) => ({ food, count: v.count, conf: v.conf / v.count, status: v.sure ? 'ok' : 'pending' }));
  const wait = items.filter(i => i.status !== 'ok').length;
  if (items.length) {
    // 從鏡頭拍的算同一餐（不會和即時辨識重複記錄）；另外選的照片算新的一餐
    if (from === 'file' || session.date !== todayStr() || Date.now() - session.lastStableAt > REUSE_MS) session = newSession();
    session.lastStableAt = Date.now();
    for (const [food, r] of Object.entries(session.recorded)) if (r.status === 'pending' && !counts[food]) await editItem(session.mealId, food, { count: 0 }, true);
    await postSession(items, from === 'file' ? 'photo' : 'camera');
  }
  renderScan();
  $('camStatus').textContent = items.length ? `找到 ${items.length} 種食物，${wait ? `${wait} 種信心不足、待確認` : '已加入飲食日記'}`
    : qualityHint(imageQuality(c)) || (data.uncertain ? '辨識信心不足，請靠近食物或換個角度再拍' : '沒有辨識到食物，請靠近一點再拍');
}
function backToCamera() {
  photoItems = [];
  $('photo').hidden = true; $('video').hidden = false; $('btnBackCam').hidden = true; $('btnShoot').hidden = false;
  $('camMsg').hidden = !!stream;
  if (photoFrom === 'file') session = newSession();
  drawBoxes(); fitCamera(); renderScan();
  if (stream) { startLive(); navigator.mediaDevices.enumerateDevices().then(d => { $('btnFlip').hidden = d.filter(k => k.kind === 'videoinput').length < 2 || !$('photo').hidden; }); } else startCamera();
}
// 信心不足時改成正確的食物
async function fixFood(mealId, food, to) {
  const meals = (today?.meals || []).concat(lastDay?.meals || []), m = meals.find(x => x.id === mealId);
  const has = f => m?.items.find(i => i.food === f)?.count || 0;
  if (session.mealId === mealId) session.dismissed.add(food);
  await editItem(mealId, to, { count: has(to) + (has(food) || 1), status: 'ok' });
  await editItem(mealId, food, { count: 0 });
  photoItems.filter(i => i.food === food).forEach(i => { i.food = to; i.sure = true; });
  drawBoxes();
  if (!$('photo').hidden) $('camStatus').textContent = '已改正並加入飲食日記';
  toast(`已改成${FOODS[to].name}並計入`);
}
const fixSelect = key => `<select class="fix" data-fix="${key}" aria-label="改成其他食物"><option value="">改成…</option>${Object.entries(FOODS).filter(([k]) => k !== key.split('|')[1]).map(([k, f]) => `<option value="${k}">${f.name}</option>`).join('')}</select>`;
const bindFix = el => el.querySelectorAll('[data-fix]').forEach(s => { s.onchange = () => { const [id, food] = s.dataset.fix.split('|'); if (s.value) fixFood(id, food, s.value); }; });

// ---------- 修改紀錄（辨識頁與日記共用）----------
async function editItem(mealId, food, change, fromScan) {
  const res = await api('/api/meals/' + mealId, { food, ...change }, 'PATCH');
  if (!res.success) return toast(res.error);
  if (res.day.date === todayStr()) today = res.day;
  if (fromScan || session.mealId === mealId) {
    const m = res.day.meals.find(x => x.id === mealId);
    if (m) applySession(m); else { session.mealId = null; session.meal = null; session.recorded = {}; }
    renderScan();
  }
  if ($('view-diary').classList.contains('active') && res.day.date === dayDate) renderDay(res.day);
}

// ---------- 飲食日記：當天即時紀錄 ----------
async function openDay(date) {
  if (date > todayStr()) date = todayStr();
  dayDate = date;
  const data = await api('/api/day?date=' + date);
  if (data.date !== dayDate) return;
  if (date === todayStr()) today = data;
  renderDay(data);
}
function renderDay(d) {
  lastDay = d;
  const dt = parseDate(d.date);
  $('dayPicker').value = d.date;
  $('dayPicker').max = todayStr();
  $('dayNext').disabled = d.date >= todayStr();
  $('dayTitle').textContent = `${dt.getMonth() + 1} 月 ${dt.getDate()} 日`;
  $('dayWeekday').textContent = `${dt.getFullYear()}・${d.date === todayStr() ? '今天・' : ''}星期${WEEKDAYS[dt.getDay()]}`;
  $('diaryTitle').textContent = d.date === todayStr() ? '今天吃了什麼' : `${dt.getMonth() + 1}/${dt.getDate()} 吃了什麼`;
  const n = d.meals.reduce((a, m) => a + m.items.length, 0);
  $('diaryHint').textContent = n ? `${d.meals.length} 次紀錄・${n} 項食物${d.pending ? `・${d.pending} 項待確認（未計入）` : ''}` : '尚無紀錄';

  // 圓環：當日熱量 / 目標
  const t = d.total, tg = d.targets;
  const C = 2 * Math.PI * 50, ratio = Math.min(1, t.kcal / tg.kcal);
  $('ringFg').setAttribute('stroke-dasharray', `${ratio * C} ${C}`);
  $('ringFg').classList.toggle('over', t.kcal > tg.kcal);
  $('dayKcal').textContent = thou(t.kcal);
  $('dayTarget').innerHTML = `目標 ${thou(tg.kcal)} kcal<br>${t.kcal > tg.kcal ? `超過 ${thou(t.kcal - tg.kcal)}` : `還可攝取 ${thou(tg.kcal - t.kcal)}`}`;

  // 當日營養素 vs 目標
  $('dayMacros').innerHTML = ['carb', 'protein', 'fat', 'sugar', 'sodium'].map(k => {
    const v = t[k], target = tg[k];
    const max = Array.isArray(target) ? target[1] : target;
    const label = Array.isArray(target) ? `建議 ${target[0]}–${target[1]}` : `上限 ${target}`;
    const miss = d.missing[k] ? `（${d.missing[k].join('、')}缺資料）` : '';
    return `<div class="mb-row" style="--c:${NUT[k][2]}" title="${miss}">
      <div class="mb-head"><span><i></i>${NUT[k][0]}</span><span class="val">${fmt(v)} <small>/ ${label} ${NUT[k][1]}${miss ? ' *' : ''}</small></span></div>
      <div class="mb-track"><div class="${v > max ? 'over' : ''}" style="width:${Math.min(100, v / max * 100)}%"></div></div></div>`;
  }).join('');

  // 當天每一餐的食物
  $('diaryList').innerHTML = d.meals.length ? d.meals.map(m => `
    <div class="meal-block">
      <div class="meal-block-head">
        <span class="mt-ic">${ic(MEAL_IC[m.meal_type])}</span>
        <select data-type="${m.id}" title="改餐別">${['早餐', '午餐', '晚餐', '點心'].map(x => `<option ${x === m.meal_type ? 'selected' : ''}>${x}</option>`).join('')}</select>
        <span class="meta"><span>${m.time}</span><i>・</i><span>${SOURCE[m.source] || m.source}</span></span>
        <span class="mk">${m.total.kcal} kcal</span>
        <button class="del" data-delmeal="${m.id}" title="刪除這一餐" aria-label="刪除這一餐">${ic('trash')}</button>
      </div>
      ${m.items.map(it => foodRow(m.id, it)).join('')}
    </div>`).join('')
    : `<div class="diary-empty"><div class="scan-ic">${ic('diary')}</div>這天還沒有紀錄</div>`;
  const L = $('diaryList');
  L.querySelectorAll('[data-type]').forEach(s => s.onchange = async () => {
    const res = await api('/api/meals/' + s.dataset.type, { meal_type: s.value }, 'PATCH'); renderDay(res.day);
  });
  L.querySelectorAll('[data-delmeal]').forEach(b => b.onclick = async () => {
    if (!confirm('確定要刪除這一餐的紀錄嗎？')) return;
    const res = await api('/api/meals/' + b.dataset.delmeal, {}, 'DELETE');
    if (session.mealId === b.dataset.delmeal) session = newSession();
    renderDay(res.day);
  });
  L.querySelectorAll('[data-inc]').forEach(b => b.onclick = () => {
    const [id, food, c] = b.dataset.inc.split('|'); editItem(id, food, { count: +c });
  });
  bindFix(L);
  L.querySelectorAll('[data-ok]').forEach(b => b.onclick = () => { const [id, food] = b.dataset.ok.split('|'); editItem(id, food, { status: 'ok' }); });
  L.querySelectorAll('[data-rm]').forEach(b => b.onclick = () => { const [id, food] = b.dataset.rm.split('|'); editItem(id, food, { count: 0 }); });

  renderAlerts(d.alerts);
}
function foodRow(mealId, it) {
  const f = FOODS[it.food], ok = it.status === 'ok', key = `${mealId}|${it.food}`;
  return `<div class="food-row ${ok ? '' : 'pending'}">
    <img class="food-img" src="${f.img}" alt="">
    <div class="fn"><b>${f.name}<small>${it.count}${f.unit}・約 ${f.weight_g * it.count} g</small></b>${nutChips(it.nutrition)}</div>
    <div class="stepper-mini"><button data-inc="${key}|${it.count - 1}" aria-label="少一${f.unit}">${ic('minus')}</button><span>${it.count} ${f.unit}</span><button data-inc="${key}|${it.count + 1}" aria-label="多一${f.unit}">${ic('plus')}</button></div>
    <div class="fk"><b>${it.nutrition.kcal}</b><small>kcal</small></div>
    ${ok ? '' : `<div class="pend-acts"><span>信心不足${it.conf ? `（${Math.round(it.conf * 100)}%）` : ''}・未計入</span>
      <button class="mini-btn ok" data-ok="${key}">確認</button><button class="mini-btn" data-rm="${key}">刪除</button>${fixSelect(key)}</div>`}
  </div>`;
}
async function addManual() {
  const res = await api('/api/meals', { date: dayDate, meal_type: $('addType').value, items: [{ food: $('addFood').value, count: 1 }] });
  if (!res.success) return toast(res.error);
  toast(`已補記 ${FOODS[$('addFood').value].name}`);
  renderDay(res.day);
}

function renderAlerts(alerts) {
  const modes = ['一般'];
  if (PROFILE.diabetes.enabled) modes.push('糖尿病');
  if (PROFILE.kidney.enabled) modes.push('腎臟病');
  $('alertMode').textContent = modes.join('・');
  const LV = { normal: [ic('check'), '正常'], caution: [ic('info'), '注意'], warn: [ic('alert'), '警示'] };
  $('alertList').innerHTML = alerts.map(a => `<div class="alert ${a.level}">
    <span class="ai">${LV[a.level][0]}</span>
    <div class="at">${LV[a.level][1]}｜${a.title}<span class="area">${a.area}</span></div>
    <div class="tx">${a.text}</div>
    ${a.advice ? `<div class="adv">${a.advice}</div>` : ''}</div>`).join('');
}

// ---------- 飲食歷史回顧：長期趨勢與分析（不重複列出食物清單）----------
let lastReview = null;
async function renderReview() {
  const r = await api('/api/review?end=' + dayDate);
  lastReview = r;
  $('view-week').classList.toggle('is-empty', !!r.empty);
  if (r.empty) {
    $('kpiRow').innerHTML = `<div class="review-empty">${r.insights[0].text}</div>`;
    return;
  }
  const tg = r.targets.kcal, over = r.over_days.length;
  const wd = s => `${md(s)} 週${WEEKDAYS[parseDate(s).getDay()]}`;
  // 上方四個數據卡片：標題＋狀態 / 數值 / 輔助資訊，四張結構相同
  const pct = v => Math.round(v / tg * 100);
  const st = v => v > tg * 1.1 ? ['warn', '偏高'] : v < tg * 0.9 ? ['caution', '偏低'] : ['normal', '達標'];
  const gap = r.kcal_gap;
  $('kpiRow').innerHTML = [
    ['本週平均熱量', thou(r.avg.kcal), 'kcal', gap ? `比目標${gap > 0 ? '多' : '少'} ${thou(Math.abs(gap))} kcal` : '與目標相同', st(r.avg.kcal), r.today_excluded ? '今天尚未結束，不列入平均、最高與最低' : ''],
    ['最高熱量', thou(r.max_day.kcal), 'kcal', `${wd(r.max_day.date)}・達 ${pct(r.max_day.kcal)}%`, st(r.max_day.kcal), ''],
    ['最低熱量', thou(r.min_day.kcal), 'kcal', `${wd(r.min_day.date)}・達 ${pct(r.min_day.kcal)}%`, st(r.min_day.kcal), ''],
    ['飲食均衡狀態', r.balance.label, '', `熱量偏高 ${over} / ${r.recorded_days} 天`, r.balance.level === 'normal' ? ['normal', '良好'] : r.balance.level === 'caution' ? ['caution', '留意'] : ['warn', '需調整'], r.balance.text],
  ].map(([k, v, u, e, [lv, tag], t]) => `<div class="kpi" title="${t}"><span class="kt">${k}</span><span class="ks ${lv}">${tag}</span>
    <b>${v}${u ? `<small>${u}</small>` : ''}</b><em>${e}</em></div>`).join('');

  $('nutriTarget').innerHTML = r.nutrients.map(x => {
    const top = Math.max(x.avg, x.max || 0) * 1.25 || 1;
    const zl = (x.min || 0) / top * 100, zr = (x.max || 0) / top * 100;
    const rng = x.min ? `${x.min}–${x.max}` : `≤ ${thou(x.max)}`;
    return `<div class="nt" style="--c:${NUT[x.key][2]}"><span class="nl"><i></i>${x.label}</span>
      <div class="nt-track"><div class="zone" style="left:${zl}%;width:${zr - zl}%"></div>
        <div class="dot" style="left:${Math.min(100, x.avg / top * 100)}%"></div></div>
      <span class="nv ${x.state}">${fmt(x.avg)}<small> / ${rng} ${x.unit}</small></span></div>`;
  }).join('');

  const gsum = r.groups.reduce((a, g) => a + g.count, 0) || 1;
  $('habits').innerHTML = `
    <div class="hb"><h4>最常吃的食物</h4>
      <div class="top-foods">${r.top_foods.map(t => `<div class="top-food"><img src="${FOODS[t.food].img}" alt=""><b>${t.name}</b><small>${t.count} 餐</small></div>`).join('')}</div></div>
    <div class="hb"><h4>熱量來自哪類食物</h4>
      <div class="group-bar">${r.groups.map(g => `<div style="width:${g.count / gsum * 100}%;background:${GROUP_C[g.group] || '#ccc'}"></div>`).join('')}</div>
      <div class="group-legend">${r.groups.map(g => `<span style="--c:${GROUP_C[g.group] || '#ccc'}">${g.group} ${Math.round(g.count / gsum * 100)}%</span>`).join('')}</div></div>
    <div class="hb"><h4>熱量偏高的日子</h4>
      <div class="over-days">${over ? r.over_days.map(o => `<span>${wd(o.date)} <b>${thou(o.kcal)}</b></span>`).join('') : '這週沒有'}</div></div>`;
  $('insights').innerHTML = r.insights.map(i => `<li class="${i.level}"><b>${i.title}</b><span>${i.text}</span></li>`).join('');
  layoutReview();
}

// 依目前畫面大小重畫圖表，並讓「飲食習慣」「AI 個人化建議」完整放進畫面（不用捲動）
function layoutReview() {
  const view = $('view-week');
  view.classList.remove('grow');
  const secs = [...view.querySelectorAll('.s-habit')];
  const over = sec => { const b = sec.lastElementChild; return b.offsetParent && b.scrollHeight > b.clientHeight + 1; };
  secs.forEach(x => { x.dataset.density = 0; });
  const groups = isMobile() ? [secs] : secs.map(x => [x]);     // 手機兩區共用一個畫面，一起調整；電腦各自調整
  groups.forEach(g => { for (let d = 1; d <= 4 && g.some(over); d++) g.forEach(x => { x.dataset.density = d; }); });
  if (secs.some(over)) view.classList.add('grow');       // 螢幕真的太矮時才讓頁面變長，內容不會被切掉
  renderCharts(lastReview);
}

function svgSize(el) { return { W: Math.max(200, el.clientWidth), H: Math.max(80, el.clientHeight) }; }
// 取整數級距的縱軸（約 4–6 格）：100、200、250、500、1000…
function niceScale(maxVal) {
  const raw = maxVal / 5;
  const mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw);
  return { step, max: Math.ceil(maxVal / step) * step };
}
// 圖表互動：滑鼠移過、手指點一下，顯示那一天的數值與和目標的差距
function chartHover(box, days, xs, W, tg) {
  const tip = document.createElement('div');
  tip.className = 'chart-tip'; tip.hidden = true;
  const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
  line.setAttribute('class', 'cursor'); line.setAttribute('y1', 20); line.setAttribute('y2', box.clientHeight - 20);
  box.querySelector('svg').prepend(line);
  box.append(tip);
  const show = e => {
    const px = e.clientX - box.getBoundingClientRect().left;
    let i = 0; xs.forEach((x, k) => { if (Math.abs(x - px) < Math.abs(xs[i] - px)) i = k; });
    const d = days[i], diff = d.kcal == null ? 0 : d.kcal - tg;
    tip.innerHTML = `<span>${md(d.date)} 週${d.weekday}${d.partial ? '・進行中' : ''}</span><b>${d.kcal == null ? '無紀錄' : thou(d.kcal) + ' kcal'}</b>${d.kcal == null ? '' : `<span>${diff > 0 ? '高於' : '低於'}目標 ${thou(Math.abs(diff))}</span>`}`;
    tip.hidden = false;
    line.setAttribute('x1', xs[i]); line.setAttribute('x2', xs[i]); line.classList.add('on');
    tip.style.left = Math.max(0, Math.min(W - tip.offsetWidth, xs[i] + (xs[i] > W / 2 ? -tip.offsetWidth - 12 : 12))) + 'px';
  };
  const hide = () => { tip.hidden = true; line.classList.remove('on'); };
  box.onpointermove = box.onpointerdown = show;
  box.onpointerleave = e => { if (e.pointerType === 'mouse') hide(); };
}
function renderCharts(r) {
  if (!$('lineChart').offsetParent) return;
  const tg = r.targets.kcal;
  // 兩張圖共用同一個縱軸刻度，才能直接比較
  const { max: yMax, step: yStep } = niceScale(Math.max(tg * 1.15, ...r.trend.map(d => d.kcal || 0)));
  const yAxis = (P, W, y) => {
    let s = `<text x="${P.l - 6}" y="${P.t - 9}" text-anchor="end">kcal</text>`;
    for (let t = 0; t <= yMax + 1e-6; t += yStep) {
      s += `<line x1="${P.l}" x2="${W - P.r}" y1="${y(t)}" y2="${y(t)}" stroke="${t === 0 ? '#CDBFB6' : '#EFE2D8'}" stroke-width="${t === 0 ? 1.2 : 1}"/>
            <text x="${P.l - 6}" y="${y(t) + 3.5}" text-anchor="end">${thou(t)}</text>`;
    }
    return s;
  };
  const targetLine = (P, W, y) => `<line x1="${P.l}" x2="${W - P.r}" y1="${y(tg)}" y2="${y(tg)}" stroke="var(--leaf)" stroke-dasharray="6 4" stroke-width="1.6"/>`;

  // ── 折線圖：近 28 天每日熱量。沒有紀錄的日子不連線；另畫 7 日移動平均看趨勢 ──
  {
    const el = $('lineChart');
    el.innerHTML = `<div class="legend">
      <span><i class="lg-line" style="--c:var(--coral)"></i>每日熱量</span>
      <span><i class="lg-line thick" style="--c:#8A5A44"></i>7 日平均</span>
      <span><i class="lg-dash"></i>目標 ${thou(tg)}</span>
      <span><i class="lg-dot" style="--c:var(--red)"></i>超過 10%</span></div><div class="plot"></div>`;
    const box = el.querySelector('.plot'), { W, H } = svgSize(box);
    const P = { l: 42, r: 12, t: 20, b: 20 }, n = r.trend.length;
    const x = i => P.l + (i + 0.5) * (W - P.l - P.r) / n;
    const y = v => P.t + (1 - v / yMax) * (H - P.t - P.b);
    const vals = r.trend.map(d => d.kcal);
    const seg = arr => { let p = '', open = false; arr.forEach((v, i) => { if (v == null) { open = false; return; } p += (open ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1); open = true; }); return p; };
    // 7 日移動平均：視窗內至少 4 天有紀錄才計算，且不含進行中的今天
    const ma = vals.map((_, i) => {
      const win = r.trend.slice(Math.max(0, i - 6), i + 1).filter(d => d.kcal != null && !d.partial).map(d => d.kcal);
      return i >= 6 && win.length >= 4 ? win.reduce((a, b) => a + b, 0) / win.length : null;
    });
    const wk0 = x(n - 7) - (W - P.l - P.r) / n / 2;
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="近 28 天每日熱量折線圖">
      <rect x="${wk0}" y="${P.t}" width="${W - P.r - wk0}" height="${H - P.t - P.b}" fill="#FDEBE1" opacity=".7"/>
      <text x="${(wk0 + W - P.r) / 2}" y="${P.t - 7}" text-anchor="middle">本週</text>
      ${yAxis(P, W, y)}${targetLine(P, W, y)}
      <path d="${seg(vals)}" fill="none" stroke="var(--coral)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <path d="${seg(ma)}" fill="none" stroke="#8A5A44" stroke-width="2.6" stroke-linejoin="round" stroke-linecap="round" opacity=".85"/>
      ${vals.map((v, i) => { const d = r.trend[i], pt = d.partial; return v == null ? '' : `<circle cx="${x(i)}" cy="${y(v)}" r="${pt ? 3.5 : 3}" fill="${pt ? '#fff' : v > tg * 1.1 ? 'var(--red)' : 'var(--coral)'}" stroke="${pt ? 'var(--coral)' : '#fff'}" stroke-width="${pt ? 1.6 : 1.2}"></circle>`; }).join('')}
      ${r.trend.map((d, i) => (n - 1 - i) % 7 === 0 ? `<line x1="${x(i)}" x2="${x(i)}" y1="${H - P.b}" y2="${H - P.b + 4}" stroke="#CDBFB6"/><text x="${Math.min(x(i), W - 16)}" y="${H - 4}" text-anchor="middle">${md(d.date)}</text>` : '').join('')}
    </svg>`;
    chartHover(box, r.trend, r.trend.map((_, i) => x(i)), W, tg);
  }

  // ── 長條圖：本週 7 天每日熱量比較 ──
  {
    const el = $('barChart');
    const has = { red: r.week.some(d => !d.partial && d.kcal > tg * 1.1), low: r.week.some(d => !d.partial && d.kcal != null && d.kcal < tg * 0.5), now: r.week.some(d => d.partial) };
    el.innerHTML = `<div class="legend">
      <span><i class="lg-sq" style="--c:var(--coral)"></i>每日熱量</span>
      ${has.red ? '<span><i class="lg-sq" style="--c:var(--red)"></i>超過 10%</span>' : ''}
      ${has.low ? '<span><i class="lg-sq" style="--c:var(--amber)"></i>低於 50%</span>' : ''}
      ${has.now ? '<span><i class="lg-sq hatch"></i>今天（進行中）</span>' : ''}
      <span><i class="lg-dash"></i>目標 ${thou(tg)}</span></div><div class="plot"></div>`;
    const box = el.querySelector('.plot'), { W, H } = svgSize(box);
    const P = { l: 42, r: 8, t: 20, b: 32 }, bw = (W - P.l - P.r) / 7;
    const y = v => P.t + (1 - v / yMax) * (H - P.t - P.b);
    const pos = r.week.map((d, i) => { const w = Math.min(bw * 0.58, 46), bx = P.l + i * bw + (bw - w) / 2; return { d, w, bx, cx: bx + w / 2 }; });
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="本週每日熱量長條圖">
      <defs><pattern id="hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill="#F7C9B3"/><line x1="0" y1="0" x2="0" y2="6" stroke="#E8835A" stroke-width="2.4"/></pattern></defs>
      ${yAxis(P, W, y)}
      ${pos.map(({ d, w, bx }) => d.kcal == null ? '' : `<rect class="bar" x="${bx}" y="${y(d.kcal)}" width="${w}" height="${y(0) - y(d.kcal)}" fill="${d.partial ? 'url(#hatch)' : d.kcal > tg * 1.1 ? 'var(--red)' : d.kcal < tg * 0.5 ? 'var(--amber)' : 'var(--coral)'}"></rect>`).join('')}
      ${targetLine(P, W, y)}
      ${pos.map(({ d, cx }) => `${d.kcal == null ? `<text x="${cx}" y="${H - P.b - 6}" text-anchor="middle">無紀錄</text>`
        : `<text x="${cx}" y="${y(d.kcal) - 5}" text-anchor="middle" class="lbl-strong halo">${thou(d.kcal)}</text>`}
        <text x="${cx}" y="${H - P.b + 14}" text-anchor="middle" class="${d.partial ? 'lbl-strong' : ''}">${md(d.date)}</text>
        <text x="${cx}" y="${H - P.b + 27}" text-anchor="middle">${d.partial ? '今天' : '週' + d.weekday}</text>`).join('')}
    </svg>`;
    chartHover(box, r.week, pos.map(p => p.cx), W, tg);
  }

  // ── 圓環圖：本週熱量來源的營養素比例 ──
  {
    const pct = r.macro_pct;
    const ranges = { carb: PROFILE.carb_pct, protein: PROFILE.protein_pct, fat: PROFILE.fat_pct };
    const C = 2 * Math.PI * 40;
    let off = 0;
    const segs = ['carb', 'protein', 'fat'].map(k => {
      const len = pct[k] / 100 * C;
      const s = `<circle cx="50" cy="50" r="40" fill="none" stroke="${NUT[k][2]}" stroke-width="17" stroke-dasharray="${Math.max(0, len - 1.5)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 50 50)"/>`;
      off += len; return s;
    }).join('');
    $('pieChart').innerHTML = `<svg viewBox="0 0 100 100" role="img" aria-label="營養素熱量比例">${segs}</svg>
      <div class="pie-legend">${['carb', 'protein', 'fat'].map(k => {
        const hi = pct[k] > ranges[k][1], lo = pct[k] < ranges[k][0];
        return `<div class="${hi || lo ? 'off' : ''}" style="--c:${NUT[k][2]}"><i></i><b>${NUT[k][0]} ${pct[k]}%</b><small>${hi ? '偏高・' : lo ? '偏低・' : '建議 '}${ranges[k][0]}–${ranges[k][1]}%</small></div>`;
      }).join('')}</div>`;
  }
}

// ---------- 我的：個人資料 ----------
function paintAvatar(el, name, avatar) {
  el.style.backgroundImage = avatar ? `url("${avatar}")` : '';
  el.textContent = avatar ? '' : [...(name || '?').trim()].slice(-1)[0] || '?';
}
function renderUser() {
  const u = PROFILE.user;
  document.querySelectorAll('[data-user-name]').forEach(el => { el.textContent = u.name; });
  document.querySelectorAll('[data-avatar]').forEach(el => paintAvatar(el, u.name, u.avatar));
  paintAvatar($('meAvatar'), u.name, u.avatar);
  const unit = { age: ' 歲', height: ' cm', weight: ' kg' };
  document.querySelectorAll('[data-me]').forEach(el => {
    const v = u[el.dataset.me];
    el.textContent = v ? v + (unit[el.dataset.me] || '') : '未填寫';
    el.classList.toggle('blank', !v);
  });
}
function editMe(on) {
  const f = $('meForm'), u = PROFILE.user;
  f.classList.toggle('editing', on);
  if (on) ['name', 'gender', 'age', 'height', 'weight'].forEach(k => { f.elements[k].value = u[k] ?? ''; });
  renderUser();
}
async function saveUser(change) {
  const res = await api('/api/user', { ...PROFILE.user, ...change });
  if (!res.success) { toast(res.error); return false; }
  PROFILE = res.profile;
  renderUser();
  return true;
}
async function saveMe() {
  const f = $('meForm').elements;
  const change = { name: f.name.value, gender: f.gender.value, age: f.age.value, height: f.height.value, weight: f.weight.value };
  if (await saveUser(change)) { editMe(false); toast('個人資料已儲存'); }
}
function readAvatar(file) {      // 裁成正方形縮圖再存，不保存原始照片
  const img = new Image();
  img.onload = async () => {
    const c = document.createElement('canvas'), s = Math.min(img.width, img.height);
    c.width = c.height = 256;
    c.getContext('2d').drawImage(img, (img.width - s) / 2, (img.height - s) / 2, s, s, 0, 0, 256, 256);
    URL.revokeObjectURL(img.src);
    if (await saveUser({ avatar: c.toDataURL('image/jpeg', 0.85) })) toast('頭像已更新');
  };
  img.onerror = () => toast('無法讀取這張圖片');
  img.src = URL.createObjectURL(file);
  $('avatarInput').value = '';
}

// ---------- 個人目標 ----------
function openProfile() {
  const f = $('profileForm'), p = PROFILE;
  f.kcal_target.value = p.kcal_target;
  f.dm_enabled.checked = p.diabetes.enabled;
  ['carb_per_meal', 'carb_per_day', 'sugar_per_day'].forEach(k => { f[k].value = p.diabetes[k] ?? ''; });
  f.ck_enabled.checked = p.kidney.enabled;
  ['protein_per_day', 'sodium_per_day', 'potassium_per_day', 'phosphorus_per_day'].forEach(k => { f[k].value = p.kidney[k] ?? ''; });
  $('targetSource').textContent = TARGET_SRC;
  syncCondUi();
  $('profileModal').returnValue = '';
  $('profileModal').showModal();
}
function syncCondUi() {
  const f = $('profileForm');
  f.querySelectorAll('.cond')[0].classList.toggle('off', !f.dm_enabled.checked);
  f.querySelectorAll('.cond')[1].classList.toggle('off', !f.ck_enabled.checked);
}
async function saveProfile() {
  if ($('profileModal').returnValue !== 'save') return;
  const f = $('profileForm');
  const v = k => f[k].value === '' ? null : +f[k].value;
  const res = await api('/api/profile', {
    kcal_target: v('kcal_target'),
    diabetes: { enabled: f.dm_enabled.checked, carb_per_meal: v('carb_per_meal'), carb_per_day: v('carb_per_day'), sugar_per_day: v('sugar_per_day') },
    kidney: { enabled: f.ck_enabled.checked, protein_per_day: v('protein_per_day'), sodium_per_day: v('sodium_per_day'),
              potassium_per_day: v('potassium_per_day'), phosphorus_per_day: v('phosphorus_per_day') }
  });
  PROFILE = res.profile;
  renderUser();
  toast('個人目標已更新');
  refreshToday();
  if ($('view-diary').classList.contains('active')) openDay(dayDate);
  if ($('view-week').classList.contains('active')) renderReview();
}

// ---------- 營養資料表 ----------
function renderDataTable() {
  const cols = ['kcal', 'carb', 'protein', 'fat', 'sugar', 'sodium', 'potassium', 'phosphorus'];
  const head = ['熱量 kcal', '碳水 g', '蛋白質 g', '脂肪 g', '糖 g', '鈉 mg', '鉀 mg', '磷 mg'];
  $('dataTable').innerHTML = `<thead><tr><th>食物</th><th>單位份量</th>${head.map(h => `<th>${h}</th>`).join('')}<th>資料來源</th></tr></thead><tbody>` +
    Object.values(FOODS).map(f => `<tr>
      <td><span class="fname"><img src="${f.img}" alt="">${f.name}</span></td>
      <td class="wt">1 ${f.unit}・${f.weight_g} g${f.weight_note.includes('估計') ? '<span class="est">重量為估計</span>' : ''}</td>
      ${cols.map((k, i) => `<td data-l="${head[i]}" class="${f[k] == null ? 'na' : f.ref_fields.includes(k) ? 'ref' : ''}">${f[k] == null ? '資料不足' : f[k]}</td>`).join('')}
      <td class="src">${f.source}${f.ref_source ? `；＊${f.ref_source}` : ''}<br><a href="${f.source_url}" target="_blank" rel="noopener">查看來源</a>・${f.weight_note}</td>
    </tr>`).join('') + '</tbody>';
}

function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(t._h);
  t._h = setTimeout(() => t.classList.remove('show'), 2600);
}
