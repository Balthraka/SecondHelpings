# Second Helpings API

A small Cloudflare Worker and D1 database behind a single-page shared leftovers tracker (`web/index.html`). People sign in with Google and share a household: one list of what is in the fridge and freezer, who made it, how many portions are left and what to eat first. Joining a household is by email invitation; no password is stored and no email is sent.

## What is here
- `src/` the Worker: the route table, the guards and all SQL. Every route under a household checks that the signed-in person is a member of it. A stale edit is refused (version number).
- `core/` the shared sign-in, session and routing layer (also used by other apps; do not edit it here).
- `schema.sql` the D1 tables.
- `web/index.html` the page (React and Babel in the browser, pinned to exact versions with integrity hashes).
- `scripts/` an invite script, a script that fills in the page's settings, a local-Worker runner and a smoke test.
- `tests/` the tests (made-up data only) and `test-web/` a browser check.
- `docs/PRIVACY-HOSTS.md` lists every outside host the page contacts. `docs/USAGE.md` lists the database rows each route reads and writes.

## Private by default
`ALLOW_SIGNUPS = "false"` in `wrangler.toml`: only people you add with `scripts/invite.mjs` can sign in.

## Setup
1. `npm install`
2. `npx wrangler d1 create secondhelpings`, then put the id it prints in `wrangler.toml` (the file holds a placeholder).
3. `npm run db:remote`
4. Create your own Google Cloud OAuth Web client. Put its client id in `wrangler.toml` (`GOOGLE_CLIENT_ID`), and put your own page address in `ALLOWED_ORIGINS`.
5. `npx wrangler deploy`
6. Add people: `node scripts/invite.mjs --email someone@example.com --out import/invite.sql`, then `npx wrangler d1 execute secondhelpings --remote --file=import/invite.sql`.
7. Fill in the page: `node scripts/set-page-config.mjs --api <your Worker address> --client <your client id> --legal <your legal pages address>`, then publish `dist/index.html`.

## Checks
`npm test` (Worker and page tests), `npm run smoke` (the real Worker runtime, local only).
