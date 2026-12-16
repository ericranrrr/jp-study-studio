// JP Study Studio frontend logic

const state = {
  page: 'practice',
  mode: 'manual',
  settings: {},
  ankiStatus: null,
  currentExercise: null,
  screenshotDataUrl: '',
  dailyLevel: 'N3',
  dailyType: 'choice',
  currentDaily: null,
  savedDailyExerciseId: null,
  archiveFavOnly: false,
  dictEntry: null,
  dictSentence: '',
};

const jaSegmenter =
  typeof Intl !== 'undefined' && Intl.Segmenter
    ? new Intl.Segmenter('ja', { granularity: 'word' })
    : null;

// ---- Helpers ----
async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
    ...options,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data.error || `请求失败 (${res.status})`);
  }
  return data;
}

let toastTimer = null;
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.style.borderLeftColor = isError ? 'var(--danger)' : 'var(--primary)';
  el.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add('hidden'), 3200);
}

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function tokenizeJapanese(text) {
  if (!text) return '';
  if (!jaSegmenter) return escapeHtml(text);
  let out = '';
  for (const seg of jaSegmenter.segment(text)) {
    const s = seg.segment;
    if (seg.isWordLike && /[\u3040-\u30ff\u4e00-\u9faf]/.test(s)) {
      out += `<span class="word-token" data-word="${escapeHtml(s)}">${escapeHtml(s)}</span>`;
    } else {
      out += escapeHtml(s);
    }
  }
  return out;
}

// ---- Theme ----
function initTheme() {
  const saved = localStorage.getItem('jp-study-theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.getElementById('theme-toggle').textContent = saved === 'dark' ? '☀️' : '🌙';
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('jp-study-theme', next);
  document.getElementById('theme-toggle').textContent = next === 'dark' ? '☀️' : '🌙';
}

// ---- Navigation ----
function switchPage(page) {
  state.page = page;
  document.querySelectorAll('.page-section').forEach((el) => el.classList.add('hidden'));
  document.getElementById(`page-${page}`).classList.remove('hidden');
  document.querySelectorAll('#main-nav .nav-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.page === page);
  });
  if (page === 'archive') loadExercises();
  if (page === 'vocab') loadVocab();
  if (page === 'settings') loadSettings();
}

function switchMode(mode) {
  state.mode = mode;
  document.querySelectorAll('#page-practice .segmented .seg-btn[data-mode]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.mode === mode);
  });
  const split = document.getElementById('workspace-split');
  const daily = document.getElementById('mode-daily-panel');
  if (mode === 'daily') {
    split.classList.add('hidden');
    daily.classList.remove('hidden');
  } else {
    split.classList.remove('hidden');
    daily.classList.add('hidden');
    document.getElementById('input-manual').classList.toggle('hidden', mode !== 'manual');
    document.getElementById('input-screenshot').classList.toggle('hidden', mode !== 'screenshot');
  }
}

// ---- Settings & Anki Status ----
async function loadSettings() {
  try {
    const s = await api('/api/settings');
    state.settings = s;
    document.getElementById('set-provider').value = s.provider || 'gemini';
    document.getElementById('set-model').value = s.model || 'gemini-2.5-flash';
    document.getElementById('set-baseurl').value = s.base_url || '';
    document.getElementById('set-apikey').value = '';
    document.getElementById('apikey-hint').textContent = s.has_api_key
      ? `（已保存：${s.api_key_masked}）`
      : '（尚未填写）';
    document.getElementById('set-anki-url').value = s.anki_url || 'http://127.0.0.1:8765';
    document.getElementById('set-grammar-deck').value = s.grammar_deck || '日语::语法';
    document.getElementById('set-vocab-deck').value = s.vocab_deck || '日语::生词';
    document.getElementById('model-pill').textContent = s.has_api_key ? s.model : '未配置 API';
    document.getElementById('preview-deck-badge').textContent = s.grammar_deck || '日语::语法';
  } catch (err) {
    toast(err.message, true);
  }
}

