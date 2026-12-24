// Input checks. Everything the page sends is checked here; the page is never trusted.
import { bad } from './util.js';

export const LIMITS = {
  householdsPerEmail: 5,    // households (joined or invited) one email address can be in
  membersPerHousehold: 10,  // people and pending invitations in one household
  activePerHousehold: 300,  // leftovers not yet eaten or binned
  donePerHousehold: 100,    // history rows sent to the page
  historyDays: 14,          // eaten / binned rows older than this are purged
};

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

function text(v, field, max, { allowEmpty = false } = {}) {
  if (typeof v !== 'string') throw bad('invalid', field);
  const s = v.trim();
  if (!allowEmpty && !s) throw bad('invalid', field);
  if (s.length > max) throw bad('invalid', field);
  if (CONTROL.test(s.replace(/\n/g, ''))) throw bad('invalid', field);
  return s;
}

export const normaliseName = v => text(v, 'name', 80);
export const normaliseHouseholdName = v => text(v, 'name', 60);
export const normaliseNotes = v => (v == null ? '' : text(v, 'notes', 300, { allowEmpty: true }));

export function normaliseEmail(v) {
  const e = text(v, 'email', 254).toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) throw bad('invalid', 'email');
  return e;
}

/** A real calendar date as YYYY-MM-DD (the person's own local date, chosen in the page). */
export function normaliseDate(v, field) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) throw bad('invalid', field);
  const d = new Date(v + 'T00:00:00Z');
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) throw bad('invalid', field);
  const y = Number(v.slice(0, 4));
  if (y < 2000 || y > 2100) throw bad('invalid', field);
  return v;
}

export function versionOf(v, { required = true } = {}) {
  if (v == null) { if (required) throw bad('invalid', 'version'); return null; }
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw bad('invalid', 'version');
  return n;
}

export const LOCATIONS = ['fridge', 'freezer', 'other'];

/** The editable fields of a leftover, checked. */
export function normaliseLeftover(b) {
  const portions = Number(b.portions);
  if (!Number.isInteger(portions) || portions < 1 || portions > 99) throw bad('invalid', 'portions');
  if (!LOCATIONS.includes(b.location)) throw bad('invalid', 'location');
  const madeOn = normaliseDate(b.madeOn, 'madeOn');
  const eatBy = b.eatBy == null || b.eatBy === '' ? null : normaliseDate(b.eatBy, 'eatBy');
  const done = b.done === true || b.done === 1;
  if (b.done !== undefined && !done && b.done !== false && b.done !== 0) throw bad('invalid', 'done');
  let outcome = null, finishedOn = null;
  if (done) {
    if (b.outcome !== 'eaten' && b.outcome !== 'binned') throw bad('invalid', 'outcome');
    outcome = b.outcome;
    finishedOn = normaliseDate(b.finishedOn, 'finishedOn');
  } else if (b.outcome != null) throw bad('invalid', 'outcome');
  return {
    name: text(b.name, 'name', 80), portions, location: b.location, madeOn, eatBy,
    notes: normaliseNotes(b.notes), done, outcome, finishedOn,
  };
}
