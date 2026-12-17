import express from 'express';
import { Server as SocketIOServer } from 'socket.io';
import multer from 'multer';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { randomBytes, randomUUID } from 'node:crypto';
import { getDatabase } from '@netlify/database';
import { TikTokLiveConnection, WebcastEvent, ControlEvent } from 'tiktok-live-connector';

const jwtSecret = process.env.LIVEFLOW_JWT_SECRET || '';
const maxLiveConnections = Math.max(1, Math.min(50, Number(process.env.LIVEFLOW_MAX_ACTIVE_LIVES || 8)));
const allowedAudio = new Set(['audio/mpeg', 'audio/wav', 'audio/x-wav', 'audio/ogg', 'audio/mp4', 'audio/aac', 'audio/webm', 'application/octet-stream']);

if (jwtSecret.length < 32) {
  throw new Error('LIVEFLOW_JWT_SECRET wajib diisi dengan nilai acak minimal 32 karakter di Netlify Environment Variables.');
}

// Netlify Database is provisioned from the package + migration files during deploy.
const db = getDatabase();
const pool = db.pool;
await pool.query('SELECT 1');

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet({ crossOriginEmbedderPolicy: false, contentSecurityPolicy: false }));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));

const authLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 12, standardHeaders: 'draft-8', legacyHeaders: false, message: { ok: false, error: 'Terlalu banyak percobaan. Coba lagi dalam 15 menit.' } });
const apiLimiter = rateLimit({ windowMs: 60 * 1000, limit: 180, standardHeaders: 'draft-8', legacyHeaders: false });

const ioServer = app.listen(process.env.PORT || 3000);
const io = new SocketIOServer(ioServer, {
  path: '/socket.io',
  cors: { origin: false },
  transports: ['websocket', 'polling'],
  pingInterval: 25000,
  pingTimeout: 20000,
  maxHttpBufferSize: 1e6
});

const liveSessions = new Map();
const workspaceCache = new Map();
const saveTimers = new Map();