function onProviderChange() {
  const provider = document.getElementById('set-provider').value;
  const modelEl = document.getElementById('set-model');
  if (provider === 'gemini' && !modelEl.value.includes('gemini')) {
    modelEl.value = 'gemini-2.5-flash';
  } else if (provider === 'openai' && modelEl.value.includes('gemini')) {
    modelEl.value = 'gpt-4o-mini';
  } else if (provider === 'claude' && !modelEl.value.includes('claude')) {
    modelEl.value = 'claude-3-5-sonnet-latest';
  }
}

async function saveSettings() {
  try {
    const payload = {
      provider: document.getElementById('set-provider').value,
      api_key: document.getElementById('set-apikey').value.trim(),
      model: document.getElementById('set-model').value.trim(),
      base_url: document.getElementById('set-baseurl').value.trim(),
      anki_url: document.getElementById('set-anki-url').value.trim(),
      grammar_deck: document.getElementById('set-grammar-deck').value.trim(),
      vocab_deck: document.getElementById('set-vocab-deck').value.trim(),
    };
    await api('/api/settings', { method: 'PUT', body: JSON.stringify(payload) });
    await loadSettings();
    await refreshAnkiStatus(false);
    toast('设置已保存');
  } catch (err) {
    toast(err.message, true);
  }
}

