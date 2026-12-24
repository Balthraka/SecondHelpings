import { login, logout, userGuard } from '../core/index.js';
import { bad, conflict, forbidden, json, newId, notFound, nowIso, readJson } from './util.js';
import {
  LIMITS, normaliseEmail, normaliseHouseholdName, normaliseLeftover, normaliseName, versionOf,
} from './validate.js';

// ── Guards ──────────────────────────────────────────────────────────────────────────
// `user`   : the core's sign-in check (sets ctx.session).
// `member` : sign-in, then "is this person a signed-in member of the household in the URL?". One check for every
//            /households/:hid/... route. A non-member gets 404 (the household does not exist as far as they can tell).
async function memberGuard(ctx) {
  await userGuard(ctx);
  const m = await ctx.env.DB.prepare(
    'SELECT is_creator FROM household_members WHERE household_id = ?1 AND user_id = ?2'
  ).bind(ctx.params.hid, ctx.session.userId).first();
  if (!m) throw notFound();
  ctx.member = { isCreator: m.is_creator === 1 };
}
export const guards = { user: userGuard, member: memberGuard };

// ── Account ─────────────────────────────────────────────────────────────────────────
// Sign-in (/auth/*) and /me/logout are the core's handlers; they are wired up in the route table below.
const profile = async (env, session) => {
  const r = await env.DB.prepare('SELECT version FROM users WHERE id = ?1').bind(session.userId).first();
  return { id: session.userId, email: session.email, name: session.name, version: r ? r.version : 1 };
};
const getMe = async ({ env, session }) => json({ user: await profile(env, session) });

async function patchMe({ req, env, session }) {
  const body = await readJson(req, 2000);
  const name = normaliseName(body.name);
  const version = versionOf(body.version, { required: false });
  const r = await env.DB.prepare(
    'UPDATE users SET name = ?1, version = version + 1 WHERE id = ?2 AND (?3 IS NULL OR version = ?3)'
  ).bind(name, session.userId, version).run();
  if (!r.meta.changes) throw conflict('conflict');
  return json({ user: await profile(env, { ...session, name }) });
}

// Removes this person from this app only: their place in every household (a household with nobody signed in is
// deleted with its leftovers), their name on leftovers in households that stay, their invitations, then the account.
async function deleteMe({ env, session }) {
  const db = env.DB, id = session.userId, email = session.email;
  await db.batch([
    db.prepare(
      `UPDATE leftovers SET made_by = CASE WHEN made_by = ?1 THEN NULL ELSE made_by END,
                            finished_by = CASE WHEN finished_by = ?1 THEN NULL ELSE finished_by END
        WHERE household_id IN (SELECT household_id FROM household_members WHERE email = ?2 AND user_id = ?1)
          AND (made_by = ?1 OR finished_by = ?1)`).bind(id, email),
    db.prepare(
      `DELETE FROM households
        WHERE id IN (SELECT household_id FROM household_members WHERE email = ?2 AND user_id = ?1)
          AND NOT EXISTS (SELECT 1 FROM household_members o WHERE o.household_id = households.id AND o.user_id IS NOT NULL AND o.user_id <> ?1)`).bind(id, email),
    db.prepare('DELETE FROM household_members WHERE email = ?1').bind(email),
    db.prepare('DELETE FROM sessions WHERE user_id = ?1').bind(id),
    db.prepare('DELETE FROM identities WHERE user_id = ?1').bind(id),
    db.prepare('DELETE FROM users WHERE id = ?1').bind(id),
  ]);
  return json({ deleted: true });
}

// ── Households ──────────────────────────────────────────────────────────────────────
// GET /households: claims any invitation for this person's email (only when the provider reported the email as
// verified: Google), then returns every household they are in, with its people and pending invitations.
async function listHouseholds({ env, session }) {
  const db = env.DB, { userId, email } = session;
  const stmts = [];
  if (session.verifiedEmail) {
    stmts.push(db.prepare('UPDATE household_members SET user_id = ?1 WHERE email = ?2 AND user_id IS NULL').bind(userId, email));
  }
  stmts.push(
    db.prepare(
      `SELECT h.id, h.name, h.version, h.created_at FROM household_members m JOIN households h ON h.id = m.household_id
        WHERE m.email = ?1 AND m.user_id = ?2`).bind(email, userId),
    db.prepare(
      `SELECT m.household_id, m.email, m.user_id, m.is_creator, u.name
         FROM household_members m LEFT JOIN users u ON u.id = m.user_id
        WHERE m.household_id IN (SELECT household_id FROM household_members WHERE email = ?1 AND user_id = ?2)`).bind(email, userId),
  );
  const res = await db.batch(stmts);
  const [hs, ms] = res.slice(-2).map(r => r.results);
  const households = hs.sort((a, b) => (a.created_at < b.created_at ? -1 : 1)).map(h => {
    const members = ms.filter(m => m.household_id === h.id).map(m => ({
      email: m.email, userId: m.user_id, name: m.name || '', pending: m.user_id == null, isCreator: m.is_creator === 1,
    }));
    // creator first, then people who have signed in, then pending invitations; by email within each
    members.sort((a, b) => (b.isCreator - a.isCreator) || (a.pending - b.pending) || (a.email < b.email ? -1 : 1));
    return { id: h.id, name: h.name, version: h.version, members };
  });
  return json({ households });
}

