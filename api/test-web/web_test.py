# Browser check of the real page against the real Worker (local runtime, throwaway database). Made-up data only.
import json, subprocess, sys, time, os, re
from playwright.sync_api import sync_playwright

API = '/tmp/bt/api'; LIBS = '/tmp/bt/libs/node_modules'
PAGE_URL = 'http://localhost:8791/'
PORT = 8790
import atexit
proc = subprocess.Popen(['node', 'scripts/local-worker.mjs', '--port', str(PORT), '--origin', 'http://localhost:8791'], cwd=API, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
info = None
t0 = time.time()
while time.time() - t0 < 120:
    line = proc.stdout.readline()
    if line.startswith('{'): info = json.loads(line); break
    if not line and proc.poll() is not None: break
if not info:
    print('worker did not start'); proc.kill(); sys.exit(2)
atexit.register(lambda: proc.kill())
TOKEN = info['token']; BASE = info['base']
html = open(API + '/web/index.html', encoding='utf8').read()
html = html.replace("'__API_BASE__'", f"'{PAGE_URL}api'").replace("'__GOOGLE_CLIENT_ID__'", "'123456789-test.apps.googleusercontent.com'").replace("'__LEGAL_URL__'", "'https://YOUR-NAME.github.io/SecondHelpings/legal/'")
LIBFILES = {
    'react@18.3.1': LIBS + '/react/umd/react.production.min.js',
    'react-dom@18.3.1': LIBS + '/react-dom/umd/react-dom.production.min.js',
    '@babel/standalone@7.29.15': LIBS + '/@babel/standalone/babel.min.js',
}
fails = []; passed = 0
def check(name, cond, extra=''):
    global passed
    if cond: passed += 1; print('ok   ' + name)
    else: fails.append(name); print('FAIL ' + name + ' ' + str(extra))

def setup(ctx, token=TOKEN, requests=None):
    def route(r):
        u = r.request.url
        if u == PAGE_URL: return r.fulfill(body=html, content_type='text/html')
        for k, f in LIBFILES.items():
            if '/npm/' + k + '/' in u: return r.fulfill(body=open(f, encoding='utf8').read(), content_type='application/javascript')
        if u.startswith('https://accounts.google.com/gsi/client'): return r.fulfill(body='', content_type='application/javascript')
        if u.startswith(PAGE_URL + 'api/'): return r.fulfill(response=r.fetch(url=BASE + '/' + u[len(PAGE_URL + 'api/'):]))
        return r.abort()
    ctx.route('**/*', route)
    ctx.add_init_script("localStorage.setItem('secondhelpings-session-v1', JSON.stringify({token: %s, user: {id: 'u1', email: 'tester@example.test', name: ''}}));" % json.dumps(token))
    return ctx

def text(page): return page.inner_text('body')

with sync_playwright() as p:
    browser = p.chromium.launch(executable_path='/usr/bin/google-chrome', args=['--no-sandbox'])
    # ── 1. first open: no household yet; local date (Melbourne morning is still "yesterday" in UTC) ──
    ctx = setup(browser.new_context(timezone_id='Australia/Melbourne', viewport={'width': 400, 'height': 800}))
    page = ctx.new_page()
    reqs = []; page.on('request', lambda r: reqs.append((r.method, r.url)))
    page.clock.set_fixed_time('2026-12-20T21:00:00Z')    # = Mon 21 Dec 2026, 08:00 in Melbourne
    page.goto(PAGE_URL); page.wait_for_selector('text=Start your household', timeout=30000)
    check('first open shows "Start your household" (page loaded, scripts pinned, not blank)', True)
    page.fill('#hh-new', 'Test Flat'); page.click('button:has-text("Create household")')
    page.wait_for_selector('text=Nothing waiting', timeout=15000)
    check('household created; empty list says so', 'Test Flat' in text(page))
    page.click('[aria-label="Add a leftover"]'); page.wait_for_selector('#lf-name')
    check('"Made on" defaults to the LOCAL date (21 Dec, not UTC 20 Dec)', page.input_value('#lf-made') == '2026-12-21', page.input_value('#lf-made'))
    check('eat-by suggestion is 4 days in the fridge', page.input_value('#lf-eat') == '2026-12-25', page.input_value('#lf-eat'))
    page.click('[role=radio]:has-text("Freezer")')
    check('freezer suggestion is 120 days (about 4 months)', page.input_value('#lf-eat') == '2027-04-20', page.input_value('#lf-eat'))
    page.click('[role=radio]:has-text("Fridge")')
    page.fill('#lf-name', 'Chicken curry'); page.click('[aria-label="One more portion"]')   # 3 portions
    page.click('button[type=submit]:has-text("Save")'); page.wait_for_selector('article:has-text("Chicken curry")', timeout=15000)
    check('leftover added with 3 portions', '3 portions' in text(page))
    check('eat-by badge shows 4 days', '4 days' in text(page))
    page.reload(); page.wait_for_selector('article:has-text("Chicken curry")', timeout=20000)
    check('it is still there after a reload (saved on the server)', True)

    # ── 2. two quick taps on "Ate one" with a slow network: no false conflict, no lost change ──
    def slow(route):
        if route.request.method == 'PUT': time.sleep(0.8)
        route.fallback()
    page.route(PAGE_URL + 'api/households/*/leftovers/*', slow)
    btn = page.locator('article:has-text("Chicken curry") button:has-text("Ate one")')
    btn.click(); btn.click()
    page.wait_for_timeout(3500)
    check('two quick taps: no "someone else changed" message', 'Someone else' not in text(page), text(page)[:300])
    page.unroute(PAGE_URL + 'api/households/*/leftovers/*', slow)
    page.reload(); page.wait_for_selector('article:has-text("Chicken curry")', timeout=20000)
    check('two quick taps: both were saved (3 → 1 portion)', '1 portion' in text(page) and '3 portions' not in text(page), text(page)[:300])

    # ── 3. finishing, history, put back ──
    page.click('article:has-text("Chicken curry") button:has-text("Bin it")')
    page.wait_for_selector('text=Nothing waiting', timeout=15000)
    check('"Bin it" removes it from the list and offers Undo', 'Undo' in text(page))
    page.click('[role=tab]:has-text("Eaten and binned")'); page.wait_for_selector('text=Binned', timeout=15000)
    check('history shows it as binned', 'Chicken curry' in text(page))
    page.click('button:has-text("Put back")'); page.click('[role=tab]:has-text("To eat")')
    page.wait_for_selector('article:has-text("Chicken curry")', timeout=15000)
    check('"Put back" returns it to the list', True)

    # ── 4. edit form: a change made elsewhere is a conflict that keeps what was typed ──
    page.click('button[aria-label="Edit Chicken curry"]'); page.wait_for_selector('#lf-name')
    ctx2 = setup(browser.new_context(timezone_id='Australia/Melbourne', viewport={'width': 400, 'height': 800}))
    page2 = ctx2.new_page(); page2.goto(PAGE_URL); page2.wait_for_selector('article:has-text("Chicken curry")', timeout=30000)
    page2.click('button[aria-label="Edit Chicken curry"]'); page2.fill('#lf-name', 'Curry (other tab)'); page2.click('button[type=submit]:has-text("Save")')
    page2.wait_for_selector('article:has-text("Curry (other tab)")', timeout=15000)
    page.fill('#lf-name', 'My own edit'); page.click('button[type=submit]:has-text("Save")')
    page.wait_for_selector('text=Someone else changed this while you were editing', timeout=15000)
    check('stale edit: message shown and the form stays open with what was typed', page.input_value('#lf-name') == 'My own edit')
    page.click('button[type=submit]:has-text("Save again")'); page.wait_for_selector('article:has-text("My own edit")', timeout=15000)
    check('"Save again" replaces the other change', True)
    ctx2.close()

    # ── 5. people: invite and cancel ──
    page.click('[aria-label="People and household settings"]'); page.wait_for_selector('#inv-email')
    page.fill('#inv-email', 'friend@example.test'); page.click('button:has-text("Add"):not(:has-text("Add leftovers"))')
    page.wait_for_selector('text=Invited', timeout=15000)
    check('invitation shows as pending, with the "no email is sent" note', 'No email is sent' in text(page) and 'friend@example.test' in text(page))
    page.click('button:has-text("Cancel invite")'); page.click('button:has-text("Really remove")')
    page.wait_for_function("!document.body.innerText.includes('friend@example.test')", timeout=15000)
    check('pending invitation cancelled', True)
    page.keyboard.press('Escape')

    # ── 6. offline: a failed save says so, then is retried ──
    block = lambda route: route.abort() if route.request.method == 'PUT' else route.fallback()
    page.route(PAGE_URL + 'api/households/*/leftovers/*', block)
    page.click('article:has-text("My own edit") button:has-text("Ate one")') if page.locator('article:has-text("My own edit") button:has-text("Ate one")').count() else page.click('article:has-text("My own edit") button:has-text("Ate the last one")')
    page.wait_for_selector('text=Some changes are not saved yet', timeout=10000)
    check('offline: "not saved yet" banner shows', True)
    page.unroute(PAGE_URL + 'api/households/*/leftovers/*', block)
    page.wait_for_function("!document.body.innerText.includes('not saved yet')", timeout=15000)
    check('connection back: the change is sent by itself (retry after 5 s) and the banner goes', True)
    page.close()

    # ── 7. first load fails: says so instead of showing an empty list ──
    ctx3 = setup(browser.new_context(viewport={'width': 400, 'height': 800}))
    pg = ctx3.new_page()
    pg.route(PAGE_URL + 'api/households', lambda r: r.abort() if r.request.method == 'GET' else r.fallback())
    pg.goto(PAGE_URL); pg.wait_for_selector('text=Could not open Second Helpings', timeout=30000)
    check('first load failure shows "Could not open" with Try again', pg.locator('button:has-text("Try again")').count() == 1 and 'Nothing has been lost' in text(pg))
    ctx3.close()

    # ── 8. a dead session: sign-in screen with the reason ──
    ctx4 = setup(browser.new_context(viewport={'width': 400, 'height': 800}), token='x' * 43)
    pg = ctx4.new_page(); pg.goto(PAGE_URL); pg.wait_for_selector('text=Your session has ended', timeout=30000)
    check('a 401 signs out with "Your session has ended"', 'Second Helpings' in text(pg))
    ctx4.close()

    # ── 9. delete my data: real clicks ──
    page = ctx.new_page(); dreqs = []; page.on('request', lambda r: dreqs.append((r.method, r.url)) if r.method == 'DELETE' and r.url.endswith('/me') else None)
    page.goto(PAGE_URL); page.wait_for_selector('[aria-label="Account"]', timeout=30000)
    page.click('[aria-label="Account"]'); page.wait_for_selector('#del-phrase')
    dbtn = page.locator('[data-role=delete-account]')
    check('delete button is disabled with an empty box', dbtn.is_disabled())
    dbtn.click(force=True); page.wait_for_timeout(300)
    check('a forced click on the empty-box button sends nothing', len(dreqs) == 0)
    for wrong in ['delete account', 'DELETE', 'DELETE ACCOUNT ', 'DELETE  ACCOUNT', 'DELETE ACCOUN']:
        page.fill('#del-phrase', wrong); dbtn.click(force=True); page.wait_for_timeout(100)
        if not dbtn.is_disabled() and wrong != 'DELETE ACCOUNT ': check('wrong phrase keeps it disabled: ' + wrong, False)
    check('wrong phrases send nothing', len(dreqs) == 0, dreqs)
    page.fill('#del-phrase', 'DELETE ACCOUNT')
    check('exact phrase enables the button', not dbtn.is_disabled())
    dbtn.click(); page.wait_for_selector('text=Your account and your data have been deleted', timeout=15000)
    check('exact phrase deletes: exactly one request, signed out with a message', len(dreqs) == 1)
    check('after deleting, the old session no longer works', subprocess.run(['curl', '-s', '-o', '/dev/null', '-w', '%{http_code}', '-H', 'Authorization: Bearer ' + TOKEN, BASE + '/me'], capture_output=True, text=True).stdout == '401')
    browser.close()

proc.terminate()
print(f'\n{passed} passed, {len(fails)} failed'); sys.exit(1 if fails else 0)