async function fetchAvailableModels() {
  const btn = document.getElementById('btn-fetch-models');
  btn.disabled = true;
  btn.textContent = '拉取中…';
  try {
    const res = await api('/api/ai/models', {
      method: 'POST',
      body: JSON.stringify({
        provider: document.getElementById('set-provider').value,
        api_key: document.getElementById('set-apikey').value.trim(),
        base_url: document.getElementById('set-baseurl').value.trim(),
      }),
    });
    const models = res.models || [];
    const chips = document.getElementById('model-chips');
    if (!models.length) {
      chips.innerHTML = '<span class="muted">未返回模型列表</span>';
    } else {
      chips.innerHTML = models
        .map(
          (m) =>
            `<button type="button" class="btn btn-sm" onclick="document.getElementById('set-model').value='${escapeHtml(m)}'">${escapeHtml(m)}</button>`
        )
        .join('');
      toast(`已获取 ${models.length} 个可用模型，点击即可填入`);
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '拉取可用模型';
  }
}

async function testAI() {
  const btn = document.getElementById('btn-test-ai');
  btn.disabled = true;
  btn.textContent = '测试中…';
  try {
    const res = await api('/api/ai/test', {
      method: 'POST',
      body: JSON.stringify({
        provider: document.getElementById('set-provider').value,
        api_key: document.getElementById('set-apikey').value.trim(),
        model: document.getElementById('set-model').value.trim(),
        base_url: document.getElementById('set-baseurl').value.trim(),
      }),
    });
    toast(`AI 连接成功（耗时 ${res.elapsed_ms} ms）`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '测试连接';
  }
}

async function refreshAnkiStatus(notify = false) {
  try {
    const st = await api('/api/anki/status');
    state.ankiStatus = st;
    const dot = document.getElementById('anki-dot');
    const txt = document.getElementById('anki-pill-text');
    const setSt = document.getElementById('settings-anki-status');
    const detail = document.getElementById('anki-detail-box');
    if (st.connected) {
      dot.className = 'dot ok';
      txt.textContent = 'Anki 已连接';
      setSt.className = 'text-ok';
      setSt.textContent = `● 已连接 (v${st.version})`;
      detail.innerHTML = `
        语法牌组「${escapeHtml(st.grammar_deck)}」：${st.grammar_deck_exists ? '✅ 已存在' : '⚠️ 未创建'}　|　
        生词牌组「${escapeHtml(st.vocab_deck)}」：${st.vocab_deck_exists ? '✅ 已存在' : '⚠️ 未创建'}
      `;
      if (notify) toast('AnkiConnect 已连接');
    } else {
      dot.className = 'dot err';
      txt.textContent = 'Anki 未连接';
      setSt.className = 'text-err';
      setSt.textContent = '● 未连接（请打开 Anki）';
      if (notify) toast(st.error || '无法连接 AnkiConnect', true);
    }
  } catch (err) {
    if (notify) toast(err.message, true);
  }
}

async function setupAnkiDecks() {
  try {
    const res = await api('/api/anki/setup', { method: 'POST', body: '{}' });
    await refreshAnkiStatus(false);
    const created = [...(res.created_decks || []), ...(res.created_models || [])];
    toast(created.length ? `已初始化：${created.join('、')}` : '牌组和模板均已就绪，无需重复创建');
  } catch (err) {
    toast(err.message, true);
  }
}

// ---- Manual Translation & Screenshot ----
function clearManualInput() {
  document.getElementById('manual-stem').value = '';
  document.getElementById('manual-orig').value = '';
}

async function submitManual() {
  const stem = document.getElementById('manual-stem').value.trim();
  const orig = document.getElementById('manual-orig').value.trim();
  if (!stem || !orig) {
    toast('请先填写中文原文和你的日语译文', true);
    return;
  }
  const btn = document.getElementById('btn-submit-manual');
  btn.disabled = true;
  btn.textContent = 'AI 分析中…';
  try {
    const data = await api('/api/ai/correct', {
      method: 'POST',
      body: JSON.stringify({ stem, original_translation: orig }),
    });
    renderExerciseResult(data.exercise);
    refreshCounts();
    toast('纠错完成，已自动留档');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ AI 纠错并生成卡片';
  }
}

function setScreenshotImage(dataUrl) {
  state.screenshotDataUrl = dataUrl;
  const img = document.getElementById('screenshot-preview');
  img.src = dataUrl;
  img.classList.remove('hidden');
  document.getElementById('dropzone-placeholder').classList.add('hidden');
}

function clearScreenshot() {
  state.screenshotDataUrl = '';
  document.getElementById('screenshot-preview').classList.add('hidden');
  document.getElementById('dropzone-placeholder').classList.remove('hidden');
  document.getElementById('file-input').value = '';
  document.getElementById('screenshot-hint').value = '';
}

function readImageFile(file) {
  if (!file || !file.type.startsWith('image/')) return;
  const reader = new FileReader();
  reader.onload = () => setScreenshotImage(reader.result);
  reader.readAsDataURL(file);
}

function handleFileSelect(event) {
  readImageFile(event.target.files[0]);
}

async function submitScreenshot() {
  if (!state.screenshotDataUrl) {
    toast('请先按 Cmd+V 粘贴或选择一张截图', true);
    return;
  }
  const btn = document.getElementById('btn-submit-screenshot');
  btn.disabled = true;
  btn.textContent = 'AI 识图解析中…';
  try {
    const data = await api('/api/ai/screenshot', {
      method: 'POST',
      body: JSON.stringify({
        image: state.screenshotDataUrl,
        hint: document.getElementById('screenshot-hint').value.trim(),
      }),
    });
    renderExerciseResult(data.exercise);
    refreshCounts();
    toast('截图解析完成，已自动留档');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ 识别并解析';
  }
}

// ---- Render Result & Editable Anki Preview ----
function renderExerciseResult(ex) {
  state.currentExercise = ex;
  closeDict();

  document.getElementById('result-empty').classList.add('hidden');
  document.getElementById('result-content').classList.remove('hidden');
  document.getElementById('anki-preview-card').classList.remove('hidden');

  document.getElementById('res-answer-tokens').innerHTML = tokenizeJapanese(ex.answer);
  const casualWrap = document.getElementById('res-casual-wrap');
  if (ex.casual_jp) {
    casualWrap.classList.remove('hidden');
    document.getElementById('res-casual-tokens').innerHTML = tokenizeJapanese(ex.casual_jp);
  } else {
    casualWrap.classList.add('hidden');
  }

  // Options
  const optWrap = document.getElementById('res-options-wrap');
  if (ex.options && ex.options.length) {
    optWrap.classList.remove('hidden');
    document.getElementById('res-options').innerHTML = ex.options
      .map((o, i) => `<span class="tag">${String.fromCharCode(65 + i)}. ${escapeHtml(o)}</span>`)
      .join('');
  } else {
    optWrap.classList.add('hidden');
  }

  // Corrections table
  const corrWrap = document.getElementById('res-corrections-wrap');
  if (ex.corrections && ex.corrections.length) {
    corrWrap.classList.remove('hidden');
    document.getElementById('res-corrections-body').innerHTML = ex.corrections
      .map(
        (c) => `
        <tr>
          <td class="muted">${escapeHtml(c.original)}</td>
          <td style="font-weight:600">${escapeHtml(c.revised)}</td>
          <td>${escapeHtml(c.reason)}</td>
        </tr>`
      )
      .join('');
  } else {
    corrWrap.classList.add('hidden');
  }

  document.getElementById('res-explanation').textContent = ex.explanation || '';
  document.getElementById('res-grammar').innerHTML = (ex.grammar_points || [])
    .map((g) => `<li>${escapeHtml(g)}</li>`)
    .join('');
  document.getElementById('res-examples').innerHTML = (ex.examples || [])
    .map((e) => `<li>${tokenizeJapanese(e)}</li>`)
    .join('');

  // Editable preview
  document.getElementById('preview-type-badge').textContent = ex.card_type || '翻译纠错';
  document.getElementById('edit-answer').value = ex.answer || '';
  document.getElementById('edit-casual').value = ex.casual_jp || '';
  document.getElementById('edit-explanation').value = ex.explanation || '';
  document.getElementById('edit-tags').value = (ex.tags || []).join(', ');
  document.getElementById('btn-fav-current').textContent = ex.is_favorite ? '⭐ 已收藏' : '☆ 收藏本句';

  const impBtn = document.getElementById('btn-import-current');
  if (ex.anki_note_id) {
    impBtn.textContent = `✅ 已导入 (#${ex.anki_note_id})`;
    impBtn.disabled = true;
  } else {
    impBtn.textContent = '确认导入 Anki';
    impBtn.disabled = false;
  }
  checkCurrentDuplicate(ex);
}

async function checkCurrentDuplicate(ex) {
  const el = document.getElementById('preview-dup-status');
  el.textContent = '检查重复…';
  try {
    const res = await api('/api/anki/preview', { method: 'POST', body: JSON.stringify(ex) });
    if (res.duplicate_ids && res.duplicate_ids.length) {
      el.className = 'text-err';
      el.textContent = `⚠️ Anki 已有重复卡 (#${res.duplicate_ids[0]})`;
    } else {
      el.className = 'text-ok';
      el.textContent = '● 查重通过，可导入';
    }
  } catch {
    el.className = 'muted';
    el.textContent = 'Anki 未连接（可先留档）';
  }
}

async function saveCurrentEdits() {
  if (!state.currentExercise) return;
  const tags = document
    .getElementById('edit-tags')
    .value.split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  try {
    const res = await api(`/api/exercises/${state.currentExercise.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        answer: document.getElementById('edit-answer').value.trim(),
        casual_jp: document.getElementById('edit-casual').value.trim(),
        explanation: document.getElementById('edit-explanation').value.trim(),
        tags,
      }),
    });
    renderExerciseResult(res.exercise);
    toast('微调已保存');
  } catch (err) {
    toast(err.message, true);
  }
}

async function toggleCurrentFav() {
  if (!state.currentExercise) return;
  try {
    const next = !state.currentExercise.is_favorite;
    const res = await api(`/api/exercises/${state.currentExercise.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_favorite: next }),
    });
    state.currentExercise = res.exercise;
    document.getElementById('btn-fav-current').textContent = next ? '⭐ 已收藏' : '☆ 收藏本句';
    toast(next ? '已收藏到收藏夹' : '已取消收藏');
  } catch (err) {
    toast(err.message, true);
  }
}

