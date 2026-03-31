/* =============================================================
   ごはんログ - ダイエット管理PWA
   app.js: アプリケーションロジック
============================================================= */

/* =============================================================
   セクション1: 定数・設定
============================================================= */

const APP_VERSION = '1.0.0';

// localStorage キー
const LS_KEYS = {
  GAS_URL: 'gohanlog_gas_url',
  USER_PROFILE: 'gohanlog_user_profile',
};

// 食事スロット定義
const MEAL_SLOTS = {
  breakfast: { label: '朝食', icon: '\uD83C\uDF05', order: 0 },
  lunch:     { label: '昼食', icon: '\u2600\uFE0F', order: 1 },
  dinner:    { label: '夕食', icon: '\uD83C\uDF19', order: 2 },
  snack:     { label: '間食', icon: '\uD83C\uDF6A', order: 3 },
};

// 活動量係数
const ACTIVITY_LEVELS = {
  sedentary:  { label: '低い', factor: 1.2 },
  light:      { label: 'やや低い', factor: 1.375 },
  moderate:   { label: '普通', factor: 1.55 },
  active:     { label: '高い', factor: 1.725 },
  veryActive: { label: '非常に高い', factor: 1.9 },
};

// デフォルトPFC比率
const DEFAULT_PFC_RATIO = { protein: 0.15, fat: 0.25, carbs: 0.60 };

// APIタイムアウト
const API_TIMEOUT_MS = 60000;

// デフォルトプロフィール
const DEFAULT_PROFILE = {
  gender: 'female',
  age: 30,
  height: 160,
  weight: 60,
  activity: 'moderate',
  goalWeight: 55,
  goalMonths: 6,
  targetCalories: 1800,
  targetProtein: 68,
  targetFat: 50,
  targetCarbs: 270,
};

/* =============================================================
   セクション2: IndexedDB初期化 (Dexie)
============================================================= */

const db = new Dexie('GohanLogDB');
db.version(1).stores({
  meals:         '++id, date, mealSlot, dishName, calories, protein, fat, carbs, confirmedAt',
  bodyRecords:   '++id, &date, weight, bodyFat',
  myFoods:       '++id, &dishName, calories, protein, fat, carbs, source, updatedAt',
  adviceHistory: '++id, &date, adviceText, createdAt',
});

/* =============================================================
   セクション3: ユーティリティ
============================================================= */

// 操作ログ（メモリのみ、最大100件、リロードで消える）
const opLog = [];
const OP_LOG_MAX = 100;
function addLog(entry) {
  const now = new Date();
  const ts = [now.getHours(), now.getMinutes(), now.getSeconds()]
    .map(v => String(v).padStart(2, '0')).join(':');
  opLog.push(`${ts} ${entry}`);
  if (opLog.length > OP_LOG_MAX) opLog.shift();
}

// トースト通知
let toastTimer = null;
function showToast(message, type = 'info', duration = 3000) {
  if (type === 'error') addLog(`[TOAST] ${message}`);
  const el = document.getElementById('toast');
  el.textContent = message;
  el.className = 'show' + (type === 'error' ? ' error' : type === 'success' ? ' success' : '');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, duration);
}

// 日付フォーマット
function formatDate(date) {
  const d = new Date(date);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土'];
function formatDateJP(date) {
  const d = new Date(date);
  return `${d.getMonth() + 1}月${d.getDate()}日（${WEEKDAYS[d.getDay()]}）`;
}

// 今日かどうか判定
function isToday(dateStr) {
  return dateStr === formatDate(new Date());
}

// スピナー
function showSpinner(text = '') {
  document.getElementById('spinner-text').textContent = text;
  document.getElementById('spinner-overlay').classList.remove('hidden');
}
function hideSpinner() {
  document.getElementById('spinner-overlay').classList.add('hidden');
}

// 画像をBase64に変換（Canvasリサイズ→失敗時は直接読み取りフォールバック）
function imageToBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = (e) => {
      const dataUrl = e.target.result;
      const rawBase64 = dataUrl.split(',')[1];

      // Canvasリサイズを試みる
      const img = new Image();
      img.onload = () => {
        try {
          const MAX = 800;
          let w = img.width, h = img.height;
          if (w > MAX || h > MAX) {
            if (w > h) { h = Math.round(h * MAX / w); w = MAX; }
            else { w = Math.round(w * MAX / h); h = MAX; }
          }
          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          canvas.getContext('2d').drawImage(img, 0, 0, w, h);
          const resizedUrl = canvas.toDataURL('image/jpeg', 0.8);
          resolve(resizedUrl.split(',')[1]);
        } catch (canvasErr) {
          // Canvasリサイズ失敗 → FileReaderの生データをそのまま返す
          console.warn('Canvasリサイズ失敗、直接Base64を使用:', canvasErr);
          resolve(rawBase64);
        }
      };
      img.onerror = () => {
        // Image読み込み失敗 → FileReaderの生データをそのまま返す
        console.warn('Image読み込み失敗、直接Base64を使用');
        resolve(rawBase64);
      };
      img.src = dataUrl;
    };
    reader.onerror = (err) => reject(err);
    reader.readAsDataURL(file);
  });
}

// プロフィール読み込み
function loadProfile() {
  try {
    const raw = localStorage.getItem(LS_KEYS.USER_PROFILE);
    return raw ? { ...DEFAULT_PROFILE, ...JSON.parse(raw) } : { ...DEFAULT_PROFILE };
  } catch { return { ...DEFAULT_PROFILE }; }
}

// プロフィール保存
function saveProfile(profile) {
  localStorage.setItem(LS_KEYS.USER_PROFILE, JSON.stringify(profile));
}

// Mifflin-St Jeor式で基礎代謝を計算
function calcBMR(gender, weight, height, age) {
  if (gender === 'male') {
    return 10 * weight + 6.25 * height - 5 * age + 5;
  }
  return 10 * weight + 6.25 * height - 5 * age - 161;
}

