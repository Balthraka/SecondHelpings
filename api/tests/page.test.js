import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const page = readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');

// Every error code the Worker (core + app) can send must have a sentence in the page's ERROR_TEXT, because the error
// body is only { error: code } (no message).
test('the page has a sentence for every error code the Worker can send', () => {
  const codes = new Set();
  for (const dir of ['core', 'src']) {
    for (const f of readdirSync(new URL(`../${dir}/`, import.meta.url)).filter(f => f.endsWith('.js'))) {
      const src = readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8');
      for (const m of src.matchAll(/HttpError\(\d+,\s*'([a-z_]+)'/g)) codes.add(m[1]);
      for (const m of src.matchAll(/\b(?:bad|forbidden|conflict)\('([a-z_]+)'/g)) codes.add(m[1]);
      for (const m of src.matchAll(/error: '([a-z_]+)'/g)) codes.add(m[1]);
    }
  }
  codes.delete('name'); codes.delete('email'); codes.delete('notes'); codes.delete('portions'); // validate.js's own bad(code, field): the code is 'invalid'
  const block = page.slice(page.indexOf('const ERROR_TEXT = {'), page.indexOf('class ApiError'));
  const missing = [...codes].filter(c => !new RegExp(`\\b${c}:`).test(block));
  assert.deepEqual(missing, []);
  for (const c of ['body_too_large', 'email_not_verified', 'household_full', 'too_many_items', 'not_invited', 'conflict']) assert.ok(codes.has(c), c);
});

test('the page does not read expires_at, send an id_token request field or wait for a 413', () => {
  assert.ok(!/expires_at|\{\s*id_token\s*[:,}]|=== 413/.test(page));
});

// Pinning: the session token lives in localStorage, so a changed CDN file could steal it. Every outside script must be an exact
// version with a sha384 integrity hash and crossorigin. The only exception is Google's sign-in script (Google serves it itself).
test('every outside script is pinned to an exact version with an integrity hash', () => {
  const tags = [...page.matchAll(/<(script|link)\b[^>]*>/gi)].map(m => m[0]);
  let pinned = 0;
  for (const tag of tags) {
    const url = (/\b(?:src|href)="([^"]+)"/.exec(tag) || [])[1];
    if (!url || !/^https?:\/\//.test(url)) continue;
    if (/^https:\/\/accounts\.google\.com\/gsi\/client$/.test(url)) continue;
    assert.ok(/^https:\/\/cdn\.jsdelivr\.net\/npm\/(@[\w.-]+\/)?[\w.-]+@\d+\.\d+\.\d+\//.test(url), `not an exact version on jsDelivr: ${url}`);
    assert.ok(/\bintegrity="sha384-[A-Za-z0-9+/]{64}"/.test(tag), `no sha384 integrity hash: ${url}`);
    assert.ok(/\bcrossorigin="anonymous"/.test(tag), `no crossorigin: ${url}`);
    pinned++;
  }
  assert.equal(pinned, 3, 'React, ReactDOM and Babel');
  assert.ok(!/unpkg\.com|@18\/|@7\/|@latest/.test(page), 'no unpinned CDN address anywhere');
  const hosts = new Set([...page.matchAll(/https:\/\/([a-z0-9.-]+)\//gi)].map(m => m[1]).filter(h => !/^(www\.w3\.org|localhost)/.test(h)));
  const doc = readFileSync(new URL('../docs/PRIVACY-HOSTS.md', import.meta.url), 'utf8');
  for (const h of hosts) assert.ok(doc.includes(h), `docs/PRIVACY-HOSTS.md does not mention ${h}`);
});

test('no secrets and no real identifiers in the page; the three placeholders are there', () => {
  for (const p of ["'__API_BASE__'", "'__GOOGLE_CLIENT_ID__'", "'__LEGAL_URL__'"]) assert.ok(page.includes(p), p);
  assert.ok(!/workers\.dev|\.apps\.googleusercontent\.com'/.test(page.replace(/\.apps\.googleusercontent\.com\s*\//g, '')), 'no real Worker or client id');
  assert.ok(!/GOCSPX|client_secret|api[_-]?key/i.test(page));
});

test('dates are the local date, never UTC', () => {
  assert.ok(!/toISOString\(\)/.test(page), 'toISOString() is UTC: use the local date helpers');
});

test('the delete-account button is really disabled until the exact phrase is typed (it passes disabled to the real <button>)', () => {
  assert.ok(/<button type="button" className=\{[^}]*\} disabled=\{!!disabled\}/.test(page), 'Btn must pass disabled to <button>');
  assert.ok(/disabled=\{busy \|\| phrase !== DELETE_PHRASE\}/.test(page));
  assert.ok(/if \(busy \|\| phrase !== DELETE_PHRASE\) return;/.test(page), 'the handler checks the phrase too');
});

test('suggested days, the form hint and the About text agree, and temperatures are Celsius only', () => {
  const days = /SUGGEST_DAYS = \{ fridge: (\d+), freezer: (\d+) \}/.exec(page);
  assert.ok(days, 'SUGGEST_DAYS not found');
  const [, fridge, freezer] = days;
  assert.ok(page.includes(`Suggested: ${fridge} days in the fridge`), 'form hint does not match the fridge default');
  assert.ok(page.includes(`Eat by ${fridge} days after it was made`), 'About text does not match the fridge default');
  assert.equal(Number(freezer), 120, 'the freezer text says about 4 months');
  assert.ok(page.includes('about 4 months in the freezer'), 'freezer hint');
  assert.ok(!/°F|Fahrenheit/.test(page), 'Celsius only');
  assert.ok(!/FSANZ|NSW Food|Victorian Department/.test(page), 'USDA sources only');
});

test('home-screen icon: the files the page and the manifest name exist, and it opens in a normal browser tab (Google sign-in popups fail in standalone apps)', () => {
  const web = new URL('../web/', import.meta.url);
  const m = JSON.parse(readFileSync(new URL('icons/manifest.webmanifest', web), 'utf8'));
  assert.equal(m.display, 'browser');
  assert.ok(!/apple-mobile-web-app-capable/.test(page));
  const hrefs = [...page.matchAll(/<link rel="(?:apple-touch-icon|manifest)" href="([^"]+)"/g)].map(x => x[1]);
  assert.equal(hrefs.length, 2);
  for (const f of [...hrefs, ...m.icons.map(i => 'icons/' + i.src)]) assert.ok(readFileSync(new URL(f, web)).length > 0, f);
  for (const i of m.icons) { const b = readFileSync(new URL('icons/' + i.src, web)); assert.equal(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`, i.sizes, i.src); }
});

test('link preview card: full addresses filled in by the config script, and the picture is there at the stated size', () => {
  assert.ok(page.includes('property="og:url" content="__PAGE_URL__"') && page.includes('property="og:image" content="__PAGE_URL__icons/share.png"'));
  const b = readFileSync(new URL('../web/icons/share.png', import.meta.url));
  assert.equal(`${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`, '1200x630');
  assert.ok(b.length < 300000, 'some chat apps skip big pictures');
  const dir = mkdtempSync(join(tmpdir(), 'sh-page-')), out = join(dir, 'index.html');
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/set-page-config.mjs', import.meta.url)), '--in', fileURLToPath(new URL('../web/index.html', import.meta.url)), '--out', out,
      '--api', 'https://api.example.com', '--client', '123456789-abc.apps.googleusercontent.com', '--legal', 'https://pages.example.com/App/legal/']);
    const built = readFileSync(out, 'utf8');
    assert.ok(built.includes('content="https://pages.example.com/App/icons/share.png"') && built.includes('property="og:url" content="https://pages.example.com/App/"'));
    assert.ok(!built.includes('"__PAGE_URL__'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
