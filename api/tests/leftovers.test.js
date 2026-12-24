import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, setupProviders, call, inviteAndLogin, makeHousehold, leftover } from './helpers.js';

let ctx, A, B, hid;
before(async () => {
  await setupProviders(); ctx = await makeEnv();
  A = await inviteAndLogin(ctx, 'a@example.test');
  B = await inviteAndLogin(ctx, 'b@example.test');
  hid = await makeHousehold(ctx, A);
  await call(ctx.env, 'POST', `/households/${hid}/invites`, { token: A.token, body: { email: 'b@example.test' } });
  await call(ctx.env, 'GET', '/households', { token: B.token });          // B claims the invitation
});
after(() => ctx.close());

const base = () => `/households/${hid}/leftovers`;
const create = (u, over) => call(ctx.env, 'POST', base(), { token: u.token, body: leftover(over) });
const list = (u, done = false) => call(ctx.env, 'GET', base() + (done ? '?done=1' : ''), { token: u.token });
const put = (u, item, over = {}) => call(ctx.env, 'PUT', `${base()}/${item.id}`, { token: u.token, body: { ...item, ...over } });

test('both members see and add leftovers; the author is recorded from the session, not from the request', async () => {
  const r = await call(ctx.env, 'POST', base(), { token: A.token, body: { ...leftover({ name: 'Lasagne' }), madeBy: B.id, version: 9, id: 'chosen-id' } });
  assert.equal(r.status, 201);
  assert.equal(r.body.item.madeBy, A.id); assert.equal(r.body.item.version, 1); assert.notEqual(r.body.item.id, 'chosen-id');
  assert.equal(r.body.item.done, false); assert.equal(r.body.item.outcome, null);
  await create(B, { name: 'Dal', eatBy: null });
  const seen = (await list(B)).body.items;
  assert.deepEqual(seen.map(i => i.name).sort(), ['Dal', 'Lasagne']);
  assert.equal(seen.find(i => i.name === 'Dal').eatBy, null);
});

test('an edit changes the item and the version; a stale edit is 409 with the current version and changes nothing', async () => {
  const item = (await create(A, { name: 'Soup', portions: 4 })).body.item;
  const ok = await put(B, item, { portions: 3, notes: 'needs salt' });
  assert.equal(ok.status, 200); assert.equal(ok.body.item.version, 2); assert.equal(ok.body.item.portions, 3);
  const stale = await put(A, item, { portions: 1 });                       // A still holds version 1
  assert.equal(stale.status, 409); assert.deepEqual(stale.body, { error: 'conflict', currentVersion: 2 });
  const now = (await list(A)).body.items.find(i => i.id === item.id);
  assert.equal(now.portions, 3); assert.equal(now.notes, 'needs salt');
  assert.equal((await put(A, { ...item, id: 'nope' })).status, 404);
});

test('eaten and binned: who and when are recorded; restoring clears them; editing a finished item keeps who finished it', async () => {
  const item = (await create(A, { name: 'Rice' })).body.item;
  const done = await put(B, item, { done: true, outcome: 'eaten', finishedOn: '2026-12-05' });
  assert.equal(done.status, 200);
  assert.deepEqual([done.body.item.done, done.body.item.outcome, done.body.item.finishedOn, done.body.item.finishedBy], [true, 'eaten', '2026-12-05', B.id]);
  assert.ok(!(await list(A)).body.items.some(i => i.id === item.id));
  const hist = (await list(A, true)).body.items.find(i => i.id === item.id);
  assert.equal(hist.finishedBy, B.id);
  const edited = await put(A, done.body.item, { outcome: 'binned', finishedOn: '2026-12-09' });   // A edits; B stays the finisher
  assert.deepEqual([edited.body.item.outcome, edited.body.item.finishedOn, edited.body.item.finishedBy], ['binned', '2026-12-05', B.id]);
  const back = await put(A, edited.body.item, { done: false, outcome: null });
  assert.deepEqual([back.body.item.done, back.body.item.outcome, back.body.item.finishedOn, back.body.item.finishedBy], [false, null, null, null]);
  assert.ok((await list(A)).body.items.some(i => i.id === item.id));
});

