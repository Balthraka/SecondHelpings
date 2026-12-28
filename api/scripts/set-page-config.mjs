#!/usr/bin/env node
// Fills the three placeholders in web/index.html and writes the page to publish. The built page is never edited by hand.
//   node scripts/set-page-config.mjs --api https://secondhelpings-api.<subdomain>.workers.dev \
//        --client <id>.apps.googleusercontent.com --legal https://YOUR-NAME.github.io/SecondHelpings/legal/ [--in web/index.html] [--out dist/index.html]
// The legal URL must end with "/" (the page adds privacy.html). Prints the sha256 of what it wrote, to compare with the live page.
import { readFileSync, writeFileSync, mkdirSync, cpSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

const a = process.argv.slice(2); const get = k => { const i = a.indexOf('--' + k); return i >= 0 ? a[i + 1] : undefined; };
const api = get('api'), client = get('client'), legal = get('legal');
const inFile = get('in') || 'web/index.html', outFile = get('out') || 'dist/index.html';
const fail = m => { console.error('error: ' + m); process.exit(1); };
if (!/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}$/i.test(api || '')) fail('--api must be an https address with no path or trailing slash');
if (!/^\d{6,}-[a-z0-9]+\.apps\.googleusercontent\.com$/.test(client || '')) fail('--client must look like 123456789-abc.apps.googleusercontent.com');
if (!/^https:\/\/[^\s'"<>]+\/$/.test(legal || '')) fail('--legal must be an https address ending in /');
let html = readFileSync(inFile, 'utf8');
for (const p of ['__API_BASE__', '__GOOGLE_CLIENT_ID__', '__LEGAL_URL__']) if (!html.includes(`'${p}'`)) fail(`${inFile} has no ${p} placeholder (already filled?)`);
html = html.replace("'__API_BASE__'", `'${api}'`).replace("'__GOOGLE_CLIENT_ID__'", `'${client}'`).replace("'__LEGAL_URL__'", `'${legal}'`)
  .replaceAll('"__PAGE_URL__', '"' + new URL('..', legal).href);      // the legal folder sits next to the page
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, html);
// The home-screen icon files go next to the page.
const icons = join(dirname(inFile), 'icons'), iconsOut = join(dirname(outFile), 'icons');
if (existsSync(icons) && icons !== iconsOut) cpSync(icons, iconsOut, { recursive: true });
console.log(`wrote ${outFile} (${Buffer.byteLength(html)} bytes)\nsha256 ${createHash('sha256').update(html).digest('hex')}`);
