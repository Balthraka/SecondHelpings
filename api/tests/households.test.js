import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, setupProviders, call, inviteAndLogin, makeHousehold, leftover, googleToken } from './helpers.js';

let ctx;
before(async () => { await setupProviders(); ctx = await makeEnv(); });
after(() => ctx.close());

const list = (u) => call(ctx.env, 'GET', '/households', { token: u.token });
const invite = (u, hid, email) => call(ctx.env, 'POST', `/households/${hid}/invites`, { token: u.token, body: { email } });
const count = async (sql, ...b) => (await ctx.raw.prepare(sql).bind(...b).first()).n;

test('a new person has no household; creating one makes them its only member and its creator', async () => {
  const a = await inviteAndLogin(ctx, 'solo@example.test');
  assert.deepEqual((await list(a)).body, { households: [] });
  const id = await makeHousehold(ctx, a, 'The Flat');
  const r = (await list(a)).body.households;
  assert.equal(r.length, 1);
  assert.equal(r[0].id, id); assert.equal(r[0].name, 'The Flat'); assert.equal(r[0].version, 1);
  assert.deepEqual(r[0].members.map(m => [m.email, m.pending, m.isCreator]), [['solo@example.test', false, true]]);
});

test('invite by email: the invited person (an existing user) sees the household at their next open', async () => {
  const a = await inviteAndLogin(ctx, 'host1@example.test');
  const b = await inviteAndLogin(ctx, 'guest1@example.test');
  const id = await makeHousehold(ctx, a);
  assert.equal((await invite(a, id, 'Guest1@Example.test')).status, 201);       // mixed case is stored lowercase
  // B has not opened the app since being invited: the invitation is pending in A's view
  assert.deepEqual((await list(a)).body.households[0].members.map(m => [m.email, m.pending]),
    [['host1@example.test', false], ['guest1@example.test', true]]);
  const seen = (await list(b)).body.households;                                 // opening the app claims it
  assert.equal(seen.length, 1); assert.equal(seen[0].id, id);
  assert.ok(seen[0].members.every(m => !m.pending));
  // B can now use it; it is not B's household to remove people from
  assert.equal((await call(ctx.env, 'POST', `/households/${id}/leftovers`, { token: b.token, body: leftover() })).status, 201);
});

test('an invitation for someone who is not a user yet is claimed when they first sign in with a verified Google email', async () => {
  const a = await inviteAndLogin(ctx, 'host2@example.test');
  const id = await makeHousehold(ctx, a);
  await invite(a, id, 'later@example.test');
  const b = await inviteAndLogin(ctx, 'later@example.test');   // the owner adds them as a user (private mode), they sign in
  const seen = (await list(b)).body.households;
  assert.equal(seen.length, 1); assert.equal(seen[0].id, id);
  assert.equal(await count("SELECT count(*) n FROM household_members WHERE household_id = ?1 AND user_id IS NULL", id), 0);
});

test('a session whose email the provider did not vouch for claims nothing', async () => {
  const a = await inviteAndLogin(ctx, 'host3@example.test');
  const id = await makeHousehold(ctx, a);
  await invite(a, id, 'unverified@example.test');
  const b = await inviteAndLogin(ctx, 'unverified@example.test');
  await ctx.raw.prepare("UPDATE sessions SET verified_email = 0 WHERE user_id = ?1").bind(b.id).run();
  assert.deepEqual((await list(b)).body, { households: [] });
  assert.equal(await count("SELECT count(*) n FROM household_members WHERE household_id = ?1 AND user_id IS NULL", id), 1);
  await ctx.raw.prepare("UPDATE sessions SET verified_email = 1 WHERE user_id = ?1").bind(b.id).run();
  assert.equal((await list(b)).body.households.length, 1);
});

test('inviting twice is harmless; bad addresses are refused', async () => {
  const a = await inviteAndLogin(ctx, 'host4@example.test');
  const id = await makeHousehold(ctx, a);
  assert.equal((await invite(a, id, 'dup@example.test')).status, 201);
  const again = await invite(a, id, 'DUP@example.test');
  assert.equal(again.status, 200);
  assert.equal(await count('SELECT count(*) n FROM household_members WHERE household_id = ?1', id), 2);
  assert.equal((await invite(a, id, 'not-an-email')).status, 400);
  assert.equal((await invite(a, id, '')).status, 400);
  assert.equal((await call(ctx.env, 'POST', `/households/${id}/invites`, { token: a.token, body: {} })).status, 400);
});

