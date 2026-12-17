const API_ORIGIN = location.origin;
const TOKEN_KEY = 'liveflow_session_token';
const apiUrl = path => new URL(path, API_ORIGIN).toString();
let authMode = 'login';
const assetUrl = path => /^https?:\/\//i.test(String(path || '')) ? path : apiUrl(path || '/');
let socket = null;
let appStarted = false;
let audioContext = null;
let audioUnlocked = false;
const speechQueue = [];
let speechBusy = false;
const state = {
  profile: { username: '' }, settings: {}, goals: {}, actions: [], counters: {},
  connection: { connected: false, connecting: false, username: '', error: '' },
  events: [], sounds: [], overlayKey: '', eventFilter: 'all', editingActionId: null
};
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const fmt = value => Number(value || 0).toLocaleString('id-ID');

async function api(url, options = {}) {
  const token = sessionStorage.getItem(TOKEN_KEY) || '';
  const response = await fetch(apiUrl(url), {
    ...options,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) }
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) { showLoginGate(); throw new Error(data.error || 'Sesi berakhir. Silakan masuk kembali.'); }
  if (!response.ok || data.ok === false) throw new Error(data.error || `Permintaan gagal (${response.status})`);
  return data;
}

function toast(message) {
  const el = $('#toast'); el.textContent = message; el.classList.add('show');
  clearTimeout(toast.timer); toast.timer = setTimeout(() => el.classList.remove('show'), 2600);
}

function pageName(page) {
  const map = { dashboard: 'Ringkasan', activity: 'Aktivitas LIVE', actions: 'Aksi & Event', voice: 'Suara & TTS', goals: 'Target LIVE', overlays: 'Overlay', settings: 'Pengaturan' };
  return map[page] || 'Ringkasan';
}

function navigate(page) {
  $$('.page').forEach(section => section.classList.toggle('active', section.id === `page-${page}`));
  $$('.nav-item[data-page]').forEach(button => button.classList.toggle('active', button.dataset.page === page));
  $('#page-title').textContent = pageName(page);
  $('#sidebar').classList.remove('open');
  history.replaceState(null, '', `#${page}`);
  if (page === 'voice') loadVoices();
}

