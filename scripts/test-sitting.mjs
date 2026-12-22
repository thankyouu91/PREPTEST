/**
 * A real sitting, opened by an exam code, checked for what would be unfair or
 * leak in a live exam room. Run with the server up: node scripts/test-sitting.mjs
 *
 *   · a candidate cannot get the paper's answer keys or extra plays elsewhere
 *     (drills and placement draw from the same bank);
 *   · a once-only recording is served once, however many requests race for it;
 *   · every recording on both papers is actually there;
 *   · a TIN alone does not open somebody's sitting before it is handed in;
 *   · one candidate cannot read another's sitting, audio or report;
 *   · the report says which skills still wait for a marker;
 *   · the runner does not drop an answer whose save failed, and hands the paper
 *     in when the last clock on it runs out.
 */
import { DatabaseSync } from 'node:sqlite';
import { launchChromium } from './_browser.mjs';
import { issueCode, enterCode } from './_code.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++; console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + detail));
};
const head = t => console.log('\n\x1b[1m== ' + t + ' ==\x1b[0m');

/** A cookie-keeping fetch with the CSRF header, as the browser sends it. */
function client() {
  const jar = new Map();
  return {
    async req(method, path, body) {
      if (method !== 'GET' && !jar.has('prep_csrf')) await this.req('GET', '/');
      const headers = { Accept: 'application/json' };
      if (jar.size) headers.Cookie = [...jar].map(([k, v]) => k + '=' + v).join('; ');
      if (method !== 'GET') headers['X-CSRF-Token'] = jar.get('prep_csrf') || '';
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const r = await fetch(BASE + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
      for (const c of r.headers.getSetCookie()) {
        const [kv] = c.split(';'); const i = kv.indexOf('=');
        const v = kv.slice(i + 1); if (v) jar.set(kv.slice(0, i), v); else jar.delete(kv.slice(0, i));
      }
      const data = (r.headers.get('content-type') || '').includes('json') ? await r.json().catch(() => null) : Buffer.from(await r.arrayBuffer());
      return { status: r.status, data };
    }
  };
}

async function candidate(level) {
  const issued = await issueCode(BASE, { level, name: 'Sitting test L' + level });
  const c = client();
  const r = await c.req('POST', '/api/code/enter', { code: issued.code });
  const att = (await c.req('GET', '/api/attempts/current')).data.attempt;
  return { c, att, issued, entered: r.status };
}
const partOf = (att, letter) => att.parts.find(p => p.part === letter);

let browser;
try {
  head('Nothing outside the sitting hands a candidate the paper');
  const A = await candidate(1);
  ok(A.entered === 200 && A.att && A.att.parts.length === 10, 'A Level 1 code opens a ten-part sitting', String(A.entered));
  const drill = await A.c.req('POST', '/api/drills', { part: 'E', level: 'B1' });
  ok(drill.status === 403, 'A code candidate cannot start a drill (it marks with the same bank and shows the keys)', String(drill.status));
  const place = await A.c.req('POST', '/api/placement/start');
  ok(place.status === 403, 'Nor a placement test', String(place.status));

  head('A once-only recording plays once');
  const E = partOf(A.att, 'E');
  await A.c.req('POST', `/api/attempts/${A.att.id}/parts/${E.sectionId}/start`);
  const qid = E.items[0].questionId;
  const raced = await Promise.all(Array.from({ length: 6 }, () => A.c.req('GET', `/api/attempts/${A.att.id}/items/${qid}/audio`)));
  ok(raced.filter(r => r.status === 200).length === E.plays,
    `Six simultaneous requests get the file ${E.plays} time(s)`, raced.map(r => r.status).join(','));

  head('Another candidate sees none of it');
  const B = await candidate(1);
  const peek = await B.c.req('GET', `/api/attempts/${A.att.id}`);
  ok(peek.status === 404, 'Not the sitting', String(peek.status));
  const peekAudio = await B.c.req('GET', `/api/attempts/${A.att.id}/items/${E.items[1].questionId}/audio`);
  ok(peekAudio.status === 404, 'Not its audio', String(peekAudio.status));
  const peekRep = await B.c.req('GET', '/api/report/' + A.issued.tin);
  ok(peekRep.status === 404, 'Not its report', String(peekRep.status));

  head('A TIN is not a key to a sitting in progress');
  const stranger = client();
  const early = await stranger.req('POST', '/api/report/lookup', { tin: A.issued.tin });
  ok(early.status === 409, 'Looking up a TIN before hand-in is refused', String(early.status));
  const hijack = await stranger.req('GET', '/api/attempts/current');
  ok(hijack.status === 401, 'and signs nobody in as the candidate', String(hijack.status) + ' ' + JSON.stringify(hijack.data).slice(0, 80));

  head('Every recording on both papers is there');
  for (const S of [B, await candidate(2)]) {
    const missing = [];
    for (const p of S.att.parts) {
      const audio = p.items.filter(i => i.hasAudio || i.hasQuestionAudio);
      if (!audio.length) continue;
      await S.c.req('POST', `/api/attempts/${S.att.id}/parts/${p.sectionId}/start`);
      for (const it of audio) {
        for (const slot of [it.hasAudio && 'audio', it.hasQuestionAudio && 'question-audio'].filter(Boolean)) {
          const r = await S.c.req('GET', `/api/attempts/${S.att.id}/items/${it.questionId}/${slot}`);
          if (r.status !== 200 || !(r.data && r.data.length > 1000)) missing.push(`${p.part} q${it.questionId} ${slot} ${r.status}`);
        }
      }
    }
    ok(missing.length === 0, S.att.testId + ': every recording plays', missing.join(', '));
  }

  head('Handing in, and a report that says what is still to mark');
  const W = await candidate(1);
  const D = partOf(W.att, 'D');
  await W.c.req('POST', `/api/attempts/${W.att.id}/parts/${D.sectionId}/start`);
  await W.c.req('PATCH', `/api/attempts/${W.att.id}/answers`,
    { answers: [{ questionId: D.items[0].questionId, answer: 'Dear Sam, thank you for the note about Friday.' }] });
  const sub = await W.c.req('POST', `/api/attempts/${W.att.id}/submit`);
  ok(sub.status === 200 && sub.data.tin === W.issued.tin, 'The paper is handed in', String(sub.status));
  const rep = (await W.c.req('GET', '/api/report/' + W.issued.tin)).data;
  ok(rep && rep.overall === null && /Viết/.test(rep.note || ''), 'The report names Writing as still to be marked', rep && rep.note);
  const late = await client().req('POST', '/api/report/lookup', { tin: W.issued.tin });
  ok(late.status === 200, 'After hand-in the TIN finds the report', String(late.status));

  browser = await launchChromium();
  if (rep && rep.status === 'ready') {
    const ctx = await browser.newContext();
    await (await ctx.newPage()).goto(BASE + '/'); // warm the CSRF cookie
    const lk = await ctx.request.post(BASE + '/api/report/lookup', { data: { tin: W.issued.tin },
      headers: { 'X-CSRF-Token': (await ctx.cookies(BASE)).find(c => c.name === 'prep_csrf').value } });
    const page = await ctx.newPage();
    await page.goto(BASE + '/prep/ket-qua/?tin=' + W.issued.tin, { waitUntil: 'networkidle' });
    const shown = await page.locator('#r-await').innerText().catch(() => '');
    ok(lk.status() === 200 && /chưa được chấm/.test(shown), 'and the printed report says so too', shown);
    await ctx.close();
  }

  head('The runner keeps an answer whose save failed');
  const ctx = await browser.newContext();
  const issued = await issueCode(BASE, { level: 1, name: 'Runner test' });
  const made = await enterCode(ctx, BASE, issued.code);
  const page = await ctx.newPage();
  await page.goto(BASE + '/prep/lam-bai/', { waitUntil: 'networkidle' });
  await page.locator('button', { hasText: /Part A/ }).first().click();
  await page.click('#ex-enter');
  await page.waitForSelector('[data-answer]');
  const boxes = page.locator('input[data-answer]');
  let dropped = 0;
  await page.route('**/answers', route => { dropped++; return route.abort(); });
  await boxes.nth(0).fill('since');
  await boxes.nth(0).blur();
  await page.waitForTimeout(600);
  await page.unroute('**/answers');
  await boxes.nth(1).fill('at');
  await boxes.nth(1).blur();
  await page.waitForTimeout(800);
  const st = await ctx.request.get(BASE + '/api/attempts/' + made.attemptId);
  const items = (await st.json()).attempt.parts.find(p => p.part === 'A').items;
  ok(dropped > 0 && items[0].answer === 'since' && items[1].answer === 'at',
    'The answer from the dropped save is sent again with the next one', JSON.stringify(items.slice(0, 2).map(i => i.answer)));

  /* Wind the last open clock to a few seconds rather than wait out the paper:
     needs the SQLite file the server is using. */
  if (!process.env.DATABASE_URL) {
    head('The paper is handed in when its last clock runs out');
    for (const p of (await (await ctx.request.get(BASE + '/api/attempts/' + made.attemptId)).json()).attempt.parts) {
      if (p.part === 'A') continue;
      await ctx.request.post(BASE + `/api/attempts/${made.attemptId}/parts/${p.sectionId}/close`,
        { headers: { 'X-CSRF-Token': (await ctx.cookies(BASE)).find(c => c.name === 'prep_csrf').value } });
    }
    const db = new DatabaseSync(process.env.PREP_DB || new URL('../data/prep.sqlite', import.meta.url).pathname);
    db.prepare("UPDATE attempt_parts SET ends_at=? WHERE attempt_id=? AND part='A'")
      .run(new Date(Date.now() + 3000).toISOString(), made.attemptId);
    db.close();
    await page.goto(BASE + '/prep/lam-bai/', { waitUntil: 'networkidle' });
    await page.waitForURL(u => u.pathname === '/prep/ket-qua/', { timeout: 15000 }).catch(() => {});
    ok(page.url().includes('tin=' + issued.tin), 'Time up on the last part lands on the report', page.url());
    const after = await (await ctx.request.get(BASE + '/api/attempts/' + made.attemptId)).json();
    ok(after.attempt.status === 'submitted', 'and the sitting is handed in', after.attempt.status);
  }
  await ctx.close();
} catch (e) {
  fail++;
  console.log('\n✗ The suite threw: ' + (e && e.stack ? e.stack : e));
} finally {
  if (browser) await browser.close();
}

console.log(`\n${fail ? '\x1b[31m' : '\x1b[32m'}${pass} passed, ${fail} failed\x1b[0m`);
process.exit(fail ? 1 : 0);