async function importCurrentToAnki() {
  if (!state.currentExercise) return;
  await saveCurrentEdits();
  const btn = document.getElementById('btn-import-current');
  btn.disabled = true;
  btn.textContent = '导入中…';
  try {
    const res = await api(`/api/anki/import-exercise/${state.currentExercise.id}`, {
      method: 'POST',
      body: '{}',
    });
    renderExerciseResult(res.exercise);
    toast(`已导入 ${res.result.deck}（Note ID: ${res.result.note_id}）`);
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
    btn.textContent = '确认导入 Anki';
  }
}

// ---- Dictionary Lookup (Click token + Drag select) ----
function closeDict() {
  document.getElementById('dict-box').classList.add('hidden');
  document.querySelectorAll('.word-token.active').forEach((t) => t.classList.remove('active'));
}

async function triggerLookup(word, sentence) {
  const clean = (word || '').trim();
  if (!clean) return;
  state.dictEntry = null;
  state.dictSentence = sentence || '';

  const box = document.getElementById('dict-box');
  box.classList.remove('hidden');
  document.getElementById('dict-word').textContent = clean;
  document.getElementById('dict-reading').textContent = '';
  document.getElementById('dict-pos').textContent = '';
  document.getElementById('dict-loading').classList.remove('hidden');
  document.getElementById('dict-body').classList.add('hidden');

  try {
    const res = await api('/api/ai/lookup', {
      method: 'POST',
      body: JSON.stringify({ word: clean, sentence }),
    });
    state.dictEntry = res;
    document.getElementById('dict-word').textContent = res.word || clean;
    document.getElementById('dict-reading').textContent = res.reading || '';
    document.getElementById('dict-pos').textContent = res.pos || '';
    document.getElementById('dict-meaning').textContent = res.meaning || '';
    document.getElementById('dict-context').textContent = res.context_note || '';
    const addBtn = document.getElementById('btn-add-vocab');
    addBtn.disabled = false;
    addBtn.textContent = '+ 加入生词本';
    document.getElementById('dict-loading').classList.add('hidden');
    document.getElementById('dict-body').classList.remove('hidden');
  } catch (err) {
    document.getElementById('dict-loading').textContent = `查词失败：${err.message}`;
  }
}