test('caps: 10 people per household, 5 households per email', async () => {
  const a = await inviteAndLogin(ctx, 'host5@example.test');
  const id = await makeHousehold(ctx, a);
  for (let i = 0; i < 9; i++) assert.equal((await invite(a, id, `p${i}@example.test`)).status, 201);
  const full = await invite(a, id, 'one-too-many@example.test');
  assert.equal(full.status, 403); assert.deepEqual(full.body, { error: 'household_full' });
  // an email already in 5 households cannot be invited to a sixth (and the reply does not say why)
  const hs = [];
  const b = await inviteAndLogin(ctx, 'busy@example.test');
  for (let i = 0; i < 5; i++) hs.push(await makeHousehold(ctx, b, 'H' + i));
  const sixth = await call(ctx.env, 'POST', '/households', { token: b.token, body: { name: 'H6' } });
  assert.equal(sixth.status, 403); assert.deepEqual(sixth.body, { error: 'too_many_households' });
  const c = await inviteAndLogin(ctx, 'host6@example.test');
  const cid = await makeHousehold(ctx, c);
  const refused = await invite(c, cid, 'busy@example.test');
  assert.equal(refused.status, 403); assert.deepEqual(refused.body, { error: 'cannot_invite' });
});

test('rename needs the current version; a stale rename is 409', async () => {
  const a = await inviteAndLogin(ctx, 'rename@example.test');
  const id = await makeHousehold(ctx, a, 'Old');
  const ok = await call(ctx.env, 'PATCH', `/households/${id}`, { token: a.token, body: { name: '  New name ', version: 1 } });
  assert.equal(ok.status, 200); assert.equal(ok.body.version, 2);
  assert.equal((await call(ctx.env, 'PATCH', `/households/${id}`, { token: a.token, body: { name: 'X', version: 1 } })).status, 409);
  assert.equal((await call(ctx.env, 'PATCH', `/households/${id}`, { token: a.token, body: { name: '', version: 2 } })).status, 400);
  assert.equal((await call(ctx.env, 'PATCH', `/households/${id}`, { token: a.token, body: { name: 'X' } })).status, 400);
  assert.equal((await list(a)).body.households[0].name, 'New name');
});

test('removing people: anyone drops a pending invitation, anyone leaves, only the creator removes another signed-in member', async () => {
  const a = await inviteAndLogin(ctx, 'boss@example.test');
  const b = await inviteAndLogin(ctx, 'mate@example.test');
  const c = await inviteAndLogin(ctx, 'mate2@example.test');
  const id = await makeHousehold(ctx, a);
  await invite(a, id, 'mate@example.test'); await invite(a, id, 'mate2@example.test'); await invite(a, id, 'typo@exmple.test');
  await list(b); await list(c);
  const del = (u, email) => call(ctx.env, 'DELETE', `/households/${id}/members/${encodeURIComponent(email)}`, { token: u.token });
  assert.equal((await del(b, 'mate2@example.test')).status, 403);             // a member cannot remove another member
  assert.equal((await del(b, 'typo@exmple.test')).status, 200);               // but can drop a mistyped pending invitation
  assert.equal((await del(b, 'typo@exmple.test')).status, 404);
  assert.equal((await del(a, 'mate2@example.test')).status, 200);             // the creator can
  assert.equal((await list(c)).body.households.length, 0);
  assert.equal((await call(ctx.env, 'GET', `/households/${id}/leftovers`, { token: c.token })).status, 404);
  assert.equal((await del(b, 'mate@example.test')).status, 200);              // leaving
  assert.equal((await list(b)).body.households.length, 0);
  assert.equal((await list(a)).body.households.length, 1);
});