// TDEE計算
function calcTDEE(bmr, activityLevel) {
  return bmr * (ACTIVITY_LEVELS[activityLevel]?.factor || 1.55);
}

// 目標カロリー計算（体重差÷期間→日次削減量）
function calcTargetCalories(tdee, currentWeight, goalWeight, goalMonths) {
  const weightDiff = currentWeight - goalWeight; // 正なら減量
  // 1kgの脂肪 = 約7200kcal
  const totalDeficit = weightDiff * 7200;
  const dailyDeficit = totalDeficit / (goalMonths * 30);
  const target = Math.round(tdee - dailyDeficit);
  // 最低1200kcalは確保
  return Math.max(target, 1200);
}

// 目標PFC(g)計算
function calcTargetPFC(targetCalories) {
  return {
    protein: Math.round(targetCalories * DEFAULT_PFC_RATIO.protein / 4),
    fat: Math.round(targetCalories * DEFAULT_PFC_RATIO.fat / 9),
    carbs: Math.round(targetCalories * DEFAULT_PFC_RATIO.carbs / 4),
  };
}

/* =============================================================
   セクション4: タブ切り替え
============================================================= */

let currentTab = 'home';

function switchTab(tabName) {
  currentTab = tabName;
  // タブコンテンツ切替
  document.querySelectorAll('.tab-content').forEach(el => el.classList.remove('active'));
  const target = document.getElementById(`tab-${tabName}`);
  if (target) target.classList.add('active');

  // ナビボタン切替
  document.querySelectorAll('.nav-btn').forEach(btn => btn.classList.remove('active'));
  document.querySelector(`.nav-btn[data-tab="${tabName}"]`)?.classList.add('active');

  // ダッシュボード遷移時にグラフ再描画
  if (tabName === 'dashboard') {
    renderPfcChart();
    renderWeightChart();
    checkExistingAdvice();
  }
}

/* =============================================================
   セクション5: ホームタブ
============================================================= */

// --- 5.1 日付管理 ---
let selectedDate = formatDate(new Date());

function updateDateDisplay() {
  const display = document.getElementById('date-display');
  if (isToday(selectedDate)) {
    display.textContent = `今日 ${formatDateJP(selectedDate)}`;
  } else {
    display.textContent = formatDateJP(selectedDate);
  }
}

function changeDate(offset) {
  const d = new Date(selectedDate);
  d.setDate(d.getDate() + offset);
  selectedDate = formatDate(d);
  updateDateDisplay();
  renderDailySummary();
  renderMealSlots();
  loadBodyRecord();
}

// --- 5.2 サマリー計算・表示 ---
async function renderDailySummary() {
  const profile = loadProfile();
  const meals = await db.meals.where('date').equals(selectedDate).toArray();

  let totalCal = 0, totalP = 0, totalF = 0, totalC = 0;
  meals.forEach(m => {
    totalCal += m.calories || 0;
    totalP += m.protein || 0;
    totalF += m.fat || 0;
    totalC += m.carbs || 0;
  });

  const targetCal = profile.targetCalories || 1800;
  const pct = targetCal > 0 ? Math.min((totalCal / targetCal) * 100, 150) : 0;
  const isOver = totalCal > targetCal;

  document.getElementById('total-cal').textContent = totalCal.toLocaleString();
  document.getElementById('target-cal').textContent = targetCal.toLocaleString();
  document.getElementById('remaining-cal').textContent =
    isOver ? `${(totalCal - targetCal).toLocaleString()} kcal 超過` : `残り ${(targetCal - totalCal).toLocaleString()} kcal`;
  document.getElementById('remaining-cal').className =
    `text-sm mb-1 ${isOver ? 'text-red-500 font-bold' : 'text-gray-500'}`;

  const progressEl = document.getElementById('cal-progress');
  progressEl.style.width = `${Math.min(pct, 100)}%`;
  progressEl.classList.toggle('over', isOver);

  document.getElementById('total-protein').textContent = `${Math.round(totalP)}g`;
  document.getElementById('total-fat').textContent = `${Math.round(totalF)}g`;
  document.getElementById('total-carbs').textContent = `${Math.round(totalC)}g`;
}