async function addDictToVocab() {
  if (!state.dictEntry) return;
  const btn = document.getElementById('btn-add-vocab');
  btn.disabled = true;
  try {
    await api('/api/vocab', {
      method: 'POST',
      body: JSON.stringify({
        word: state.dictEntry.word,
        reading: state.dictEntry.reading,
        pos: state.dictEntry.pos,
        meaning: state.dictEntry.meaning,
        context_note: state.dictEntry.context_note,
        source_sentence: state.dictSentence,
        exercise_id: state.currentExercise ? state.currentExercise.id : null,
      }),
    });
    btn.textContent = '✓ 已加入生词本';
    refreshCounts();
    toast(`已将「${state.dictEntry.word}」加入生词本`);
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
  }
}

// ---- Daily AI Quiz ----
async function generateDailyQuiz() {
  const btn = document.getElementById('btn-gen-daily');
  btn.disabled = true;
  btn.textContent = '出题中…';
  state.savedDailyExerciseId = null;
  try {
    const data = await api('/api/ai/daily', {
      method: 'POST',
      body: JSON.stringify({ level: state.dailyLevel, quiz_type: state.dailyType }),
    });
    state.currentDaily = data;
    document.getElementById('daily-empty').classList.add('hidden');

    if (state.dailyType === 'translation') {
      document.getElementById('daily-choice-box').classList.add('hidden');
      document.getElementById('daily-trans-box').classList.remove('hidden');
      document.getElementById('daily-trans-badge').textContent = `JLPT ${state.dailyLevel} · 今日翻译题`;
      document.getElementById('daily-trans-stem').textContent = data.stem || '';
      document.getElementById('daily-trans-hint').textContent = data.hint ? `💡 提示：${data.hint}` : '';
    } else {
      document.getElementById('daily-trans-box').classList.add('hidden');
      document.getElementById('daily-choice-box').classList.remove('hidden');
      document.getElementById('daily-badge').textContent = `JLPT ${state.dailyLevel} · 语法选择`;
      document.getElementById('daily-stem').textContent = data.stem || '';
      document.getElementById('daily-feedback').classList.add('hidden');
      document.getElementById('daily-options').innerHTML = (data.options || [])
        .map(
          (opt, idx) => `
          <button class="quiz-opt" onclick="answerDailyChoice(${idx}, this)">
            ${String.fromCharCode(65 + idx)}. ${escapeHtml(opt)}
          </button>`
        )
        .join('');
    }
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '🎲 生成一道题';
  }
}

function answerDailyChoice(idx, btnEl) {
  const q = state.currentDaily;
  if (!q) return;
  const correctIdx = Number(q.answer_index || 0);
  document.querySelectorAll('#daily-options .quiz-opt').forEach((b, i) => {
    b.disabled = true;
    if (i === correctIdx) b.classList.add('correct');
    else if (i === idx) b.classList.add('wrong');
  });
  const ok = idx === correctIdx;
  document.getElementById('daily-result-title').textContent = ok
    ? `✅ 回答正确！答案：${q.answer}`
    : `❌ 答错了，正确答案是：${q.answer}`;
  document.getElementById('daily-explanation').textContent = q.explanation || '';
  document.getElementById('daily-full-sentence').textContent = q.casual_jp ? `完整句：${q.casual_jp}` : '';
  document.getElementById('daily-feedback').classList.remove('hidden');
}