function randomOverlayKey() { return randomBytes(24).toString('hex'); }
function defaultWorkspace() {
  return {
    profile: { username: '' },
    settings: { ttsEnabled: true, readComments: true, readGiftMessages: true, audioOutput: 'dashboard', voiceName: '', speechRate: 1, speechVolume: 0.9, alertDuration: 6 },
    goals: {
      likes: { label: 'Target Like', target: 1000, enabled: true },
      coins: { label: 'Target Gift', target: 1000, enabled: true },
      follows: { label: 'Target Follower', target: 100, enabled: true }
    },
    actions: [
      { id: randomUUID(), name: 'Komentar baru', enabled: true, cooldown: 0, trigger: { type: 'comment', keyword: '', minCoins: 0, threshold: 1 }, effects: { title: 'Komentar baru', message: '{user}: {comment}', soundUrl: '', speak: false, duration: 5 } },
      { id: randomUUID(), name: 'Follower baru', enabled: true, cooldown: 0, trigger: { type: 'follow', keyword: '', minCoins: 0, threshold: 1 }, effects: { title: 'Follower baru!', message: '{user} mulai mengikuti live', soundUrl: '', speak: false, duration: 6 } },
      { id: randomUUID(), name: 'Gift masuk', enabled: true, cooldown: 0, trigger: { type: 'gift', keyword: '', minCoins: 1, threshold: 1 }, effects: { title: 'Gift diterima!', message: '{user} mengirim {gift} ×{count}', soundUrl: '', speak: false, duration: 6 } },
      { id: randomUUID(), name: 'Like 100x', enabled: true, cooldown: 0, trigger: { type: 'like', keyword: '', minCoins: 0, threshold: 100 }, effects: { title: 'Terima kasih!', message: '{user} memberi {count} Like', soundUrl: '', speak: false, duration: 5 } }
    ],
    counters: { likes: 0, coins: 0, follows: 0, shares: 0, comments: 0 }
  };
}
function getSession(userId) {
  if (!liveSessions.has(userId)) {
    liveSessions.set(userId, {
      connection: null,
      connectionState: { connected: false, connecting: false, username: '', roomId: '', error: '' },
      events: [],
      cooldowns: new Map(),
      lastGoalValues: { likes: 0, coins: 0, follows: 0 }
    });
  }
  return liveSessions.get(userId);
}
async function getWorkspace(userId) {
  if (workspaceCache.has(userId)) return workspaceCache.get(userId);
  const { rows } = await pool.query('SELECT profile, settings, goals, actions, counters, overlay_key FROM workspaces WHERE user_id = $1', [userId]);
  if (!rows[0]) throw new Error('Workspace tidak ditemukan. Silakan keluar lalu masuk kembali.');
  const row = rows[0];
  const workspace = {
    profile: row.profile || { username: '' },
    // Speaker dashboard is the primary output. Ignore legacy 'overlay' values
    // saved by earlier releases so alerts always play from the creator's browser.
    settings: { ...defaultWorkspace().settings, ...(row.settings || {}), audioOutput: 'dashboard' },
    goals: row.goals || defaultWorkspace().goals,
    actions: Array.isArray(row.actions) ? row.actions : [],
    counters: row.counters || defaultWorkspace().counters,
    overlayKey: row.overlay_key
  };
  const session = getSession(userId);
  session.lastGoalValues = { likes: Number(workspace.counters.likes || 0), coins: Number(workspace.counters.coins || 0), follows: Number(workspace.counters.follows || 0) };
  workspaceCache.set(userId, workspace);
  return workspace;
}
async function saveWorkspace(userId, workspace) {
  await pool.query(
    `UPDATE workspaces SET profile=$2::jsonb, settings=$3::jsonb, goals=$4::jsonb, actions=$5::jsonb, counters=$6::jsonb, updated_at=NOW() WHERE user_id=$1`,
    [userId, JSON.stringify(workspace.profile), JSON.stringify(workspace.settings), JSON.stringify(workspace.goals), JSON.stringify(workspace.actions), JSON.stringify(workspace.counters)]
  );
}
function scheduleSave(userId, workspace) {
  const prior = saveTimers.get(userId);
  if (prior) clearTimeout(prior);
  saveTimers.set(userId, setTimeout(() => {
    saveTimers.delete(userId);
    saveWorkspace(userId, workspace).catch(error => console.error('Workspace save failed:', error.message));
  }, 1200));
}
function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && left.equals(right);
}
function signToken(user) {
  return jwt.sign({ sub: user.id, username: user.username }, jwtSecret, { expiresIn: '30d', issuer: 'liveflow-studio' });
}
function getBearer(req) {
  return String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
}
function verifyToken(token) {
  try {
    const payload = jwt.verify(token, jwtSecret, { issuer: 'liveflow-studio' });
    return { id: String(payload.sub), username: String(payload.username || '') };
  } catch { return null; }
}
function requireAuth(req, res, next) {
  const user = verifyToken(getBearer(req));
  if (!user) return res.status(401).json({ ok: false, error: 'Sesi berakhir. Silakan masuk kembali.' });
  req.user = user;
  next();
}
function userRoom(userId) { return `user:${userId}`; }
function overlayRoom(userId) { return `overlay:${userId}`; }
function emitToUser(userId, event, data) {
  io.to(userRoom(userId)).emit(event, data);
  io.to(overlayRoom(userId)).emit(event, data);
}
function buildPublicState(userId, workspace) {
  const session = getSession(userId);
  return {
    profile: workspace.profile, settings: workspace.settings, goals: workspace.goals,
    actions: workspace.actions, counters: workspace.counters,
    connection: session.connectionState, recentEvents: session.events.slice(0, 40),
    overlayKey: workspace.overlayKey
  };
}
function buildOverlayState(workspace) {
  return { settings: workspace.settings, goals: workspace.goals, counters: workspace.counters };
}
function safeUser(data) {
  return data?.user?.nickname || data?.user?.displayId || data?.user?.uniqueId || data?.nickname || data?.displayId || 'Penonton';
}
function numeric(value, fallback = 0) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}
function giftName(data) {
  return data?.extendedGiftInfo?.name || data?.giftDetails?.giftName || data?.giftName || data?.gift?.name || `Gift #${data?.giftId ?? '?'}`;
}
function normalise(type, data) {
  const user = safeUser(data);
  if (type === 'comment') return { type, user, text: String(data?.comment ?? data?.content ?? data?.text ?? '').trim().slice(0, 500), count: 1 };
  if (type === 'gift') {
    const details = data?.extendedGiftInfo || data?.giftDetails || {};
    const count = numeric(data?.repeatCount, 1) || 1;
    const coins = numeric(details?.diamondCount ?? details?.diamond_count ?? data?.diamondCount ?? data?.gift?.diamond_count, 0) * count;
    return { type, user, gift: giftName(data), giftId: String(data?.giftId ?? data?.gift?.id ?? ''), count, coins, repeatEnd: data?.repeatEnd !== false };
  }
  if (type === 'like') return { type, user, count: numeric(data?.likeCount ?? data?.count, 1) || 1 };
  if (type === 'social') {
    const socialLabel = [data?.action, data?.shareType, data?.publicAreaMessageCommon?.displayText?.key, data?.publicAreaMessageCommon?.displayText?.default].filter(Boolean).join(' ').toLowerCase();
    const socialType = socialLabel.includes('follow') ? 'follow' : socialLabel.includes('share') ? 'share' : 'social';
    return { type: socialType, user, count: numeric(data?.shareCount ?? data?.followCount, 1) || 1 };
  }
  if (type === 'viewer') return { type, user, count: numeric(data?.viewerCount ?? data?.totalUser ?? data?.total, 0) };
  return { type, user, count: 1 };
}
function renderTemplate(value, event) {
  return String(value || '').replaceAll('{user}', event.user || 'Penonton')
    .replaceAll('{gift}', event.gift || 'gift').replaceAll('{count}', String(event.count ?? 1))
    .replaceAll('{coins}', String(event.coins ?? 0)).replaceAll('{comment}', event.text || '');
}
function addEvent(userId, event) {
  const session = getSession(userId);
  const item = { ...event, id: randomUUID(), timestamp: Date.now() };
  session.events.unshift(item);
  if (session.events.length > 150) session.events.length = 150;
  io.to(userRoom(userId)).emit('live:event', item);
  io.to(overlayRoom(userId)).emit('live:event', item);
  return item;
}
async function emitAlert(userId, workspace, payload) {
  const soundUrl = payload.soundUrl ? (/(?:[?&])key=/.test(payload.soundUrl) ? payload.soundUrl : `${payload.soundUrl}${payload.soundUrl.includes('?') ? '&' : '?'}key=${encodeURIComponent(workspace.overlayKey)}`) : '';
  const message = {
    id: randomUUID(), title: payload.title, message: payload.message, kind: payload.kind || 'info', soundUrl,
    duration: Math.max(2, Math.min(25, numeric(payload.duration, 6))), speak: Boolean(payload.speak),
    ttsText: payload.ttsText || payload.message, settings: workspace.settings,
    audioOutput: 'dashboard'
  };
  // The dashboard is the single audio player. The overlay receives visual alerts only.
  io.to(userRoom(userId)).emit('live:alert', message);
  io.to(overlayRoom(userId)).emit('live:alert', message);
}
async function emitSpeak(userId, workspace, text) {
  const message = {
    text,
    settings: workspace.settings,
    audioOutput: 'dashboard'
  };
  io.to(userRoom(userId)).emit('live:speak', message);
  io.to(overlayRoom(userId)).emit('live:speak', message);
}
function matchAction(action, event) {
  const trigger = action.trigger || {};
  if (!action.enabled || trigger.type !== event.type) return false;
  if (event.type === 'gift') {
    if (numeric(event.coins) < numeric(trigger.minCoins, 0)) return false;
    if (trigger.giftId && String(trigger.giftId) !== String(event.giftId)) return false;
  }
  if (event.type === 'comment' && trigger.keyword && !String(event.text || '').toLowerCase().includes(String(trigger.keyword).toLowerCase())) return false;
  if (event.type === 'like' && event.count < Math.max(1, numeric(trigger.threshold, 1))) return false;
  return true;
}
async function runActions(userId, workspace, event) {
  const session = getSession(userId);
  const firedActions = [];
  for (const action of workspace.actions) {
    if (!matchAction(action, event)) continue;
    const cooldown = Math.max(0, numeric(action.cooldown, 0));
    const last = session.cooldowns.get(action.id) || 0;
    if (Date.now() - last < cooldown * 1000) continue;
    session.cooldowns.set(action.id, Date.now());
    const effects = action.effects || {};
    const message = renderTemplate(effects.message || '{user}', event);
    await emitAlert(userId, workspace, {
      title: renderTemplate(effects.title || action.name, event), message, kind: event.type,
      soundUrl: effects.soundUrl || '', duration: effects.duration || workspace.settings.alertDuration,
      speak: Boolean(effects.speak), ttsText: effects.ttsText ? renderTemplate(effects.ttsText, event) : message
    });
    firedActions.push(action);
  }
  return firedActions;
}

