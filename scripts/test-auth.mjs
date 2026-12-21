/**
 * The candidate's way in THROUGH THE INTERFACE: no session, no exam; a code typed
 * on the home page; refusals that give nothing away; and the PWA shell.
 * Run: node scripts/test-auth.mjs   (needs the server up)
 */
import { launchChromium } from './_browser.mjs';
import { adminSession } from './_code.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
const results = [];
const check = (name, ok, extra) => { results.push({ name, ok, extra }); };

const stamp = String(process.hrtime.bigint()).slice(-9);

const browser = await launchChromium();
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, locale: 'vi-VN' });
const page = await ctx.newPage();
/* The test enters wrong codes on purpose; 401/403/404/429 from those endpoints are the
   expected result, not a page fault. Catch only JS errors and CSP violations. */
const EXPECTED = /Failed to load resource.*\b(401|403|404|429)\b/i;
const errors = [];
page.on('console', m => { if (m.type() === 'error' && !EXPECTED.test(m.text())) errors.push(m.text()); });
page.on('pageerror', e => errors.push('PAGEERROR ' + e.message));

/* Wait for the OUTCOME, never for the clock.
   This suite went red twice on 2026-08-12 with code that had passed minutes
   earlier. The cause was always a waitForTimeout guessed in advance: under load
   the request had not landed, the test read stale state and carried on, then broke
   a few lines later somewhere unrelated. The password change was the clearest
   case — 1200 ms was not enough, the OLD password still signed in, the page went
   inside, and the next visit to the sign-in screen was bounced by the guard while
   Playwright sat out 30 seconds waiting for an #email that could not exist.

   The replacement rule: wait until the operation has SETTLED — done or failed —
   and only then assert which way it went. Waiting for exactly the thing you are
   about to assert makes the assertion vacuous; waiting for "settled" does not. */
const OUTCOME_MS = 15000;

/** Wait for the request an action causes (skipping GET, which every page makes). */
const posted = urlPart => page
  .waitForResponse(r => r.url().includes(urlPart) && r.request().method() !== 'GET',
    { timeout: OUTCOME_MS })
  .catch(() => null);

/* ---------- 1. No session, no exam ---------- */
{
  const r = await fetch(BASE + '/prep/lam-bai/', { redirect: 'manual' });
  check('The exam screen without a session never answers 200', r.status === 302, String(r.status));
  check('and sends the visitor home to enter a code', r.headers.get('location') === '/', String(r.headers.get('location')));
}

/* ---------- 2. Entering a code on the home page ---------- */
const enter = async code => {
  await page.goto(BASE + '/', { waitUntil: 'networkidle' });
  await page.fill('#code', code);
  const call = posted('/api/code/enter');
  await page.click('#code-go');
  await call;
  await Promise.race([
    page.waitForURL(u => new URL(u).pathname !== '/', { timeout: OUTCOME_MS }).catch(() => null),
    page.waitForFunction(() => (document.querySelector('#code-err')?.textContent || '').trim() !== '', null, { timeout: OUTCOME_MS }).catch(() => null)
  ]);
  if (new URL(page.url()).pathname !== '/') return '';
  return (await page.locator('#code-err').textContent()).trim();
};

const req = await adminSession(BASE);
const issue = async name => (await req('POST', '/api/admin/codes/issue', { level: 1, candidates: [{ name, dob: '' }] })).data.codes[0];
const revoked = await issue('Revoked ' + stamp);
const revokedId = (await req('GET', '/api/admin/codes?q=' + revoked.tin)).data.items[0].id;
await req('POST', '/api/admin/codes/' + revokedId + '/revoke');

const msgUnknown = await enter('ZZZZ-ZZZZ-' + stamp.slice(0, 4).replace(/[^A-Z2-9]/g, 'Z'));
check('An unknown code is refused with a message', msgUnknown.length > 0, msgUnknown);
check('and the visitor stays on the home page', new URL(page.url()).pathname === '/', page.url());
const msgRevoked = await enter(revoked.code);
check('A withdrawn code gets exactly the same answer — nothing says which codes are real', msgRevoked === msgUnknown, msgRevoked);