function timeAgo(timestamp) {
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 5) return 'baru saja';
  if (seconds < 60) return `${seconds} dtk lalu`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} mnt lalu`;
  return new Date(timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
}

function eventIcon(type) {
  return ({ gift: '✧', comment: '☷', like: '♡', follow: '＋', share: '↗', join: '◉', viewer: '◌' })[type] || '•';
}
function eventDescription(event) {
  if (event.type === 'gift') return `mengirim ${event.gift || 'gift'} ×${event.count || 1} · ${fmt(event.coins)} koin`;
  if (event.type === 'comment') return event.text || 'mengirim komentar';
  if (event.type === 'like') return `memberi ${fmt(event.count)} Like`;
  if (event.type === 'follow') return 'mulai mengikuti LIVE';
  if (event.type === 'share') return 'membagikan LIVE';
  if (event.type === 'join') return 'bergabung ke LIVE';
  if (event.type === 'viewer') return `penonton: ${fmt(event.count)}`;
  return 'aktivitas baru';
}
function eventMarkup(event) {
  const demo = event.demo ? ' <small class="demo-mark">DEMO</small>' : '';
  return `<div class="event-row" data-event-type="${esc(event.type)}"><div class="event-avatar ${esc(event.type)}">${eventIcon(event.type)}</div><div class="event-main"><strong>${esc(event.user || 'Penonton')}${demo}</strong><p>${esc(eventDescription(event))}</p></div><span class="event-time">${timeAgo(event.timestamp || Date.now())}</span></div>`;
}
function renderEvents() {
  const recent = state.events.slice(0, 6);
  $('#dashboard-events').innerHTML = recent.length ? recent.map(eventMarkup).join('') : emptyEvents();
  const filtered = state.eventFilter === 'all' ? state.events : state.events.filter(event => event.type === state.eventFilter);
  $('#all-events').innerHTML = filtered.length ? filtered.map(eventMarkup).join('') : emptyEvents();
  $('#event-count').textContent = state.events.length;
}
function emptyEvents() {
  return `<div class="empty-state"><span>◷</span><strong>Belum ada aktivitas</strong><p>Event akan muncul di sini saat LIVE terhubung.</p></div>`;
}

function renderConnection() {
  const connected = Boolean(state.connection.connected);
  const connecting = Boolean(state.connection.connecting);
  const dotElements = [$('#side-status-dot'), $('.top-status .status-dot')];
  dotElements.forEach(dot => dot?.classList.toggle('online', connected));
  $('#side-status-text').textContent = connected ? 'Terhubung ke LIVE' : connecting ? 'Menghubungkan…' : 'Belum terhubung';
  $('#side-username').textContent = connected ? `@${state.connection.username}` : 'Hubungkan akun LIVE';
  $('#top-status').innerHTML = `<i class="status-dot ${connected ? 'online' : ''}"></i> ${connected ? 'Terhubung' : connecting ? 'Menghubungkan' : 'Offline'}`;
  $('#connect-button').disabled = connecting;
  $('#connect-button').innerHTML = connecting ? 'Menghubungkan…' : 'Hubungkan LIVE <span>→</span>';
  $('#disconnect-button').classList.toggle('hidden', !connected && !connecting);
  $('#username-input').value = state.connection.username || state.profile.username || '';
  $('#profile-avatar').textContent = (state.connection.username || 'LF').slice(0, 2).toUpperCase();
  $('#settings-username').textContent = state.profile.username ? `@${state.profile.username}` : 'Belum diatur';
  if (state.connection.error) {
    $('#connect-error').textContent = state.connection.error;
    $('#connect-error').classList.remove('hidden');
  } else $('#connect-error').classList.add('hidden');
  $('#connect-help').textContent = connected ? `Live @${state.connection.username} sedang tersambung. Event akan diproses otomatis.` : 'Masukkan username TikTok yang sedang melakukan siaran LIVE.';
}

function renderStats() {
  $('#stat-likes').textContent = fmt(state.counters.likes);
  $('#stat-coins').textContent = fmt(state.counters.coins);
  $('#stat-follows').textContent = fmt(state.counters.follows);
  $('#stat-shares').textContent = fmt(state.counters.shares);
  for (const key of ['likes', 'coins', 'follows']) {
    const goal = state.goals[key] || { target: 100 };
    const current = Number(state.counters[key] || 0);
    const target = Math.max(1, Number(goal.target || 1));
    const percent = Math.min(100, current / target * 100);
    const currentEl = $(`#goal-${key}-current`);
    const barEl = $(`#goal-${key}-bar`);
    if (currentEl) currentEl.textContent = `${fmt(current)} / ${fmt(target)}`;
    if (barEl) barEl.style.width = `${percent}%`;
  }
}

function triggerLabel(trigger = {}) {
  const typeMap = { gift: 'Gift', comment: 'Komentar', like: 'Like', follow: 'Follow', share: 'Share', join: 'Penonton masuk' };
  if (trigger.type === 'gift') return `${typeMap.gift} · minimal ${fmt(trigger.minCoins || 0)} koin`;
  if (trigger.type === 'comment') return trigger.keyword ? `Komentar berisi “${trigger.keyword}”` : 'Setiap komentar';
  if (trigger.type === 'like') return `Like · minimal ${fmt(trigger.threshold || 1)}`; 
  return typeMap[trigger.type] || 'Event';
}
function renderActions() {
  const list = $('#action-list');
  if (!state.actions.length) {
    list.innerHTML = `<div class="panel"><div class="empty-state"><span>✳</span><strong>Belum ada aksi</strong><p>Buat aksi pertama untuk menghubungkan event dengan alert.</p></div></div>`;
    return;
  }
  list.innerHTML = state.actions.map(action => `
    <article class="action-card" data-action-id="${esc(action.id)}">
      <span class="action-status ${action.enabled ? '' : 'off'}"></span>
      <div class="action-info"><strong>${esc(action.name)}</strong><p>${esc(action.effects?.message || '')}</p><div class="action-tags"><span class="tag">${esc(triggerLabel(action.trigger))}</span>${action.effects?.soundUrl ? '<span class="tag">♫ Sound alert</span>' : ''}${action.effects?.speak ? '<span class="tag">TTS aktif</span>' : ''}</div></div>
      <div class="action-tools"><label class="switch"><input type="checkbox" data-action-toggle="${esc(action.id)}" ${action.enabled ? 'checked' : ''}><span></span></label><button class="icon-button" data-action-delete="${esc(action.id)}" title="Hapus aksi">×</button></div>
    </article>`).join('');
}