function defaultEventAlert(event) {
  const messages = {
    comment: ['Komentar baru', `${event.user}: ${event.text || 'mengirim komentar'}`],
    gift: ['Gift diterima!', `${event.user} mengirim ${event.gift || 'Gift'} ×${event.count || 1}`],
    follow: ['Follower baru!', `${event.user} mulai mengikuti LIVE`],
    share: ['LIVE dibagikan!', `${event.user} membagikan LIVE`],
    like: ['Like masuk!', `${event.user} memberi ${numeric(event.count, 1)} Like`],
    join: ['Penonton bergabung', `${event.user} bergabung ke LIVE`]
  };
  const [title, message] = messages[event.type] || ['Aktivitas LIVE', `${event.user} melakukan aktivitas`];
  return { title, message, kind: event.type, duration: 5 };
}
async function handleLiveEvent(userId, type, raw) {
  const workspace = await getWorkspace(userId);
  const event = normalise(type, raw);
  if (type === 'gift' && raw?.repeatEnd === false) {
    addEvent(userId, { ...event, pending: true });
    return;
  }
  addEvent(userId, event);
  if (event.type === 'like') workspace.counters.likes += event.count;
  if (event.type === 'gift') workspace.counters.coins += event.coins;
  if (event.type === 'follow') workspace.counters.follows += 1;
  if (event.type === 'share') workspace.counters.shares += 1;
  if (event.type === 'comment') workspace.counters.comments += 1;
  scheduleSave(userId, workspace);
  const session = getSession(userId);
  for (const key of ['likes', 'coins', 'follows']) {
    const goal = workspace.goals[key];
    if (!goal?.enabled) continue;
    const current = numeric(workspace.counters[key]);
    const previous = session.lastGoalValues[key] || 0;
    const target = Math.max(1, numeric(goal.target, 1));
    if (current >= target && previous < target) {
      await emitAlert(userId, workspace, { title: 'Target tercapai!', message: `${goal.label || key} berhasil mencapai ${current.toLocaleString('id-ID')}`, kind: 'goal', duration: 7 });
    }
    session.lastGoalValues[key] = current;
  }
  emitToUser(userId, 'state:update', buildPublicState(userId, workspace));
  io.to(overlayRoom(userId)).emit('state:update', buildOverlayState(workspace));
  io.to(overlayRoom(userId)).emit('goals:update', { goals: workspace.goals, counters: workspace.counters, event });
  const firedActions = await runActions(userId, workspace, event);
  // Every actionable LIVE event gets an audible dashboard notification, even
  // when no custom action matches or a matching action is in cooldown.
  if (!firedActions.length && ['comment', 'gift', 'follow', 'share', 'like', 'join'].includes(event.type)) {
    await emitAlert(userId, workspace, defaultEventAlert(event));
  }
  const hasSpeakAction = firedActions.some(action => action.effects?.speak);
  if (event.type === 'comment' && workspace.settings.ttsEnabled && workspace.settings.readComments && event.text && !hasSpeakAction) await emitSpeak(userId, workspace, `${event.user} mengatakan ${event.text}`);
  if (event.type === 'gift' && workspace.settings.ttsEnabled && workspace.settings.readGiftMessages && !hasSpeakAction) await emitSpeak(userId, workspace, `${event.user} mengirim ${event.gift}`);
}
function setConnectionState(userId, patch) {
  const session = getSession(userId);
  session.connectionState = { ...session.connectionState, ...patch };
  io.to(userRoom(userId)).emit('connection:update', session.connectionState);
}
async function connectToLive(userId, username) {
  const clean = String(username || '').trim().replace(/^@/, '').replace(/^https?:\/\/(www\.)?tiktok\.com\/@?/i, '').replace(/\/live.*$/i, '').replace(/\/$/, '');
  if (!/^[A-Za-z0-9._]{2,30}$/.test(clean)) throw new Error('Masukkan username TikTok yang valid, tanpa spasi.');
  const session = getSession(userId);
  const active = [...liveSessions.entries()].filter(([id, item]) => id !== userId && (item.connectionState.connected || item.connectionState.connecting)).length;
  if (!session.connection && active >= maxLiveConnections) throw new Error(`Server sedang penuh. Batas LIVE bersamaan saat ini ${maxLiveConnections} kreator.`);
  if (session.connection) {
    try { await session.connection.disconnect(); } catch { /* ignore */ }
    session.connection = null;
  }
  setConnectionState(userId, { connected: false, connecting: true, username: clean, roomId: '', error: '' });
  const connection = new TikTokLiveConnection(clean, { enableExtendedGiftInfo: true });
  session.connection = connection;
  const eventMap = [
    [WebcastEvent.CHAT, 'comment'], [WebcastEvent.GIFT, 'gift'], [WebcastEvent.LIKE, 'like'],
    [WebcastEvent.FOLLOW, 'follow'], [WebcastEvent.SHARE, 'share'], [WebcastEvent.SOCIAL, 'social'],
    [WebcastEvent.MEMBER, 'join'], [WebcastEvent.ROOM_USER, 'viewer']
  ];
  for (const [webcastEvent, normalType] of eventMap) connection.on(webcastEvent, data => {
    handleLiveEvent(userId, normalType, data).catch(error => console.error('LIVE event error:', error.message));
  });
  connection.on(ControlEvent.ERROR, error => {
    if (session.connection !== connection) return;
    setConnectionState(userId, { error: error?.message || String(error), connecting: false });
  });
  connection.on(ControlEvent.DISCONNECTED, () => {
    if (session.connection !== connection) return;
    setConnectionState(userId, { connected: false, connecting: false });
    session.connection = null;
  });
  try {
    const connected = await connection.connect();
    const workspace = await getWorkspace(userId);
    workspace.profile.username = clean;
    await saveWorkspace(userId, workspace);
    setConnectionState(userId, { connected: true, connecting: false, username: clean, roomId: connected?.roomId || connection.roomId || '', error: '' });
    emitToUser(userId, 'state:update', buildPublicState(userId, workspace));
    return session.connectionState;
  } catch (error) {
    session.connection = null;
    setConnectionState(userId, { connected: false, connecting: false, username: clean, roomId: '', error: error?.message || 'Gagal terhubung ke TikTok LIVE.' });
    throw error;
  }
}
async function disconnectLive(userId) {
  const session = getSession(userId);
  if (session.connection) {
    const connection = session.connection;
    session.connection = null;
    try { await connection.disconnect(); } catch { /* ignore */ }
  }
  setConnectionState(userId, { connected: false, connecting: false, roomId: '', error: '' });
  return session.connectionState;
}
function sanitizeAction(body, existing = null) {
  const source = body || {};
  const old = existing || {};
  const trigger = source.trigger || old.trigger || {};
  const effects = source.effects || old.effects || {};
  return {
    id: old.id || randomUUID(),
    name: String(source.name ?? old.name ?? 'Aksi baru').slice(0, 60),
    enabled: source.enabled === undefined ? (old.enabled ?? true) : Boolean(source.enabled),
    cooldown: Math.max(0, Math.min(3600, numeric(source.cooldown ?? old.cooldown, 0))),
    trigger: {
      type: ['gift', 'comment', 'like', 'follow', 'share', 'join'].includes(trigger.type) ? trigger.type : 'gift',
      keyword: String(trigger.keyword || '').slice(0, 60), giftId: String(trigger.giftId || '').slice(0, 30),
      minCoins: Math.max(0, numeric(trigger.minCoins, 0)), threshold: Math.max(1, numeric(trigger.threshold, 1))
    },
    effects: {
      title: String(effects.title || source.name || old.name || 'Live alert').slice(0, 80),
      message: String(effects.message || '{user}').slice(0, 180),
      soundUrl: String(effects.soundUrl || '').slice(0, 300), speak: Boolean(effects.speak),
      ttsText: String(effects.ttsText || '').slice(0, 180), duration: Math.min(25, Math.max(2, numeric(effects.duration, 6)))
    }
  };
}

