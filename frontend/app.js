// JP Study Studio — Bear Three-Pane Frontend

const state = {
  view: 'all', // 'all' | 'fav' | 'vocab' | 'daily' | 'settings'
  exercises: [],
  vocab: [],
  selectedExerciseId: null,
  selectedVocabId: null,
  settings: {},
  screenshotDataUrl: '',
  dailyLevel: 'N3',
  dailyType: 'choice',
  currentDaily: null,
  savedDailyExerciseId: null,
  dictEntry: null,
  dictSentence: '',
  statsDays: 7,
  statsData: null,
  ankiConnected: null,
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
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

let toastTimer = null;
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.toggle('err', isError);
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

function showCanvas(name) {
  ['composer', 'detail', 'vocab', 'daily', 'stats', 'settings', 'empty'].forEach((k) => {
    document.getElementById(`canvas-${k}`).classList.toggle('hidden', k !== name);
  });
}

// ---- Theme ----
function initTheme() {
  const saved = localStorage.getItem('jp-study-theme') || 'light';
  document.documentElement.setAttribute('data-theme', saved);
  document.getElementById('theme-btn').textContent = saved === 'dark' ? '☀️' : '🌙';
}

function toggleTheme() {
  const cur = document.documentElement.getAttribute('data-theme') || 'light';
  const next = cur === 'dark' ? 'light' : 'dark';
  document.documentElement.setAttribute('data-theme', next);
  localStorage.setItem('jp-study-theme', next);
  document.getElementById('theme-btn').textContent = next === 'dark' ? '☀️' : '🌙';
}

// ---- View Switching ----
async function switchView(view) {
  state.view = view;
  document.querySelectorAll('.pane-nav .nav-item').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.view === view);
  });
  const widget = document.getElementById('sidebar-score-widget');
  if (widget) widget.classList.toggle('active', view === 'stats');

  const paneList = document.getElementById('pane-list');
  const btnNew = document.getElementById('btn-new-primary');
  const btnBatch = document.getElementById('btn-batch-vocab');
  const search = document.getElementById('list-search');

  if (view === 'daily' || view === 'settings' || view === 'stats') {
    paneList.classList.add('hidden');
    showCanvas(view);
    if (view === 'settings') loadSettings();
    if (view === 'stats') loadStats();
    return;
  }

  paneList.classList.remove('hidden');
  search.value = '';

  if (view === 'vocab') {
    btnNew.classList.add('hidden');
    btnBatch.classList.remove('hidden');
    search.placeholder = '搜索生词、假名或释义…';
    await loadVocabList();
    if (state.vocab.length) {
      selectVocab(state.selectedVocabId || state.vocab[0].id);
    } else {
      showCanvas('empty');
    }
  } else {
    btnNew.classList.remove('hidden');
    btnBatch.classList.add('hidden');
    search.placeholder = '搜索句子、口语或语法…';
    await loadExerciseList();
    if (state.exercises.length) {
      const target =
        state.exercises.find((x) => x.id === state.selectedExerciseId) || state.exercises[0];
      selectExercise(target.id);
    } else {
      openComposer('manual');
    }
  }
}

function onListSearch() {
  if (state.view === 'vocab') loadVocabList();
  else loadExerciseList();
}

