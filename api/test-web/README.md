# Browser test (not part of `npm test`)

`web_test.py` drives the real page in real Chrome against the real local Worker (workerd) with made-up data, using Python Playwright. 27 checks: first open, household creation, local-date defaults, eat-by suggestions, add/edit/bin/undo/put back, quick double taps with a slow network, stale-edit conflict, invitations, offline retry, first-load failure, 401 sign-out, and delete-my-account with real clicks (button really disabled, forced click sends nothing, exact phrase sends exactly one request, old session dead afterwards).

It was written for the Linux container it ran in: paths at the top (`API`, `LIBS`) point at a copy of this repo and of `react`, `react-dom` and `@babel/standalone`. Edit them to run elsewhere. The Google button is never pressed (the test plants a session token); nothing talks to Google or Cloudflare.
Last run: 27 passed, 0 failed (2026-12-20).
