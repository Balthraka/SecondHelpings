# Which outside hosts the page talks to

The page (`web/index.html`) has no privacy screen of its own beyond the sign-in footnote and the About panel. This list is what a privacy page must cover. A test (`tests/page.test.js`) fails if the page contacts a host that is not named here, or if a script is not pinned.

| Host | What it is for | What it can see |
|---|---|---|
| `cdn.jsdelivr.net` | React 18.3.1, ReactDOM 18.3.1 and Babel 7.29.15, each pinned to an exact version with a sha384 integrity hash and `crossorigin="anonymous"`, so a changed file is refused and the page stays blank rather than run it | The visitor's IP address and browser details |
| `accounts.google.com` | The "Sign in with Google" button and script. Google serves this script itself, so it cannot be pinned with a hash | Google sees that the visitor opened the page |
| The Second Helpings Worker on Cloudflare (`secondhelpings-api.<subdomain>.workers.dev`, set at build time) | All data: accounts, households, invitations and leftovers | Everything the visitor saves |
| GitHub Pages | Serves the page | The visitor's IP address |

Links in the About panel (food-safety sources). The page does not load anything from these; the visitor's browser contacts them only if the person taps a link: `www.fsis.usda.gov` (USDA Food Safety and Inspection Service) and `www.foodsafety.gov` (the US government's FoodSafety.gov).

No fonts or other assets are loaded from outside: the page uses the device's own fonts.

Integrity hashes are the same ones the other apps use, computed from the npm packages (`react@18.3.1`, `react-dom@18.3.1`, `@babel/standalone@7.29.15`), not from the CDN. The first load of the real page must be checked: if a hash were wrong, the page would be blank.