app.get('/health', async (_req, res) => {
  try { await pool.query('SELECT 1'); res.json({ ok: true, app: 'LiveFlow Studio', platform: 'Netlify Server', activeLives: [...liveSessions.values()].filter(session => session.connectionState.connected).length }); }
  catch { res.status(503).json({ ok: false, error: 'Database tidak tersedia.' }); }
});
app.get('/api/auth/status', (_req, res) => res.json({ ok: true, registrationEnabled: true, product: 'LiveFlow Studio' }));
app.post('/api/auth/register', authLimiter, async (req, res) => {
  const username = String(req.body?.username || '').trim();
  const password = String(req.body?.password || '');
  if (!/^[A-Za-z0-9_.]{3,24}$/.test(username)) return res.status(400).json({ ok: false, error: 'Username harus 3–24 karakter: huruf, angka, titik, atau garis bawah.' });
  if (password.length < 10 || password.length > 128) return res.status(400).json({ ok: false, error: 'Kata sandi harus 10–128 karakter.' });
  try {
    const passwordHash = await bcrypt.hash(password, 12);
    const userId = randomUUID();
    const overlayKey = randomOverlayKey();
    const initial = defaultWorkspace();
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO users (id, username, username_key, password_hash) VALUES ($1, $2, $3, $4)', [userId, username, username.toLowerCase(), passwordHash]);
      await client.query(
        `INSERT INTO workspaces (user_id, profile, settings, goals, actions, counters, overlay_key)
         VALUES ($1, $2::jsonb, $3::jsonb, $4::jsonb, $5::jsonb, $6::jsonb, $7)`,
        [userId, JSON.stringify(initial.profile), JSON.stringify(initial.settings), JSON.stringify(initial.goals), JSON.stringify(initial.actions), JSON.stringify(initial.counters), overlayKey]
      );
      await client.query('COMMIT');
    } catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
    const user = { id: userId, username };
    res.status(201).json({ ok: true, token: signToken(user), user });
  } catch (error) {
    if (error.code === '23505') return res.status(409).json({ ok: false, error: 'Username tersebut sudah digunakan.' });
    console.error('Registration failed:', error.message);
    res.status(500).json({ ok: false, error: 'Pendaftaran gagal. Coba beberapa saat lagi.' });
  }
});
app.post('/api/auth/login', authLimiter, async (req, res) => {
  const username = String(req.body?.username || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  if (!username || !password) return res.status(400).json({ ok: false, error: 'Isi username dan kata sandi.' });
  try {
    const { rows } = await pool.query('SELECT id, username, password_hash FROM users WHERE username_key=$1', [username]);
    const userRow = rows[0];
    if (!userRow || !(await bcrypt.compare(password, userRow.password_hash))) return res.status(401).json({ ok: false, error: 'Username atau kata sandi salah.' });
    const user = { id: userRow.id, username: userRow.username };
    res.json({ ok: true, token: signToken(user), user });
  } catch (error) { console.error('Login failed:', error.message); res.status(500).json({ ok: false, error: 'Login gagal. Coba lagi.' }); }
});

// Public overlay audio endpoint: a per-workspace secret key is required.
app.get('/api/sounds/:id', async (req, res, next) => {
  try {
    const id = String(req.params.id || '');
    const bearerUser = verifyToken(getBearer(req));
    let result;
    if (bearerUser) {
      result = await pool.query('SELECT name, mime_type, data FROM sound_assets WHERE id=$1 AND user_id=$2', [id, bearerUser.id]);
    } else if (req.query.key) {
      result = await pool.query('SELECT a.name, a.mime_type, a.data FROM sound_assets a JOIN workspaces w ON w.user_id=a.user_id WHERE a.id=$1 AND w.overlay_key=$2', [id, String(req.query.key)]);
    } else return res.status(401).json({ ok: false, error: 'Akses audio ditolak.' });
    if (!result.rows[0]) return res.status(404).end();
    res.setHeader('Content-Type', result.rows[0].mime_type);
    res.setHeader('Content-Disposition', `inline; filename="${encodeURIComponent(result.rows[0].name)}"`);
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.send(result.rows[0].data);
  } catch (error) { next(error); }
});

app.use('/api', apiLimiter, requireAuth);
app.get('/api/state', async (req, res, next) => {
  try { const workspace = await getWorkspace(req.user.id); res.json(buildPublicState(req.user.id, workspace)); }
  catch (error) { next(error); }
});
app.get('/api/events', (req, res) => res.json(getSession(req.user.id).events));
app.post('/api/connect', async (req, res) => {
  try { res.json({ ok: true, connection: await connectToLive(req.user.id, req.body?.username) }); }
  catch (error) { res.status(400).json({ ok: false, error: error?.message || 'Koneksi gagal.' }); }
});
app.post('/api/disconnect', async (req, res) => {
  try { res.json({ ok: true, connection: await disconnectLive(req.user.id) }); }
  catch (error) { res.status(500).json({ ok: false, error: 'Gagal memutus koneksi.' }); }
});
app.put('/api/settings', async (req, res, next) => {
  try {
    const workspace = await getWorkspace(req.user.id); const body = req.body || {};
    workspace.settings = {
      ...workspace.settings, ttsEnabled: Boolean(body.ttsEnabled), readComments: Boolean(body.readComments), readGiftMessages: Boolean(body.readGiftMessages),
      // LiveFlow plays audio directly from the dashboard; OBS is optional.
      audioOutput: 'dashboard',
      voiceName: String(body.voiceName || '').slice(0, 100), speechRate: Math.min(2, Math.max(.5, numeric(body.speechRate, 1))),
      speechVolume: Math.min(1, Math.max(0, numeric(body.speechVolume, .9))), alertDuration: Math.min(25, Math.max(2, numeric(body.alertDuration, 6)))
    };
    await saveWorkspace(req.user.id, workspace); emitToUser(req.user.id, 'state:update', buildPublicState(req.user.id, workspace));
    io.to(overlayRoom(req.user.id)).emit('state:update', buildOverlayState(workspace)); res.json({ ok: true, settings: workspace.settings });
  } catch (error) { next(error); }
});
app.put('/api/goals', async (req, res, next) => {
  try {
    const workspace = await getWorkspace(req.user.id);
    for (const key of ['likes', 'coins', 'follows']) {
      const incoming = req.body?.[key] || {};
      workspace.goals[key] = { label: String(incoming.label || workspace.goals[key]?.label || key).slice(0, 40), target: Math.max(1, Math.floor(numeric(incoming.target, workspace.goals[key]?.target || 100))), enabled: Boolean(incoming.enabled) };
    }
    await saveWorkspace(req.user.id, workspace); emitToUser(req.user.id, 'state:update', buildPublicState(req.user.id, workspace));
    io.to(overlayRoom(req.user.id)).emit('state:update', buildOverlayState(workspace)); res.json({ ok: true, goals: workspace.goals });
  } catch (error) { next(error); }
});
app.post('/api/actions', async (req, res, next) => {
  try { const workspace = await getWorkspace(req.user.id); const action = sanitizeAction(req.body); workspace.actions.unshift(action); await saveWorkspace(req.user.id, workspace); emitToUser(req.user.id, 'state:update', buildPublicState(req.user.id, workspace)); res.status(201).json({ ok: true, action }); }
  catch (error) { next(error); }
});
app.put('/api/actions/:id', async (req, res, next) => {
  try {
    const workspace = await getWorkspace(req.user.id); const index = workspace.actions.findIndex(action => action.id === req.params.id);
    if (index < 0) return res.status(404).json({ ok: false, error: 'Aksi tidak ditemukan.' });
    workspace.actions[index] = sanitizeAction(req.body, workspace.actions[index]);
    await saveWorkspace(req.user.id, workspace); emitToUser(req.user.id, 'state:update', buildPublicState(req.user.id, workspace)); res.json({ ok: true, action: workspace.actions[index] });
  } catch (error) { next(error); }
});
app.delete('/api/actions/:id', async (req, res, next) => {
  try { const workspace = await getWorkspace(req.user.id); workspace.actions = workspace.actions.filter(action => action.id !== req.params.id); await saveWorkspace(req.user.id, workspace); emitToUser(req.user.id, 'state:update', buildPublicState(req.user.id, workspace)); res.json({ ok: true }); }
  catch (error) { next(error); }
});
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 3 * 1024 * 1024 }, fileFilter: (_req, file, callback) => {
  if (!allowedAudio.has(file.mimetype)) return callback(new Error('Format audio tidak didukung. Gunakan MP3, WAV, OGG, M4A, AAC, atau WEBM.'));
  callback(null, true);
} });
app.post('/api/upload', upload.single('sound'), async (req, res, next) => {
  try {
    if (!req.file) return res.status(400).json({ ok: false, error: 'Pilih file audio terlebih dahulu.' });
    const userId = req.user.id; const id = randomUUID(); const workspace = await getWorkspace(userId);
    const fileName = String(req.file.originalname || 'audio').replace(/[\\/\0-\x1f]/g, '_').slice(0, 120);
    await pool.query('INSERT INTO sound_assets (id, user_id, name, mime_type, data, size) VALUES ($1,$2,$3,$4,$5,$6)', [id, userId, fileName, req.file.mimetype, req.file.buffer, req.file.size]);
    res.status(201).json({ ok: true, file: { id, name: fileName, url: `/api/sounds/${id}?key=${workspace.overlayKey}`, size: req.file.size } });
  } catch (error) { next(error); }
});
app.get('/api/sounds', async (req, res, next) => {
  try {
    const workspace = await getWorkspace(req.user.id);
    const { rows } = await pool.query('SELECT id, name, size FROM sound_assets WHERE user_id=$1 ORDER BY created_at DESC', [req.user.id]);
    res.json(rows.map(file => ({ ...file, url: `/api/sounds/${file.id}?key=${workspace.overlayKey}` })));
  } catch (error) { next(error); }
});
app.delete('/api/sounds/:id', async (req, res, next) => {
  try { const result = await pool.query('DELETE FROM sound_assets WHERE id=$1 AND user_id=$2', [req.params.id, req.user.id]); if (!result.rowCount) return res.status(404).json({ ok: false, error: 'File tidak ditemukan.' }); res.json({ ok: true }); }
  catch (error) { next(error); }
});
app.post('/api/test-event', async (req, res, next) => {
  try {
    const userId = req.user.id; const workspace = await getWorkspace(userId);
    const allowed = ['comment', 'gift', 'like', 'follow', 'share', 'join'];
    const type = allowed.includes(req.body?.type) ? req.body.type : 'gift';
    const sample = { user: { nickname: String(req.body?.user || 'Penonton Demo').slice(0, 40), uniqueId: 'penonton_demo' }, comment: req.body?.text || '!halo semua', giftId: req.body?.giftId || 5655, giftDetails: { giftName: req.body?.gift || 'Mawar', diamondCount: numeric(req.body?.coins, 1) }, repeatCount: numeric(req.body?.count, 1), repeatEnd: true, likeCount: numeric(req.body?.count, 100) };
    const event = normalise(type, sample); event.demo = true; addEvent(userId, event);
    if (type === 'like') workspace.counters.likes += event.count;
    if (type === 'gift') workspace.counters.coins += event.coins;
    if (type === 'follow') workspace.counters.follows += 1;
    if (type === 'share') workspace.counters.shares += 1;
    if (type === 'comment') workspace.counters.comments += 1;
    await saveWorkspace(userId, workspace);
    emitToUser(userId, 'state:update', buildPublicState(userId, workspace)); io.to(overlayRoom(userId)).emit('state:update', buildOverlayState(workspace));
    const firedActions = await runActions(userId, workspace, event);
    if (!firedActions.length && ['comment', 'gift', 'follow', 'share', 'like', 'join'].includes(type)) {
      await emitAlert(userId, workspace, defaultEventAlert(event));
    }
    const hasSpeakAction = firedActions.some(action => action.effects?.speak);
    if (type === 'comment' && workspace.settings.ttsEnabled && workspace.settings.readComments && !hasSpeakAction) await emitSpeak(userId, workspace, `${event.user} mengatakan ${event.text}`);
    if (type === 'gift' && workspace.settings.ttsEnabled && workspace.settings.readGiftMessages && !hasSpeakAction) await emitSpeak(userId, workspace, `${event.user} mengirim ${event.gift}`);
    res.json({ ok: true, event });
  } catch (error) { next(error); }
});
app.post('/api/reset-counters', async (req, res, next) => {
  try {
    const workspace = await getWorkspace(req.user.id); workspace.counters = { likes: 0, coins: 0, follows: 0, shares: 0, comments: 0 };
    getSession(req.user.id).lastGoalValues = { likes: 0, coins: 0, follows: 0 };
    await saveWorkspace(req.user.id, workspace); emitToUser(req.user.id, 'state:update', buildPublicState(req.user.id, workspace));
    io.to(overlayRoom(req.user.id)).emit('state:update', buildOverlayState(workspace)); res.json({ ok: true });
  } catch (error) { next(error); }
});
app.get('/overlay/:mode', (req, res) => {
  if (!['screen', 'goals', 'chat'].includes(req.params.mode)) return res.status(404).send('Overlay tidak ditemukan.');
  const query = new URLSearchParams({ mode: req.params.mode });
  if (req.query.key) query.set('key', String(req.query.key));
  res.redirect(302, `/overlay.html?${query.toString()}`);
});
app.get('/api/overlay/check', async (req, res) => {
  const key = String(req.query.key || '');
  if (!key) return res.status(401).json({ ok: false });
  try { const { rows } = await pool.query('SELECT user_id FROM workspaces WHERE overlay_key=$1', [key]); res.json({ ok: Boolean(rows[0]) }); }
  catch { res.status(500).json({ ok: false }); }
});