function renderSoundSelects() {
  const options = state.sounds.map(file => `<option value="${esc(file.url)}">${esc(file.name)}</option>`).join('');
  const select = $('#action-sound');
  const old = select.value;
  select.innerHTML = `<option value="">Tanpa suara</option>${options}`;
  if ([...select.options].some(option => option.value === old)) select.value = old;
  $('#sound-count').textContent = `${state.sounds.length} FILE`;
  $('#sound-library').innerHTML = state.sounds.length ? state.sounds.map(file => `<div class="sound-row"><span class="sound-file-icon">♫</span><span><strong>${esc(file.name)}</strong><small>${(file.size / 1024).toFixed(0)} KB</small></span><button data-play-sound="${esc(assetUrl(file.url))}" title="Putar">▶</button><button data-delete-sound="${esc(file.name)}" title="Hapus">×</button></div>`).join('') : '<div class="empty-inline">Belum ada file suara. Unggah audio pertamamu.</div>';
}

async function loadSounds() {
  try { state.sounds = await api('/api/sounds'); renderSoundSelects(); } catch (error) { console.error(error); }
}

function renderSettings() {
  $('#tts-enabled').checked = Boolean(state.settings.ttsEnabled);
  $('#read-comments').checked = Boolean(state.settings.readComments);
  $('#read-gifts').checked = Boolean(state.settings.readGiftMessages);
  $('#audio-output').value = state.settings.audioOutput === 'overlay' ? 'overlay' : 'dashboard';
  $('#speech-rate').value = state.settings.speechRate ?? 1;
  $('#speech-volume').value = state.settings.speechVolume ?? .9;
  $('#rate-value').textContent = `${Number(state.settings.speechRate ?? 1).toFixed(1)}×`;
  $('#volume-value').textContent = `${Math.round(Number(state.settings.speechVolume ?? .9) * 100)}%`;
}
function renderGoalsInputs() {
  for (const key of ['likes', 'coins', 'follows']) {
    const goal = state.goals[key] || {};
    $(`#goal-${key}-label`).value = goal.label || '';
    $(`#goal-${key}-target`).value = goal.target || 100;
    $(`#goal-${key}-enabled`).checked = Boolean(goal.enabled);
  }
}

function applyState(payload) {
  if (!payload) return;
  state.profile = payload.profile || state.profile;
  state.settings = payload.settings || state.settings;
  state.goals = payload.goals || state.goals;
  state.actions = payload.actions || state.actions;
  state.counters = payload.counters || state.counters;
  state.connection = payload.connection || state.connection;
  state.events = payload.recentEvents || state.events;
  state.overlayKey = payload.overlayKey || state.overlayKey;
  renderConnection(); renderStats(); renderEvents(); renderActions(); renderSettings(); renderGoalsInputs();
}

function showActionBuilder(action = null) {
  state.editingActionId = action?.id || null;
  const form = $('#action-form'); form.reset();
  $('#builder-title').textContent = action ? 'Edit aksi' : 'Buat aksi baru';
  if (action) {
    form.elements.name.value = action.name || '';
    form.elements.triggerType.value = action.trigger?.type || 'gift';
    form.elements.threshold.value = action.trigger?.type === 'like' ? action.trigger?.threshold : action.trigger?.minCoins || 1;
    form.elements.keyword.value = action.trigger?.keyword || '';
    form.elements.title.value = action.effects?.title || '';
    form.elements.message.value = action.effects?.message || '';
    form.elements.duration.value = action.effects?.duration || 6;
    form.elements.cooldown.value = action.cooldown || 0;
    form.elements.speak.checked = Boolean(action.effects?.speak);
    form.elements.soundUrl.value = action.effects?.soundUrl || '';
  } else {
    form.elements.name.value = '';
    form.elements.triggerType.value = 'gift';
    form.elements.threshold.value = 1;
    form.elements.keyword.value = '';
    form.elements.title.value = 'Gift diterima!';
    form.elements.message.value = '{user} mengirim {gift} ×{count}';
  }
  updateTriggerFields();
  $('#action-builder').classList.remove('hidden');
  $('#action-builder').scrollIntoView({ behavior: 'smooth', block: 'start' });
}
function updateTriggerFields() {
  const type = $('#action-form').elements.triggerType.value;
  $('#keyword-field').classList.toggle('hidden', type !== 'comment');
  $('#threshold-field').classList.toggle('hidden', !['gift', 'like'].includes(type));
  $('#action-form').elements.threshold.previousElementSibling.textContent = type === 'like' ? 'Minimal jumlah Like' : 'Minimal jumlah koin';
}

