import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'public/index.html', 'public/app.js', 'public/overlay.html', 'public/overlay.js',
  'netlify/server/index.mjs', 'netlify/database/migrations/20261217000100_create_liveflow_accounts.sql',
  'netlify/database/migrations/20261217000200_enable_comment_tts_and_audio_routing.sql'
];
for (const file of required) {
  await fs.access(path.join(root, file));
}
const appJs = await fs.readFile(path.join(root, 'public/app.js'), 'utf8');
if (!appJs.includes('/api/auth/register')) throw new Error('Auth registration UI is missing.');
const server = await fs.readFile(path.join(root, 'netlify/server/index.mjs'), 'utf8');
if (!server.includes("app.listen(process.env.PORT || 3000)")) throw new Error('Netlify Server listener is missing.');
if (!server.includes("audioOutput: 'dashboard'")) throw new Error('Dashboard audio output default is missing.');
if (!server.includes('function defaultEventAlert(event)')) throw new Error('Built-in audio alerts for unmatched LIVE events are missing.');
if (!server.includes('return firedActions;')) throw new Error('Action cooldown fallback for built-in alerts is missing.');
if (!appJs.includes("socket.on('live:speak', handleDashboardSpeak)")) throw new Error('Dashboard speech event handler is missing.');
if (appJs.includes("payload.audioOutput === 'overlay'")) throw new Error('Legacy overlay-only dashboard audio gate remains.');
if (!server.includes('data?.comment ?? data?.content ?? data?.text')) throw new Error('TikTok chat content fallback is missing.');
if (!server.includes("[WebcastEvent.SOCIAL, 'social']")) throw new Error('TikTok social event listener is missing.');
console.log('LiveFlow Studio v2.0.4 project check passed.');