// --- 5.3 食事枠カード描画 ---
async function renderMealSlots() {
  const container = document.getElementById('meal-slots');
  const allMeals = await db.meals.where('date').equals(selectedDate).toArray();

  container.innerHTML = '';

  for (const [slot, info] of Object.entries(MEAL_SLOTS)) {
    const slotMeals = allMeals.filter(m => m.mealSlot === slot);
    const slotCal = slotMeals.reduce((s, m) => s + (m.calories || 0), 0);
    const hasItems = slotMeals.length > 0;

    const card = document.createElement('div');
    card.className = `meal-slot-card bg-white p-4 ${hasItems ? 'has-items' : ''}`;
    card.innerHTML = `
      <div class="flex items-center justify-between cursor-pointer tappable" data-slot="${slot}">
        <div class="flex items-center gap-2">
          <span class="text-xl">${info.icon}</span>
          <span class="font-bold text-gray-700">${info.label}</span>
        </div>
        <div class="text-right">
          <span class="text-sm font-semibold ${hasItems ? 'text-gray-700' : 'text-gray-400'}">
            ${hasItems ? slotCal.toLocaleString() + ' kcal' : 'タップして記録'}
          </span>
        </div>
      </div>
      ${hasItems ? `
        <div class="mt-2 space-y-1">
          ${slotMeals.map(m => `
            <div class="flex items-center justify-between text-sm py-1 border-t border-gray-100">
              <span class="text-gray-600">${escapeHtml(m.dishName)}</span>
              <div class="flex items-center gap-3">
                <span class="text-gray-500">${m.calories} kcal</span>
                <button class="text-red-400 hover:text-red-600 text-xs delete-meal-btn" data-id="${m.id}">削除</button>
              </div>
            </div>
          `).join('')}
        </div>
      ` : ''}
      <div class="meal-input-area" id="input-${slot}">
        <div class="mt-3 pt-3 border-t border-gray-100">
          <input type="text" class="meal-text-input w-full border rounded-lg px-3 py-2 text-sm mb-2 focus:border-emerald-500 focus:outline-none"
                 placeholder="料理名と量を入力（例：白ご飯200g、鶏むね肉150g、味噌汁）" data-slot="${slot}">
          <div class="flex gap-2 mb-2">
            <label class="flex-1 flex items-center justify-center gap-1 border border-gray-300 rounded-lg py-2 text-sm text-gray-600 cursor-pointer hover:bg-gray-50 transition">
              <span>写真で解析</span>
              <input type="file" accept="image/*" capture="environment" class="hidden photo-input" data-slot="${slot}">
            </label>
          </div>
          <div class="photo-preview-area hidden mb-2 relative inline-block" id="preview-${slot}">
            <img class="image-preview" id="preview-img-${slot}">
            <button class="photo-clear-btn absolute -top-2 -right-2 w-6 h-6 bg-white text-gray-700 rounded-full shadow text-xs font-bold leading-none border border-gray-300 flex items-center justify-center" data-slot="${slot}">&#x2715;</button>
          </div>
          <button class="estimate-btn w-full bg-emerald-500 text-white font-bold py-3 rounded-lg hover:bg-emerald-600 transition mb-2"
                  data-slot="${slot}">
            解析して記録
          </button>
          <div class="estimation-results" id="results-${slot}"></div>
          <div class="manual-input-form hidden" id="manual-${slot}">
            <p class="text-xs text-gray-500 mb-2">手動で栄養情報を入力：</p>
            <input type="text" class="manual-dish w-full border rounded-lg px-3 py-2 text-sm mb-1 focus:border-emerald-500 focus:outline-none"
                   placeholder="料理名">
            <div class="grid grid-cols-2 gap-2 mb-2">
              <input type="number" class="manual-cal border rounded-lg px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none" placeholder="カロリー (kcal)">
              <input type="number" class="manual-p border rounded-lg px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none" placeholder="P (g)">
              <input type="number" class="manual-f border rounded-lg px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none" placeholder="F (g)">
              <input type="number" class="manual-c border rounded-lg px-3 py-2 text-sm focus:border-emerald-500 focus:outline-none" placeholder="C (g)">
            </div>
            <button class="manual-save-btn w-full bg-gray-600 text-white font-bold py-2 rounded-lg hover:bg-gray-700 transition"
                    data-slot="${slot}">
              手動で保存
            </button>
          </div>
        </div>
      </div>
    `;
    container.appendChild(card);
  }

  // イベント委譲で各種ボタンのハンドラを設定
  setupMealSlotEvents(container);
}

// HTMLエスケープ
function escapeHtml(str) {
  const div = document.createElement('div');
  div.textContent = str;
  return div.innerHTML;
}

// 食事枠カードのイベント設定
function setupMealSlotEvents(container) {
  // アコーディオン開閉
  container.querySelectorAll('.tappable[data-slot]').forEach(el => {
    el.addEventListener('click', () => {
      const slot = el.dataset.slot;
      const area = document.getElementById(`input-${slot}`);
      area.classList.toggle('open');
    });
  });

  // 写真入力
  container.querySelectorAll('.photo-input').forEach(input => {
    input.addEventListener('change', async (e) => {
      const slot = input.dataset.slot;
      const file = e.target.files[0];
      if (!file) return;
      const previewArea = document.getElementById(`preview-${slot}`);
      const previewImg = document.getElementById(`preview-img-${slot}`);
      previewImg.src = URL.createObjectURL(file);
      previewArea.classList.remove('hidden');
    });
  });

  // 写真プレビュー削除
  container.querySelectorAll('.photo-clear-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const slot = btn.dataset.slot;
      const photoInput = document.querySelector(`.photo-input[data-slot="${slot}"]`);
      if (photoInput) photoInput.value = '';
      const previewImg = document.getElementById(`preview-img-${slot}`);
      if (previewImg) previewImg.src = '';
      const previewArea = document.getElementById(`preview-${slot}`);
      if (previewArea) previewArea.classList.add('hidden');
    });
  });

  // 解析ボタン
  container.querySelectorAll('.estimate-btn').forEach(btn => {
    btn.addEventListener('click', () => handleEstimate(btn.dataset.slot));
  });

  // 削除ボタン
  container.querySelectorAll('.delete-meal-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = Number(btn.dataset.id);
      await db.meals.delete(id);
      await renderMealSlots();
      await renderDailySummary();
      showToast('削除しました', 'success');
    });
  });

  // 手動保存ボタン
  container.querySelectorAll('.manual-save-btn').forEach(btn => {
    btn.addEventListener('click', () => handleManualSave(btn.dataset.slot));
  });
}