io.use(async (socket, next) => {
  try {
    const token = String(socket.handshake.auth?.token || '');
    const overlayKey = String(socket.handshake.auth?.overlayKey || '');
    const user = token ? verifyToken(token) : null;
    if (user) {
      socket.data.userId = user.id; socket.data.scope = 'dashboard'; return next();
    }
    if (overlayKey) {
      const { rows } = await pool.query('SELECT user_id FROM workspaces WHERE overlay_key=$1', [overlayKey]);
      if (rows[0]) { socket.data.userId = rows[0].user_id; socket.data.scope = 'overlay'; return next(); }
    }
    next(new Error('Akses ditolak. Silakan login atau periksa URL overlay.'));
  } catch (error) { next(new Error('Autentikasi real-time gagal.')); }
});
io.on('connection', async socket => {
  try {
    const userId = socket.data.userId;
    const workspace = await getWorkspace(userId);
    socket.join(socket.data.scope === 'overlay' ? overlayRoom(userId) : userRoom(userId));
    if (socket.data.scope === 'overlay') socket.emit('state:update', buildOverlayState(workspace));
    else {
      socket.emit('state:update', buildPublicState(userId, workspace));
      socket.emit('connection:update', getSession(userId).connectionState);
    }
  } catch { socket.disconnect(true); }
});

app.use((error, _req, res, _next) => {
  if (error instanceof multer.MulterError) return res.status(400).json({ ok: false, error: error.code === 'LIMIT_FILE_SIZE' ? 'Ukuran audio maksimal 3 MB.' : 'Upload audio gagal.' });
  console.error('Request failed:', error.message);
  if (res.headersSent) return;
  res.status(500).json({ ok: false, error: 'Terjadi kesalahan server. Coba lagi.' });
});

ioServer.on('error', error => console.error('Netlify Server listener error:', error.message));
console.log('LiveFlow Studio Netlify Server started. One shared server instance is configured for tenant-isolated workspaces.');