const good = await issue('Interface ' + stamp);
await enter(good.code);
check('A good code goes straight into the exam', new URL(page.url()).pathname === '/prep/lam-bai/', page.url());
const session = (await ctx.cookies()).find(c => c.name === 'prep_user');
check('with a session of its own (HttpOnly)', !!session && session.httpOnly, JSON.stringify(session && { httpOnly: session.httpOnly }));
await ctx.clearCookies();

/* ---------------- PWA ----------------
   Three questions: can it be installed, does the service worker run, and — most
   important — does it cache anything it must not. A cache on a shared machine is
   where exam answers leak out. */
{
  const mres = await fetch(BASE + '/manifest.webmanifest');
  const mtype = mres.headers.get('content-type') || '';
  const man = await mres.json().catch(() => null);
  check('The manifest is served with the right content type', mres.status === 200 && mtype.includes('manifest+json'), mtype);
  check('The manifest has the fields Chrome needs to offer installation',
    !!man && man.name && man.start_url && man.display === 'standalone' &&
    (man.icons || []).some(i => /(^|\s)512x512(\s|$)/.test(i.sizes)) &&
    (man.icons || []).some(i => String(i.purpose).includes('maskable')),
    JSON.stringify(man && man.icons));

  const swres = await fetch(BASE + '/sw.js');
  check('The service worker is served at the root with site-wide scope',
    swres.status === 200 && swres.headers.get('service-worker-allowed') === '/',
    'status ' + swres.status);

  for (const icon of ['icon-192', 'icon-512', 'maskable-512']) {
    const r = await fetch(BASE + '/icons/' + icon + '.png');
    check('Icon ' + icon + ' loads', r.status === 200 && (r.headers.get('content-type') || '').includes('image/png'));
  }

  const off = await fetch(BASE + '/prep/offline/');
  check('The offline page opens while signed out', off.status === 200, 'status ' + off.status);

  /* In a context of its own: register the service worker, then inspect exactly what
     it has cached. */
  const swCtx = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const swPage = await swCtx.newPage();
  await swPage.goto(BASE + '/', { waitUntil: 'load' });
  const ready = await swPage.evaluate(() =>
    navigator.serviceWorker.ready.then(r => !!r.active).catch(() => false));
  check('The service worker registers and activates', ready === true, String(ready));

  await swPage.goto(BASE + '/', { waitUntil: 'load' });
  /* Wait for the service worker to fill its cache. This is setup, not a check: the
     two checks worth having just below are "nothing under /api is cached" and
     "no HTML page but the offline one is cached". */
  await swPage.waitForFunction(async () => (await caches.keys()).length > 0,
    null, { timeout: 15000 }).catch(() => {});
  const cached = await swPage.evaluate(async () => {
    const names = await caches.keys();
    const urls = [];
    for (const n of names) {
      const keys = await (await caches.open(n)).keys();
      keys.forEach(r => urls.push(r.url));
    }
    return urls;
  });
  check('An app shell is cached for offline use', cached.length > 0, String(cached.length));
  check('Nothing under /api is cached — exam answers never sit in the cache',
    !cached.some(u => new URL(u).pathname.startsWith('/api/')),
    cached.filter(u => u.includes('/api/'))[0] || '');
  check('No HTML page but the offline one is cached',
    cached.every(u => {
      const p = new URL(u).pathname;
      return p === '/prep/offline/' || /\.[a-z0-9]+$/i.test(p);
    }),
    cached.filter(u => { const p = new URL(u).pathname; return p !== '/prep/offline/' && !/\.[a-z0-9]+$/i.test(p); })[0] || '');
  await swCtx.close();
}

await browser.close();

check('No console / CSP errors', errors.length === 0, errors[0] || '');
let failed = 0;
for (const r of results) {
  console.log((r.ok ? '✓ ' : '✗ ') + r.name + (r.ok || !r.extra ? '' : '  → ' + r.extra));
  if (!r.ok) failed++;
}
console.log(failed ? `\n${failed}/${results.length} checks FAILED` : `\n${results.length}/${results.length} checks passed`);
process.exitCode = failed ? 1 : 0;
