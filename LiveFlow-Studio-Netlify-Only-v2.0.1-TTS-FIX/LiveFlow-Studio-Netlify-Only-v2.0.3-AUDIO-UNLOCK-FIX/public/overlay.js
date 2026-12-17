const overlayKey = new URLSearchParams(location.search).get('key') || '';
const socket = io({ auth: { overlayKey } });
const mode = new URLSearchParams(location.search).get('mode') || location.pathname.split('/').pop() || 'screen';
const $ = selector => document.querySelector(selector);
let currentState = { settings: {}, goals: {}, counters: {} };
let ttsQueue = Promise.resolve();
const queues = new Map();

function showMode() {
  const element = document.getElementById(`${mode}-mode`) || $('#screen-mode');
  element.classList.remove('hidden');
}
function makeSpeech(text, settings = currentState.settings, audioOutput = 'overlay') {
  if (!text || audioOutput !== 'overlay' || !('speechSynthesis' in window) || settings?.ttsEnabled === false) return;
  ttsQueue = ttsQueue.then(() => new Promise(resolve => {
    const utterance = new SpeechSynthesisUtterance(String(text));
    utterance.rate = Number(settings?.speechRate || 1);
    utterance.volume = Number(settings?.speechVolume ?? .9);
    const voiceName = settings?.voiceName || '';
    const voices = speechSynthesis.getVoices();
    const voice = voices.find(item => item.name === voiceName)
      || voices.find(item => /^id([_-]|$)/i.test(item.lang || ''))
      || voices.find(item => item.default)
      || voices[0]
      || null;
    if (voice) { utterance.voice = voice; utterance.lang = voice.lang || 'id-ID'; }
    else utterance.lang = 'id-ID';
    utterance.onend = resolve; utterance.onerror = resolve;
    if (speechSynthesis.paused) speechSynthesis.resume();
    speechSynthesis.speak(utterance);
    setTimeout(resolve, Math.max(3500, String(text).length * 110));
  }));
}
function showAlert(alert) {
  const stack = $('#alert-stack');
  const item = document.createElement('article');
  item.className = `live-alert ${alert.kind || ''}`;
  const kicker = document.createElement('div'); kicker.className = 'alert-kicker'; kicker.textContent = 'LIVEFLOW ALERT';
  const title = document.createElement('h2'); title.textContent = alert.title || 'Aktivitas baru';
  const message = document.createElement('p'); message.textContent = alert.message || '';
  item.append(kicker, title, message); stack.append(item);
  if (alert.audioOutput === 'overlay' && alert.soundUrl) {
    const audio = new Audio(alert.soundUrl); audio.volume = Number(alert.settings?.speechVolume ?? .9); audio.play().catch(() => {});
  }
  if (alert.audioOutput === 'overlay' && alert.speak && alert.ttsText) makeSpeech(alert.ttsText, alert.settings, 'overlay');
  const duration = Math.max(2, Number(alert.duration || 6)) * 1000;
  setTimeout(() => { item.classList.add('out'); setTimeout(() => item.remove(), 300); }, duration);
  while (stack.children.length > 4) stack.firstElementChild.remove();
}
function renderGoals(data = currentState) {
  const stack = $('#goals-stack'); if (!stack) return;
  const goals = data.goals || {}; const counters = data.counters || {};
  const keys = ['likes', 'coins', 'follows'];
  stack.innerHTML = keys.filter(key => goals[key]?.enabled).map(key => {
    const goal = goals[key]; const current = Number(counters[key] || 0); const target = Math.max(1, Number(goal.target || 1));
    const percent = Math.max(0, Math.min(100, current / target * 100));
    return `<section class="goal-item"><div class="goal-top"><span>${escapeHtml(goal.label || key)}</span><strong>${current.toLocaleString('id-ID')} / ${target.toLocaleString('id-ID')}</strong></div><div class="goal-track"><i style="width:${percent}%"></i></div><div class="goal-foot"><span>PROGRES LIVE</span><span>${Math.floor(percent)}%</span></div></section>`;
  }).join('');
}
function escapeHtml(value) { return String(value).replace(/[&<>"']/g, char => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char])); }
function addChat(event) {
  const stack = $('#chat-stack');
  const row = document.createElement('div'); row.className = `chat-event ${event.type || ''}`;
  const user = document.createElement('strong'); user.textContent = event.user || 'Penonton';
  const message = document.createElement('span');
  if (event.type === 'comment') message.textContent = event.text || '';
  else if (event.type === 'gift') message.textContent = `mengirim ${event.gift || 'gift'} ×${event.count || 1}`;
  else if (event.type === 'follow') message.textContent = 'mulai mengikuti LIVE';
  else if (event.type === 'share') message.textContent = 'membagikan LIVE';
  else if (event.type === 'like') message.textContent = `memberi ${Number(event.count || 1).toLocaleString('id-ID')} Like`;
  else message.textContent = 'bergabung ke LIVE';
  row.append(user, message); stack.append(row);
  while (stack.children.length > 5) stack.firstElementChild.remove();
  setTimeout(() => row.remove(), 18000);
}
socket.on('state:update', data => { currentState = data || currentState; if (mode === 'goals') renderGoals(data); });
socket.on('goals:update', data => { if (mode === 'goals') renderGoals(data); });
socket.on('live:alert', alert => { if (mode === 'screen') showAlert(alert); });
socket.on('live:speak', payload => { if (mode === 'screen' && payload?.audioOutput === 'overlay') makeSpeech(payload?.text, payload?.settings, payload?.audioOutput); });
socket.on('live:event', event => { if (mode === 'chat') addChat(event); });
showMode();