test('when the last signed-in member leaves, the household and its leftovers are deleted (pending invitations with them)', async () => {
  const a = await inviteAndLogin(ctx, 'last@example.test');
  const id = await makeHousehold(ctx, a);
  await invite(a, id, 'waiting@example.test');
  await call(ctx.env, 'POST', `/households/${id}/leftovers`, { token: a.token, body: leftover() });
  assert.equal((await call(ctx.env, 'DELETE', `/households/${id}/members/last%40example.test`, { token: a.token })).status, 200);
  for (const t of ['households', 'household_members', 'leftovers']) {
    const col = t === 'households' ? 'id' : 'household_id';
    assert.equal(await count(`SELECT count(*) n FROM ${t} WHERE ${col} = ?1`, id), 0, t);
  }
});

test('the person who created a household can leave while others stay; nobody else is then creator', async () => {
  const a = await inviteAndLogin(ctx, 'maker@example.test');
  const b = await inviteAndLogin(ctx, 'stays@example.test');
  const id = await makeHousehold(ctx, a);
  await invite(a, id, 'stays@example.test'); await list(b);
  assert.equal((await call(ctx.env, 'DELETE', `/households/${id}/members/maker%40example.test`, { token: a.token })).status, 200);
  const h = (await list(b)).body.households[0];
  assert.deepEqual(h.members.map(m => [m.email, m.isCreator]), [['stays@example.test', false]]);
});

test('DELETE /me removes the person, their invitations and any household with nobody else; others keep theirs', async () => {
  const a = await inviteAndLogin(ctx, 'goner@example.test');
  const b = await inviteAndLogin(ctx, 'keeper@example.test');
  const shared = await makeHousehold(ctx, a, 'Shared');
  const alone = await makeHousehold(ctx, a, 'Alone');
  await invite(a, shared, 'keeper@example.test'); await list(b);
  await call(ctx.env, 'POST', `/households/${shared}/leftovers`, { token: a.token, body: leftover({ name: 'Goner soup' }) });
  await call(ctx.env, 'POST', `/households/${alone}/leftovers`, { token: a.token, body: leftover({ name: 'Alone soup' }) });
  await invite(b, shared, 'pending-for-goner-house@example.test');
  const other = await inviteAndLogin(ctx, 'pending-for-goner-house@example.test');
  const d = await call(ctx.env, 'DELETE', '/me', { token: a.token });
  assert.equal(d.status, 200);
  assert.equal(await count('SELECT count(*) n FROM households WHERE id = ?1', alone), 0);
  assert.equal(await count('SELECT count(*) n FROM leftovers WHERE household_id = ?1', alone), 0);
  assert.equal(await count('SELECT count(*) n FROM households WHERE id = ?1', shared), 1);
  for (const t of ['users', 'sessions', 'identities']) {
    assert.equal(await count(`SELECT count(*) n FROM ${t} WHERE ${t === 'users' ? 'id' : 'user_id'} = ?1`, a.id), 0, t);
  }
  assert.equal(await count("SELECT count(*) n FROM household_members WHERE email = 'goner@example.test' OR user_id = ?1", a.id), 0);
  // the leftover Goner made stays for the household, with nobody's name on it
  const kept = (await call(ctx.env, 'GET', `/households/${shared}/leftovers`, { token: b.token })).body.items;
  assert.equal(kept.length, 1); assert.equal(kept[0].madeBy, null);
  assert.equal((await call(ctx.env, 'GET', '/me', { token: a.token })).status, 401);
  assert.equal((await list(other)).body.households.length, 1);
});

test('Microsoft-style sessions never claim: the claim runs only on a verified email', async () => {
  // the session row carries verified_email; Google sets 1, anything else 0 (core). A fresh Google sign-in sets 1:
  const a = await inviteAndLogin(ctx, 'g-verified@example.test');
  const r = await ctx.raw.prepare('SELECT verified_email v FROM sessions WHERE user_id = ?1').bind(a.id).first();
  assert.equal(r.v, 1);
  // and an unverified Google sign-in is refused outright by the core
  await ctx.raw.prepare("INSERT INTO users (id, email, name, created_at) VALUES ('uu', 'unv@example.test', '', '2026-01-01T00:00:00.000000Z')").run();
  const res = await call(ctx.env, 'POST', '/auth/google', { body: { idToken: await googleToken({ email: 'unv@example.test', sub: 'unv', email_verified: false }) } });
  assert.equal(res.status, 403);
});
