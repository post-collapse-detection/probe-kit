"""Browser test of the built simulator. Run `npm run build` first, serve dist/
on :4303, then: python tests/e2e.py

Goes through every control on both tabs and prints PASS/FAIL per check.
"""
import asyncio
import os
import re
import sys

from playwright.async_api import async_playwright

URL = sys.argv[1] if len(sys.argv) > 1 else 'http://localhost:4303/'
results = []


def check(name, ok, detail=''):
    results.append((name, bool(ok), detail))
    print(('PASS ' if ok else 'FAIL ') + name + (f'  [{detail}]' if detail and not ok else ''))


async def clock(pg):
    t = await pg.locator('.st-clock').inner_text()
    h, m, s = map(int, re.findall(r'\d+', t)[:3])
    return h * 3600 + m * 60 + s


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
        ctx = await b.new_context(viewport={'width': 1440, 'height': 900})
        await ctx.grant_permissions(['clipboard-read', 'clipboard-write'])
        pg = await ctx.new_page()
        errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)

        await pg.goto(URL, wait_until='networkidle')
        await pg.wait_for_selector('.ak-probe')
        await pg.wait_for_timeout(1500)

        # ---- site tab
        check('site: 50 probes on the map', await pg.locator('.ak-probe').count() == 50, str(await pg.locator('.ak-probe').count()))
        check('site: 2 gateways on the map', await pg.locator('.ak-gw').count() == 2)
        check('site: base map drawn', await pg.locator('.leaflet-overlay-pane canvas').count() >= 1)
        check('site: attribution credits Copernicus', 'Copernicus' in await pg.locator('.leaflet-control-attribution').inner_text())

        t0 = await clock(pg)
        await pg.wait_for_timeout(2000)
        t1 = await clock(pg)
        check('site: clock runs at 10x', 12 <= t1 - t0 <= 30, f'{t1 - t0}s in 2s')

        await pg.get_by_role('button', name='Pause').click()
        a = await clock(pg)
        await pg.wait_for_timeout(1500)
        check('site: pause stops the clock', await clock(pg) == a)
        await pg.get_by_role('button', name='Run').click()

        await pg.get_by_role('radio', name='60x').click()
        check('site: 60x is selected', await pg.get_by_role('radio', name='60x').get_attribute('aria-checked') == 'true')
        a = await clock(pg)
        await pg.wait_for_timeout(2000)
        d = await clock(pg) - a
        check('site: 60x is about 6 times faster', 80 <= d <= 150, f'{d}s in 2s')

        await pg.wait_for_function("document.querySelectorAll('.ak-probe.alert').length > 0", timeout=60000)
        check('site: an alert shows on the map', True)
        check('site: alert banner pops up', await pg.locator('.ak-toast').count() == 1)
        check('site: alerts folder lists it', await pg.locator('details:has(summary:text("Alerts")) tbody tr').count() >= 1)

        await pg.locator('.ak-toast').click()
        await pg.wait_for_timeout(500)
        check('site: clicking the banner selects the probe', await pg.locator('.st-selected').count() == 1)
        check('site: selected probe shows its last packet', await pg.locator('.st-selected code').count() == 1)
        await pg.get_by_role('button', name='Clear selection').click()
        check('site: clear selection closes it', await pg.locator('.st-selected').count() == 0)

        await pg.locator('details:has(summary:text("Alerts")) tbody tr').first.click()
        await pg.wait_for_timeout(300)
        check('site: clicking an alert row selects the probe', await pg.locator('.st-selected').count() == 1)

        # what happens after an alert
        open_before = int(await pg.locator('details:has(summary:text("Alerts")) > summary .st-n').inner_text())
        await pg.get_by_role('button', name='Send team to check').click()
        await pg.wait_for_timeout(300)
        check('alert: send team marks it checking', await pg.locator('.st-alertbox.checking').count() == 1)
        check('alert: checking probe turns amber on the map', await pg.locator('.ak-probe.checking').count() == 1)
        await pg.get_by_role('button', name='False alarm').click()
        await pg.wait_for_timeout(300)
        check('alert: false alarm closes it', await pg.locator('.st-alertbox.false').count() == 1)
        open_after = int(await pg.locator('details:has(summary:text("Alerts")) > summary .st-n').inner_text() or 0)
        check('alert: closed alert leaves the open count', open_after < open_before + 1, f'{open_before} -> {open_after}')
        await pg.get_by_role('button', name='Reopen').click()
        await pg.wait_for_timeout(300)
        check('alert: reopen brings it back', await pg.locator('.st-alertbox.new').count() == 1)
        await pg.get_by_role('button', name='Send team to check').click()
        await pg.get_by_role('button', name='Survivor found').click()
        await pg.wait_for_timeout(400)
        check('alert: survivor found turns the probe green', await pg.locator('.ak-probe.found').count() == 1)
        check('alert: score graph is drawn', await pg.locator('.st-graph path.line').count() == 1)
        if 'Drag the graph' in await pg.locator('.st-graphnote').inner_text():
            gb = await pg.locator('.st-graph').bounding_box()
            await pg.mouse.move(gb['x'] + 60, gb['y'] + 30)
            await pg.mouse.down()
            await pg.mouse.move(gb['x'] + 200, gb['y'] + 30, steps=6)
            await pg.mouse.up()
            await pg.wait_for_timeout(300)
            check('alert: dragging the graph scrolls back in time', 'T+' in await pg.locator('.st-graph').text_content())
            await pg.get_by_role('button', name='Back to now').click()
            await pg.wait_for_timeout(300)
            check('alert: back to now', 'now' in await pg.locator('.st-graph').text_content())

        await pg.get_by_role('button', name='Every 10 s for 10 min').click()
        await pg.wait_for_timeout(200)
        check('config: CONFIG waits for the next packet', 'Sending CONFIG' in await pg.locator('.st-rate').inner_text())
        await pg.wait_for_function("document.querySelector('.st-rate')?.innerText.includes('left')", timeout=60000)
        check('config: probe confirmed every 10 s with a HELLO', 'Every 10 s' in await pg.locator('.st-rate').inner_text())
        await pg.get_by_role('button', name='Back to normal').click()
        await pg.wait_for_function("document.querySelector('.st-rate')?.innerText.includes('(normal)')", timeout=60000)
        check('config: back to normal confirmed', True)
        log = await pg.evaluate("() => [...document.querySelectorAll('details')].find(d => d.querySelector('summary')?.textContent.startsWith('Packet log'))?.innerText || ''")

        await pg.get_by_role('button', name='Silence 5 min').click()
        await pg.wait_for_timeout(300)
        check('silence: starts with a timer', await pg.get_by_role('button', name=re.compile(r'Silence \d:\d\d')).count() == 1)
        await pg.get_by_role('button', name=re.compile(r'Silence \d:\d\d')).click()
        await pg.wait_for_timeout(300)
        check('silence: can end early', await pg.get_by_role('button', name='Silence 5 min').count() == 1)

        await pg.locator('summary:text("Run score (answer key)")').click()
        rs = await pg.locator('details:has(summary:text("Run score (answer key)")) table').inner_text()
        check('score: survivors found shown', re.search(r'\d+ of 10', rs) is not None, rs.split('\n')[0])
        await pg.locator('summary:text("Run score (answer key)")').click()
        await pg.get_by_role('button', name='Clear selection').click()

        await pg.locator('summary:text("Probes")').click()
        check('site: probes folder lists 50', await pg.locator('details:has(summary:text("Probes")) tbody tr').count() == 50)
        await pg.locator('summary:text("Probes")').click()

        # layers
        await pg.wait_for_timeout(800)
        links_on = await pg.locator('.leaflet-overlay-pane svg path').count()
        await pg.get_by_label('Radio links').uncheck()
        await pg.wait_for_timeout(600)
        links_off = await pg.locator('.leaflet-overlay-pane svg path').count()
        check('site: radio links toggle', links_on > 0 and links_off == 0, f'{links_on} -> {links_off}')
        await pg.get_by_label('Radio links').check()
        await pg.get_by_label('Survivors (answer key)').check()
        await pg.wait_for_timeout(500)
        check('site: survivors layer shows 10', await pg.locator('.surv').count() == 10, str(await pg.locator('.surv').count()))
        await pg.get_by_label('Survivors (answer key)').uncheck()
        await pg.wait_for_timeout(500)
        check('site: survivors layer hides', await pg.locator('.surv').count() == 0)

        # base map
        await pg.get_by_label('Copernicus satellite map, 13 Feb 2023').check()
        await pg.wait_for_timeout(800)
        img = pg.locator('.leaflet-image-layer')
        loaded = await img.count() == 1 and await img.evaluate('e => e.complete && e.naturalWidth > 0')
        check('site: Copernicus photo map loads', loaded)
        check('site: street drawing hidden under the photo', await pg.locator('.leaflet-overlay-pane canvas').count() == 0)
        await pg.get_by_label('Streets (night)').check()
        await pg.wait_for_timeout(500)
        check('site: back to street drawing', await pg.locator('.leaflet-image-layer').count() == 0 and await pg.locator('.leaflet-overlay-pane canvas').count() == 1)

        # editing
        await pg.get_by_role('button', name='Add probe').click()
        check('site: placing mode hint shows', await pg.locator('.st-mode').count() == 1)
        await pg.mouse.click(760, 300)
        await pg.wait_for_timeout(600)
        check('site: click adds a probe', await pg.locator('.ak-probe').count() == 51)
        check('site: adding restarts the run', await clock(pg) < 120)
        new = pg.locator('.ak-probe:has(.ak-lbl:text-is("1051"))')
        box = await new.bounding_box()
        await pg.mouse.move(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2)
        await pg.mouse.down()
        await pg.mouse.move(box['x'] + 80, box['y'] + 40, steps=8)
        await pg.mouse.up()
        await pg.wait_for_timeout(600)
        check('site: dragging moves a probe', 'moved' in (await pg.locator('.st-note').inner_text() if await pg.locator('.st-note').count() else ''))
        box = await new.bounding_box()
        await pg.mouse.click(box['x'] + box['width'] / 2, box['y'] + box['height'] / 2, button='right')
        await pg.wait_for_timeout(600)
        check('site: right-click removes a probe', await pg.locator('.ak-probe').count() == 50)
        await pg.keyboard.press('Escape')
        await pg.wait_for_timeout(200)
        check('site: Esc leaves placing mode', await pg.locator('.st-mode').count() == 0)

        await pg.get_by_role('button', name='Add gateway').click()
        await pg.mouse.click(900, 700)
        await pg.wait_for_timeout(600)
        check('site: click adds a gateway', await pg.locator('.ak-gw').count() == 3)
        await pg.keyboard.press('Escape')

        # scenario
        await pg.locator('summary:text("Scenario")').click()
        await pg.get_by_label('SF10').check()
        await pg.locator('label:has-text("Probes") input').fill('20')
        await pg.get_by_role('button', name='Build').click()
        await pg.wait_for_timeout(800)
        check('site: rebuild with 20 probes', await pg.locator('.ak-probe').count() == 20, str(await pg.locator('.ak-probe').count()))
        check('site: rebuild resets to 2 gateways', await pg.locator('.ak-gw').count() == 2)
        await pg.locator('label:has-text("Probes") input').fill('50')
        await pg.get_by_label('SF7').check()
        await pg.get_by_role('button', name='Build').click()
        await pg.wait_for_timeout(1500)

        # csv
        await pg.get_by_role('button', name='Copy CSV').click()
        await pg.wait_for_timeout(300)
        csv = await pg.evaluate('navigator.clipboard.readText()')
        lines = csv.strip().split('\n')
        check('site: CSV copies with header and rows', lines[0].startswith('n,time_s,probe_id,dir') and len(lines) > 1, lines[0][:40])
        check('site: CSV has ACKs going back to probes', any(',down,ack,' in l for l in lines))

        # zoom
        s0 = await pg.locator('.leaflet-control-scale-line').inner_text()
        await pg.get_by_role('button', name='Zoom in').click()
        await pg.wait_for_timeout(600)
        s1 = await pg.locator('.leaflet-control-scale-line').inner_text()
        check('site: zoom in changes the scale', s0 != s1, f'{s0} -> {s1}')

        await pg.get_by_role('button', name='Restart').click()
        await pg.wait_for_timeout(300)
        check('site: restart resets the clock', await clock(pg) < 30)

        # ---- kit tab
        await pg.get_by_role('tab', name='Our kit: test yard').click()
        await pg.wait_for_timeout(1200)
        check('kit: tab opens with one probe', await pg.locator('.ak-probe').count() == 1)
        check('kit: one gateway', await pg.locator('.ak-gw').count() == 1)
        check('kit: three phones', await pg.locator('.kit-phone').count() == 3)
        check('kit: cross-section drawn', await pg.locator('svg.xs').count() == 1)
        check('kit: phone preview drawn', await pg.locator('.ph-screen').count() == 1)
        check('kit: range rings labelled', await pg.locator('.ring-lbl').count() == 2)

        await pg.get_by_label('No rubble (baseline)').check()
        await pg.wait_for_timeout(300)
        check('kit: baseline disables probe position', await pg.get_by_label('On the surface').is_disabled())
        check('kit: baseline section has no pile', 'about' not in await pg.locator('svg.xs').text_content())
        await pg.get_by_label('Thin, about 1 m').check()
        await pg.wait_for_timeout(300)
        check('kit: thin pile labelled about 1 m', 'about 1 m' in await pg.locator('svg.xs').text_content())
        n_lines_inside = await pg.locator('svg.xs line').count()
        await pg.get_by_label('On the pole, antenna up').check()
        await pg.wait_for_timeout(300)
        check('kit: pole adds the pole to the section', await pg.locator('svg.xs line').count() > n_lines_inside)

        await pg.locator('fieldset:has(legend:text("Distance")) input[type=number]').nth(1).fill('300')
        await pg.wait_for_timeout(500)
        check('kit: editing distance relabels the ring', await pg.locator('.ring-lbl:has-text("300 m")').count() == 1)
        await pg.locator('fieldset:has(legend:text("Distance")) input[type=radio]').nth(1).check()
        await pg.wait_for_timeout(400)
        check('kit: chosen distance shows in the section', 'to GW1, 300 m' in await pg.locator('svg.xs').text_content())
        await pg.locator('fieldset:has(legend:text("Distance")) input[type=radio]').nth(0).check()

        await pg.get_by_role('button', name='Send 500 packets').click()
        await pg.wait_for_timeout(1500)
        check('kit: run starts and shows progress', await pg.locator('.st-progress').count() == 1)
        check('kit: radio line drawn during the run', await pg.locator('.leaflet-overlay-pane svg path').count() > 0)
        await pg.get_by_role('button', name='Stop').click()
        await pg.wait_for_timeout(300)
        check('kit: stop ends the run', await pg.locator('.st-progress').count() == 0)

        await pg.get_by_role('button', name='Send 500 packets').click()
        await pg.wait_for_function("document.querySelectorAll('details:has(> summary) .res tbody tr').length >= 1", timeout=60000)
        row = await pg.locator('.res tbody tr').first.inner_text()
        check('kit: finished run lands in results', 'thin' in row and 'pole' in row, row)
        check('kit: progress shows 500/500', '500 / 500' in await pg.locator('.st-progress').inner_text())
        await pg.get_by_role('button', name='Copy results CSV').click()
        await pg.wait_for_timeout(300)
        rcsv = (await pg.evaluate('navigator.clipboard.readText()')).strip().split('\n')
        check('kit: results CSV copies', len(rcsv) == 2 and rcsv[0].startswith('rubble'), str(rcsv[:1]))

        await pg.wait_for_function("document.querySelectorAll('.ph-card').length > 0", timeout=60000)
        check('kit: phone shows the alert card', True)
        check('kit: phone marks it SIM', await pg.locator('.ph-card .ph-sim').count() >= 1)

        await pg.get_by_role('button', name='Clear').click()
        check('kit: clear empties results', await pg.locator('.res').count() == 0)

        # switching back keeps the site run
        await pg.get_by_role('tab', name='Antakya site').click()
        await pg.wait_for_timeout(800)
        hit = await pg.evaluate("() => { const b = [...document.querySelectorAll('.st-tb button')].find(x => x.textContent.includes('Add gateway')); const r = b.getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === b }")
        check('site: header is clickable over the map', hit)
        check('site: still there after switching back', await pg.locator('.ak-probe').count() == 50)

        # narrow screen
        await pg.set_viewport_size({'width': 1024, 'height': 700})
        await pg.wait_for_timeout(500)
        over = await pg.evaluate('document.documentElement.scrollWidth - window.innerWidth')
        check('layout: no sideways scroll at 1024 px', over <= 0, f'{over}px over')

        check('no errors in the console', not errors, '; '.join(errors[:3]))
        await b.close()

    failed = [r for r in results if not r[1]]
    print(f'\n{len(results) - len(failed)}/{len(results)} passed')
    sys.exit(1 if failed else 0)


asyncio.run(main())
