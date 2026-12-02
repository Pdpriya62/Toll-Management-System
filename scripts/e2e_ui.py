"""Browser walkthrough of the running app (backend :3001, frontend :5173, seeded logins).

Usage: pip install playwright && python -m playwright install chromium
       python scripts/synth_plates.py   # once, for the OCR upload step
       python scripts/e2e_ui.py <screenshot-dir>
Needs the OCR service on :8001 for the upload and camera steps.
Writes to the database it runs against; use a dev DB.
"""
import os
import sys
from playwright.sync_api import sync_playwright, expect

sys.stdout.reconfigure(encoding='utf-8')
OUT = sys.argv[1]
BASE = 'http://localhost:5173'
SYNTH = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'datasets', 'synthetic')
errors = []


def new_page(b, role):
    ctx = b.new_context(viewport={'width': 1366, 'height': 900}, permissions=['camera'])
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
    # Fake camera so getUserMedia works headless.
    b = p.chromium.launch(args=['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'])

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

    import csv
    first = next(csv.DictReader(open(os.path.join(SYNTH, 'labels.csv'))))
    op.locator('input[type=file]').set_input_files(os.path.join(SYNTH, first['file']))
    expect(op.get_by_role('status')).to_contain_text('Read ' + first['plate_text'], timeout=20000)
    assert op.input_value('#vehicleNumber') == first['plate_text']
    step('photo upload fills plate ' + first['plate_text'])
    op.get_by_role('button', name='Detect Vehicle').click()
    expect(op.get_by_text('Plate: ' + first['plate_text'])).to_be_visible(); step('event created from OCR plate')
    op.get_by_role('button', name='Validated').click(); op.wait_for_timeout(300)
    op.get_by_role('button', name='Authorized').click(); op.wait_for_timeout(300)
    op.get_by_role('button', name='Completed').click(); op.wait_for_timeout(300)
    op.get_by_role('button', name='Settled').click(); op.wait_for_timeout(300)
    op.get_by_role('button', name='Next vehicle').click()

    op.get_by_role('button', name='Use camera').click()
    expect(op.locator('video')).to_be_visible()
    op.wait_for_timeout(1000)
    op.get_by_role('button', name='Capture plate').click()
    expect(op.get_by_role('status')).not_to_have_text('Reading plate...', timeout=20000)
    step('camera capture sent to OCR: ' + op.get_by_role('status').inner_text())
    op.get_by_role('button', name='Stop camera').click()
    op.fill('#vehicleNumber', '')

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
    expect(sup.get_by_role('cell', name='MP01').first).to_be_visible(); step('rates show plaza code')
    sup.get_by_role('link', name='Plazas').click()
    expect(sup.get_by_text('Main Plaza')).to_be_visible()
    if not sup.get_by_text('(E2E01)').count():
        sup.get_by_label('Plaza name').fill('E2E Plaza')
        sup.get_by_label('Code').fill('e2e01')
        sup.get_by_role('button', name='Add plaza').click()
    section = sup.locator('section').filter(has_text='(E2E01)')
    expect(section).to_be_visible(); step('plaza added')
    section.get_by_role('button', name='Add lane').click()
    expect(section.get_by_text('Lane 1', exact=True).or_(section.get_by_role('alert'))).to_be_visible()
    sup.once('dialog', lambda d: d.accept())
    section.get_by_role('button', name='Close').first.click()
    expect(section.get_by_text('CLOSED').first).to_be_visible(); step('lane added and closed')
    sup.screenshot(path=f'{OUT}/sup_plazas.png', full_page=True)

    sup.get_by_role('link', name='FASTag').click()
    if not sup.get_by_role('cell', name='TS09FT0001').count():
        sup.get_by_label('Vehicle number').fill('ts09ft0001')
        sup.get_by_label('Tag ID').fill('e2e-tag-01')
        sup.get_by_label('Opening balance (₹)').fill('20')
        sup.get_by_role('button', name='Issue tag').click()
    row = sup.locator('tr').filter(has_text='TS09FT0001')
    expect(row).to_be_visible(); step('FASTag issued')
    before = float(row.locator('td').nth(2).inner_text().strip('₹'))
    row.get_by_label('Top up amount for TS09FT0001').fill('100')
    row.get_by_role('button', name='Add').click()
    expect(row.locator('td').nth(2)).to_have_text(f'₹{before + 100:.2f}'); step('FASTag top-up')

    import random
    plate = f'KA{random.randint(10, 99)}PS{random.randint(1000, 9999)}'
    sup.get_by_role('link', name='Passes').click()
    sup.get_by_label('Vehicle number').fill(plate)
    sup.get_by_role('button', name='Sell pass').click()
    expect(sup.locator('tr').filter(has_text=plate).get_by_text('Valid', exact=True)).to_be_visible(); step('pass sold')

    def detect(number):
        op.fill('#vehicleNumber', number)
        op.get_by_role('button', name='Detect Vehicle').click()

    detect(plate)
    expect(op.get_by_text('Monthly pass: no charge')).to_be_visible(); step('operator sees pass, no charge')
    op.get_by_role('button', name='Validated').click()
    op.get_by_role('button', name='Authorized').click()
    op.get_by_role('button', name='Completed').click()
    op.get_by_role('button', name='Settled').click()
    op.get_by_role('button', name='Next vehicle').click()

    trip = f'TN{random.randint(10, 99)}RJ{random.randint(1000, 9999)}'
    detect(trip)
    expect(op.get_by_text(f'Plate: {trip}')).to_be_visible()
    for label in ('Validated', 'Authorized', 'Completed', 'Settled'):
        op.get_by_role('button', name=label).click()
    op.get_by_role('button', name='Next vehicle').click()
    detect(trip)
    expect(op.get_by_text('Return journey within 24 h: half fare')).to_be_visible(); step('operator sees return journey half fare')
    op.screenshot(path=f'{OUT}/op_return.png', full_page=True)
    b.close()

print('ERRORS:', *errors, sep='\n  ')
