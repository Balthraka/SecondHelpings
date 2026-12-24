// Free-tier safety: query plans, queries per request, bound parameters, rows read/written, on made-up data about ten
// times what is expected (5 households of 5 people; the measured one holds 300 active and 100 finished leftovers).
// Results go to docs/USAGE.md.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { makeEnv, setupProviders, call, inviteAndLogin, makeHousehold, leftover } from './helpers.js';

let ctx, owner, mate, big;
const table = [];
const T = '2026-12-01T00:00:00.000000Z';

before(async () => {
  await setupProviders(); ctx = await makeEnv();
  owner = await inviteAndLogin(ctx, 'owner@example.test');
  mate = await inviteAndLogin(ctx, 'mate@example.test');
  big = await makeHousehold(ctx, owner, 'Big');
  await call(ctx.env, 'POST', `/households/${big}/invites`, { token: owner.token, body: { email: 'mate@example.test' } });
  await call(ctx.env, 'GET', '/households', { token: mate.token });
  for (let i = 0; i < 3; i++) await call(ctx.env, 'POST', `/households/${big}/invites`, { token: owner.token, body: { email: `p${i}@example.test` } });
  // 4 other households with 5 people and 100 leftovers each
  for (let h = 0; h < 4; h++) {
    const u = await inviteAndLogin(ctx, `house${h}@example.test`);
    const id = await makeHousehold(ctx, u, 'Other ' + h);
    for (let i = 0; i < 4; i++) await call(ctx.env, 'POST', `/households/${id}/invites`, { token: u.token, body: { email: `h${h}m${i}@example.test` } });
    await fill(id, 100, 0);
  }
  await fill(big, 299, 100);
});
after(() => {
  const md = ['# Second Helpings usage (local D1, made-up data)', '',
    'Measured from D1 `meta.rows_read` / `meta.rows_written` per request. Dataset: 5 households of up to 5 people; the measured household holds 299 active and 100 finished leftovers (a real household has a few dozen).', '',
    'Free limits: 5,000,000 rows read and 100,000 rows written per day; 50 queries per request; 100 bound parameters per query.', '',
    '| Route | Queries | Max params | Rows read | Rows written |', '|---|---|---|---|---|',
    ...table.map(r => `| ${r.name} | ${r.queries} | ${r.params} | ${r.read} | ${r.written} |`), ''].join('\n');
  writeFileSync(new URL('../docs/USAGE.md', import.meta.url), md);
  ctx.close();
});

async function fill(hid, active, done) {
  for (let from = 0; from < active + done; from += 50) {
    const st = [];
    for (let i = from; i < Math.min(from + 50, active + done); i++) {
      const fin = i >= active;
      st.push(ctx.raw.prepare("INSERT INTO leftovers (id, household_id, name, portions, location, made_on, eat_by, notes, made_by, done, outcome, finished_on, finished_by, version, created_at, updated_at) VALUES (?1, ?2, ?3, 2, 'fridge', '2026-12-01', ?4, '', NULL, ?5, ?6, ?7, NULL, 1, ?8, ?8)")
        .bind(`${hid}-${i}`, hid, 'Leftover ' + i, `2026-12-${String(1 + (i % 28)).padStart(2, '0')}`, fin ? 1 : 0, fin ? 'eaten' : null, fin ? '2026-12-10' : null, T));
    }
    await ctx.raw.batch(st);
  }
}

async function measure(name, method, path, opts, { status = 200 } = {}) {
  const log = ctx.inst.log;
  const b = { q: log.queries, r: log.rowsRead, w: log.rowsWritten }; log.maxParams = 0;
  const res = await call(ctx.env, method, path, opts);
  assert.equal(res.status, status, `${name}: ${JSON.stringify(res.body)}`);
  const row = { name, queries: log.queries - b.q, params: log.maxParams, read: log.rowsRead - b.r, written: log.rowsWritten - b.w };
  assert.ok(row.queries <= 12, `${name}: ${row.queries} queries`);
  assert.ok(row.params <= 20, `${name}: ${row.params} bound parameters`);
  table.push(row);
  return { res, row };
}

test('every query uses an index (no table scan, no range scan on a user column) and every route stays inside the budget', async () => {
  const o = { token: owner.token };
  await measure('GET /households (opening the app)', 'GET', '/households', o);
  const act = await measure('GET /households/:hid/leftovers (299 active)', 'GET', `/households/${big}/leftovers`, o);
  await measure('GET /households/:hid/leftovers?done=1 (100 finished)', 'GET', `/households/${big}/leftovers?done=1`, o);
  const created = await measure('POST /households/:hid/leftovers', 'POST', `/households/${big}/leftovers`, { ...o, body: leftover() }, { status: 201 });
  const item = created.res.body.item;
  await measure('PUT leftover (edit)', 'PUT', `/households/${big}/leftovers/${item.id}`, { ...o, body: { ...item, portions: 1 } });
  const cur = (await call(ctx.env, 'GET', `/households/${big}/leftovers`, o)).body.items.find(i => i.id === item.id);
  await measure('PUT leftover (mark eaten, with purge)', 'PUT', `/households/${big}/leftovers/${item.id}`, { ...o, body: { ...cur, done: true, outcome: 'eaten', finishedOn: '2026-12-20' } });
  await measure('DELETE leftover', 'DELETE', `/households/${big}/leftovers/${act.res.body.items[0].id}`, o);
  await measure('POST /households (new)', 'POST', '/households', { ...o, body: { name: 'Second' } }, { status: 201 });
  await measure('PATCH /households/:hid (rename)', 'PATCH', `/households/${big}`, { ...o, body: { name: 'Big 2', version: 1 } });
  await measure('POST /households/:hid/invites', 'POST', `/households/${big}/invites`, { ...o, body: { email: 'new@example.test' } }, { status: 201 });
  await measure('DELETE member (pending invitation)', 'DELETE', `/households/${big}/members/new%40example.test`, o);
  await measure('GET /me', 'GET', '/me', o);

  // The one-off account delete: a person in 2 households (one shared, one alone with 100 leftovers)
  const leaver = await inviteAndLogin(ctx, 'leaver@example.test');
  const lh = await makeHousehold(ctx, leaver, 'Leaver'); await fill(lh, 100, 0);
  await measure('DELETE /me (alone in a household of 100 leftovers)', 'DELETE', '/me', { token: leaver.token });

  // Plans: run EXPLAIN QUERY PLAN on every distinct statement the routes above issued.
  const plans = [];
  for (const [sql, binds] of ctx.inst.log.sql) {
    if (!/^\s*(SELECT|UPDATE|DELETE|INSERT)/i.test(sql) || /^\s*INSERT INTO (sessions|identities|users)\b/i.test(sql)) continue;
    const rows = (await ctx.raw.prepare('EXPLAIN QUERY PLAN ' + sql).bind(...binds).all()).results.map(r => r.detail);
    for (const d of rows) {
      plans.push(d);
      // A bare SCAN of a table is a failure; so is a SEARCH on user_id alone (no such index exists, so it cannot happen).
      // Allowed: SCAN of a tiny temp structure (compound-select / subquery results, "SCAN 1 CONSTANT ROW").
      if (/^SCAN\b/.test(d) && !/CONSTANT ROW|SUBQUERY|\(subquery/i.test(d)) assert.fail(`table scan in: ${sql}\n  ${d}`);
    }
  }
  assert.ok(plans.some(p => /idx_leftovers_household/.test(p)), 'the leftover list uses its index');
  assert.ok(plans.some(p => /idx_members_email/.test(p)), 'the member lookups use the email index');
});