test('finishing an item purges this household\'s history older than 14 days, and nothing else', async () => {
  const old = (await create(A, { name: 'Ancient' })).body.item;
  await put(A, old, { done: true, outcome: 'binned', finishedOn: '2026-01-01' });
  const fresh = (await create(A, { name: 'Recent' })).body.item;
  const today = new Date().toISOString().slice(0, 10);
  await put(A, fresh, { done: true, outcome: 'eaten', finishedOn: today });                    // purge runs here
  const hist = (await list(A, true)).body.items.map(i => i.name);
  assert.ok(hist.includes('Recent') && !hist.includes('Ancient'));
  // another household's old history is untouched
  const C = await inviteAndLogin(ctx, 'c@example.test');
  const other = await makeHousehold(ctx, C, 'Other');
  const oi = (await call(ctx.env, 'POST', `/households/${other}/leftovers`, { token: C.token, body: leftover({ name: 'Theirs' }) })).body.item;
  await ctx.raw.prepare("UPDATE leftovers SET done = 1, outcome = 'eaten', finished_on = '2026-01-01' WHERE id = ?1").bind(oi.id).run();
  const again = (await create(A, { name: 'Trigger' })).body.item;
  await put(A, again, { done: true, outcome: 'eaten', finishedOn: today });
  const left = await ctx.raw.prepare('SELECT count(*) n FROM leftovers WHERE id = ?1').bind(oi.id).first();
  assert.equal(left.n, 1);
});

test('delete: stale version is 409, right version deletes, a second delete is 404', async () => {
  const item = (await create(A, { name: 'Oops' })).body.item;
  await put(A, item, { notes: 'x' });
  const del = v => call(ctx.env, 'DELETE', `${base()}/${item.id}${v == null ? '' : '?version=' + v}`, { token: B.token });
  assert.equal((await del(1)).status, 409);
  assert.equal((await del(2)).status, 200);
  assert.equal((await del(2)).status, 404);
  assert.equal((await call(ctx.env, 'DELETE', `${base()}/${item.id}?version=abc`, { token: B.token })).status, 400);
});

test('bad input is refused and nothing is stored', async () => {
  const n0 = (await list(A)).body.items.length;
  const bad = [
    { name: '' }, { name: 'x'.repeat(81) }, { name: 5 }, { portions: 0 }, { portions: 100 }, { portions: 1.5 }, { portions: '2x' },
    { location: 'garage' }, { madeOn: '2026-02-30' }, { madeOn: '12/01/2026' }, { madeOn: '1999-01-01' }, { eatBy: 'soon' },
    { notes: 'x'.repeat(301) }, { name: 'bad\u0000name' },
  ];
  for (const o of bad) assert.equal((await create(A, o)).status, 400, JSON.stringify(o));
  const item = (await create(A, { name: 'Fine' })).body.item;
  assert.equal((await put(A, item, { done: true })).status, 400);                         // finished needs an outcome and a date
  assert.equal((await put(A, item, { done: true, outcome: 'eaten' })).status, 400);
  assert.equal((await put(A, item, { done: true, outcome: 'lost', finishedOn: '2026-12-05' })).status, 400);
  assert.equal((await put(A, item, { outcome: 'eaten' })).status, 400);                   // an active item has no outcome
  assert.equal((await put(A, item, { version: undefined })).status, 400);
  assert.equal((await put(A, item, { version: 0 })).status, 400);
  assert.equal((await call(ctx.env, 'POST', base(), { token: A.token, body: 'not json' })).status, 400);
  assert.equal((await list(A)).body.items.length, n0 + 1);
});

test('a household holds at most 300 active leftovers; eaten ones do not count', async () => {
  const D = await inviteAndLogin(ctx, 'd@example.test');
  const h = await makeHousehold(ctx, D, 'Big');
  const t = '2026-12-01T00:00:00.000000Z';
  const stmts = [];
  for (let i = 0; i < 300; i++) {
    stmts.push(ctx.raw.prepare("INSERT INTO leftovers (id, household_id, name, portions, location, made_on, eat_by, notes, done, outcome, finished_on, version, created_at, updated_at) VALUES (?1, ?2, 'x', 1, 'fridge', '2026-12-01', NULL, '', ?3, ?4, ?5, 1, ?6, ?6)")
      .bind('i' + i, h, i < 20 ? 1 : 0, i < 20 ? 'eaten' : null, i < 20 ? '2026-12-02' : null, t));
  }
  await ctx.raw.batch(stmts);                       // 280 active + 20 eaten
  const post = () => call(ctx.env, 'POST', `/households/${h}/leftovers`, { token: D.token, body: leftover() });
  for (let i = 0; i < 20; i++) assert.equal((await post()).status, 201);
  const over = await post();
  assert.equal(over.status, 403); assert.deepEqual(over.body, { error: 'too_many_items' });
  assert.equal((await call(ctx.env, 'GET', `/households/${h}/leftovers`, { token: D.token })).body.items.length, 300);
});