// --- 5.5 栄養推定フロー ---
async function handleEstimate(slot) {
  const textInput = document.querySelector(`.meal-text-input[data-slot="${slot}"]`);
  const text = textInput?.value.trim();
  const photoInput = document.querySelector(`.photo-input[data-slot="${slot}"]`);
  const hasPhoto = !!(photoInput?.files[0]);

  // テキストも写真もなければエラー
  if (!text && !hasPhoto) {
    showToast('料理名を入力するか、写真をアップロードしてください', 'error');
    return;
  }

  // テキストをカンマ・読点・スペースで分割（空ならゼロ件）
  const dishNames = text ? text.split(/[、,\s]+/).filter(s => s.trim()) : [];

  // myFoodsからキャッシュ検索
  const localResults = [];
  const unknownDishes = [];

  for (const name of dishNames) {
    const cached = await db.myFoods.where('dishName').equals(name).first();
    if (cached) {
      localResults.push({
        input_name: name,
        normalized_name: cached.dishName,
        calories_kcal: cached.calories,
        protein_g: cached.protein,
        fat_g: cached.fat,
        carbs_g: cached.carbs,
        confidence: 1.0,
        fromCache: true,
      });
    } else {
      unknownDishes.push(name);
    }
  }

  let apiResults = [];

  // 未知の料理がある、または写真のみの場合はAPI呼出
  const needsAPI = unknownDishes.length > 0 || (dishNames.length === 0 && hasPhoto);
  if (needsAPI) {
    // 写真データの取得
    let imageBase64 = null;
    let imageMimeType = null;
    if (hasPhoto) {
      try {
        imageBase64 = await imageToBase64(photoInput.files[0]);
        imageMimeType = photoInput.files[0].type || 'image/jpeg';
        console.log('[handleEstimate] imageToBase64成功, サイズ:', imageBase64?.length || 0);
        addLog(`[IMG] imageToBase64成功 サイズ=${imageBase64?.length || 0}`);
      } catch (err) {
        console.error('画像変換エラー:', err);
        addLog(`[ERROR] imageToBase64失敗: ${err.message || err}`);
        showToast('写真の読み込みに失敗しました。別の写真を試してください。', 'error');
        if (!text) return;
      }
    }

    // 写真のみでBase64取得に失敗した場合のガード
    if (!text && hasPhoto && !imageBase64) {
      showToast('写真の処理に失敗しました。', 'error');
      return;
    }

    const gasUrl = localStorage.getItem(LS_KEYS.GAS_URL);
    if (!gasUrl) {
      console.warn('[MOCK MODE] GAS URLが未設定です。モックデータを使用します。');
    }

    showSpinner('栄養データを検索中...');
    try {
      const payload = { text: unknownDishes.length > 0 ? unknownDishes.join('、') : '' };
      if (imageBase64) {
        payload.image = imageBase64;
        payload.imageMimeType = imageMimeType;
      }
      addLog(`[API] 栄養推定リクエスト送信 text=${payload.text || '(なし)'} hasImage=${!!payload.image}`);
      const result = await callNutritionAPI(payload);
      if (result && result.items) {
        apiResults = result.items;
        addLog(`[API] 栄養推定レスポンス受信 items=${result.items.length}件`);
      } else {
        addLog(`[API] 栄養推定レスポンス受信 items=0件 (空レスポンス)`);
      }
    } catch (err) {
      console.error('栄養推定エラー:', err);
      addLog(`[ERROR] 栄養推定失敗: ${err.message || err}`);
    } finally {
      hideSpinner();
    }
  }

  const allResults = [...localResults, ...apiResults];

  if (allResults.length === 0) {
    // E5: 手動入力フォーム表示
    showManualInput(slot);
    showToast('推定できませんでした。手動で入力してください。', 'error');
    return;
  }

  // 結果カード表示
  showEstimationResults(slot, allResults);
}

// 手動入力フォーム表示
function showManualInput(slot) {
  const manual = document.getElementById(`manual-${slot}`);
  if (manual) manual.classList.remove('hidden');
}

// 手動保存処理
async function handleManualSave(slot) {
  const form = document.getElementById(`manual-${slot}`);
  const dish = form.querySelector('.manual-dish').value.trim();
  const cal = parseFloat(form.querySelector('.manual-cal').value) || 0;
  const p = parseFloat(form.querySelector('.manual-p').value) || 0;
  const f = parseFloat(form.querySelector('.manual-f').value) || 0;
  const c = parseFloat(form.querySelector('.manual-c').value) || 0;

  if (!dish) {
    showToast('料理名を入力してください', 'error');
    return;
  }

  await db.meals.add({
    date: selectedDate,
    mealSlot: slot,
    dishName: dish,
    calories: cal,
    protein: p,
    fat: f,
    carbs: c,
    confirmedAt: new Date().toISOString(),
  });

  // myFoodsにもキャッシュ
  try {
    await db.myFoods.put({
      dishName: dish, calories: cal, protein: p, fat: f, carbs: c,
      source: 'manual', updatedAt: new Date().toISOString(),
    });
  } catch (e) { /* ユニーク制約エラーは無視 */ }

  form.classList.add('hidden');
  await renderMealSlots();
  await renderDailySummary();
  showToast(`${dish} を記録しました`, 'success');
}

