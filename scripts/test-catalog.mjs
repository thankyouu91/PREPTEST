/**
 * The public catalogue API (VPET only, published papers only), the removal of the
 * learner catalogue pages, and the one-page code-entry site.
 *
 * Run with the server up: node scripts/test-catalog.mjs
 */
import { launchChromium } from './_browser.mjs';
import examFormats from '../server/data/exam-formats.js';

const { FORMATS } = examFormats;

const BASE = process.env.BASE || 'http://127.0.0.1:3000';

let pass = 0, fail = 0;
/* detail prints only on red: one line is enough to see what happened without a re-run */
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++;
  console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + detail));
};

const browser = await launchChromium({ args: ['--no-sandbox'] });

try {
  console.log('\n\x1b[1m== The student catalogue reads /api/catalog ==\x1b[0m');

  /* --- 1. Whatever the API returns is what the page shows --- */
  const api = await (await fetch(BASE + '/api/catalog')).json();
  const published = api.tests.length;
  /* Owner's decision, 2026-08-13: while the platform is VPET-only, a student is
     shown VPET and nothing else. The five parked families are not "coming
     soon" cards any more, they are absent. */
  ok(Array.isArray(api.families) && api.families.length === 1 && api.families[0].id === 'vpet',
    'A student sees only VPET', JSON.stringify((api.families || []).map(f => f.id)));
  ok(api.families.every(f => f.status !== 'coming_soon'),
    'and nothing in the list is a family that cannot be opened');
  ok(api.tests.every(t => t.familyId === 'vpet'),
    'No paper belonging to a hidden family comes through either',
    JSON.stringify([...new Set(api.tests.map(t => t.familyId))]));
  ok(published > 0, 'The API has at least one published test (' + published + ')');

  const ctx = await browser.newContext();
  const errs = [];
  ctx.on('weberror', e => errs.push(String(e.error())));

  const page = await ctx.newPage();

  /* --- 2. The learner catalogue pages are gone: the product is code-only now ---
     The old home grid and test detail page redirect to the one-page site rather
     than 404, so an old bookmark still lands somewhere useful. */
  for (const p of ['/prep/', '/prep/bai-thi/' + api.tests[0].id + '/', '/prep/dang-nhap/']) {
    const r = await fetch(BASE + p, { redirect: 'manual' });
    ok(r.status === 302 && r.headers.get('location') === '/', p + ' redirects to /', r.status + ' ' + r.headers.get('location'));
  }

  /* --- 2b. The landing page is the code-entry page of the internal mock-test system ---
     Prices and sign-up were removed on purpose: a code is the only way in. */
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  ok(await page.locator('.plan, [data-plan], a[href*="dang-ky"], a[href*="dang-nhap"]').count() === 0,
    'The landing page sells nothing and offers no sign-up or sign-in');
  ok((await page.locator('#code-go').innerText()).trim() === 'Làm Bài', 'The landing page has the code box and its "Làm Bài" button');
  ok(await page.locator('a[href="mailto:Learning@cdimex.com.vn"]').count() === 1, 'The support address is in the footer');
  ok(!/VPET Prep/.test(await page.content()), 'The old product name is gone from the home page');

  /* The ruler on the page repeats the blueprint's numbers; nothing else links the two. */
  const drawn = await page.$$eval('#ruler .tseg', els => els.map(e => e.textContent + e.dataset.items + '/' + e.dataset.seconds).join(' '));
  const real = FORMATS.find(f => f.id === 'vpet-full').sections.map(s => s.part + s.items + '/' + (s.seconds + s.items * (examFormats.BUTTON_SECONDS[s.part] || 0))).join(' ');
  ok(drawn === real, 'The time ruler matches the time a sitting allows', drawn + ' vs ' + real);

  const total = await page.$$eval('#ruler .tseg', els => els.reduce((n, e) => n + +e.dataset.seconds, 0));
  ok((await page.locator('#cau-truc h2').innerText()).startsWith(Math.round(total / 60) + ' phút'), 'The heading states the same total as the ruler', total + 's');

  /* Hovering a part explains it; the pointer may move onto the window without losing it. */
  const tip = page.locator('#tip');
  ok(!await tip.isVisible(), 'No explanation is open before anyone points at a part');
  await page.locator('#cau-truc').scrollIntoViewIfNeeded();
  for (const p of 'ABCDEFGHIJ') {
    await page.hover('#tab-' + p);
    const said = await tip.isVisible() ? await tip.innerText() : '';
    ok(said.startsWith('Phần ' + p + ':') && said.length > 90, 'Hovering part ' + p + ' explains it', said);
    const fits = await tip.evaluate(t => { const r = t.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; });
    ok(fits, 'and its window stays on screen');
  }
  await tip.hover();
  await page.waitForTimeout(250);
  ok(await tip.isVisible(), 'The window stays while the pointer is on it');
  await page.keyboard.press('Escape');
  ok(!await tip.isVisible(), 'Escape closes it');
  await page.focus('#tab-A');
  ok((await tip.innerText()).startsWith('Phần A:'), 'Reaching a part by keyboard opens it too');
  await page.mouse.move(5, 5);
  await page.evaluate(() => document.activeElement.blur());
  ok(!await tip.isVisible(), 'and leaving closes it');

  /* Terms and privacy are one dialog; the three old pages open it. */
  ok(!await page.locator('#phap-ly').isVisible(), 'The legal dialog starts closed');
  await page.click('#phap-ly-mo');
  ok(await page.locator('#phap-ly').isVisible(), 'The footer button opens it');
  await page.keyboard.press('Escape');
  for (const p of ['/prep/dieu-khoan/', '/prep/rieng-tu/', '/prep/bao-mat/']) {
    await page.goto(BASE + p, { waitUntil: 'networkidle' });
    ok(await page.locator('#phap-ly').isVisible(), p + ' lands on the open dialog', page.url());
  }

  ok(errs.length === 0, 'No console errors while the API is healthy');
  await ctx.close();

} finally {
  await browser.close();
}

console.log('\n' + (pass + fail ? pass + '/' + (pass + fail) + ' checks passed' : 'no checks ran'));
if (fail) process.exit(1);
