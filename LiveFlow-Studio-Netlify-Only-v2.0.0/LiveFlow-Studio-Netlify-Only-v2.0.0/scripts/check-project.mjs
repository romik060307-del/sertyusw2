import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const required = [
  'public/index.html', 'public/app.js', 'public/overlay.html', 'public/overlay.js',
  'netlify/server/index.mjs', 'netlify/database/migrations/20261217000100_create_liveflow_accounts.sql'
];
for (const file of required) {
  await fs.access(path.join(root, file));
}
const appJs = await fs.readFile(path.join(root, 'public/app.js'), 'utf8');
if (!appJs.includes('/api/auth/register')) throw new Error('Auth registration UI is missing.');
const server = await fs.readFile(path.join(root, 'netlify/server/index.mjs'), 'utf8');
if (!server.includes("app.listen(process.env.PORT || 3000)")) throw new Error('Netlify Server listener is missing.');
console.log('LiveFlow Studio v2.0.0 project check passed.');