// 推定結果カード表示
function showEstimationResults(slot, items) {
  const container = document.getElementById(`results-${slot}`);
  container.innerHTML = '';

  items.forEach((item, idx) => {
    const lowConf = (item.confidence || 1) < 0.7;
    const card = document.createElement('div');
    card.className = 'estimation-card bg-gray-50 p-3 mb-2';
    card.innerHTML = `
      <div class="flex items-center justify-between mb-2">
        <span class="font-semibold text-sm text-gray-700">${escapeHtml(item.normalized_name || item.input_name)}</span>
        ${item.fromCache ? '<span class="text-xs bg-blue-50 text-blue-600 px-2 py-0.5 rounded-full">マイ食品</span>' : ''}
        ${lowConf ? '<span class="confidence-warning">&#x26A0; 目安値</span>' : ''}
      </div>
      <div class="flex gap-1 mb-2 portion-btns"
           data-base-cal="${item.calories_kcal}" data-base-p="${item.protein_g}"
           data-base-f="${item.fat_g}" data-base-c="${item.carbs_g}">
        <button class="portion-btn flex-1 text-xs py-1 border border-gray-300 rounded-md text-gray-600 hover:bg-gray-100 transition" data-mult="0.5">0.5x</button>
        <button class="portion-btn flex-1 text-xs py-1 border border-emerald-500 rounded-md bg-emerald-500 text-white active" data-mult="1">1x</button>
        <button class="portion-btn flex-1 text-xs py-1 border border-gray-300 rounded-md text-gray-600 hover:bg-gray-100 transition" data-mult="1.5">1.5x</button>
        <button class="portion-btn flex-1 text-xs py-1 border border-gray-300 rounded-md text-gray-600 hover:bg-gray-100 transition" data-mult="2">2x</button>
      </div>
      <div class="grid grid-cols-4 gap-2 text-center text-xs mb-2">
        <div>
          <p class="text-gray-400">カロリー</p>
          <input type="number" class="editable-value est-cal" value="${Math.round(item.calories_kcal)}" data-idx="${idx}">
          <p class="text-gray-400">kcal</p>
        </div>
        <div>
          <p class="text-gray-400" style="color:var(--color-protein)">P</p>
          <input type="number" class="editable-value est-p" value="${Math.round(item.protein_g)}" data-idx="${idx}">
          <p class="text-gray-400">g</p>
        </div>
        <div>
          <p class="text-gray-400" style="color:var(--color-fat)">F</p>
          <input type="number" class="editable-value est-f" value="${Math.round(item.fat_g)}" data-idx="${idx}">
          <p class="text-gray-400">g</p>
        </div>
        <div>
          <p class="text-gray-400" style="color:var(--color-carbs)">C</p>
          <input type="number" class="editable-value est-c" value="${Math.round(item.carbs_g)}" data-idx="${idx}">
          <p class="text-gray-400">g</p>
        </div>
      </div>
      <div class="flex gap-2">
        <button class="flex-1 bg-emerald-500 text-white text-sm font-bold py-2 rounded-lg hover:bg-emerald-600 transition confirm-est-btn"
                data-slot="${slot}" data-idx="${idx}" data-name="${escapeHtml(item.normalized_name || item.input_name)}">
          確定
        </button>
        <button class="px-4 border border-gray-300 text-gray-500 text-sm py-2 rounded-lg hover:bg-red-50 transition remove-est-btn">
          削除
        </button>
      </div>
    `;
    container.appendChild(card);
  });

  // 確定ボタン
  container.querySelectorAll('.confirm-est-btn').forEach(btn => {
    btn.addEventListener('click', async () => {
      const card = btn.closest('.estimation-card');
      const name = btn.dataset.name;
      const cal = parseFloat(card.querySelector('.est-cal').value) || 0;
      const p = parseFloat(card.querySelector('.est-p').value) || 0;
      const f = parseFloat(card.querySelector('.est-f').value) || 0;
      const c = parseFloat(card.querySelector('.est-c').value) || 0;

      // meals保存
      await db.meals.add({
        date: selectedDate,
        mealSlot: btn.dataset.slot,
        dishName: name,
        calories: cal,
        protein: p,
        fat: f,
        carbs: c,
        confirmedAt: new Date().toISOString(),
      });

      // myFoodsキャッシュ
      try {
        await db.myFoods.put({
          dishName: name, calories: cal, protein: p, fat: f, carbs: c,
          source: 'api', updatedAt: new Date().toISOString(),
        });
      } catch (e) { /* ユニーク制約エラーは無視 */ }

      card.remove();
      await renderMealSlots();
      await renderDailySummary();
      showToast(`${name} を記録しました`, 'success');
    });
  });

  // 削除ボタン
  container.querySelectorAll('.remove-est-btn').forEach(btn => {
    btn.addEventListener('click', () => btn.closest('.estimation-card').remove());
  });

  // 分量ボタン
  container.querySelectorAll('.portion-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const group = btn.closest('.portion-btns');
      const card = btn.closest('.estimation-card');
      const mult = parseFloat(btn.dataset.mult);

      // ボタンのactive状態切替
      group.querySelectorAll('.portion-btn').forEach(b => {
        b.classList.remove('active', 'bg-emerald-500', 'text-white', 'border-emerald-500');
        b.classList.add('border-gray-300', 'text-gray-600');
      });
      btn.classList.add('active', 'bg-emerald-500', 'text-white', 'border-emerald-500');
      btn.classList.remove('border-gray-300', 'text-gray-600');

      // 基準値に倍率を掛けて数値フィールドを更新
      card.querySelector('.est-cal').value = Math.round(parseFloat(group.dataset.baseCal) * mult);
      card.querySelector('.est-p').value = Math.round(parseFloat(group.dataset.baseP) * mult);
      card.querySelector('.est-f').value = Math.round(parseFloat(group.dataset.baseF) * mult);
      card.querySelector('.est-c').value = Math.round(parseFloat(group.dataset.baseC) * mult);
    });
  });
}

// --- 5.8 体重・体脂肪入力 ---
async function loadBodyRecord() {
  const record = await db.bodyRecords.where('date').equals(selectedDate).first();
  document.getElementById('weight-input').value = record?.weight || '';
  document.getElementById('bodyfat-input').value = record?.bodyFat || '';
}

async function saveBodyRecord() {
  const weight = parseFloat(document.getElementById('weight-input').value);
  const bodyFat = parseFloat(document.getElementById('bodyfat-input').value) || null;

  if (!weight || weight < 20 || weight > 300) {
    showToast('体重を正しく入力してください', 'error');
    return;
  }

  // 既存レコード確認（upsert）
  const existing = await db.bodyRecords.where('date').equals(selectedDate).first();
  if (existing) {
    await db.bodyRecords.update(existing.id, { weight, bodyFat });
  } else {
    await db.bodyRecords.add({ date: selectedDate, weight, bodyFat });
  }

  showToast('体重を記録しました', 'success');
}

/* =============================================================
   セクション6: ダッシュボードタブ
============================================================= */

// --- 6.1 PFC比較横棒グラフ ---
let pfcChart = null;

