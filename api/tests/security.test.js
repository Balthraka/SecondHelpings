import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { routes } from '../src/routes.js';
import { createApp, userGuard, sha256Hex } from '../core/index.js';
import { makeEnv, setupProviders, call, inviteAndLogin, makeHousehold, leftover, ORIGIN } from './helpers.js';

let ctx, A, B, C, hidA, itemA;
before(async () => {
  await setupProviders();
  ctx = await makeEnv();
  A = await inviteAndLogin(ctx, 'a@example.test');
  B = await inviteAndLogin(ctx, 'b@example.test');      // never a member of A's household
  C = await inviteAndLogin(ctx, 'c@example.test');
  hidA = await makeHousehold(ctx, A, 'A house');
  itemA = (await call(ctx.env, 'POST', `/households/${hidA}/leftovers`, { token: A.token, body: leftover({ name: 'A stew' }) })).body.item;
});
after(() => ctx.close());

test('route table: only /auth/* is public; every /households/:hid/... route uses the member guard; the rest use the user guard', () => {
  for (const r of routes) {
    if (r.path.startsWith('/auth/')) assert.equal(r.guard, 'public', r.path);
    else if (r.path.startsWith('/households/:hid')) assert.equal(r.guard, 'member', `${r.method} ${r.path}`);
    else assert.equal(r.guard, 'user', `${r.method} ${r.path}`);
  }
  assert.ok(routes.filter(r => r.guard === 'member').length >= 7, 'the member routes are there');
  assert.ok(routes.some(r => r.guard === 'user'));
});

test('createApp refuses a route whose guard name does not exist', () => {
  assert.throws(() => createApp({ routes: [{ method: 'GET', path: '/x', guard: 'nope', handler: async () => new Response('') }], guards: { user: userGuard } }), /guards table/);
});

test('every protected route returns 401 with no token, a junk token, or an expired session', async () => {
  const expired = 'expiredtoken'.padEnd(43, 'x');
  await ctx.raw.prepare("INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?1, ?2, '2000-01-01T00:00:00.000000Z', '2000-01-02T00:00:00.000000Z')")
    .bind(await sha256Hex(expired), A.id).run();
  for (const r of routes.filter(r => r.guard !== 'public')) {
    const path = r.path.replace(':hid', hidA).replace(':id', itemA.id).replace(':email', 'a%40example.test');
    for (const token of [undefined, 'junk', 'a'.repeat(43), expired]) {
      const res = await call(ctx.env, r.method, path, { token, body: r.method === 'GET' ? undefined : {} });
      assert.equal(res.status, 401, `${r.method} ${path} with token ${token}`);
    }
  }
});

test('someone outside a household gets 404 from every one of its routes and changes nothing', async () => {
  const snap = async () => JSON.stringify([
    (await call(ctx.env, 'GET', '/households', { token: A.token })).body,
    (await call(ctx.env, 'GET', `/households/${hidA}/leftovers`, { token: A.token })).body,
    (await ctx.raw.prepare('SELECT count(*) n FROM household_members').first()).n,
  ]);
  const before = await snap();
  const full = { ...itemA, name: 'hijacked', done: false };
  for (const token of [B.token, C.token]) {
    for (const r of routes.filter(r => r.guard === 'member')) {
      const path = r.path.replace(':hid', hidA).replace(':id', itemA.id).replace(':email', 'a%40example.test');
      const body = r.method === 'GET' || r.method === 'DELETE' ? undefined
        : r.path.endsWith('/invites') ? { email: 'sneaky@example.test' }
        : r.path.includes('/leftovers') ? { ...full, version: 1 } : { name: 'Mine now', version: 1 };
      const res = await call(ctx.env, r.method, path, { token, body });
      assert.equal(res.status, 404, `${r.method} ${path}`);
    }
  }
  assert.equal(await snap(), before);
  // ... and they do not see it in their own list either
  assert.deepEqual((await call(ctx.env, 'GET', '/households', { token: B.token })).body, { households: [] });
});

test('a leftover id from another household cannot be reached through a household you belong to', async () => {
  const bHouse = await makeHousehold(ctx, B, 'B house');
  const r = await call(ctx.env, 'PUT', `/households/${bHouse}/leftovers/${itemA.id}`, { token: B.token, body: { ...itemA, name: 'hijacked', version: 1 } });
  assert.equal(r.status, 404);
  assert.equal((await call(ctx.env, 'DELETE', `/households/${bHouse}/leftovers/${itemA.id}`, { token: B.token })).status, 404);
  const mine = (await call(ctx.env, 'GET', `/households/${bHouse}/leftovers`, { token: B.token })).body.items;
  assert.deepEqual(mine, []);
  const still = (await call(ctx.env, 'GET', `/households/${hidA}/leftovers`, { token: A.token })).body.items;
  assert.equal(still.length, 1); assert.equal(still[0].name, 'A stew'); assert.equal(still[0].version, 1);
});

test('the person in a request body is ignored: the session decides who is acting', async () => {
  const bHouse = await makeHousehold(ctx, B, 'B again');
  const r = await call(ctx.env, 'POST', `/households/${bHouse}/leftovers`, { token: B.token, body: { ...leftover(), madeBy: A.id, user_id: A.id, userId: A.id } });
  assert.equal(r.body.item.madeBy, B.id);
  // an invitation row cannot be created already claimed, or as creator
  await call(ctx.env, 'POST', `/households/${bHouse}/invites`, { token: B.token, body: { email: 'x@example.test', user_id: A.id, isCreator: 1, is_creator: 1 } });
  const row = await ctx.raw.prepare("SELECT user_id, is_creator FROM household_members WHERE household_id = ?1 AND email = 'x@example.test'").bind(bHouse).first();
  assert.deepEqual({ ...row }, { user_id: null, is_creator: 0 });
});

test('an invited address cannot be used to read the household before it is claimed', async () => {
  const D = await inviteAndLogin(ctx, 'd@example.test');
  await call(ctx.env, 'POST', `/households/${hidA}/invites`, { token: A.token, body: { email: 'd@example.test' } });
  // D has not opened the app since being invited, so the invitation is still unclaimed and gives no access
  assert.equal((await call(ctx.env, 'GET', `/households/${hidA}/leftovers`, { token: D.token })).status, 404);
  assert.equal((await call(ctx.env, 'GET', '/households', { token: D.token })).body.households.length, 1);   // opening the app claims it
  assert.equal((await call(ctx.env, 'GET', `/households/${hidA}/leftovers`, { token: D.token })).status, 200);
});

test('CORS allows only the app origin, never *', async () => {
  const ok = await call(ctx.env, 'GET', '/me', { token: A.token, origin: ORIGIN });
  assert.equal(ok.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  const evil = await call(ctx.env, 'GET', '/me', { token: A.token, origin: 'https://evil.example' });
  assert.equal(evil.status, 403);
  assert.equal(evil.headers.get('Access-Control-Allow-Origin'), null);
  const pre = await call(ctx.env, 'OPTIONS', `/households/${hidA}/leftovers/x`, { origin: ORIGIN });
  assert.equal(pre.status, 204);
  assert.match(pre.headers.get('Access-Control-Allow-Methods'), /PUT/);
  assert.equal((await call(ctx.env, 'OPTIONS', '/households', { origin: 'https://evil.example' })).status, 403);
});

test('session tokens are stored hashed', async () => {
  const rows = await ctx.raw.prepare('SELECT token_hash FROM sessions').all();
  for (const r of rows.results) {
    assert.match(r.token_hash, /^[0-9a-f]{64}$/);
    assert.notEqual(r.token_hash, A.token);
  }
});
