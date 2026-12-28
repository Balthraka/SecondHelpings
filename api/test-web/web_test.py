# Browser check of the real page against the real Worker (local runtime, throwaway database). Made-up data only.
import json, subprocess, sys, time, os, re
from playwright.sync_api import sync_playwright

API = '/tmp/bt/api'; LIBS = '/tmp/bt/libs/node_modules'
PAGE_URL = 'http://localhost:8791/'
PORT = 8790
import atexit
proc = subprocess.Popen(['node', 'scripts/local-worker.mjs', '--port', str(PORT), '--origin', 'http://localhost:8791'], cwd=API, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, start_new_session=(os.name != 'nt'))
info = None
t0 = time.time()
while time.time() - t0 < 120:
    line = proc.stdout.readline()
    if line.startswith('{'): info = json.loads(line); break
    if not line and proc.poll() is not None: break
if not info:
    print('worker did not start'); proc.kill(); sys.exit(2)
def stop():
    try: os.killpg(proc.pid, 9) if os.name != 'nt' else proc.kill()    # the worker runtime is a child process: stop it too, or the next run meets the old database
    except ProcessLookupError: pass
atexit.register(stop)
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
    page.click('.fab'); page.wait_for_selector('#lf-name')
    check('"Made on" defaults to the LOCAL date (21 Dec, not UTC 20 Dec)', page.input_value('#lf-made') == '2026-12-21', page.input_value('#lf-made'))
    check('eat-by suggestion is 4 days in the fridge', page.input_value('#lf-eat') == '2026-12-25', page.input_value('#lf-eat'))
    page.click('.seg button:has-text("Freezer")')
    check('freezer suggestion is 120 days (about 4 months)', page.input_value('#lf-eat') == '2027-04-20', page.input_value('#lf-eat'))
    page.click('.seg button:has-text("Fridge")')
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
    page.click('.tab:has-text("Eaten and binned")'); page.wait_for_selector('text=Binned', timeout=15000)
    check('history shows it as binned', 'Chicken curry' in text(page))
    page.click('button:has-text("Put back")'); page.click('.tab:has-text("To eat")')
    page.wait_for_selector('article:has-text("Chicken curry")', timeout=15000)
    check('"Put back" returns it to the list', True)

    # ── 3b. moving between freezer and fridge: a freezer (taste) date must not follow food into the fridge ──
    ed = lambda: (page.click('button[aria-label="Edit Chicken curry"]'), page.wait_for_selector('#lf-name'))
    save = lambda: (page.click('button[type=submit]:has-text("Save")'), page.wait_for_selector('#lf-name', state='detached'))
    ed(); page.click('.seg button:has-text("Freezer")')
    check('fridge → freezer: best-by becomes 4 months', page.input_value('#lf-eat') == '2027-04-20', page.input_value('#lf-eat'))
    page.click('.seg button:has-text("Fridge")')
    check('back to where it was: the original date returns', page.input_value('#lf-eat') == '2026-12-25', page.input_value('#lf-eat'))
    page.click('.seg button:has-text("Freezer")'); page.fill('#lf-made', '2026-11-21'); save()
    ed(); page.click('.seg button:has-text("Fridge")')
    check('freezer → fridge: eat-by is 4 days from TODAY, not the freezer date', page.input_value('#lf-eat') == '2026-12-25' and 'counts from today' in text(page), page.input_value('#lf-eat'))
    page.fill('#lf-eat', '2026-12-23'); page.click('.seg button:has-text("Elsewhere")'); page.click('.seg button:has-text("Fridge")')
    check('a date the person picked is never replaced', page.input_value('#lf-eat') == '2026-12-23', page.input_value('#lf-eat'))
    save()

    # ── 4. edit form: a change made elsewhere is a conflict that keeps what was typed ──
    page.click('button[aria-label="Edit Chicken curry"]'); page.wait_for_selector('#lf-name')
    ctx2 = setup(browser.new_context(timezone_id='Australia/Melbourne', viewport={'width': 400, 'height': 800}))
    page2 = ctx2.new_page(); page2.goto(PAGE_URL); page2.wait_for_selector('article:has-text("Chicken curry")', timeout=30000)
    page2.click('button[aria-label="Edit Chicken curry"]'); page2.fill('#lf-name', 'Curry (other tab)'); page2.click('button[type=submit]:has-text("Save")')
    page2.wait_for_selector('article:has-text("Curry (other tab)")', timeout=15000)
    page.fill('#lf-name', 'My own edit'); page.click('button[type=submit]:has-text("Save")')
    page.wait_for_selector('text=Someone else changed this while you were editing', timeout=15000)
    check('stale edit: message shown and the form stays open with what was typed', page.input_value('#lf-name') == 'My own edit')
    page.click('button[type=submit]:has-text("Save mine")'); page.wait_for_selector('article:has-text("My own edit")', timeout=15000)
    check('"Save mine" replaces the other change', True)
    ctx2.close()

    # ── 4b. Undo on "Ate one", quick Freeze, and the place filter ──
    art = lambda n: page.locator(f'article:has-text("{n}")')
    def add(name, where='Fridge', eat=None, made=None, extra=0):
        page.click('.fab'); page.fill('#lf-name', name); page.click(f'.seg button:has-text("{where}")')
        for _ in range(extra): page.click('[aria-label="One more portion"]')
        if made: page.fill('#lf-made', made)
        if eat: page.fill('#lf-eat', eat)
        page.click('button[type=submit]:has-text("Save")'); page.wait_for_selector('#lf-name', state='detached')
    check('one place only: no filter shown', page.locator('.chips').count() == 0)
    add('Pasta bake', extra=1)                                                    # 3 portions
    art('Pasta bake').locator('button:has-text("Ate one")').click(); page.wait_for_selector('text=Pasta bake: 2 left.')
    art('Pasta bake').locator('button:has-text("Ate one")').click(); page.wait_for_selector('text=Pasta bake: 1 left.')
    page.click('.toast button:has-text("Undo")'); page.wait_for_timeout(800)
    check('"Ate one" twice then Undo: only the last tap comes back (3 → 1 → 2)', '2 portions' in art('Pasta bake').inner_text(), art('Pasta bake').inner_text())
    art('Pasta bake').locator('button:text-is("Freeze")').click(); page.wait_for_selector('text=moved to the freezer')
    check('Freeze: moves it, with a 4-month best-by date and no Freeze button', 'Freezer' in art('Pasta bake').inner_text() and '120 days' in art('Pasta bake').inner_text() and art('Pasta bake').locator('button:text-is("Freeze")').count() == 0, art('Pasta bake').inner_text())
    page.click('.toast button:has-text("Undo")'); page.wait_for_timeout(800)
    check('Undo puts it back in the fridge with its old date', 'Fridge' in art('Pasta bake').inner_text() and '4 days' in art('Pasta bake').inner_text())
    art('Pasta bake').locator('button:text-is("Freeze")').click(); page.wait_for_timeout(800)
    add('Old rice', eat='2026-12-20', made='2026-12-15')
    check('food past its fridge date has no Freeze button', 'past' in art('Old rice').inner_text() and art('Old rice').locator('button:text-is("Freeze")').count() == 0)
    page.click('button[aria-label="Edit Old rice"]'); page.click('.seg button:has-text("Freezer")')
    check('moving it in the form warns that freezing does not make it safe', 'does not make it safe again' in text(page))
    page.click('.sheet button:text-is("Close")')
    chip = lambda n: page.locator(f'.chip:has-text("{n}")')
    check('filter shows only the places in use, with counts', [c.strip() for c in page.locator('.chip').all_inner_texts()] == ['All 3', 'Fridge 2', 'Freezer 1'], page.locator('.chip').all_inner_texts())
    chip('Freezer').click()
    check('Freezer filter shows only freezer items', page.locator('article').count() == 1 and 'Pasta bake' in text(page))
    add('Bread rolls', where='Fridge')
    check('adding something the filter would hide goes back to All', page.locator('article').count() == 4 and chip('All').get_attribute('aria-pressed') == 'true')
    chip('Freezer').click(); art('Pasta bake').locator('button:has-text("Bin it")').click(); page.wait_for_timeout(500)
    check('last item of the filtered place gone: back to the full list, filter hidden', page.locator('article').count() == 3 and page.locator('.chips').count() == 0)
    page.reload(); page.wait_for_selector('article', timeout=20000)
    check('all of it was saved on the server', page.locator('article').count() == 3)
    for n in ['Old rice', 'Bread rolls']: art(n).locator('button:has-text("Bin it")').click(); page.wait_for_timeout(500)

    # ── 4c. audit fixes (2026-12-28) ──
    D = lambda n: page.evaluate("n => { const d = new Date(2026, 11, 21 + n); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}` }", n)
    openf = lambda n: (page.click(f'button[aria-label="Edit {n}"]'), page.wait_for_selector('#lf-name'))
    done = lambda: (page.click('button[type=submit]:has-text("Save")'), page.wait_for_selector('#lf-name', state='detached'))
    add('Ragu', where='Freezer', extra=2); check('adding says what was added and its date', 'Ragu added · best by 20 Apr' in text(page) or 'Ragu added · best by Apr 20' in text(page), page.inner_text('.toast-area'))
    openf('Ragu'); page.fill('#lf-eat', D(95)); page.click('.seg button:has-text("Fridge")')
    check('a picked freezer date never follows food into the fridge', page.input_value('#lf-eat') == D(4) and 'worked out again' in text(page), page.input_value('#lf-eat'))
    page.click('.seg button:has-text("Freezer")'); check('moving back brings the picked freezer date back', page.input_value('#lf-eat') == D(95))
    page.click('.sheet button:text-is("Close")')
    page.click('.fab'); page.click('.seg button:has-text("Freezer")'); page.fill('#lf-eat', D(95)); page.click('.seg button:has-text("Fridge")')
    check('the same in the add form', page.input_value('#lf-eat') == D(4)); page.click('.sheet button:text-is("Close")')
    add('Tagine', extra=3); openf('Tagine'); page.fill('#lf-made', D(-3))
    check('correcting "Made on" moves a suggested eat-by', page.input_value('#lf-eat') == D(1), page.input_value('#lf-eat'))
    page.fill('#lf-eat', D(6)); check('a fridge date more than 4 days after it was made gets a warning', 'That is 9 days after it was made' in text(page))
    page.fill('#lf-eat', D(0)); page.fill('#lf-made', D(-2)); check('a date the person picked stays when "Made on" changes', page.input_value('#lf-eat') == D(0) and 'after it was made. USDA' not in text(page))
    page.click('.sheet button:text-is("Close")')
    for name, made, eat, new, want, why in [('Old pie', -6, -3, -4, -1, 'an expired item with 3 days'), ('Fresh pie', -1, 2, -2, 1, 'an item with 3 days that is not expired'), ('Late pie', -6, -2, 0, 4, 'an expired item with the standard 4 days')]:
        add(name, made=D(made), eat=D(eat)); openf(name); page.fill('#lf-made', D(new))
        check(f'correcting "Made on" moves the eat-by by the same days: {why}', page.input_value('#lf-eat') == D(want), page.input_value('#lf-eat'))
        page.fill('#lf-made', ''); page.fill('#lf-made', D(new)); check('  and still after the date was cleared and typed again', page.input_value('#lf-eat') == D(want), page.input_value('#lf-eat'))
        page.click('.sheet button:text-is("Close")'); art(name).locator('button:has-text("Bin it")').click(); page.wait_for_timeout(600)
    add('Thawed stew', made=D(-30), eat=D(3)); openf('Thawed stew'); page.fill('#lf-made', D(-28))
    check('thawed food: the date counts from thawing, so it stays', page.input_value('#lf-eat') == D(3)); page.click('.sheet button:text-is("Close")')
    art('Thawed stew').locator('button:has-text("Bin it")').click(); page.wait_for_timeout(600)
    openf('Tagine'); page.fill('#lf-eat', D(0)); page.fill('#lf-made', D(-2))
    # leaving with something typed
    page.mouse.click(200, 5); check('tap outside with changes: asks, does not close', page.locator('.ask').count() == 1 and page.locator('#lf-name').count() == 1)
    page.click('.ask button:has-text("Keep editing")'); check('Keep editing keeps what was typed', page.input_value('#lf-eat') == D(0) and page.locator('.ask').count() == 0)
    page.keyboard.press('Escape'); page.click('.ask button:has-text("Discard")'); page.wait_for_selector('#lf-name', state='detached')
    openf('Tagine'); page.mouse.click(200, 5); page.wait_for_timeout(100); check('tap outside with no changes just closes', page.locator('#lf-name').count() == 0)
    # focus
    openf('Tagine'); inside = "() => document.querySelector('.sheet').contains(document.activeElement)"
    ok = page.evaluate(inside)
    for _ in range(25): page.keyboard.press('Tab'); ok = ok and page.evaluate(inside)
    for _ in range(25): page.keyboard.press('Shift+Tab'); ok = ok and page.evaluate(inside)
    check('focus goes into the panel and stays there', ok)
    page.keyboard.press('Escape'); check('focus returns to the item, and the page can scroll again', page.evaluate("document.activeElement.getAttribute('aria-label')") == 'Edit Tagine' and page.evaluate("getComputedStyle(document.body).overflow") != 'hidden')
    # double tap: the next card must not lose a portion
    add('Aaa last bite', eat=D(-1), made=D(-5)); art('Aaa last bite').locator('button:has-text("Ate one")').click(); page.wait_for_timeout(200)
    before = {n: art(n).inner_text() for n in ['Tagine', 'Ragu', 'My own edit']}
    b = art('Aaa last bite').locator('button:has-text("Ate the last one")').bounding_box(); x, y = b['x'] + 20, b['y'] + 15
    page.mouse.click(x, y); page.wait_for_timeout(150); page.mouse.click(x, y); page.wait_for_timeout(300)
    check('double tap on the last portion does not touch the next food', before == {n: art(n).inner_text() for n in before} and page.locator('.sheet').count() == 0 and 'Aaa last bite' in page.inner_text('.toast-area'))
    page.wait_for_timeout(400)
    # two people editing
    ctx2 = setup(browser.new_context(timezone_id='Australia/Melbourne', viewport={'width': 400, 'height': 800})); other = ctx2.new_page(); other.clock.set_fixed_time('2026-12-20T21:00:00Z')
    def theirs(fn):
        other.goto(PAGE_URL); other.wait_for_selector('article:has-text("Tagine")', timeout=30000); fn(); other.wait_for_timeout(700)
    ate = lambda: other.locator('article:has-text("Tagine") button:has-text("Ate one")').click()
    openf('Tagine'); page.fill('#lf-notes', 'Blue pot'); theirs(ate); done()
    check('different fields: both kept (their portion, my note), and it says so', '4 portions' in art('Tagine').inner_text() and 'Blue pot' in art('Tagine').inner_text() and 'had changed the portions' in text(page), art('Tagine').inner_text())
    openf('Tagine'); page.click('[aria-label="One more portion"]'); theirs(ate); page.click('button[type=submit]:has-text("Save")'); page.wait_for_selector('text=Someone else changed this while you were editing')
    check('same field: shows theirs and mine', 'Theirs: 3 portions' in text(page) and 'Yours: 5 portions' in text(page), page.inner_text('.sheet .msg-err'))
    page.click('button:text-is("Keep theirs")'); page.wait_for_selector('#lf-name', state='detached'); check('Keep theirs: the list shows their number', '3 portions' in art('Tagine').inner_text(), art('Tagine').inner_text())
    openf('Tagine'); page.fill('#lf-notes', 'Red pot'); theirs(lambda: other.locator('article:has-text("Tagine") button:has-text("Bin it")').click()); page.click('button[type=submit]:has-text("Save")')
    page.wait_for_selector('text=Someone else marked this binned'); check('finished by someone else: says so, form and typing stay', page.input_value('#lf-notes') == 'Red pot')
    done(); check('Save mine puts it back on the list', 'Red pot' in art('Tagine').inner_text()); ctx2.close()
    # pop-up and panel, sticky warning, invite message
    art('Tagine').locator('button:has-text("Ate one")').click(); page.click('.fab'); page.click('button[type=submit]:has-text("Save")'); page.wait_for_selector('text=Give it a name.')
    a, b = page.locator('.toast').bounding_box(), page.locator('.sheet .msg-err').bounding_box()
    check('the pop-up does not cover the form error', a['y'] + a['height'] <= b['y'], (a, b)); page.click('.sheet button:text-is("Close")')
    page.click('[aria-label="People and household settings"]'); page.fill('#inv-email', 'not an email'); page.click('.sheet button:text-is("Add")')
    b, m = page.locator('#inv-email').bounding_box(), page.locator('.sheet .msg-err').bounding_box()
    check('bad invite address: the right message, right under the box', 'does not look like an email' in text(page) and 0 < m['y'] - b['y'] < 80, (b, m)); page.keyboard.press('Escape')
    for n in ['Ragu', 'Tagine']: art(n).locator('button:has-text("Bin it")').click(); page.wait_for_timeout(600)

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
    page.evaluate("document.querySelector('main').style.minHeight = '2000px'; window.scrollTo(0, 600)"); page.wait_for_timeout(100)
    b = page.locator('.unsaved').bounding_box(); check('the "not saved" warning stays in view when scrolled', 55 <= b['y'] < 100, b); page.evaluate("document.querySelector('main').style.minHeight = ''; window.scrollTo(0, 0)")
    page.unroute(PAGE_URL + 'api/households/*/leftovers/*', block)
    page.wait_for_function("!document.body.innerText.includes('not saved yet')", timeout=15000)
    check('connection back: the change is sent by itself (retry after 5 s) and the banner goes', True)
    # ── 6b. a second household from the menu at the top ──
    sel = page.locator('select[aria-label="Household"]')
    page.route(PAGE_URL + 'api/households/*/leftovers/*', slow)
    page.click('.fab'); page.fill('#lf-name', 'Soup'); [page.click('[aria-label="One more portion"]') for _ in range(3)]
    page.click('button[type=submit]:has-text("Save")'); page.wait_for_selector('article:has-text("Soup")', timeout=15000)
    sel.select_option('+new'); page.wait_for_selector('#hh-new')
    check('menu: "+ New household" opens the form, and the menu still names the current household', sel.input_value() != '+new' and sel.evaluate('s => s.selectedOptions[0].text') == 'Test Flat')
    page.keyboard.press('Escape'); page.wait_for_selector('#hh-new', state='detached')
    check('closing the form without creating changes nothing', sel.locator('option').count() == 2 and 'Soup' in text(page))
    sel.select_option('+new'); page.fill('#hh-new', 'Beach House'); page.click('button:has-text("Create household")')
    page.wait_for_selector('text=Nothing waiting', timeout=15000); page.wait_for_selector('#hh-new', state='detached')
    check('second household created, opened, and starts empty', sel.evaluate('s => s.selectedOptions[0].text') == 'Beach House' and 'Soup' not in text(page))
    sel.select_option(label='Test Flat'); page.wait_for_selector('article:has-text("Soup")', timeout=15000)
    # Taps and switch run inside the page with slow saves, so the second save is really still queued when the household changes.
    page.evaluate("""async () => {
      const wait = ms => new Promise(r => setTimeout(r, ms)), real = window.fetch;
      window.fetch = async (u, o) => { if (o && o.method === 'PUT') await wait(700); return real(u, o); };
      const btn = () => [...document.querySelectorAll('article')].find(a => a.innerText.includes('Soup')).querySelector('.btn-primary');
      btn().click(); await wait(60); btn().click(); await wait(60);
      const s = document.querySelector('select[aria-label="Household"]');
      s.value = [...s.options].find(o => o.text === 'Beach House').value; s.dispatchEvent(new Event('change', { bubbles: true }));
      await wait(3000); window.fetch = real;
    }""")
    check('switched to the other household', sel.evaluate('s => s.selectedOptions[0].text') == 'Beach House')
    sel.select_option(label='Test Flat'); page.wait_for_selector('article:has-text("Soup")', timeout=15000)
    check('two quick taps then switching household: both taps were saved (5 → 3)', '3 portions' in page.inner_text('article:has-text("Soup")'), page.inner_text('article:has-text("Soup")'))
    page.unroute(PAGE_URL + 'api/households/*/leftovers/*', slow)
    for i in range(3): sel.select_option('+new'); page.fill('#hh-new', f'House {i}'); page.click('button:has-text("Create household")'); page.wait_for_selector('#hh-new', state='detached')
    sel.select_option('+new'); page.fill('#hh-new', 'One too many'); page.click('button:has-text("Create household")'); page.wait_for_selector('text=up to 5 households', timeout=15000)
    check('a sixth household is refused with the reason, and the typed name is kept', page.input_value('#hh-new') == 'One too many')
    page.keyboard.press('Escape'); sel.select_option(label='Beach House'); page.reload(); page.wait_for_selector('select[aria-label="Household"]', timeout=20000)
    check('a reload opens the household used last', sel.evaluate('s => s.selectedOptions[0].text') == 'Beach House')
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

    # ── 8b. opened as a home-screen app: the sign-in screen says what to do if Google gets stuck ──
    ctx5 = browser.new_context(viewport={'width': 400, 'height': 800}); setup(ctx5); ctx5.add_init_script("localStorage.clear(); Object.defineProperty(navigator, 'standalone', { value: true });")
    pg = ctx5.new_page(); pg.goto(PAGE_URL); pg.wait_for_selector('text=Know what is in the fridge', timeout=30000)
    check('home-screen app: sign-in help is shown', 'open Second Helpings in your normal browser' in text(pg)); ctx5.close()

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

stop()
print(f'\n{passed} passed, {len(fails)} failed'); sys.exit(1 if fails else 0)
