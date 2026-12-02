"""Browser walkthrough of the running app (backend :3001, frontend :5173, seeded logins).

Usage: pip install playwright && python -m playwright install chromium
       python scripts/e2e_ui.py <screenshot-dir>
Writes to the database it runs against; use a dev DB.
"""
import sys
from playwright.sync_api import sync_playwright, expect

sys.stdout.reconfigure(encoding='utf-8')
OUT = sys.argv[1]
BASE = 'http://localhost:5173'
errors = []


def new_page(b, role):
    ctx = b.new_context(viewport={'width': 1366, 'height': 900})
    page = ctx.new_page()
    page.on('pageerror', lambda e: errors.append(f'{role} pageerror: {e}'))
    page.on('console', lambda m: m.type == 'error' and errors.append(f'{role} console: {m.text}'))
    return page


def login(page, user, pw):
    page.goto(BASE + '/login')
    page.fill('input[type=text]', user)
    page.fill('input[type=password]', pw)
    page.click('button[type=submit]')
    page.wait_for_load_state('networkidle')


def step(name):
    print('OK', name)


with sync_playwright() as p:
    b = p.chromium.launch()

    sup = new_page(b, 'supervisor')
    login(sup, 'supervisor', 'admin123')
    expect(sup.get_by_text('Supervisor Dashboard')).to_be_visible(); step('supervisor dashboard renders')
    sup.get_by_role('link', name='Vehicles').click()
    sup.get_by_placeholder('Vehicle Number (e.g., MH12AB1234)').first.fill('TS09UI0001')
    sup.get_by_placeholder('Reason (optional)').first.fill('UI test')
    sup.locator('button[type=submit]').first.click()
    expect(sup.get_by_text('TS09UI0001').first).to_be_visible(); step('blacklist add via UI')
    sup.screenshot(path=f'{OUT}/sup_vehicles.png', full_page=True)

    op = new_page(b, 'operator')
    login(op, 'operator', 'op123')
    if op.get_by_role('button', name='Open shift').count():
        op.get_by_role('button', name='Open shift').click()
    expect(op.get_by_text('open', exact=False).first).to_be_visible()
    expect(op.get_by_role('button', name='Close shift')).to_be_visible(); step('shift opened')

    op.fill('#vehicleNumber', 'mh 12 ui 4321')
    op.get_by_role('button', name='Detect Vehicle').click()
    for label in ('Validated', 'Authorized', 'Completed', 'Settled'):
        op.get_by_role('button', name=label).click()
        op.wait_for_timeout(300)
    expect(op.get_by_role('button', name='Next vehicle')).to_be_visible(); step('vehicle walked to SETTLED')
    op.get_by_role('button', name='Next vehicle').click()

    op.fill('#vehicleNumber', 'TS09UI0001')
    op.get_by_role('button', name='Detect Vehicle').click()
    expect(op.get_by_role('alert').filter(has_text='Blacklisted')).to_be_visible(); step('blacklist alert shown')
    op.screenshot(path=f'{OUT}/op_blacklist.png', full_page=True)
    op.get_by_role('button', name='Next vehicle').click()

    op.get_by_label('Declared cash (₹)').fill('50')
    op.get_by_role('button', name='Close shift').click()
    expect(op.get_by_text('Cash variance')).to_be_visible(); step('shift closed with variance')
    op.screenshot(path=f'{OUT}/op_closed.png', full_page=True)

    sup.get_by_role('link', name='Dashboard').click()
    sup.wait_for_timeout(1000)
    expect(sup.get_by_text('Blacklisted: UI test').first).to_be_visible(); step('exception listed for supervisor')
    sup.once('dialog', lambda d: d.accept())
    sup.get_by_role('button', name='Void').first.click()
    sup.wait_for_timeout(1000)
    sup.screenshot(path=f'{OUT}/sup_dash.png', full_page=True)
    sup.get_by_role('link', name='Reports').click(); sup.wait_for_timeout(800)
    sup.screenshot(path=f'{OUT}/sup_reports.png', full_page=True); step('reports page renders')
    sup.get_by_role('link', name='Rates').click(); sup.wait_for_timeout(800)
    sup.screenshot(path=f'{OUT}/sup_rates.png', full_page=True); step('rates page renders')
    b.close()

print('ERRORS:', *errors, sep='\n  ')