async function renderPfcChart() {
  const profile = loadProfile();
  const meals = await db.meals.where('date').equals(selectedDate).toArray();

  let actualP = 0, actualF = 0, actualC = 0;
  meals.forEach(m => {
    actualP += m.protein || 0;
    actualF += m.fat || 0;
    actualC += m.carbs || 0;
  });

  const canvas = document.getElementById('pfc-chart');
  if (pfcChart) pfcChart.destroy();

  pfcChart = new Chart(canvas, {
    type: 'bar',
    data: {
      labels: ['タンパク質 (P)', '脂質 (F)', '炭水化物 (C)'],
      datasets: [
        {
          label: '実績',
          data: [Math.round(actualP), Math.round(actualF), Math.round(actualC)],
          backgroundColor: '#3B82F6',
          borderRadius: 4,
        },
        {
          label: '目標',
          data: [profile.targetProtein || 68, profile.targetFat || 50, profile.targetCarbs || 270],
          backgroundColor: '#93C5FD',
          borderRadius: 4,
        }
      ]
    },
    options: {
      indexAxis: 'y', // 横棒グラフ
      responsive: true,
      maintainAspectRatio: true,
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 } } },
      },
      scales: {
        x: {
          beginAtZero: true,
          ticks: { callback: v => v + 'g' },
        },
      },
    },
  });
}

// --- 6.2 体重推移折れ線グラフ ---
let weightChart = null;
let weightPeriod = 30;

async function renderWeightChart(period) {
  if (period !== undefined) weightPeriod = period;
  const profile = loadProfile();

  const endDate = new Date();
  const startDate = new Date();
  startDate.setDate(endDate.getDate() - weightPeriod);

  const records = await db.bodyRecords
    .where('date')
    .between(formatDate(startDate), formatDate(endDate), true, true)
    .sortBy('date');

  const labels = records.map(r => {
    const d = new Date(r.date);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  });
  const weights = records.map(r => r.weight);
  const bodyFats = records.map(r => r.bodyFat);
  const hasBodyFat = bodyFats.some(v => v != null);

  const canvas = document.getElementById('weight-chart');
  if (weightChart) weightChart.destroy();

  const datasets = [
    {
      label: '体重 (kg)',
      data: weights,
      borderColor: '#10B981',
      backgroundColor: 'rgba(16, 185, 129, 0.1)',
      fill: true,
      tension: 0.3,
      pointRadius: 3,
    },
  ];

  // 目標体重の水平ライン
  if (profile.goalWeight) {
    datasets.push({
      label: '目標体重',
      data: Array(labels.length).fill(profile.goalWeight),
      borderColor: '#EF4444',
      borderDash: [6, 4],
      pointRadius: 0,
      fill: false,
    });
  }

  // 体脂肪率
  if (hasBodyFat) {
    datasets.push({
      label: '体脂肪率 (%)',
      data: bodyFats,
      borderColor: '#F59E0B',
      backgroundColor: 'rgba(245, 158, 11, 0.1)',
      fill: false,
      tension: 0.3,
      pointRadius: 2,
      yAxisID: 'y1',
    });
  }

  weightChart = new Chart(canvas, {
    type: 'line',
    data: { labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: true,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { font: { size: 11 } } },
      },
      scales: {
        y: {
          title: { display: true, text: 'kg', font: { size: 10 } },
        },
        ...(hasBodyFat ? {
          y1: {
            position: 'right',
            title: { display: true, text: '%', font: { size: 10 } },
            grid: { drawOnChartArea: false },
          }
        } : {}),
      },
    },
  });
}

// --- 6.3 AIアドバイス ---
async function checkExistingAdvice() {
  const existing = await db.adviceHistory.where('date').equals(selectedDate).first();
  const display = document.getElementById('advice-display');
  const adviceText = document.getElementById('advice-text');

  if (existing) {
    adviceText.textContent = existing.adviceText;
    display.classList.remove('hidden');
  } else {
    display.classList.add('hidden');
  }
}

async function fetchAdvice() {
  // 同日のキャッシュ確認
  const existing = await db.adviceHistory.where('date').equals(selectedDate).first();
  if (existing) {
    document.getElementById('advice-text').textContent = existing.adviceText;
    document.getElementById('advice-display').classList.remove('hidden');
    return;
  }

  const profile = loadProfile();
  const meals = await db.meals.where('date').equals(selectedDate).toArray();

  let totalCal = 0, totalP = 0, totalF = 0, totalC = 0;
  meals.forEach(m => {
    totalCal += m.calories || 0;
    totalP += m.protein || 0;
    totalF += m.fat || 0;
    totalC += m.carbs || 0;
  });

  if (totalCal === 0) {
    showToast('今日の食事を記録してからアドバイスをもらいましょう', 'error');
    return;
  }

  showSpinner('アドバイスを生成中...');
  try {
    const payload = {
      text: `本日の摂取データ：
カロリー: ${Math.round(totalCal)} kcal（目標: ${profile.targetCalories} kcal）
タンパク質: ${Math.round(totalP)}g（目標: ${profile.targetProtein}g）
脂質: ${Math.round(totalF)}g（目標: ${profile.targetFat}g）
炭水化物: ${Math.round(totalC)}g（目標: ${profile.targetCarbs}g）`
    };
    addLog(`[API] アドバイスリクエスト送信`);
    const result = await callAdviceAPI(payload);
    if (result && result.advice) {
      addLog(`[API] アドバイスレスポンス受信 ${result.advice.length}文字`);
      document.getElementById('advice-text').textContent = result.advice;
      document.getElementById('advice-display').classList.remove('hidden');

      // adviceHistory保存
      try {
        await db.adviceHistory.add({
          date: selectedDate,
          adviceText: result.advice,
          createdAt: new Date().toISOString(),
        });
      } catch (e) { /* 同日重複エラー無視 */ }
    }
  } catch (err) {
    addLog(`[ERROR] アドバイス取得失敗: ${err.message || err}`);
    showToast('アドバイスの取得に失敗しました', 'error');
    console.error('アドバイスエラー:', err);
  } finally {
    hideSpinner();
  }
}

/* =============================================================
   セクション7: 設定タブ
============================================================= */

// --- 7.1 GAS URL保存 ---
function loadGasUrl() {
  const url = localStorage.getItem(LS_KEYS.GAS_URL) || '';
  document.getElementById('gas-url-input').value = url;
  document.getElementById('gas-url-status').textContent =
    url ? '\u2705 設定済み' : '\u26A0\uFE0F 未設定（モックモードで動作中）';
}