async function createHousehold({ req, env, session }) {
  const name = normaliseHouseholdName((await readJson(req, 2000)).name);
  const n = await env.DB.prepare('SELECT count(*) AS n FROM household_members WHERE email = ?1').bind(session.email).first();
  if (n.n >= LIMITS.householdsPerEmail) throw forbidden('too_many_households');
  const id = newId(), t = nowIso();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO households (id, name, version, created_at) VALUES (?1, ?2, 1, ?3)').bind(id, name, t),
    env.DB.prepare('INSERT INTO household_members (household_id, email, user_id, is_creator, created_at) VALUES (?1, ?2, ?3, 1, ?4)')
      .bind(id, session.email, session.userId, t),
  ]);
  return json({ id }, 201);
}

async function renameHousehold({ req, env, params }) {
  const body = await readJson(req, 2000);
  const name = normaliseHouseholdName(body.name);
  const version = versionOf(body.version);
  const r = await env.DB.prepare('UPDATE households SET name = ?1, version = version + 1 WHERE id = ?2 AND version = ?3')
    .bind(name, params.hid, version).run();
  if (!r.meta.changes) throw conflict('conflict');
  return json({ version: version + 1 });
}

// An invitation is a row with no user_id yet. No email is sent: the person just signs in. The row is claimed at their
// next sign-in with that (Google-verified) address. The two caps are checked inside the INSERT, so they cannot be raced.
async function invite({ req, env, params }) {
  const email = normaliseEmail((await readJson(req, 2000)).email);
  const r = await env.DB.prepare(
    `INSERT INTO household_members (household_id, email, user_id, is_creator, created_at)
     SELECT ?1, ?2, NULL, 0, ?3
      WHERE (SELECT count(*) FROM household_members WHERE household_id = ?1) < ?4
        AND (SELECT count(*) FROM household_members WHERE email = ?2) < ?5
     ON CONFLICT DO NOTHING`
  ).bind(params.hid, email, nowIso(), LIMITS.membersPerHousehold, LIMITS.householdsPerEmail).run();
  if (r.meta.changes) return json({ ok: true }, 201);
  const there = await env.DB.prepare('SELECT 1 AS x FROM household_members WHERE household_id = ?1 AND email = ?2').bind(params.hid, email).first();
  if (there) return json({ ok: true });                 // already invited or already a member: nothing to do
  const n = await env.DB.prepare('SELECT count(*) AS n FROM household_members WHERE household_id = ?1').bind(params.hid).first();
  if (n.n >= LIMITS.membersPerHousehold) throw forbidden('household_full');
  throw forbidden('cannot_invite');
}

// Removes a person from the household: a pending invitation (any member), yourself (leave), or another signed-in
// member (only the person who created the household). A household with nobody signed in is deleted with its leftovers.
async function removeMember({ env, params, session, member }) {
  const target = await env.DB.prepare('SELECT user_id FROM household_members WHERE household_id = ?1 AND email = ?2')
    .bind(params.hid, params.email.toLowerCase()).first();
  if (!target) throw notFound();
  if (target.user_id && target.user_id !== session.userId && !member.isCreator) throw forbidden();
  await env.DB.batch([
    env.DB.prepare('DELETE FROM household_members WHERE household_id = ?1 AND email = ?2').bind(params.hid, params.email.toLowerCase()),
    env.DB.prepare(
      `DELETE FROM households WHERE id = ?1
          AND NOT EXISTS (SELECT 1 FROM household_members WHERE household_id = ?1 AND user_id IS NOT NULL)`).bind(params.hid),
  ]);
  return json({ ok: true });
}

// ── Leftovers ───────────────────────────────────────────────────────────────────────
const COLS = 'id, name, portions, location, made_on, eat_by, notes, made_by, done, outcome, finished_on, finished_by, version';
const toItem = r => ({
  id: r.id, name: r.name, portions: r.portions, location: r.location, madeOn: r.made_on, eatBy: r.eat_by, notes: r.notes,
  madeBy: r.made_by, done: r.done === 1, outcome: r.outcome, finishedOn: r.finished_on, finishedBy: r.finished_by, version: r.version,
});

async function listLeftovers({ env, params, url }) {
  const done = url.searchParams.get('done') === '1';
  const r = await env.DB.prepare(
    `SELECT ${COLS} FROM leftovers WHERE household_id = ?1 AND done = ?2 ORDER BY eat_by LIMIT ?3`
  ).bind(params.hid, done ? 1 : 0, done ? LIMITS.donePerHousehold : LIMITS.activePerHousehold).all();
  return json({ items: r.results.map(toItem) });
}