async function saveDailyChoice(isFav = false) {
  const q = state.currentDaily;
  if (!q) return null;
  if (state.savedDailyExerciseId) {
    if (isFav) {
      await api(`/api/exercises/${state.savedDailyExerciseId}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_favorite: true }),
      });
      toast('已加入收藏夹');
    }
    return state.savedDailyExerciseId;
  }
  const res = await api('/api/exercises', {
    method: 'POST',
    body: JSON.stringify({
      mode: 'daily',
      card_type: '语法选择',
      stem: q.stem,
      options: q.options || [],
      answer: q.answer,
      casual_jp: q.casual_jp || '',
      explanation: q.explanation || '',
      grammar_points: q.grammar_points || [],
      examples: q.examples || [],
      tags: q.tags || ['每日出题', `JLPT-${state.dailyLevel}`],
      is_favorite: isFav,
    }),
  });
  state.savedDailyExerciseId = res.exercise.id;
  refreshCounts();
  if (isFav) toast('已留档并加入收藏夹');
  return res.exercise.id;
}

async function importDailyChoiceToAnki() {
  try {
    const exId = await saveDailyChoice(false);
    if (!exId) return;
    const res = await api(`/api/anki/import-exercise/${exId}`, { method: 'POST', body: '{}' });
    toast(`已导入 ${res.result.deck}（Note ID: ${res.result.note_id}）`);
  } catch (err) {
    toast(err.message, true);
  }
}

function sendDailyToManual() {
  if (!state.currentDaily) return;
  document.getElementById('manual-stem').value = state.currentDaily.stem || '';
  document.getElementById('manual-orig').value = '';
  switchMode('manual');
  document.getElementById('manual-orig').focus();
}

// ---- Archive & Favorites ----
function setArchiveFilter(favOnly) {
  state.archiveFavOnly = favOnly;
  document.getElementById('arch-tab-all').classList.toggle('active', !favOnly);
  document.getElementById('arch-tab-fav').classList.toggle('active', favOnly);
  loadExercises();
}

async function loadExercises() {
  const q = document.getElementById('archive-search').value.trim();
  const params = new URLSearchParams();
  if (state.archiveFavOnly) params.set('fav', '1');
  if (q) params.set('q', q);
  try {
    const data = await api(`/api/exercises?${params.toString()}`);
    const list = data.items || [];
    const container = document.getElementById('archive-list');
    if (!list.length) {
      container.innerHTML = `<div class="card empty-state">${
        state.archiveFavOnly ? '还没有收藏的句子，去练习台点 ⭐ 收藏重点句子吧。' : '还没有练习记录，去「✏️ 练习台」完成今天的第一句吧！'
      }</div>`;
      return;
    }
    container.innerHTML = list
      .map(
        (ex) => `
        <div class="card stack" style="gap:10px">
          <div class="row">
            <div class="row-start">
              <span class="muted mono">${escapeHtml(ex.created_at.slice(0, 16))}</span>
              <span class="badge">${escapeHtml(ex.card_type)}</span>
              ${
                ex.anki_note_id
                  ? `<span class="text-ok">✓ 已入 Anki</span>`
                  : `<button class="btn btn-sm" onclick="importArchiveItem(${ex.id})">导入 Anki</button>`
              }
            </div>
            <div class="row-start">
              <button class="btn btn-sm btn-ghost" onclick="openArchiveInPractice(${ex.id})">在练习台查看</button>
              <button class="btn btn-sm btn-ghost" onclick="toggleArchiveFav(${ex.id}, ${!ex.is_favorite})" title="收藏/取消收藏">${
          ex.is_favorite ? '⭐' : '☆'
        }</button>
              <button class="btn btn-sm btn-ghost" onclick="deleteArchiveItem(${ex.id})" title="删除">🗑️</button>
            </div>
          </div>

          <div class="stack" style="gap:6px">
            <div class="row-start" style="align-items:baseline;flex-wrap:nowrap">
              <span class="line-label label-cn">中文</span>
              <span class="muted" style="font-size:13.5px">${escapeHtml(ex.stem)}</span>
            </div>
            <div class="row-start" style="align-items:baseline;flex-wrap:nowrap">
              <span class="line-label label-std">标准</span>
              <span class="jp-serif" style="font-size:15.5px;font-weight:600">${escapeHtml(ex.answer)}</span>
            </div>
            ${
              ex.casual_jp
                ? `<div class="row-start" style="align-items:baseline;flex-wrap:nowrap">
                    <span class="line-label label-casual">口语</span>
                    <span class="jp-serif" style="font-size:15px">${escapeHtml(ex.casual_jp)}</span>
                  </div>`
                : ''
            }
          </div>

          ${
            ex.grammar_points && ex.grammar_points.length
              ? `<div class="row-start">${ex.grammar_points
                  .map((g) => `<span class="tag">${escapeHtml(g)}</span>`)
                  .join('')}</div>`
              : ''
          }
        </div>`
      )
      .join('');
    window._archiveCache = list;
  } catch (err) {
    toast(err.message, true);
  }
}

function openArchiveInPractice(id) {
  const ex = (window._archiveCache || []).find((x) => x.id === id);
  if (!ex) return;
  switchPage('practice');
  switchMode('manual');
  document.getElementById('manual-stem').value = ex.stem || '';
  document.getElementById('manual-orig').value = ex.original_translation || '';
  renderExerciseResult(ex);
}

async function toggleArchiveFav(id, next) {
  try {
    await api(`/api/exercises/${id}`, { method: 'PATCH', body: JSON.stringify({ is_favorite: next }) });
    loadExercises();
  } catch (err) {
    toast(err.message, true);
  }
}

async function importArchiveItem(id) {
  try {
    const res = await api(`/api/anki/import-exercise/${id}`, { method: 'POST', body: '{}' });
    toast(`已导入 ${res.result.deck}（Note ID: ${res.result.note_id}）`);
    loadExercises();
  } catch (err) {
    toast(err.message, true);
  }
}

async function deleteArchiveItem(id) {
  if (!confirm('确定删除这条留档记录吗？（不会删除已导入 Anki 的卡片）')) return;
  try {
    await api(`/api/exercises/${id}`, { method: 'DELETE' });
    loadExercises();
    refreshCounts();
    toast('已删除');
  } catch (err) {
    toast(err.message, true);
  }
}

// ---- Vocab Book ----
async function loadVocab() {
  const q = document.getElementById('vocab-search').value.trim();
  const params = q ? `?q=${encodeURIComponent(q)}` : '';
  try {
    const data = await api(`/api/vocab${params}`);
    const list = data.items || [];
    const container = document.getElementById('vocab-list');
    if (!list.length) {
      container.innerHTML = `<div class="card empty-state" style="grid-column:1/-1">生词本还是空的。在练习台解析结果里点击或划选日文词语即可加入。</div>`;
      return;
    }
    container.innerHTML = list
      .map(
        (v) => `
        <div class="card stack" style="gap:8px">
          <div class="row">
            <div class="row-start">
              <strong class="jp-serif" style="font-size:18px">${escapeHtml(v.word)}</strong>
              <span class="muted">${escapeHtml(v.reading)}</span>
              ${v.pos ? `<span class="badge">${escapeHtml(v.pos)}</span>` : ''}
            </div>
            <div class="row-start">
              ${
                v.anki_note_id
                  ? `<span class="text-ok">✓ 已入 Anki</span>`
                  : `<button class="btn btn-sm btn-primary" onclick="importVocabOne(${v.id})">导入 Anki</button>`
              }
              <button class="btn btn-sm btn-ghost" onclick="deleteVocabItem(${v.id})" title="删除">🗑️</button>
            </div>
          </div>
          <div style="font-size:14px">${escapeHtml(v.meaning)}</div>
          ${v.context_note ? `<div class="muted">${escapeHtml(v.context_note)}</div>` : ''}
          ${
            v.source_sentence
              ? `<div class="jp-box jp-serif" style="font-size:13px;padding:8px 10px">例句：${escapeHtml(v.source_sentence)}</div>`
              : ''
          }
        </div>`
      )
      .join('');
  } catch (err) {
    toast(err.message, true);
  }
}

async function importVocabOne(id) {
  try {
    const res = await api(`/api/anki/import-vocab/${id}`, { method: 'POST', body: '{}' });
    toast(`已导入生词牌组「${res.result.deck}」（Note ID: ${res.result.note_id}）`);
    loadVocab();
  } catch (err) {
    toast(err.message, true);
  }
}

async function importAllVocab() {
  const btn = document.getElementById('btn-batch-vocab');
  btn.disabled = true;
  try {
    const res = await api('/api/anki/import-vocab-batch', { method: 'POST', body: '{}' });
    if (res.errors && res.errors.length) {
      toast(res.errors[0], true);
    } else if (res.imported === 0 && res.skipped === 0) {
      toast('所有生词都已经同步到 Anki 了');
    } else {
      toast(`批量导入完成：新增 ${res.imported} 个，已存在跳过 ${res.skipped} 个`);
    }
    loadVocab();
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function deleteVocabItem(id) {
  if (!confirm('确定从生词本删除这个词吗？')) return;
  try {
    await api(`/api/vocab/${id}`, { method: 'DELETE' });
    loadVocab();
    refreshCounts();
  } catch (err) {
    toast(err.message, true);
  }
}

async function refreshCounts() {
  try {
    const [ex, vo] = await Promise.all([api('/api/exercises'), api('/api/vocab')]);
    document.getElementById('nav-archive-count').textContent = (ex.items || []).length;
    document.getElementById('nav-vocab-count').textContent = (vo.items || []).length;
  } catch {
    // ignore
  }
}

// ---- Event Wiring ----
document.addEventListener('DOMContentLoaded', () => {
  initTheme();
  loadSettings();
  refreshAnkiStatus(false);
  refreshCounts();

  document.querySelectorAll('#main-nav .nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchPage(btn.dataset.page));
  });

  document.querySelectorAll('#page-practice .seg-btn[data-mode]').forEach((btn) => {
    btn.addEventListener('click', () => switchMode(btn.dataset.mode));
  });

  document.querySelectorAll('#daily-level-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.dailyLevel = btn.dataset.level;
      document.querySelectorAll('#daily-level-group .seg-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
    });
  });

  document.querySelectorAll('#daily-type-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.dailyType = btn.dataset.qtype;
      document.querySelectorAll('#daily-type-group .seg-btn').forEach((b) =>
        b.classList.toggle('active', b === btn)
      );
    });
  });

  // Click token lookup & drag-select phrase lookup inside result panel
  const resultPanel = document.getElementById('result-panel');
  resultPanel.addEventListener('click', (e) => {
    const token = e.target.closest('.word-token');
    if (!token) return;
    const sel = window.getSelection().toString().trim();
    if (sel.length >= 2 && sel !== token.dataset.word) return;
    document.querySelectorAll('.word-token.active').forEach((t) => t.classList.remove('active'));
    token.classList.add('active');
    const sentence = token.closest('p, li')?.textContent?.trim() || state.currentExercise?.answer || '';
    triggerLookup(token.dataset.word, sentence);
  });

  resultPanel.addEventListener('mouseup', (e) => {
    if (e.target.closest('#dict-box')) return;
    const sel = window.getSelection().toString().trim();
    if (sel.length >= 2 && /[\u3040-\u30ff\u4e00-\u9faf]/.test(sel)) {
      const sentence = e.target.closest('p, li')?.textContent?.trim() || state.currentExercise?.answer || '';
      triggerLookup(sel, sentence);
    }
  });

  // Global Cmd+V screenshot paste
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        if (state.page !== 'practice') switchPage('practice');
        if (state.mode !== 'screenshot') switchMode('screenshot');
        readImageFile(item.getAsFile());
        toast('已粘贴截图，点击「识别并解析」开始分析');
        break;
      }
    }
  });

  // Drag & drop on screenshot zone
  const dz = document.getElementById('dropzone');
  dz.addEventListener('dragover', (e) => {
    e.preventDefault();
    dz.classList.add('dragover');
  });
  dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
  dz.addEventListener('drop', (e) => {
    e.preventDefault();
    dz.classList.remove('dragover');
    readImageFile(e.dataTransfer.files[0]);
  });
});