function saveGasUrl() {
  const url = document.getElementById('gas-url-input').value.trim();
  localStorage.setItem(LS_KEYS.GAS_URL, url);
  document.getElementById('gas-url-status').textContent = url ? '保存しました' : '未設定';
  showToast(url ? 'GAS URLを保存しました' : 'GAS URLをクリアしました', 'success');
}

// --- 7.2 ユーザー情報・BMR計算・保存 ---
function loadSettingsForm() {
  const profile = loadProfile();
  document.getElementById('setting-gender').value = profile.gender;
  document.getElementById('setting-age').value = profile.age || '';
  document.getElementById('setting-height').value = profile.height || '';
  document.getElementById('setting-weight').value = profile.weight || '';
  document.getElementById('setting-activity').value = profile.activity;
  document.getElementById('setting-goal-weight').value = profile.goalWeight || '';
  document.getElementById('setting-goal-months').value = profile.goalMonths || '';
  updateBMRPreview();
}

function updateBMRPreview() {
  const gender = document.getElementById('setting-gender').value;
  const age = parseFloat(document.getElementById('setting-age').value);
  const height = parseFloat(document.getElementById('setting-height').value);
  const weight = parseFloat(document.getElementById('setting-weight').value);
  const activity = document.getElementById('setting-activity').value;
  const goalWeight = parseFloat(document.getElementById('setting-goal-weight').value);
  const goalMonths = parseFloat(document.getElementById('setting-goal-months').value);

  const preview = document.getElementById('bmr-preview');

  if (!age || !height || !weight) {
    preview.classList.add('hidden');
    return;
  }

  const bmr = calcBMR(gender, weight, height, age);
  const tdee = calcTDEE(bmr, activity);
  let target;
  if (goalWeight && goalMonths) {
    target = calcTargetCalories(tdee, weight, goalWeight, goalMonths);
  } else {
    target = Math.round(tdee);
  }
  const pfc = calcTargetPFC(target);

  document.getElementById('preview-bmr').textContent = Math.round(bmr);
  document.getElementById('preview-tdee').textContent = Math.round(tdee);
  document.getElementById('preview-target').textContent = target;
  document.getElementById('preview-p').textContent = pfc.protein;
  document.getElementById('preview-f').textContent = pfc.fat;
  document.getElementById('preview-c').textContent = pfc.carbs;
  preview.classList.remove('hidden');
}

function saveSettings() {
  const gender = document.getElementById('setting-gender').value;
  const age = parseFloat(document.getElementById('setting-age').value) || 30;
  const height = parseFloat(document.getElementById('setting-height').value) || 160;
  const weight = parseFloat(document.getElementById('setting-weight').value) || 60;
  const activity = document.getElementById('setting-activity').value;
  const goalWeight = parseFloat(document.getElementById('setting-goal-weight').value) || weight;
  const goalMonths = parseFloat(document.getElementById('setting-goal-months').value) || 6;

  const bmr = calcBMR(gender, weight, height, age);
  const tdee = calcTDEE(bmr, activity);
  const targetCalories = calcTargetCalories(tdee, weight, goalWeight, goalMonths);
  const pfc = calcTargetPFC(targetCalories);

  const profile = {
    gender, age, height, weight, activity, goalWeight, goalMonths,
    targetCalories,
    targetProtein: pfc.protein,
    targetFat: pfc.fat,
    targetCarbs: pfc.carbs,
  };

  saveProfile(profile);
  showToast('設定を保存しました', 'success');
  renderDailySummary();
}

