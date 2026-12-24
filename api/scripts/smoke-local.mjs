// Runs the real Worker in workerd (local only, nothing is deployed) at the compatibility_date in wrangler.toml, with a throwaway
// local database, and checks the main behaviours. Works on Windows too.   Usage: npm run smoke
import { startLocalWorker } from './local-worker.mjs';

const w = await startLocalWorker({ port: 8799 });
let fail = 0;
const A = { Authorization: 'Bearer ' + w.token };
const J = { ...A, 'Content-Type': 'application/json' };
async function check(want, what, path, init = {}) {
  const r = await fetch(w.base + path, init);
  if (r.status === want) console.log('ok   ' + what); else { console.log(`FAIL ${what} (wanted ${want}, got ${r.status})`); fail = 1; }
  return r;
}
try {
  await check(401, 'no token', '/households');
  await check(403, 'unlisted origin', '/households', { headers: { Origin: 'https://evil.example' } });
  await check(204, 'preflight from the app origin', '/households', { method: 'OPTIONS', headers: { Origin: 'https://YOUR-NAME.github.io' } });
  await check(404, 'undecodable path', '/households/%', { method: 'PATCH', headers: A, body: '{}' });
  await check(200, 'GET /me', '/me', { headers: A });
  await check(200, 'GET /households (none yet)', '/households', { headers: A });
  const made = await check(201, 'create a household', '/households', { method: 'POST', headers: J, body: '{"name":"Smoke House"}' });
  const hid = (await made.json()).id;
  const item = { name: 'Smoke soup', portions: 2, location: 'fridge', madeOn: '2026-12-01', eatBy: '2026-12-04', notes: '' };
  const c = await check(201, 'add a leftover', `/households/${hid}/leftovers`, { method: 'POST', headers: J, body: JSON.stringify(item) });
  const it = (await c.json()).item;
  await check(200, 'list leftovers', `/households/${hid}/leftovers`, { headers: A });
  await check(200, 'edit a leftover', `/households/${hid}/leftovers/${it.id}`, { method: 'PUT', headers: J, body: JSON.stringify({ ...item, portions: 1, version: it.version }) });
  await check(409, 'stale edit', `/households/${hid}/leftovers/${it.id}`, { method: 'PUT', headers: J, body: JSON.stringify({ ...item, portions: 1, version: it.version }) });
  await check(404, 'a household that is not yours', '/households/not-a-real-id/leftovers', { headers: A });
  await check(201, 'invite by email', `/households/${hid}/invites`, { method: 'POST', headers: J, body: '{"email":"friend@example.test"}' });
  await check(200, 'logout', '/me/logout', { method: 'POST', headers: A });
  await check(401, 'after logout', '/me', { headers: A });
} finally { w.stop(); }
process.exit(fail);