// ---- Middle List Rendering ----
async function loadExerciseList() {
  const q = document.getElementById('list-search').value.trim();
  const params = new URLSearchParams();
  if (state.view === 'fav') params.set('fav', '1');
  if (q) params.set('q', q);
  try {
    const data = await api(`/api/exercises?${params.toString()}`);
    state.exercises = data.items || [];
    renderExerciseList();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderExerciseList() {
  const el = document.getElementById('list-scroll');
  if (!state.exercises.length) {
    el.innerHTML = `<div class="empty-state" style="padding:36px 16px">${
      state.view === 'fav' ? '还没有收藏的句子' : '暂无留档，点上方「+ 新练习」开始'
    }</div>`;
    return;
  }
  el.innerHTML = state.exercises
    .map((ex) => {
      const active = ex.id === state.selectedExerciseId ? 'active' : '';
      const scoreBadge =
        ex.score !== null && ex.score !== undefined
          ? `<span class="score-pill ${ex.score >= 85 ? 'high' : ex.score < 70 ? 'low' : ''}" style="padding:0 6px;font-size:10.5px">${ex.score}分</span> `
          : '';
      return `
      <div class="list-item ${active}" onclick="selectExercise(${ex.id})">
        <div class="list-item-meta">
          <span>${escapeHtml(ex.created_at.slice(5, 16))} · ${escapeHtml(ex.card_type)}</span>
          <span>${scoreBadge}${ex.is_favorite ? '⭐' : ''}${ex.anki_note_id ? ' <span class="text-ok">✓</span>' : ''}</span>
        </div>
        <div class="list-item-title">${escapeHtml(ex.stem)}</div>
        <div class="list-item-sub jp-serif">${escapeHtml(ex.answer)}</div>
      </div>`;
    })
    .join('');
}

async function loadVocabList() {
  const q = document.getElementById('list-search').value.trim();
  const params = q ? `?q=${encodeURIComponent(q)}` : '';
  try {
    const data = await api(`/api/vocab${params}`);
    state.vocab = data.items || [];
    renderVocabList();
  } catch (err) {
    toast(err.message, true);
  }
}

function renderVocabList() {
  const el = document.getElementById('list-scroll');
  if (!state.vocab.length) {
    el.innerHTML = `<div class="empty-state" style="padding:36px 16px">生词本为空，在右侧译文中点击词语即可加入</div>`;
    return;
  }
  el.innerHTML = state.vocab
    .map((v) => {
      const active = v.id === state.selectedVocabId ? 'active' : '';
      return `
      <div class="list-item ${active}" onclick="selectVocab(${v.id})">
        <div class="list-item-meta">
          <span>${escapeHtml(v.reading || v.pos || '生词')}</span>
          <span>${v.anki_note_id ? '<span class="text-ok">✓ Anki</span>' : '待同步'}</span>
        </div>
        <div class="list-item-title jp-serif" style="font-size:14.5px;font-weight:600">${escapeHtml(v.word)}</div>
        <div class="list-item-sub">${escapeHtml(v.meaning)}</div>
      </div>`;
    })
    .join('');
}

async function refreshCounts() {
  try {
    const [allEx, favEx, vo] = await Promise.all([
      api('/api/exercises'),
      api('/api/exercises?fav=1'),
      api('/api/vocab'),
    ]);
    document.getElementById('count-all').textContent = (allEx.items || []).length;
    document.getElementById('count-fav').textContent = (favEx.items || []).length;
    document.getElementById('count-vocab').textContent = (vo.items || []).length;
  } catch {
    // ignore
  }
}

// ---- Composer (New Practice) ----
function openComposer(mode = 'manual') {
  if (state.view === 'daily' || state.view === 'settings' || state.view === 'vocab') {
    state.view = 'all';
    document.querySelectorAll('.pane-nav .nav-item').forEach((b) =>
      b.classList.toggle('active', b.dataset.view === 'all')
    );
    document.getElementById('pane-list').classList.remove('hidden');
    document.getElementById('btn-new-primary').classList.remove('hidden');
    document.getElementById('btn-batch-vocab').classList.add('hidden');
    loadExerciseList();
  }
  state.selectedExerciseId = null;
  renderExerciseList();
  showCanvas('composer');
  document.getElementById('comp-tab-manual').classList.toggle('active', mode === 'manual');
  document.getElementById('comp-tab-ss').classList.toggle('active', mode === 'screenshot');
  document.getElementById('comp-manual').classList.toggle('hidden', mode !== 'manual');
  document.getElementById('comp-screenshot').classList.toggle('hidden', mode !== 'screenshot');
}

function clearManual() {
  document.getElementById('manual-stem').value = '';
  document.getElementById('manual-orig').value = '';
}

async function submitManual() {
  const stem = document.getElementById('manual-stem').value.trim();
  const orig = document.getElementById('manual-orig').value.trim();
  if (!stem || !orig) {
    toast('请填写中文原文和你的日语译文', true);
    return;
  }
  const btn = document.getElementById('btn-submit-manual');
  btn.disabled = true;
  btn.textContent = 'AI 批改中…';
  try {
    const data = await api('/api/ai/correct', {
      method: 'POST',
      body: JSON.stringify({ stem, original_translation: orig }),
    });
    clearManual();
    await loadExerciseList();
    await refreshCounts();
    loadStats();
    selectExercise(data.exercise.id);
    toast(data.exercise.score != null ? `批改完成（${data.exercise.score} 分），已自动留档` : '批改完成，已自动留档');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ AI 纠错并留档';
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

function handleFileSelect(e) {
  readImageFile(e.target.files[0]);
}

async function submitScreenshot() {
  if (!state.screenshotDataUrl) {
    toast('请先粘贴或上传一张截图', true);
    return;
  }
  const btn = document.getElementById('btn-submit-ss');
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
    clearScreenshot();
    await loadExerciseList();
    await refreshCounts();
    loadStats();
    selectExercise(data.exercise.id);
    toast(data.exercise.score != null ? `截图解析完成（${data.exercise.score} 分），已自动留档` : '截图解析完成，已自动留档');
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '✨ 识别并解析';
  }
}

// ---- Exercise Detail Canvas ----
function getSelectedExercise() {
  return state.exercises.find((x) => x.id === state.selectedExerciseId) || null;
}

function selectExercise(id) {
  state.selectedExerciseId = id;
  renderExerciseList();
  const ex = getSelectedExercise();
  if (!ex) {
    showCanvas('empty');
    return;
  }
  closeDict();
  document.getElementById('edit-drawer').classList.add('hidden');
  showCanvas('detail');

  document.getElementById('det-type').textContent = ex.card_type || '翻译纠错';
  const isTranslation = ex.card_type === '翻译纠错';
  const scoreEl = document.getElementById('det-score');
  if (isTranslation && ex.score !== null && ex.score !== undefined) {
    scoreEl.classList.remove('hidden', 'high', 'low');
    if (ex.score >= 85) scoreEl.classList.add('high');
    else if (ex.score < 70) scoreEl.classList.add('low');
    scoreEl.textContent = `${ex.score} 分`;
  } else {
    scoreEl.classList.add('hidden');
  }
  const editScoreWrap = document.getElementById('edit-score')?.parentElement;
  if (editScoreWrap) editScoreWrap.classList.toggle('hidden', !isTranslation);
  document.getElementById('det-date').textContent = ex.created_at.slice(0, 16);
  document.getElementById('det-stem').textContent = ex.stem || '';

  const origWrap = document.getElementById('det-orig-wrap');
  if (ex.original_translation) {
    origWrap.classList.remove('hidden');
    document.getElementById('det-orig').textContent = ex.original_translation;
  } else {
    origWrap.classList.add('hidden');
  }

  document.getElementById('det-answer').innerHTML = tokenizeJapanese(ex.answer);

  const casualWrap = document.getElementById('det-casual-wrap');
  if (ex.casual_jp) {
    casualWrap.classList.remove('hidden');
    document.getElementById('det-casual').innerHTML = tokenizeJapanese(ex.casual_jp);
  } else {
    casualWrap.classList.add('hidden');
  }

  // Options
  const optWrap = document.getElementById('det-options-wrap');
  if (ex.options && ex.options.length) {
    optWrap.classList.remove('hidden');
    document.getElementById('det-options').innerHTML = ex.options
      .map((o, i) => `<span class="chip">${String.fromCharCode(65 + i)}. ${escapeHtml(o)}</span>`)
      .join('');
  } else {
    optWrap.classList.add('hidden');
  }

  // Diff Corrections
  const corrWrap = document.getElementById('det-corr-wrap');
  if (ex.corrections && ex.corrections.length) {
    corrWrap.classList.remove('hidden');
    document.getElementById('det-corr-list').innerHTML = ex.corrections
      .map(
        (c) => `
        <div class="diff-row">
          <div class="diff-pair">
            <span class="diff-del jp-serif">${escapeHtml(c.original)}</span>
            <span class="muted">→</span>
            <span class="diff-add jp-serif">${escapeHtml(c.revised)}</span>
          </div>
          <div class="diff-reason">${escapeHtml(c.reason)}</div>
        </div>`
      )
      .join('');
  } else {
    corrWrap.classList.add('hidden');
  }

  document.getElementById('det-explanation').textContent = ex.explanation || '';

  // Examples
  const exWrap = document.getElementById('det-examples-wrap');
  if (ex.examples && ex.examples.length) {
    exWrap.classList.remove('hidden');
    document.getElementById('det-examples').innerHTML = ex.examples
      .map((e) => `<li>${tokenizeJapanese(e)}</li>`)
      .join('');
  } else {
    exWrap.classList.add('hidden');
  }

  // Grammar points
  const gWrap = document.getElementById('det-grammar-wrap');
  if (ex.grammar_points && ex.grammar_points.length) {
    gWrap.classList.remove('hidden');
    document.getElementById('det-grammar').innerHTML = ex.grammar_points
      .map((g) => `<span class="chip">${escapeHtml(g)}</span>`)
      .join('');
  } else {
    gWrap.classList.add('hidden');
  }

  // Edit drawer fields
  document.getElementById('edit-answer').value = ex.answer || '';
  document.getElementById('edit-casual').value = ex.casual_jp || '';
  document.getElementById('edit-explanation').value = ex.explanation || '';
  document.getElementById('edit-tags').value = (ex.tags || []).join(', ');
  document.getElementById('edit-score').value = ex.score !== null && ex.score !== undefined ? ex.score : '';

  document.getElementById('btn-det-fav').textContent = ex.is_favorite ? '⭐ 已收藏' : '☆ 收藏';
  const ankiBtn = document.getElementById('btn-det-anki');
  if (ex.anki_note_id) {
    ankiBtn.textContent = '✓ 已入 Anki';
    ankiBtn.disabled = true;
  } else {
    ankiBtn.textContent = '导入 Anki';
    ankiBtn.disabled = false;
  }
  checkDetailDuplicate(ex);
}

async function checkDetailDuplicate(ex) {
  const el = document.getElementById('det-dup');
  if (ex.anki_note_id) {
    el.className = 'text-ok';
    el.textContent = `Note #${ex.anki_note_id}`;
    return;
  }
  el.className = 'muted';
  el.textContent = '';
  try {
    const res = await api('/api/anki/preview', { method: 'POST', body: JSON.stringify(ex) });
    if (res.duplicate_ids && res.duplicate_ids.length) {
      el.className = 'text-err';
      el.textContent = `⚠️ Anki 已有重复 (#${res.duplicate_ids[0]})`;
    }
  } catch {
    // Anki offline, stay quiet
  }
}

function toggleEditDrawer() {
  document.getElementById('edit-drawer').classList.toggle('hidden');
}

async function saveDetailEdits() {
  const ex = getSelectedExercise();
  if (!ex) return;
  const tags = document
    .getElementById('edit-tags')
    .value.split(/[,，]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const rawScore = document.getElementById('edit-score').value.trim();
  try {
    await api(`/api/exercises/${ex.id}`, {
      method: 'PATCH',
      body: JSON.stringify({
        answer: document.getElementById('edit-answer').value.trim(),
        casual_jp: document.getElementById('edit-casual').value.trim(),
        explanation: document.getElementById('edit-explanation').value.trim(),
        tags,
        score: rawScore === '' ? null : Number(rawScore),
      }),
    });
    await loadExerciseList();
    loadStats();
    selectExercise(ex.id);
    toast('修改已保存');
  } catch (err) {
    toast(err.message, true);
  }
}

async function toggleDetailFav() {
  const ex = getSelectedExercise();
  if (!ex) return;
  try {
    const next = !ex.is_favorite;
    await api(`/api/exercises/${ex.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ is_favorite: next }),
    });
    await loadExerciseList();
    await refreshCounts();
    if (state.view === 'fav' && !next) {
      if (state.exercises.length) selectExercise(state.exercises[0].id);
      else showCanvas('empty');
    } else {
      selectExercise(ex.id);
    }
    toast(next ? '已加入收藏夹' : '已取消收藏');
  } catch (err) {
    toast(err.message, true);
  }
}

async function importDetailToAnki() {
  const ex = getSelectedExercise();
  if (!ex) return;
  const btn = document.getElementById('btn-det-anki');
  btn.disabled = true;
  btn.textContent = '导入中…';
  try {
    const res = await api(`/api/anki/import-exercise/${ex.id}`, { method: 'POST', body: '{}' });
    await loadExerciseList();
    selectExercise(ex.id);
    toast(`已导入 ${res.result.deck}（Note ID: ${res.result.note_id}）`);
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
    btn.textContent = '导入 Anki';
  }
}

async function deleteDetail() {
  const ex = getSelectedExercise();
  if (!ex || !confirm('确定删除这条留档记录吗？（不会删除 Anki 中已导入的卡片）')) return;
  try {
    await api(`/api/exercises/${ex.id}`, { method: 'DELETE' });
    await loadExerciseList();
    await refreshCounts();
    loadStats();
    if (state.exercises.length) selectExercise(state.exercises[0].id);
    else showCanvas('empty');
    toast('已删除');
  } catch (err) {
    toast(err.message, true);
  }
}

// ---- Dictionary Lookup ----
function closeDict() {
  document.getElementById('dict-card').classList.add('hidden');
  document.querySelectorAll('.word-token.active').forEach((t) => t.classList.remove('active'));
}

async function triggerLookup(word, sentence) {
  const clean = (word || '').trim();
  if (!clean) return;
  state.dictEntry = null;
  state.dictSentence = sentence || '';

  const card = document.getElementById('dict-card');
  card.classList.remove('hidden');
  document.getElementById('dict-word').textContent = clean;
  document.getElementById('dict-reading').textContent = '';
  document.getElementById('dict-pos').textContent = '';
  document.getElementById('dict-loading').textContent = '正在结合当前句意查词…';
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
    const btn = document.getElementById('btn-add-vocab');
    btn.disabled = false;
    btn.textContent = '+ 加入生词本';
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
        exercise_id: state.selectedExerciseId,
      }),
    });
    btn.textContent = '✓ 已加入生词本';
    refreshCounts();
    toast(`已将「${state.dictEntry.word}」收入生词本`);
  } catch (err) {
    toast(err.message, true);
    btn.disabled = false;
  }
}

// ---- Vocab Detail ----
function selectVocab(id) {
  state.selectedVocabId = id;
  renderVocabList();
  const v = state.vocab.find((x) => x.id === id);
  if (!v) {
    showCanvas('empty');
    return;
  }
  showCanvas('vocab');
  document.getElementById('vdet-pos').textContent = v.pos || '生词';
  document.getElementById('vdet-date').textContent = v.created_at.slice(0, 16);
  document.getElementById('vdet-word').textContent = v.word;
  document.getElementById('vdet-reading').textContent = v.reading || '';
  document.getElementById('vdet-meaning').textContent = v.meaning || '';

  document.getElementById('vdet-ctx-wrap').classList.toggle('hidden', !v.context_note);
  document.getElementById('vdet-ctx').textContent = v.context_note || '';
  document.getElementById('vdet-sent-wrap').classList.toggle('hidden', !v.source_sentence);
  document.getElementById('vdet-sent').textContent = v.source_sentence || '';

  const btn = document.getElementById('btn-vdet-anki');
  if (v.anki_note_id) {
    btn.textContent = '✓ 已入 Anki';
    btn.disabled = true;
  } else {
    btn.textContent = `导入 ${state.settings.vocab_deck || '日语::生词'}`;
    btn.disabled = false;
  }
}

async function importVocabDetail() {
  if (!state.selectedVocabId) return;
  try {
    const res = await api(`/api/anki/import-vocab/${state.selectedVocabId}`, {
      method: 'POST',
      body: '{}',
    });
    await loadVocabList();
    selectVocab(state.selectedVocabId);
    toast(`已导入 ${res.result.deck}（Note ID: ${res.result.note_id}）`);
  } catch (err) {
    toast(err.message, true);
  }
}

async function importAllVocab() {
  const btn = document.getElementById('btn-batch-vocab');
  btn.disabled = true;
  try {
    const res = await api('/api/anki/import-vocab-batch', { method: 'POST', body: '{}' });
    if (res.errors && res.errors.length) toast(res.errors[0], true);
    else if (res.imported === 0 && res.skipped === 0) toast('所有生词都已同步到 Anki');
    else toast(`批量导入完成：新增 ${res.imported} 个，跳过重复 ${res.skipped} 个`);
    await loadVocabList();
    if (state.selectedVocabId) selectVocab(state.selectedVocabId);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
  }
}

async function deleteVocabDetail() {
  if (!state.selectedVocabId || !confirm('确定从生词本删除这个词吗？')) return;
  try {
    await api(`/api/vocab/${state.selectedVocabId}`, { method: 'DELETE' });
    await loadVocabList();
    await refreshCounts();
    if (state.vocab.length) selectVocab(state.vocab[0].id);
    else showCanvas('empty');
    toast('已删除');
  } catch (err) {
    toast(err.message, true);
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
      document.getElementById('daily-trans-badge').textContent = `JLPT ${state.dailyLevel} · 今日翻译`;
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
          (opt, idx) =>
            `<button class="quiz-opt" onclick="answerDailyChoice(${idx})">${String.fromCharCode(65 + idx)}. ${escapeHtml(opt)}</button>`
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

function answerDailyChoice(idx) {
  const q = state.currentDaily;
  if (!q) return;
  const correctIdx = Number(q.answer_index || 0);
  document.querySelectorAll('#daily-options .quiz-opt').forEach((b, i) => {
    b.disabled = true;
    if (i === correctIdx) b.classList.add('correct');
    else if (i === idx) b.classList.add('wrong');
  });
  document.getElementById('daily-result-title').textContent =
    idx === correctIdx ? `✅ 回答正确！答案：${q.answer}` : `❌ 答错了，正确答案：${q.answer}`;
  document.getElementById('daily-explanation').textContent = q.explanation || '';
  document.getElementById('daily-full').textContent = q.casual_jp ? `完整句：${q.casual_jp}` : '';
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
      refreshCounts();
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
  if (isFav) toast('已留档并收藏');
  return res.exercise.id;
}

async function importDailyToAnki() {
  try {
    const id = await saveDailyChoice(false);
    if (!id) return;
    const res = await api(`/api/anki/import-exercise/${id}`, { method: 'POST', body: '{}' });
    toast(`已导入 ${res.result.deck}（Note ID: ${res.result.note_id}）`);
  } catch (err) {
    toast(err.message, true);
  }
}

function sendDailyToComposer() {
  if (!state.currentDaily) return;
  openComposer('manual');
  document.getElementById('manual-stem').value = state.currentDaily.stem || '';
  document.getElementById('manual-orig').value = '';
  document.getElementById('manual-orig').focus();
}

// ---- Settings & Anki ----
async function loadSettings() {
  try {
    const s = await api('/api/settings');
    state.settings = s;
    document.getElementById('set-provider').value = s.provider || 'gemini';
    document.getElementById('set-model').value = s.model || '';
    document.getElementById('set-baseurl').value = s.base_url || '';
    document.getElementById('set-apikey').value = '';
    document.getElementById('apikey-hint').textContent = s.has_api_key
      ? `（已保存：${s.api_key_masked}）`
      : '（未填写）';
    document.getElementById('set-anki-url').value = s.anki_url || 'http://127.0.0.1:8765';
    document.getElementById('set-grammar-deck').value = s.grammar_deck || '日语::语法';
    document.getElementById('set-vocab-deck').value = s.vocab_deck || '日语::生词';
    document.getElementById('model-text').textContent = s.has_api_key ? s.model : '未配置模型';
  } catch (err) {
    toast(err.message, true);
  }
}

function onProviderChange() {
  const p = document.getElementById('set-provider').value;
  const m = document.getElementById('set-model');
  if (p === 'gemini' && !m.value.includes('gemini')) m.value = 'gemini-2.5-flash';
  else if (p === 'claude' && !m.value.includes('claude')) m.value = 'claude-3-5-sonnet-latest';
}

async function saveSettings() {
  try {
    await api('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({
        provider: document.getElementById('set-provider').value,
        api_key: document.getElementById('set-apikey').value.trim(),
        model: document.getElementById('set-model').value.trim(),
        base_url: document.getElementById('set-baseurl').value.trim(),
        anki_url: document.getElementById('set-anki-url').value.trim(),
        grammar_deck: document.getElementById('set-grammar-deck').value.trim(),
        vocab_deck: document.getElementById('set-vocab-deck').value.trim(),
      }),
    });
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
    chips.innerHTML = models.length
      ? models
          .map(
            (m) =>
              `<button type="button" class="btn" onclick="document.getElementById('set-model').value='${escapeHtml(m)}'">${escapeHtml(m)}</button>`
          )
          .join('')
      : '<span class="muted">未返回模型列表</span>';
    if (models.length) toast(`已拉取 ${models.length} 个模型，点击填入`);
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
    toast(`AI 连接成功（${res.elapsed_ms} ms）`);
  } catch (err) {
    toast(err.message, true);
  } finally {
    btn.disabled = false;
    btn.textContent = '测试连接';
  }
}

async function refreshAnkiStatus(notify = false) {
  const btn = document.getElementById('btn-anki-reconnect');
  if (btn && notify) {
    btn.disabled = true;
    btn.textContent = '连接中…';
  }
  try {
    const st = await api('/api/anki/status');
    const prev = state.ankiConnected;
    state.ankiConnected = !!st.connected;
    const dot = document.getElementById('anki-dot');
    const txt = document.getElementById('anki-text');
    const setSt = document.getElementById('settings-anki-status');
    const detail = document.getElementById('anki-detail-box');
    if (st.connected) {
      dot.className = 'dot ok';
      txt.textContent = 'Anki 已连接';
      if (btn) {
        btn.textContent = '↻';
        btn.title = '重新检测 Anki 状态';
      }
      setSt.className = 'text-ok';
      setSt.textContent = `● 已连接 (v${st.version})`;
      detail.textContent = `语法牌组「${st.grammar_deck}」${st.grammar_deck_exists ? '✓' : '未建'} · 生词牌组「${st.vocab_deck}」${st.vocab_deck_exists ? '✓' : '未建'}`;
      if (notify) toast('AnkiConnect 已连接');
      else if (prev === false) toast('已自动连接到 Anki');
    } else {
      dot.className = 'dot err';
      txt.textContent = 'Anki 未连接';
      if (btn) {
        btn.textContent = '重连';
        btn.title = '点击重新连接 Anki';
      }
      setSt.className = 'text-err';
      setSt.textContent = '● 未连接';
      detail.textContent = st.error || '请打开 Anki 并启用 AnkiConnect';
      if (notify) toast(st.error || '无法连接 Anki，请确认已打开 Anki', true);
    }
  } catch (err) {
    if (notify) toast(err.message, true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

let ankiPollTimer = null;
function scheduleAnkiPoll() {
  clearTimeout(ankiPollTimer);
  const interval = state.ankiConnected ? 30000 : 5000;
  ankiPollTimer = setTimeout(async () => {
    if (!document.hidden) await refreshAnkiStatus(false);
    scheduleAnkiPoll();
  }, interval);
}

async function setupAnkiDecks() {
  try {
    const res = await api('/api/anki/setup', { method: 'POST', body: '{}' });
    await refreshAnkiStatus(false);
    const created = [...(res.created_decks || []), ...(res.created_models || [])];
    toast(created.length ? `已初始化：${created.join('、')}` : '牌组与模板均已就绪');
  } catch (err) {
    toast(err.message, true);
  }
}

// ---- Score Stats & SVG Trend Charts ----
function setStatsRange(days) {
  state.statsDays = days;
  document.querySelectorAll('#stats-range-group .seg-btn').forEach((b) => {
    b.classList.toggle('active', Number(b.dataset.days) === days);
  });
  loadStats();
}

async function loadStats() {
  try {
    const qs = state.statsDays > 0 ? `?days=${state.statsDays}` : '';
    const data = await api(`/api/stats${qs}`);
    state.statsData = data;
    renderSidebarMiniStats(data);
    renderFullStats(data);
  } catch {
    // ignore
  }
}

function renderSidebarMiniStats(data) {
  const todayEl = document.getElementById('mini-today-score');
  const overallEl = document.getElementById('mini-overall-score');
  const sparkEl = document.getElementById('mini-sparkline');
  if (!todayEl) return;

  todayEl.textContent = data.today_score !== null ? data.today_score : '--';
  overallEl.textContent = data.overall_avg !== null ? data.overall_avg : '--';

  const series = (data.series || []).slice(-14);
  if (!series.length) {
    sparkEl.innerHTML = `<span class="muted" style="font-size:11px">完成一次翻译后显示曲线</span>`;
    return;
  }

  const w = 160;
  const h = 34;
  const pad = 4;
  const vals = series.map((d) => d.daily_avg);
  const minV = Math.max(0, Math.min(...vals) - 8);
  const maxV = Math.min(100, Math.max(...vals) + 8);
  const span = Math.max(10, maxV - minV);

  const pts = series.map((d, i) => {
    const x = series.length === 1 ? w / 2 : pad + (i / (series.length - 1)) * (w - pad * 2);
    const y = h - pad - ((d.daily_avg - minV) / span) * (h - pad * 2);
    return { x, y };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath =
    pts.length > 1
      ? `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${h} L${pts[0].x.toFixed(1)},${h} Z`
      : '';
  const last = pts[pts.length - 1];

  sparkEl.innerHTML = `
    <svg viewBox="0 0 ${w} ${h}" width="100%" height="${h}" style="overflow:visible">
      <defs>
        <linearGradient id="sparkFill" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.24"/>
          <stop offset="100%" stop-color="var(--primary)" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${areaPath ? `<path d="${areaPath}" fill="url(#sparkFill)"/>` : ''}
      ${pts.length > 1 ? `<path d="${linePath}" fill="none" stroke="var(--primary)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
      <circle cx="${last.x.toFixed(1)}" cy="${last.y.toFixed(1)}" r="3.2" fill="var(--primary)"/>
    </svg>`;
}

function renderFullStats(data) {
  document.getElementById('stat-today').textContent = data.today_score !== null ? data.today_score : '--';
  document.getElementById('stat-today-sub').textContent =
    data.today_score !== null
      ? `今日即时评分`
      : data.latest_score !== null
      ? `最近一次：${data.latest_score} 分`
      : '今日尚未评分';

  document.getElementById('stat-overall').textContent = data.overall_avg !== null ? data.overall_avg : '--';
  document.getElementById('stat-overall-sub').textContent = `累计已评 ${data.total_scored || 0} 题`;
  document.getElementById('stat-best').textContent = data.best_score !== null ? data.best_score : '--';
  document.getElementById('stat-days').textContent = data.practice_days || 0;

  const container = document.getElementById('trend-chart-svg');
  const series = data.series || [];
  if (!series.length) {
    container.innerHTML = `<div class="empty-state" style="padding:48px 16px">还没有评分记录。<br/>完成一次新的翻译练习（或在已有留档点「编辑」补填分数），这里就会生成你的每日成长折线图。</div>`;
    return;
  }

  const W = 680;
  const H = 260;
  const padL = 38;
  const padR = 20;
  const padT = 18;
  const padB = 34;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const yTicks = [0, 25, 50, 75, 100];
  const yOf = (v) => padT + ((100 - v) / 100) * plotH;
  const xOf = (i) => (series.length === 1 ? padL + plotW / 2 : padL + (i / (series.length - 1)) * plotW);

  const gridSvg = yTicks
    .map((t) => {
      const y = yOf(t).toFixed(1);
      return `
        <line x1="${padL}" y1="${y}" x2="${W - padR}" y2="${y}" stroke="var(--border)" stroke-width="1" stroke-dasharray="${t === 0 ? '' : '3,3'}"/>
        <text x="${padL - 8}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="11">${t}</text>`;
    })
    .join('');

  const dailyPts = series.map((d, i) => ({ x: xOf(i), y: yOf(d.daily_avg), d }));
  const cumPts = series.map((d, i) => ({ x: xOf(i), y: yOf(d.cumulative_avg), d }));

  const dailyPath = dailyPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const cumPath = cumPts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath =
    dailyPts.length > 1
      ? `${dailyPath} L${dailyPts[dailyPts.length - 1].x.toFixed(1)},${yOf(0).toFixed(1)} L${dailyPts[0].x.toFixed(1)},${yOf(0).toFixed(1)} Z`
      : '';

  const step = Math.max(1, Math.ceil(series.length / 7));
  const xLabels = series
    .map((d, i) => {
      if (i % step !== 0 && i !== series.length - 1) return '';
      return `<text x="${xOf(i).toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="var(--muted)" font-size="11">${d.date.slice(5)}</text>`;
    })
    .join('');

  const pointsSvg = dailyPts
    .map(
      (p, i) => `
      <circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="4.5" fill="var(--bg-pane-3)" stroke="var(--primary)" stroke-width="2.2"/>
      <circle cx="${cumPts[i].x.toFixed(1)}" cy="${cumPts[i].y.toFixed(1)}" r="3" fill="var(--success)"/>
      <rect x="${(p.x - 16).toFixed(1)}" y="${padT}" width="32" height="${plotH}" fill="transparent" style="cursor:pointer"
        onmouseenter="showChartTip(event, ${i})" onmouseleave="hideChartTip()"/>`
    )
    .join('');

  container.innerHTML = `
    <svg viewBox="0 0 ${W} ${H}" width="100%" style="display:block">
      <defs>
        <linearGradient id="mainAreaGrad" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.18"/>
          <stop offset="100%" stop-color="var(--primary)" stop-opacity="0"/>
        </linearGradient>
      </defs>
      ${gridSvg}
      ${areaPath ? `<path d="${areaPath}" fill="url(#mainAreaGrad)"/>` : ''}
      ${cumPts.length > 1 ? `<path d="${cumPath}" fill="none" stroke="var(--success)" stroke-width="2" stroke-dasharray="5,4"/>` : ''}
      ${dailyPts.length > 1 ? `<path d="${dailyPath}" fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>` : ''}
      ${xLabels}
      ${pointsSvg}
    </svg>`;
}

function showChartTip(evt, idx) {
  const series = state.statsData?.series || [];
  const item = series[idx];
  if (!item) return;
  const wrap = document.getElementById('trend-chart-wrap');
  const tip = document.getElementById('trend-tooltip');
  const rect = wrap.getBoundingClientRect();
  tip.innerHTML = `
    <div style="font-weight:700">${item.date}（${item.count} 题）</div>
    <div>当天评分：<strong>${item.daily_avg}</strong></div>
    <div>总体均分：<strong>${item.cumulative_avg}</strong></div>`;
  tip.style.left = `${evt.clientX - rect.left}px`;
  tip.style.top = `${evt.clientY - rect.top}px`;
  tip.classList.remove('hidden');
}

function hideChartTip() {
  document.getElementById('trend-tooltip').classList.add('hidden');
}

// ---- Events & Init ----
document.addEventListener('DOMContentLoaded', async () => {
  initTheme();
  await loadSettings();
  await refreshAnkiStatus(false);
  scheduleAnkiPoll();
  window.addEventListener('focus', () => refreshAnkiStatus(false));
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) refreshAnkiStatus(false);
  });
  await refreshCounts();
  loadStats();
  await switchView('all');

  // Daily level & type switchers
  document.querySelectorAll('#daily-level-group .seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.dailyLevel = btn.dataset.level;
      document.getElementById('nav-daily-level').textContent = state.dailyLevel;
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

  // Click token + drag-select phrase lookup
  const zone = document.getElementById('lookup-zone');
  zone.addEventListener('click', (e) => {
    const token = e.target.closest('.word-token');
    if (!token) return;
    const sel = window.getSelection().toString().trim();
    if (sel.length >= 2 && sel !== token.dataset.word) return;
    document.querySelectorAll('.word-token.active').forEach((t) => t.classList.remove('active'));
    token.classList.add('active');
    const sentence = token.closest('p, li')?.textContent?.trim() || getSelectedExercise()?.answer || '';
    triggerLookup(token.dataset.word, sentence);
  });

  zone.addEventListener('mouseup', (e) => {
    if (e.target.closest('#dict-card')) return;
    const sel = window.getSelection().toString().trim();
    if (sel.length >= 2 && /[\u3040-\u30ff\u4e00-\u9faf]/.test(sel)) {
      const sentence = e.target.closest('p, li')?.textContent?.trim() || getSelectedExercise()?.answer || '';
      triggerLookup(sel, sentence);
    }
  });

  // Global Cmd+V screenshot paste
  window.addEventListener('paste', (e) => {
    const items = e.clipboardData?.items || [];
    for (const item of items) {
      if (item.type.startsWith('image/')) {
        openComposer('screenshot');
        readImageFile(item.getAsFile());
        toast('已粘贴截图，点击「✨ 识别并解析」');
        break;
      }
    }
  });

  // Drag & drop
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