// --- 7.3 エクスポート ---
async function exportData() {
  try {
    const data = {
      version: APP_VERSION,
      exportedAt: new Date().toISOString(),
      meals: await db.meals.toArray(),
      bodyRecords: await db.bodyRecords.toArray(),
      myFoods: await db.myFoods.toArray(),
      adviceHistory: await db.adviceHistory.toArray(),
      userProfile: loadProfile(),
    };
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gohanlog-backup-${formatDate(new Date())}.json`;
    a.click();
    URL.revokeObjectURL(url);
    showToast('エクスポート完了', 'success');
  } catch (err) {
    showToast('エクスポートに失敗しました', 'error');
    console.error('エクスポートエラー:', err);
  }
}

// --- 7.4 インポート ---
async function importData(file) {
  try {
    const text = await file.text();
    const data = JSON.parse(text);

    if (!data.version || !data.meals) {
      showToast('無効なバックアップファイルです', 'error');
      return;
    }

    if (!confirm('現在のデータを上書きします。よろしいですか？')) return;

    // 全テーブルクリア後にインポート
    await db.meals.clear();
    await db.bodyRecords.clear();
    await db.myFoods.clear();
    await db.adviceHistory.clear();

    if (data.meals?.length) await db.meals.bulkAdd(data.meals.map(m => { delete m.id; return m; }));
    if (data.bodyRecords?.length) await db.bodyRecords.bulkAdd(data.bodyRecords.map(m => { delete m.id; return m; }));
    if (data.myFoods?.length) await db.myFoods.bulkAdd(data.myFoods.map(m => { delete m.id; return m; }));
    if (data.adviceHistory?.length) await db.adviceHistory.bulkAdd(data.adviceHistory.map(m => { delete m.id; return m; }));

    if (data.userProfile) saveProfile(data.userProfile);

    showToast('インポート完了', 'success');
    renderDailySummary();
    renderMealSlots();
    loadBodyRecord();
    loadSettingsForm();
  } catch (err) {
    showToast('インポートに失敗しました。ファイル形式を確認してください。', 'error');
    console.error('インポートエラー:', err);
  }
}

/* =============================================================
   セクション8: モック関数（Step3で本番fetch処理に差し替える）
============================================================= */

async function callNutritionAPI(payload) {
  // GAS URL設定チェック（モック時はスキップ）
  const gasUrl = localStorage.getItem(LS_KEYS.GAS_URL);
  if (gasUrl) {
    return await fetchNutritionAPI(gasUrl, payload);
  }

  // モック: 1秒の遅延をシミュレートしてダミーデータを返す
  await new Promise(resolve => setTimeout(resolve, 1000));
  const dishNames = payload.text ? payload.text.split(/[、,\s]+/).filter(s => s.trim()) : [];

  // 写真のみの場合（テキストなし＋画像あり）
  if (dishNames.length === 0 && payload.image) {
    return {
      items: [{
        input_name: '写真から解析（モック）',
        normalized_name: '写真から解析（モック）',
        calories_kcal: 500, protein_g: 20, fat_g: 15, carbs_g: 60, confidence: 0.5,
      }]
    };
  }

  return {
    items: dishNames.map(name => ({
      input_name: name,
      normalized_name: name,
      calories_kcal: Math.floor(Math.random() * 400 + 200),
      protein_g: Math.floor(Math.random() * 20 + 5),
      fat_g: Math.floor(Math.random() * 15 + 3),
      carbs_g: Math.floor(Math.random() * 50 + 20),
      confidence: Math.random() * 0.3 + 0.7,
    }))
  };
}

async function callAdviceAPI(payload) {
  // GAS URL設定チェック（モック時はスキップ）
  const gasUrl = localStorage.getItem(LS_KEYS.GAS_URL);
  if (gasUrl) {
    return await fetchAdviceAPI(gasUrl, payload);
  }

  // モック: 1秒の遅延をシミュレートしてダミーアドバイスを返す
  await new Promise(resolve => setTimeout(resolve, 1000));
  return {
    advice: '今日はタンパク質が全然足りていない。鶏むね肉150gを夕食に追加しなさい。言い訳は聞かない。',
  };
}

// --- 実API呼び出し（GAS URL設定時に使用） ---
async function fetchNutritionAPI(gasUrl, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  try {
    const response = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ type: 'nutrition', ...payload }),
      signal: controller.signal,
    });
    const data = await response.json();
    if (data.error) {
      showToast(data.error, 'error');
      return null;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      showToast('タイムアウトしました（60秒）', 'error');
    } else {
      showToast('通信エラーが発生しました。接続を確認してください。', 'error');
    }
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchAdviceAPI(gasUrl, payload) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), API_TIMEOUT_MS);

  try {
    const response = await fetch(gasUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: JSON.stringify({ type: 'advice', ...payload }),
      signal: controller.signal,
    });
    const data = await response.json();
    if (data.error) {
      showToast(data.error, 'error');
      return null;
    }
    return data;
  } catch (err) {
    if (err.name === 'AbortError') {
      showToast('タイムアウトしました（60秒）', 'error');
    } else {
      showToast('通信エラーが発生しました。接続を確認してください。', 'error');
    }
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/* =============================================================
   セクション9: 初期化
============================================================= */

(async function init() {
  try {
    // Service Worker登録
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(err => {
        console.warn('SW登録エラー:', err);
      });
    }

    // タブ切替イベント
    document.querySelectorAll('.nav-btn').forEach(btn => {
      btn.addEventListener('click', () => switchTab(btn.dataset.tab));
    });

    // 日付ナビゲーション
    document.getElementById('date-prev').addEventListener('click', () => changeDate(-1));
    document.getElementById('date-next').addEventListener('click', () => changeDate(1));

    // 体重保存
    document.getElementById('save-body-btn').addEventListener('click', saveBodyRecord);

    // AIアドバイス
    document.getElementById('get-advice-btn').addEventListener('click', fetchAdvice);

    // 期間切替ボタン
    document.querySelectorAll('.period-btn').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.period-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        renderWeightChart(parseInt(btn.dataset.period));
      });
    });

    // 設定タブ
    document.getElementById('save-gas-url-btn').addEventListener('click', saveGasUrl);
    document.getElementById('save-profile-btn').addEventListener('click', saveSettings);

    // 設定フォームの変更時にBMRプレビュー更新
    ['setting-gender', 'setting-age', 'setting-height', 'setting-weight',
     'setting-activity', 'setting-goal-weight', 'setting-goal-months'].forEach(id => {
      document.getElementById(id).addEventListener('input', updateBMRPreview);
      document.getElementById(id).addEventListener('change', updateBMRPreview);
    });

    // エクスポート・インポート
    document.getElementById('export-btn').addEventListener('click', exportData);
    document.getElementById('import-btn').addEventListener('click', () => {
      document.getElementById('import-file').click();
    });
    document.getElementById('import-file').addEventListener('change', (e) => {
      if (e.target.files[0]) importData(e.target.files[0]);
    });

    // 操作ログUI
    document.getElementById('log-show-btn').addEventListener('click', () => {
      const area = document.getElementById('log-textarea');
      area.value = opLog.length > 0 ? opLog.join('\n') : '(ログはありません)';
      area.classList.remove('hidden');
    });
    document.getElementById('log-copy-btn').addEventListener('click', async () => {
      const text = opLog.length > 0 ? opLog.join('\n') : '(ログはありません)';
      try {
        await navigator.clipboard.writeText(text);
        showToast('ログをコピーしました', 'success');
      } catch {
        showToast('コピーに失敗しました。手動で選択してコピーしてください。', 'error');
      }
    });
    document.getElementById('log-clear-btn').addEventListener('click', () => {
      opLog.length = 0;
      document.getElementById('log-textarea').value = '';
      document.getElementById('log-textarea').classList.add('hidden');
      showToast('ログをクリアしました', 'success');
    });

    // 初期データ読み込み
    loadGasUrl();
    loadSettingsForm();
    updateDateDisplay();
    await renderDailySummary();
    await renderMealSlots();
    await loadBodyRecord();

  } catch (err) {
    console.error('初期化エラー:', err);
    showToast('アプリの初期化に失敗しました', 'error');
  }
})();