function setTtsStatus(message, tone = 'info') {
  const status = $('#tts-status');
  if (!status) return;
  status.textContent = message;
  status.dataset.tone = tone;
}

async function unlockBrowserAudio() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      setTtsStatus('Browser tidak menyediakan Web Audio. TTS masih dapat digunakan, tetapi bunyi alert membutuhkan Chrome atau Edge terbaru.', 'error');
      return false;
    }
    if (!audioContext || audioContext.state === 'closed') audioContext = new AudioContextClass();
    if (audioContext.state !== 'running') await audioContext.resume();
    audioUnlocked = audioContext.state === 'running';
    if ('speechSynthesis' in window) window.speechSynthesis.resume();
    if (!audioUnlocked) throw new Error(`AudioContext masih ${audioContext.state}. Klik tombol Aktifkan suara browser sekali lagi.`);
    setTtsStatus('Speaker browser aktif. Bunyi alert dan TTS LIVE diarahkan ke dashboard ini.', 'success');
    toast('Speaker browser berhasil diaktifkan.');
    return true;
  } catch (error) {
    audioUnlocked = false;
    setTtsStatus(`Speaker browser belum aktif: ${error.message || 'izin audio ditolak'}. Klik Aktifkan suara browser.`, 'error');
    return false;
  }
}

async function playDashboardTone() {
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Web Audio tidak tersedia di browser ini.');
    if (!audioContext || audioContext.state === 'closed') audioContext = new AudioContextClass();
    if (audioContext.state !== 'running') await audioContext.resume();
    if (audioContext.state !== 'running') throw new Error('Speaker browser masih terkunci. Klik Aktifkan suara browser pada halaman Suara & TTS.');
    audioUnlocked = true;
    const now = audioContext.currentTime + 0.025;
    [880, 1175].forEach((frequency, index) => {
      const oscillator = audioContext.createOscillator();
      const gain = audioContext.createGain();
      const start = now + index * 0.13;
      oscillator.type = 'sine';
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.15, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.19);
      oscillator.connect(gain); gain.connect(audioContext.destination);
      oscillator.start(start); oscillator.stop(start + 0.2);
    });
    return true;
  } catch (error) {
    audioUnlocked = false;
    console.warn('Dashboard alert tone failed:', error);
    setTtsStatus(`Bunyi notifikasi tidak dapat diputar: ${error.message || 'audio diblokir browser'}`, 'error');
    return false;
  }
}

function pumpSpeechQueue() {
  if (speechBusy || !speechQueue.length) return;
  const synth = window.speechSynthesis;
  if (!synth || typeof window.SpeechSynthesisUtterance !== 'function') {
    speechQueue.length = 0;
    setTtsStatus('Browser ini tidak menyediakan Text-to-Speech. Gunakan Chrome atau Edge terbaru.', 'error');
    return;
  }
  const item = speechQueue.shift();
  const utterance = new SpeechSynthesisUtterance(item.text);
  const voices = synth.getVoices();
  const settings = item.settings || state.settings || {};
  const selected = settings.voiceName || $('#voice-select')?.value || '';
  const voice = voices.find(entry => entry.name === selected)
    || voices.find(entry => /^id([_-]|$)/i.test(entry.lang || ''))
    || voices.find(entry => entry.default)
    || voices[0]
    || null;
  if (voice) { utterance.voice = voice; utterance.lang = voice.lang || 'id-ID'; }
  else utterance.lang = 'id-ID';
  utterance.rate = Math.min(2, Math.max(0.5, Number(settings.speechRate || 1)));
  utterance.volume = Math.min(1, Math.max(0, Number(settings.speechVolume ?? 0.9)));
  utterance.pitch = 1;
  speechBusy = true;
  let finished = false;
  const finish = () => {
    if (finished) return;
    finished = true; speechBusy = false;
    window.setTimeout(pumpSpeechQueue, 120);
  };
  utterance.onstart = () => setTtsStatus(`Sedang membacakan: ${item.text.slice(0, 90)}`, 'success');
  utterance.onend = finish;
  utterance.onerror = event => {
    setTtsStatus(`Browser gagal membacakan teks (${event.error || 'kesalahan suara'}). Klik Aktifkan suara browser lalu coba lagi.`, 'error');
    finish();
  };
  try {
    if (synth.paused) synth.resume();
    synth.speak(utterance);
    window.setTimeout(() => {
      if (!finished && !synth.speaking && !synth.pending) {
        setTtsStatus('Browser belum memulai suara. Klik Aktifkan suara browser, lalu coba Tes suara.', 'error');
        finish();
      }
    }, 3000);
  } catch (error) {
    setTtsStatus(`Tidak dapat memulai suara: ${error.message || 'kesalahan browser'}`, 'error');
    finish();
  }
}