async function createLeftover({ req, env, params, session }) {
  const v = normaliseLeftover({ ...(await readJson(req, 4000)), done: false, outcome: null, finishedOn: null });
  const id = newId(), t = nowIso();
  const r = await env.DB.prepare(
    `INSERT INTO leftovers (id, household_id, name, portions, location, made_on, eat_by, notes, made_by, done, version, created_at, updated_at)
     SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, 0, 1, ?10, ?10
      WHERE (SELECT count(*) FROM leftovers WHERE household_id = ?2 AND done = 0) < ?11`
  ).bind(id, params.hid, v.name, v.portions, v.location, v.madeOn, v.eatBy, v.notes, session.userId, t, LIMITS.activePerHousehold).run();
  if (!r.meta.changes) throw forbidden('too_many_items');
  const row = await env.DB.prepare(`SELECT ${COLS} FROM leftovers WHERE id = ?1 AND household_id = ?2`).bind(id, params.hid).first();
  return json({ item: toItem(row) }, 201);
}

const purgeCutoff = () => new Date(Date.now() - LIMITS.historyDays * 86_400_000).toISOString().slice(0, 10);

async function updateLeftover({ req, env, params, session }) {
  const body = await readJson(req, 4000);
  const version = versionOf(body.version);
  const v = normaliseLeftover(body);
  const db = env.DB;
  const stmts = [db.prepare(
    `UPDATE leftovers SET name = ?1, portions = ?2, location = ?3, made_on = ?4, eat_by = ?5, notes = ?6,
        finished_by = CASE WHEN ?7 = 1 THEN (CASE WHEN done = 1 THEN finished_by ELSE ?8 END) ELSE NULL END,
        finished_on = CASE WHEN ?7 = 1 THEN (CASE WHEN done = 1 THEN finished_on ELSE ?9 END) ELSE NULL END,
        outcome = ?10, done = ?7, version = version + 1, updated_at = ?11
      WHERE id = ?12 AND household_id = ?13 AND version = ?14`
  ).bind(v.name, v.portions, v.location, v.madeOn, v.eatBy, v.notes, v.done ? 1 : 0, session.userId, v.finishedOn, v.outcome,
    nowIso(), params.id, params.hid, version)];
  // History is short: finishing something also clears this household's old eaten / binned rows.
  if (v.done) stmts.push(db.prepare('DELETE FROM leftovers WHERE household_id = ?1 AND done = 1 AND finished_on < ?2 AND id <> ?3').bind(params.hid, purgeCutoff(), params.id));
  const res = await db.batch(stmts);
  if (!res[0].meta.changes) {
    const cur = await db.prepare('SELECT version FROM leftovers WHERE id = ?1 AND household_id = ?2').bind(params.id, params.hid).first();
    if (!cur) throw notFound();
    throw conflict('conflict', { currentVersion: cur.version });
  }
  const row = await db.prepare(`SELECT ${COLS} FROM leftovers WHERE id = ?1 AND household_id = ?2`).bind(params.id, params.hid).first();
  if (!row) throw notFound();
  return json({ item: toItem(row) });
}

async function deleteLeftover({ env, params, url }) {
  const raw = url.searchParams.get('version');
  const version = raw == null ? null : versionOf(raw);
  const r = await env.DB.prepare('DELETE FROM leftovers WHERE id = ?1 AND household_id = ?2 AND (?3 IS NULL OR version = ?3)')
    .bind(params.id, params.hid, version).run();
  if (!r.meta.changes) {
    const cur = await env.DB.prepare('SELECT version FROM leftovers WHERE id = ?1 AND household_id = ?2').bind(params.id, params.hid).first();
    if (!cur) throw notFound();
    throw conflict('conflict', { currentVersion: cur.version });
  }
  return json({ deleted: true });
}

// ── The route table ─────────────────────────────────────────────────────────────────
// A route's `guard` is a name: `public` (no token) only for /auth/*; `user` for the account and household list;
// `member` for everything under /households/:hid (a test walks this table and checks both rules).
export const routes = [
  { method: 'POST', path: '/auth/google', guard: 'public', handler: c => login('google', c) },
  { method: 'POST', path: '/auth/microsoft', guard: 'public', handler: c => login('microsoft', c) },

  { method: 'GET', path: '/me', guard: 'user', handler: getMe },
  { method: 'PATCH', path: '/me', guard: 'user', handler: patchMe },
  { method: 'DELETE', path: '/me', guard: 'user', handler: deleteMe },
  { method: 'POST', path: '/me/logout', guard: 'user', handler: logout },

  { method: 'GET', path: '/households', guard: 'user', handler: listHouseholds },
  { method: 'POST', path: '/households', guard: 'user', handler: createHousehold },
  { method: 'PATCH', path: '/households/:hid', guard: 'member', handler: renameHousehold },
  { method: 'POST', path: '/households/:hid/invites', guard: 'member', handler: invite },
  { method: 'DELETE', path: '/households/:hid/members/:email', guard: 'member', handler: removeMember },

  { method: 'GET', path: '/households/:hid/leftovers', guard: 'member', handler: listLeftovers },
  { method: 'POST', path: '/households/:hid/leftovers', guard: 'member', handler: createLeftover },
  { method: 'PUT', path: '/households/:hid/leftovers/:id', guard: 'member', handler: updateLeftover },
  { method: 'DELETE', path: '/households/:hid/leftovers/:id', guard: 'member', handler: deleteLeftover },
];
