"""Isolated built-fixture QA. Never points at the live app or touches systemd.
Build index.dev.html with Vite to a temporary directory and serve on 5719 first.
Artifacts are intentionally outside the checkout. Requires Python Playwright.
"""
import json
import os
from pathlib import Path
from playwright.sync_api import sync_playwright

BASE = os.environ.get('VIGIL_QA_URL', 'http://127.0.0.1:5719/index.dev.html')
assert ':5610' not in BASE, 'QA must never use the live app'
OUT = Path('/tmp/vigil-wp2-qa')
OUT.mkdir(exist_ok=True)
errors = []
results = []

with sync_playwright() as p:
    browser = p.chromium.launch(headless=True, executable_path='/usr/bin/google-chrome')
    for width, height in [(1440, 900), (390, 844), (3440, 1440)]:
        for theme in ['dark', 'light']:
            page = browser.new_page(viewport={'width': width, 'height': height}, color_scheme=theme)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.goto(BASE + '#/summary')
            page.get_by_role('heading', name='Day rhythm').wait_for()
            def shot(name):
                page.wait_for_timeout(180)
                sizes = page.evaluate('({doc:document.documentElement.scrollWidth, width:innerWidth, main:document.querySelector("main.vigil-content").scrollWidth, client:document.querySelector("main.vigil-content").clientWidth})')
                assert sizes['doc'] <= sizes['width'], (name, sizes)
                assert sizes['main'] <= sizes['client'] + 1, (name, sizes)
                path = OUT / f'{width}-{theme}-{name}.png'
                page.screenshot(path=str(path))
                results.append({'screen': name, 'width': width, 'theme': theme, 'path': str(path)})
            if width > 2000:
                assert page.locator('.modular-dashboard').bounding_box()['width'] > width - 400
            assert page.locator('.kpi-strip').inner_text().count('6h 50m') == 1
            assert '4h 24m' in page.locator('.kpi-strip').inner_text()
            shot('classic')
            page.get_by_role('button', name='Customize', exact=True).click()
            shot('customize')
            page.get_by_role('button', name='Close', exact=True).click()
            page.get_by_role('combobox', name='Dashboard template').click()
            page.get_by_role('option', name='Control center', exact=True).click()
            page.get_by_role('heading', name='Focus guard', exact=True).wait_for()
            page.get_by_role('button', name='Start Deep work · 25m', exact=True).click()
            page.get_by_text('Active', exact=True).wait_for()
            if width == 390: shot('control-rail')
            page.locator('main.vigil-content').evaluate('(el) => el.scrollTop = 0')
            shot('control')
            page.get_by_role('combobox', name='Dashboard template').click()
            page.get_by_role('option', name='Minimal', exact=True).click()
            shot('minimal')
            # A reload retains layout choice.
            page.reload(); page.get_by_role('heading', name='Day rhythm').wait_for()
            assert page.get_by_role('combobox', name='Dashboard template').inner_text() == 'Minimal'
            page.get_by_role('radio', name='Week', exact=True).click()
            page.get_by_role('heading', name='Daily rhythm').wait_for()
            shot('week')
            for label in ['Month', 'Year', 'All time']:
                page.get_by_role('radio', name=label, exact=True).click()
                page.get_by_role('heading', name='Daily rhythm').wait_for()
                shot(label.lower().replace(' ', '-'))
            page.get_by_role('radio', name='Day', exact=True).click()
            page.get_by_role('link', name='Journal', exact=True).click()
            page.get_by_role('heading', name='Journal', exact=True).wait_for()
            page.get_by_label('Wins', exact=True).fill('Shipped the dashboard')
            page.get_by_role('button', name='Prev', exact=True).click()
            page.wait_for_timeout(250)
            page.get_by_role('button', name='Today', exact=True).click()
            page.wait_for_timeout(250)
            assert page.get_by_label('Wins', exact=True).input_value() == 'Shipped the dashboard'
            page.get_by_role('radio', name='Rate 4 of 5').click()
            page.get_by_label('Friction & Distractions', exact=True).fill('Too many tabs')
            page.get_by_label('Tomorrow’s Intent', exact=True).fill('One focused session')
            page.get_by_label('Notes (Markdown)', exact=True).fill('## Reflection\n- Keep it quiet')
            page.get_by_role('button', name='Save', exact=True).click()
            page.get_by_role('status').filter(has_text='Saved').wait_for()
            with page.expect_download() as download:
                page.get_by_role('button', name='Export .md').click()
            path = OUT / f'{width}-{theme}-journal.md'
            download.value.save_as(str(path))
            assert 'Observed: 6h 50m' in path.read_text()
            assert 'Shipped the dashboard' in path.read_text()
            page.locator('main.vigil-content').evaluate('(el) => el.scrollTop = 0')
            shot('journal')
            page.get_by_role('button', name='Prev', exact=True).click()
            page.wait_for_timeout(250)
            page.get_by_label('Wins', exact=True).wait_for()
            page.get_by_role('button', name='Today', exact=True).click()
            page.wait_for_timeout(250)
            assert page.get_by_label('Wins', exact=True).input_value() == 'Shipped the dashboard'
            page.get_by_role('link', name='Settings', exact=True).click()
            page.get_by_role('radio', name='Attribution & Categories', exact=True).click()
            page.get_by_role('button', name='Add category', exact=True).click()
            page.get_by_label('Name', exact=True).fill('Study')
            page.get_by_role('combobox', name='Role for Study').click()
            page.get_by_role('option', name='focus', exact=True).click()
            page.get_by_role('combobox', name='Colour for Study').click()
            page.get_by_role('option', name='teal', exact=True).click()
            page.get_by_label('Daily target (minutes)', exact=True).fill('90')
            page.get_by_label('Description', exact=True).fill('Reading and deliberate practice')
            page.get_by_role('button', name='Save categories', exact=True).click()
            page.get_by_role('status').filter(has_text='Saved').wait_for()
            page.locator('main.vigil-content').evaluate('(el) => el.scrollTop = 0')
            shot('categories')
            # Dynamic categories propagate to Tagging Rules and Review correction.
            page.get_by_role('combobox', name='Category', exact=True).click()
            assert page.get_by_role('option', name='Study', exact=True).is_visible()
            page.keyboard.press('Escape')
            page.get_by_role('link', name='Overview', exact=True).click()
            page.get_by_role('heading', name='Overview', exact=True).wait_for()
            page.get_by_role('button', name='Customize', exact=True).click()
            page.get_by_role('switch', name='Study', exact=True).click()
            page.get_by_role('switch', name='Category ring', exact=True).click()
            page.get_by_role('switch', name='Recent activity', exact=True).click()
            page.get_by_role('button', name='Move Category ring up', exact=True).click()
            page.locator('.customize-row').filter(has_text='Category ring').get_by_role('radio', name='Full', exact=True).click()
            page.get_by_role('button', name='Close', exact=True).click()
            assert 'Study' in page.locator('.kpi-strip').inner_text()
            assert page.locator('[data-widget="category-donut"]').count() == 1
            assert page.locator('[data-widget="recent-activity"]').count() == 1
            page.get_by_role('button', name='Customize', exact=True).click()
            page.get_by_role('button', name='Reset', exact=True).click()
            page.get_by_role('button', name='Close', exact=True).click()
            assert page.locator('[data-widget="category-donut"]').count() == 0
            page.evaluate("location.hash = '#/review'")
            page.wait_for_timeout(350)
            assert '?tab=review' in page.url
            assert page.get_by_role('link', name='Timeline', exact=True).get_attribute('aria-current') == 'page'
            page.close()
    browser.close()

assert not errors, errors
(OUT / 'results.json').write_text(json.dumps(results, indent=2))
print(f'{len(results)} screenshots; save/export/category/route/persistence checks passed; no page errors')