function speak(text, settings = state.settings) {
  if (!text) return;
  if (!('speechSynthesis' in window) || typeof window.SpeechSynthesisUtterance !== 'function') {
    setTtsStatus('Browser ini tidak menyediakan Text-to-Speech. Coba Chrome atau Edge terbaru.', 'error');
    toast('Browser tidak mendukung Text-to-Speech.');
    return;
  }
  speechQueue.push({ text: String(text), settings });
  pumpSpeechQueue();
}

function handleDashboardSpeak(payload) {
  if (!payload || payload.audioOutput === 'overlay') return;
  if (payload.settings?.ttsEnabled === false) return;
  speak(payload.text, payload.settings || state.settings);
}

async function handleDashboardAlert(payload) {
  if (!payload) return;
  const message = [payload.title, payload.message].filter(Boolean).join(' — ');
  if (message) toast(message);
  if (payload.audioOutput === 'overlay') {
    setTtsStatus('Keluaran audio saat ini diarahkan ke Overlay. Ubah ke Speaker dashboard untuk mendengar dari tab ini.', 'info');
    return;
  }
  let played = false;
  if (payload.soundUrl) {
    try {
      const audio = new Audio(payload.soundUrl);
      audio.volume = Math.min(1, Math.max(0, Number(payload.settings?.speechVolume ?? 0.9)));
      await audio.play();
      played = true;
    } catch (error) {
      console.warn('Uploaded alert sound failed; trying dashboard tone.', error);
    }
  }
  if (!played) await playDashboardTone();
  if (payload.speak && payload.ttsText && payload.settings?.ttsEnabled !== false) {
    speak(payload.ttsText, payload.settings || state.settings);
  }
}

function loadVoices() {
  const synth = window.speechSynthesis;
  if (!synth) {
    setTtsStatus('Browser ini tidak mendukung Text-to-Speech.', 'error');
    return;
  }
  const voices = synth.getVoices();
  const select = $('#voice-select');
  if (!select) return;
  const previous = select.value || state.settings.voiceName || '';
  select.innerHTML = '<option value="">Suara default perangkat</option>' + voices.map(voice => `<option value="${esc(voice.name)}">${esc(voice.name)} · ${esc(voice.lang)}</option>`).join('');
  if (voices.some(voice => voice.name === previous)) select.value = previous;
  setTtsStatus(voices.length
    ? `${voices.length} suara tersedia dari browser/perangkat ini. Klik Tes suara untuk mencoba.`
    : 'Daftar suara belum tersedia. Tetap coba Tes suara dengan pilihan default; jika gagal, periksa suara Windows.', voices.length ? 'success' : 'info');
}

async function saveVoiceSettings() {
  const settings = {
    ttsEnabled: $('#tts-enabled').checked,
    readComments: $('#read-comments').checked,
    readGiftMessages: $('#read-gifts').checked,
    audioOutput: $('#audio-output').value,
    voiceName: $('#voice-select').value,
    speechRate: Number($('#speech-rate').value),
    speechVolume: Number($('#speech-volume').value),
    alertDuration: state.settings.alertDuration || 6
  };
  try {
    const result = await api('/api/settings', { method: 'PUT', body: JSON.stringify(settings) });
    state.settings = result.settings; toast('Pengaturan suara disimpan.');
  } catch (error) { toast(error.message); }
}

async function connectLive(event) {
  event.preventDefault();
  await unlockBrowserAudio();
  const username = $('#username-input').value.trim().replace(/^@/, '');
  if (!username) { toast('Masukkan username TikTok terlebih dahulu.'); return; }
  state.connection = { ...state.connection, connecting: true, error: '' }; renderConnection();
  try {
    const result = await api('/api/connect', { method: 'POST', body: JSON.stringify({ username }) });
    state.connection = result.connection; renderConnection(); toast(`Terhubung ke @${username}.`);
  } catch (error) {
    state.connection = { connected: false, connecting: false, username, error: error.message };
    renderConnection(); toast('Koneksi gagal. Periksa status LIVE dan username.');
  }
}

async function testEvent(type) {
  await unlockBrowserAudio();
  const payload = { type, user: 'Penonton Demo' };
  if (type === 'gift') Object.assign(payload, { gift: 'Mawar', coins: 1, count: 1 });
  if (type === 'comment') Object.assign(payload, { text: '!halo semua' });
  if (type === 'like') Object.assign(payload, { count: 100 });
  try { await api('/api/test-event', { method: 'POST', body: JSON.stringify(payload) }); toast(`Event demo ${type} dikirim.`); }
  catch (error) { toast(error.message); }
}

function initNavigation() {
  $$('.nav-item[data-page]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.page)));
  $$('[data-goto]').forEach(button => button.addEventListener('click', () => navigate(button.dataset.goto)));
  $('#mobile-menu').addEventListener('click', () => $('#sidebar').classList.toggle('open'));
  const requested = location.hash.replace('#', '');
  if (requested && $('#page-' + requested)) navigate(requested);
}

function initListeners() {
  $('#connect-form').addEventListener('submit', connectLive);
  $('#disconnect-button').addEventListener('click', async () => {
    try { const result = await api('/api/disconnect', { method: 'POST', body: '{}' }); state.connection = result.connection; renderConnection(); toast('Koneksi diputus.'); }
    catch (error) { toast(error.message); }
  });
  $$('[data-test]').forEach(button => button.addEventListener('click', () => testEvent(button.dataset.test)));
  $('#event-filters').addEventListener('click', event => {
    const button = event.target.closest('[data-filter]'); if (!button) return;
    state.eventFilter = button.dataset.filter;
    $$('.filter-tab').forEach(tab => tab.classList.toggle('active', tab === button)); renderEvents();
  });
  $('#clear-events').addEventListener('click', () => { state.events = []; renderEvents(); toast('Tampilan aktivitas dibersihkan.'); });
  $('#new-action').addEventListener('click', () => showActionBuilder());
  $('#close-builder').addEventListener('click', () => $('#action-builder').classList.add('hidden'));
  $('#cancel-action').addEventListener('click', () => $('#action-builder').classList.add('hidden'));
  $('#action-form').elements.triggerType.addEventListener('change', updateTriggerFields);
  $('#action-form').addEventListener('submit', async event => {
    event.preventDefault();
    const form = event.currentTarget;
    const type = form.elements.triggerType.value;
    const payload = {
      name: form.elements.name.value,
      trigger: { type, threshold: Number(form.elements.threshold.value), minCoins: Number(form.elements.threshold.value), keyword: form.elements.keyword.value },
      effects: { title: form.elements.title.value, message: form.elements.message.value, duration: Number(form.elements.duration.value), soundUrl: form.elements.soundUrl.value, speak: form.elements.speak.checked }
    };
    try {
      if (state.editingActionId) {
        const original = state.actions.find(item => item.id === state.editingActionId);
        const result = await api(`/api/actions/${state.editingActionId}`, { method: 'PUT', body: JSON.stringify({ ...original, ...payload }) });
        state.actions = state.actions.map(item => item.id === state.editingActionId ? result.action : item);
      } else {
        const result = await api('/api/actions', { method: 'POST', body: JSON.stringify(payload) });
        state.actions.unshift(result.action);
      }
      renderActions(); $('#action-builder').classList.add('hidden'); toast('Aksi berhasil disimpan.');
    } catch (error) { toast(error.message); }
  });
  $('#action-list').addEventListener('click', async event => {
    const del = event.target.closest('[data-action-delete]');
    if (del) {
      if (!confirm('Hapus aksi ini?')) return;
      try { await api(`/api/actions/${del.dataset.actionDelete}`, { method: 'DELETE' }); state.actions = state.actions.filter(a => a.id !== del.dataset.actionDelete); renderActions(); toast('Aksi dihapus.'); } catch (error) { toast(error.message); }
      return;
    }
    const toggle = event.target.closest('[data-action-toggle]');
    if (toggle) {
      const id = toggle.dataset.actionToggle; const action = state.actions.find(item => item.id === id); if (!action) return;
      action.enabled = toggle.checked;
      try { await api(`/api/actions/${id}`, { method: 'PUT', body: JSON.stringify({ enabled: toggle.checked }) }); renderActions(); }
      catch (error) { action.enabled = !toggle.checked; renderActions(); toast(error.message); }
    }
    const card = event.target.closest('.action-card');
    if (card && !event.target.closest('button, input, label')) {
      const action = state.actions.find(item => item.id === card.dataset.actionId); if (action) showActionBuilder(action);
    }
  });
  $('#save-voice').addEventListener('click', saveVoiceSettings);
  $('#enable-audio').addEventListener('click', async () => { const ok = await unlockBrowserAudio(); if (ok) speak('Suara LiveFlow berhasil diaktifkan.'); });
  $('#test-tts').addEventListener('click', async () => { await unlockBrowserAudio(); speak('Halo! Ini adalah tes suara LiveFlow Studio.'); });
  $('#speech-rate').addEventListener('input', event => $('#rate-value').textContent = `${Number(event.target.value).toFixed(1)}×`);
  $('#speech-volume').addEventListener('input', event => $('#volume-value').textContent = `${Math.round(Number(event.target.value) * 100)}%`);
  $('#sound-upload').addEventListener('change', async event => {
    const file = event.target.files?.[0]; if (!file) return;
    const form = new FormData(); form.append('sound', file);
    try {
      const token = sessionStorage.getItem(TOKEN_KEY) || '';
      const response = await fetch(apiUrl('/api/upload'), { method: 'POST', headers: token ? { Authorization: `Bearer ${token}` } : {}, body: form }); const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || 'Upload gagal.');
      await loadSounds(); toast('File suara berhasil diunggah.');
    } catch (error) { toast(error.message); }
    event.target.value = '';
  });
  $('#sound-library').addEventListener('click', async event => {
    const play = event.target.closest('[data-play-sound]');
    if (play) { new Audio(play.dataset.playSound).play().catch(() => toast('Browser tidak dapat memutar file ini.')); }
    const del = event.target.closest('[data-delete-sound]');
    if (del) {
      if (!confirm('Hapus file suara ini?')) return;
      try { await api(`/api/sounds/${encodeURIComponent(del.dataset.deleteSound)}`, { method: 'DELETE' }); await loadSounds(); toast('File suara dihapus.'); }
      catch (error) { toast(error.message); }
    }
  });
  $('#save-goals').addEventListener('click', async () => {
    const goals = {};
    for (const key of ['likes', 'coins', 'follows']) goals[key] = {
      label: $(`#goal-${key}-label`).value,
      target: Number($(`#goal-${key}-target`).value),
      enabled: $(`#goal-${key}-enabled`).checked
    };
    try { const result = await api('/api/goals', { method: 'PUT', body: JSON.stringify(goals) }); state.goals = result.goals; renderStats(); toast('Target LIVE disimpan.'); }
    catch (error) { toast(error.message); }
  });
  $('#reset-counters').addEventListener('click', async () => {
    if (!confirm('Reset semua penghitung sesi LIVE ke nol?')) return;
    try { await api('/api/reset-counters', { method: 'POST', body: '{}' }); state.counters = { likes: 0, coins: 0, follows: 0, shares: 0, comments: 0 }; renderStats(); toast('Penghitung berhasil direset.'); }
    catch (error) { toast(error.message); }
  });
  $('#edit-username').addEventListener('click', () => { navigate('dashboard'); $('#username-input').focus(); });
  document.body.addEventListener('click', event => {
    const copy = event.target.closest('[data-copy]');
    if (copy) {
      const mode = copy.dataset.copy; const url = overlayUrl(mode);
      navigator.clipboard?.writeText(url).then(() => toast('URL overlay disalin.')).catch(() => toast(url));
    }
    const open = event.target.closest('[data-open-overlay]');
    if (open) window.open(overlayUrl(open.dataset.openOverlay), '_blank', 'noopener');
  });
}

function overlayUrl(mode) {
  const base = apiUrl(`/overlay/${encodeURIComponent(mode)}`);
  return state.overlayKey ? `${base}?key=${encodeURIComponent(state.overlayKey)}` : base;
}

function showLoginGate(message = '') {
  const gate = $('#login-gate');
  if (!gate) return;
  gate.classList.remove('hidden');
  if (message) { $('#login-error').textContent = message; $('#login-error').classList.remove('hidden'); }
  setTimeout(() => $('#login-username')?.focus(), 30);
}

function hideLoginGate() {
  $('#login-gate')?.classList.add('hidden');
  $('#login-error')?.classList.add('hidden');
}

async function authenticate(username, password, mode = 'login') {
  const endpoint = mode === 'register' ? '/api/auth/register' : '/api/auth/login';
  const response = await fetch(apiUrl(endpoint), {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data.token) throw new Error(data.error || 'Autentikasi gagal.');
  sessionStorage.setItem(TOKEN_KEY, data.token);
  sessionStorage.setItem('liveflow_username', data.user?.username || username);
}

function setAuthMode(mode) {
  authMode = mode;
  const register = mode === 'register';
  $('#login-title').textContent = register ? 'Buat akun LiveFlow' : 'Masuk ke LiveFlow';
  $('#login-description').textContent = register ? 'Buat workspace pribadi untuk mengelola LIVE kamu.' : 'Masuk untuk membuka dashboard LIVE milikmu.';
  $('#login-button').textContent = register ? 'Buat akun dan lanjut →' : 'Masuk ke dashboard →';
  $('#login-password').autocomplete = register ? 'new-password' : 'current-password';
  $('#auth-switch-text').textContent = register ? 'Sudah punya akun?' : 'Belum punya akun?';
  $('#auth-switch').textContent = register ? 'Masuk di sini' : 'Buat akun gratis';
  $('#login-error').classList.add('hidden');
}

function startSocket() {
  if (socket) { socket.disconnect(); socket = null; }
  const script = document.createElement('script');
  script.src = apiUrl('/socket.io/socket.io.js');
  script.onload = () => {
    socket = io(API_ORIGIN, { autoConnect: false, transports: ['websocket', 'polling'], reconnection: true, reconnectionAttempts: Infinity, reconnectionDelay: 1000, reconnectionDelayMax: 10000, auth: { token: sessionStorage.getItem(TOKEN_KEY) || '' } });
    socket.on('state:update', payload => applyState(payload));
    socket.on('connection:update', connection => { state.connection = connection; renderConnection(); });
    socket.on('live:event', event => { state.events.unshift(event); if (state.events.length > 150) state.events.length = 150; renderEvents(); });
    socket.on('live:speak', handleDashboardSpeak);
    socket.on('live:alert', handleDashboardAlert);
    socket.on('connect_error', error => {
      if (/unauthorized|akses ditolak/i.test(error.message || '')) {
        sessionStorage.removeItem(TOKEN_KEY);
        showLoginGate('Sesi login tidak valid. Masuk kembali.');
      }
    });
    socket.connect();
  };
  script.onerror = () => toast('Tidak dapat memuat koneksi real-time dari backend. Periksa URL backend.');
  document.head.appendChild(script);
}

async function enterWorkspace() {
  try {
    const initial = await api('/api/state');
    applyState(initial);
    hideLoginGate();
    if (!appStarted) {
      appStarted = true;
      startSocket();
      await loadSounds();
      if ('speechSynthesis' in window) { loadVoices(); speechSynthesis.onvoiceschanged = loadVoices; }
      setInterval(() => { renderEvents(); }, 15000);
    }
    $('#screen-url').textContent = overlayUrl('screen');
    $('#goals-url').textContent = overlayUrl('goals');
    $('#chat-url').textContent = overlayUrl('chat');
  } catch (error) {
    if (/401|login|kata sandi|sesi/i.test(error.message || '')) showLoginGate();
    else toast('Tidak dapat membaca status aplikasi. Periksa backend.');
  }
}

async function boot() {
  initNavigation(); initListeners();
  $('#today-label').textContent = new Date().toLocaleDateString('id-ID', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
  $('#auth-switch').addEventListener('click', () => setAuthMode(authMode === 'login' ? 'register' : 'login'));
  $('#login-form').addEventListener('submit', async event => {
    event.preventDefault();
    const button = $('#login-button');
    button.disabled = true; button.textContent = authMode === 'register' ? 'Membuat akun…' : 'Memeriksa…';
    try {
      await authenticate($('#login-username').value.trim(), $('#login-password').value, authMode);
      $('#login-password').value = '';
      await enterWorkspace();
    } catch (error) { showLoginGate(error.message); }
    finally { button.disabled = false; button.textContent = authMode === 'register' ? 'Buat akun dan lanjut →' : 'Masuk ke dashboard →'; }
  });
  $('#logout-button')?.addEventListener('click', () => {
    if (!confirm('Keluar dari akun LiveFlow di perangkat ini?')) return;
    if (socket) { socket.disconnect(); socket = null; }
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem('liveflow_username');
    appStarted = false;
    showLoginGate();
    setAuthMode('login');
    toast('Kamu sudah keluar.');
  });
  setAuthMode('login');
  const token = sessionStorage.getItem(TOKEN_KEY);
  if (!token) showLoginGate();
  else await enterWorkspace();
}

boot();
