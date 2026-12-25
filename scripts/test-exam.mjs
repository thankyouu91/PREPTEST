/**
 * Exam engine: the life cycle of one sitting.
 *
 * Run with the server up: node scripts/test-exam.mjs
 * No browser — plain fetch, keeping its own cookies.
 *
 * The focus is everything that must NOT be trusted to a browser: the per-part
 * clock, the replay count, and answers never going out.
 */
import { launchChromium } from './_browser.mjs';
import { sit, codeFor, enterCode, issueCode } from './_code.mjs';
import { ADMIN_PASSWORD } from './_demo.mjs';

const BASE = process.env.BASE || 'http://127.0.0.1:3000';

let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++;
  console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + detail));
};
const head = t => console.log('\n\x1b[1m== ' + t + ' ==\x1b[0m');

/** A small "browser": remembers cookies, attaches CSRF itself */
function client() {
  const jar = new Map();
  const readSetCookie = r => {
    const all = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : [];
    for (const c of all) {
      const [pair] = c.split(';');
      const i = pair.indexOf('=');
      if (i < 0) continue;
      const k = pair.slice(0, i).trim(), v = decodeURIComponent(pair.slice(i + 1).trim());
      if (v === '') jar.delete(k); else jar.set(k, v);
    }
  };
  return {
    jar,
    async req(method, path, body, extra) {
      /* No prep_csrf yet, so ask for one: the server mints that cookie whenever it
         serves an HTML page, guests included. Done here rather than making every
         call site remember — forget one and you get a baffling 403. It is also
         exactly what a browser does: load a page before you can submit a form.
         The landing page is used because it carries no redirect guard. */
      if (method !== 'GET' && !jar.has('prep_csrf')) await this.req('GET', '/');
      const headers = Object.assign({ Accept: 'application/json' }, extra || {});
      if (jar.size) headers.Cookie = [...jar].map(([k, v]) => k + '=' + encodeURIComponent(v)).join('; ');
      if (method !== 'GET') {
        const t = jar.get('prep_csrf') || jar.get('admin_csrf');
        if (t) headers['X-CSRF-Token'] = t;
      }
      let payload;
      if (body instanceof Uint8Array) { payload = body; }
      else if (body !== undefined) { headers['Content-Type'] = 'application/json'; payload = JSON.stringify(body); }
      const r = await fetch(BASE + path, { method, headers, body: payload, redirect: 'manual' });
      readSetCookie(r);
      const ct = r.headers.get('content-type') || '';
      let data = null;
      if (ct.includes('json')) data = await r.json().catch(() => null);
      else data = Buffer.from(await r.arrayBuffer());
      return { status: r.status, data, headers: r.headers };
    }
  };
}

/* A minimal valid MP3: an ID3 tag then a frame header. Enough to pass storage's
   sniff without committing a binary file to the repository. */
function fakeMp3() {
  const buf = Buffer.alloc(2048);
  buf.write('ID3', 0, 'latin1');
  buf[3] = 3;
  buf[10] = 0xFF; buf[11] = 0xFB;
  return new Uint8Array(buf);
}
/* WebM: the four opening EBML bytes — exactly what a browser's MediaRecorder emits */
function fakeWebm() {
  const buf = Buffer.alloc(1024);
  buf[0] = 0x1A; buf[1] = 0x45; buf[2] = 0xDF; buf[3] = 0xA3;
  return new Uint8Array(buf);
}

/* The blank-paper check below reads the marks straight out of the tables the
   result screen reads them from, rather than trusting the submit response. */
const { q } = await import('../server/db.js').then(m => m.default || m);

const admin = client();
const student = client();

/* Hoisted so the `finally` at the bottom can clean them up even when an
   assertion throws halfway down. */
let made = [];
let speakQ = null;
let testId = null;

try {
  /* ---------- Build a real paper to sit ---------- */
  head('Preparing the test paper');
  let r = await admin.req('POST', '/api/admin/login', { username: 'admin', password: ADMIN_PASSWORD });
  ok(r.status === 200, 'Administrator sign-in', 'status ' + r.status);

  /* Two Listening items with audio + one Writing item: enough for the clock, replays and recording */
  for (let i = 0; i < 2; i++) {
    r = await admin.req('POST', '/api/admin/questions', {
      familyId: 'vpet', skill: 'listening', level: 'B1', type: 'mcq', part: 'F',
      prompt: 'Engine test listening item ' + i + ' — pick the natural reply.',
      /* THREE options, because Part F shows three: "You will see three possible
         answers". This fixture had four, which is the same fault the bank editor
         had — and it went unnoticed here for the same reason it did there,
         because nothing refused it. readQuestion() does now. */
      options: ['Yes, of course.', 'It is blue.', 'At six.'],
      answer: 'Yes, of course.'
    });
    ok(r.status === 201, 'Creates listening item ' + (i + 1), 'status ' + r.status);
    made.push(r.data.id);
    const up = await admin.req('POST', '/api/admin/questions/' + r.data.id + '/audio', fakeMp3(),
      { 'Content-Type': 'audio/mpeg' });
    ok(up.status === 201 || up.status === 200, 'Attaches an MP3 to listening item ' + (i + 1), 'status ' + up.status);
  }
  r = await admin.req('POST', '/api/admin/questions', {
    familyId: 'vpet', skill: 'speaking', level: 'B1', type: 'speaking', part: 'I',
    prompt: 'Engine test speaking item — respond to the situation.'
  });
  ok(r.status === 201, 'Creates the speaking item', 'status ' + r.status);
  speakQ = r.data.id;

  r = await admin.req('POST', '/api/admin/tests', {
    familyId: 'vpet', title: 'Engine test paper', level: 'B1', durationMin: 10
  });
  testId = r.data.id;
  ok(!!testId, 'Creates the test paper', String(testId));

  /* The Listening part has a 1-minute clock; the Speaking part is 0 minutes = untimed */
  r = await admin.req('POST', '/api/admin/tests/' + testId + '/sections', {
    name: 'Part F - Response Selection', skill: 'listening', type: 'Multiple choice', minutes: 1, part: 'F'
  });
  const secListen = r.data.id;
  r = await admin.req('POST', '/api/admin/tests/' + testId + '/sections', {
    name: 'Part I - Speaking Situations', skill: 'speaking', type: 'Recording', minutes: 0, part: 'I'
  });
  const secSpeak = r.data.id;
  await admin.req('POST', '/api/admin/sections/' + secListen + '/items', { questionIds: made });
  await admin.req('POST', '/api/admin/sections/' + secSpeak + '/items', { questionIds: [speakQ] });
  r = await admin.req('POST', '/api/admin/tests/' + testId + '/status', { status: 'published' });
  ok(r.status === 200, 'Publishes the test paper', JSON.stringify(r.data));

  /* ---------- Starting a sitting ---------- */
  head('Starting a sitting');
  r = await sit(student, testId);
  ok(r.status === 200 && r.data.attempt, 'A code opens a sitting', JSON.stringify(r.data).slice(0, 120));
  const code = r.code;
  const att = r.data.attempt;
  const attemptId = att.id;

  ok(att.parts.length === 2, 'The sitting has both parts', 'saw ' + att.parts.length);
  const pF = att.parts.find(p => p.part === 'F');
  const pI = att.parts.find(p => p.part === 'I');
  ok(!!pF && !!pI, 'Both parts carry their own letter');
  ok(pF.items.length === 2, 'Part F holds its 2 items', String(pF.items.length));

  /* Answers must never go out — the easiest thing to leak and the most damaging
     if it does. */
  const raw = JSON.stringify(att);
  ok(!/"answer":"Yes, of course\."/.test(raw), 'The correct answer is NOT in what the browser receives');
  ok(!/explanation/.test(raw), 'Nor is the explanation');
  ok(pF.items.every(i => Array.isArray(i.options) && i.options.length === 3),
    'The options are still sent, all three of them (they have to be rendered)',
    JSON.stringify(pF.items.map(i => (i.options || []).length)));

  r = await student.req('POST', '/api/code/enter', { code });
  const resumed = await student.req('GET', '/api/attempts/current');
  ok(r.status === 200 && resumed.data.attempt.id === attemptId,
    'Entering the same code again resumes the sitting rather than starting a new one', JSON.stringify(r.data));

  /* ---------- The per-part clock ---------- */
  head('The per-part clock');
  r = await student.req('POST', '/api/attempts/' + attemptId + '/parts/' + secSpeak + '/start');
  ok(r.status === 409, 'The second part cannot be entered before the first is done', 'status ' + r.status);
  r = await student.req('PATCH', '/api/attempts/' + attemptId + '/answers',
    { answers: [{ questionId: made[0], answer: 'Yes, of course.' }] });
  ok(r.data.rejected.length === 1 && r.data.rejected[0].reason === 'part-closed',
    'No answer can be saved before entering the part', JSON.stringify(r.data));

  r = await student.req('POST', '/api/attempts/' + attemptId + '/parts/' + secListen + '/start');
  ok(r.status === 200 && r.data.secondsLeft > 0 && r.data.secondsLeft <= 60,
    'Entering part F starts a clock of exactly the declared minutes', JSON.stringify(r.data));
  const firstEnds = r.data.endsAt;

  r = await student.req('POST', '/api/attempts/' + attemptId + '/parts/' + secListen + '/start');
  ok(r.data.endsAt === firstEnds, 'Re-entering an open part does NOT grant a fresh clock', r.data.endsAt);

  r = await student.req('PATCH', '/api/attempts/' + attemptId + '/answers',
    { answers: [{ questionId: made[0], answer: 'Yes, of course.' }] });
  ok(r.data.saved.length === 1 && !r.data.rejected.length, 'An open part accepts answers',
    JSON.stringify(r.data));

  r = await student.req('PATCH', '/api/attempts/' + attemptId + '/answers',
    { answers: [{ questionId: speakQ, answer: 'writing into a part not yet entered' }] });
  ok(r.data.rejected.length === 1, 'Nothing can be written into a part not yet entered', JSON.stringify(r.data));

  r = await student.req('PATCH', '/api/attempts/' + attemptId + '/answers',
    { answers: [{ questionId: 999999, answer: 'an item outside this sitting' }] });
  ok(r.data.rejected.length === 1 && r.data.rejected[0].reason === 'not-in-attempt',
    'Nothing can be written for an item outside the sitting', JSON.stringify(r.data));

  /* ---------- Plays: counted on the server ---------- */
  head('Play count');

  /* How many plays this part gets comes from the blueprint, not from a number
     written here. It used to assert two, which was the platform's own default;
     the guide gives one - "You will hear the sentence only once" - and an
     assertion that hardcodes the old answer is an assertion that argues against
     the fix. The fixture paper is Part F, so it is Part F's allowance that is
     under test. */
  const { sectionOfPart } = await import('../server/data/exam-formats.js').then(m => m.default || m);
  const PLAYS = sectionOfPart('vpet', 'F').plays;
  ok(PLAYS >= 1, 'The blueprint says how many times part F plays', String(PLAYS));

  const listenOnce = () => student.req('GET', '/api/attempts/' + attemptId + '/items/' + made[0] + '/audio');

  for (let n = 1; n <= PLAYS; n++) {
    r = await listenOnce();
    ok(r.status === 200 && r.data.length > 0, 'Play ' + n + ' of ' + PLAYS + ' returns the file', 'status ' + r.status);
    ok(r.headers.get('x-replays-left') === String(PLAYS - n),
      'After play ' + n + ' the server says ' + (PLAYS - n) + ' left', r.headers.get('x-replays-left'));
    if (n === 1) {
      ok((r.headers.get('cache-control') || '').includes('no-store'),
        'Exam audio is never cached', r.headers.get('cache-control'));
    }
  }

  r = await listenOnce();
  ok(r.status === 429, 'One play past the allowance the server refuses, independent of the browser',
    'status ' + r.status);

  r = await student.req('GET', '/api/attempts/' + attemptId);
  const partF = r.data.attempt.parts.find(p => p.part === 'F');
  const itemAfter = partF.items.find(i => i.questionId === made[0]);
  ok(itemAfter.replaysLeft === 0, 'The returned state reports no plays left', String(itemAfter.replaysLeft));
  ok(partF.plays === PLAYS, 'The part tells the browser its play allowance', String(partF.plays));

  /* Closing a part early: the same partOpen() guards the out-of-time case too, so
     this exercises that path directly without waiting out a real minute on every
     CI run. */
  r = await student.req('POST', '/api/attempts/' + attemptId + '/parts/' + secListen + '/close');
  ok(r.status === 200 && r.data.closedAt, 'Part F closes early', JSON.stringify(r.data));
  r = await student.req('PATCH', '/api/attempts/' + attemptId + '/answers',
    { answers: [{ questionId: made[1], answer: 'written after the part closed' }] });
  ok(r.data.rejected.length === 1 && r.data.rejected[0].reason === 'part-closed',
    'A closed part accepts no further answers', JSON.stringify(r.data));
  r = await student.req('GET', '/api/attempts/' + attemptId + '/items/' + made[1] + '/audio');
  ok(r.status === 403, 'A closed part cannot be listened to any more', 'status ' + r.status);
  r = await student.req('POST', '/api/attempts/' + attemptId + '/parts/' + secListen + '/start');
  ok(r.status === 400, 'A closed part cannot be reopened', 'status ' + r.status);

  /* ---------- Recording an answer ---------- */
  head('Recording an answer');
  r = await student.req('POST', '/api/attempts/' + attemptId + '/items/' + speakQ + '/recording',
    fakeWebm(), { 'Content-Type': 'audio/webm' });
  ok(r.status === 403, 'No recording before entering the Speaking part', 'status ' + r.status);

  await student.req('POST', '/api/attempts/' + attemptId + '/parts/' + secSpeak + '/start');
  r = await student.req('POST', '/api/attempts/' + attemptId + '/items/' + speakQ + '/recording',
    fakeWebm(), { 'Content-Type': 'audio/webm' });
  ok(r.status === 201, 'A browser WebM recording is stored', JSON.stringify(r.data));

  r = await student.req('POST', '/api/attempts/' + attemptId + '/items/' + speakQ + '/recording',
    new Uint8Array(Buffer.from('MZ\x90\x00 not audio at all')), { 'Content-Type': 'audio/webm' });
  ok(r.status === 400, 'A file merely claiming to be audio is refused on content, not on its claim', 'status ' + r.status);

  r = await student.req('GET', '/api/attempts/' + attemptId);
  const spoken = r.data.attempt.parts.find(p => p.part === 'I').items[0];
  ok(spoken.hasRecording === true, 'The state records that a recording exists');

  /* ---------- Handing in ---------- */
  head('Handing in');
  r = await student.req('POST', '/api/attempts/' + attemptId + '/submit');
  ok(r.status === 200 && r.data.ok, 'The paper is handed in', JSON.stringify(r.data));
  ok(r.data.total === 3, 'The total item count is right', String(r.data.total));
  ok(r.data.answered === 2, 'The answered count is right', String(r.data.answered));

  r = await student.req('PATCH', '/api/attempts/' + attemptId + '/answers',
    { answers: [{ questionId: made[1], answer: 'edited after handing in' }] });
  ok(r.status === 400, 'Once handed in, answers cannot be edited', 'status ' + r.status);

  r = await student.req('POST', '/api/attempts/' + attemptId + '/submit');
  ok(r.status === 200 && r.data.alreadySubmitted, 'Handing in twice creates no broken sitting', JSON.stringify(r.data));

  r = await student.req('GET', '/api/attempts/current');
  ok(r.data.attempt === null, 'Once handed in there is no paper in progress');

  /* ---------- A paper handed in with nothing on it ----------
     Reported from the product: a blank answer came back as 4 out of 10. That
     particular one was server/rubric.js applying its under-length rule as a
     cap of 4 where a floor of zero belonged. It is fixed there and covered by
     scripts/test-rubric.mjs, but a unit test on the rubric is not the promise
     a learner cares about. The promise is END TO END: hand in nothing, get
     nothing. So this sits a whole paper, answers not one item, and reads the
     marks back out of the database the result screen reads them from. */
  head('A paper with nothing written on it scores nothing');

  const blankSit = await sit(student, testId);
  if (blankSit.status === 200) {
    const blankId = blankSit.data.attempt.id;
    const handed = await student.req('POST', '/api/attempts/' + blankId + '/submit');
    ok(handed.status === 200, 'An untouched paper can still be handed in', String(handed.status));
    ok(handed.data.answered === 0, 'With nothing answered', String(handed.data.answered));

    const marks = await q.all(
      'SELECT question_id, earned, max_score, mark_note FROM attempt_answers WHERE attempt_id = ?', blankId);
    const scored = marks.filter(m => m.earned !== null);
    ok(scored.every(m => m.earned === 0),
      'Every item that was marked at all scored zero, not a cap and not a prior',
      JSON.stringify(scored.map(m => m.earned)));

    const skills = await q.all(
      'SELECT skill, raw_earned, scaled, pending FROM attempt_scores WHERE attempt_id = ?', blankId);
    const settled = skills.filter(s => !s.pending);
    ok(settled.length > 0, 'At least one skill came back settled rather than pending',
      JSON.stringify(skills.map(s => s.skill + ':' + (s.pending ? 'pending' : s.scaled))));
    ok(settled.every(s => s.raw_earned === 0),
      'And nothing was earned on any of them', JSON.stringify(settled.map(s => s.raw_earned)));
    /* The number the learner actually sees. 4.0 here would be the reported bug
       arriving by a different road. */
    ok(settled.every(s => s.scaled === 0),
      'So every settled skill reads 0.0 out of ten on the result screen',
      JSON.stringify(settled.map(s => s.skill + '=' + s.scaled)));
  } else {
    ok(false, 'A second sitting can be started for the blank-paper check', String(blankSit.status));
  }

  /* ---------- Somebody else's sitting ---------- */
  head('Sitting permissions');
  const other = client();
  await sit(other, testId);
  r = await other.req('GET', '/api/attempts/' + attemptId);
  ok(r.status === 404, 'Another person\'s sitting is not visible (404, not 403)', 'status ' + r.status);

  /* ---------- Marking ---------- */
  head('Marking');
  const scores = await q.all('SELECT skill, raw_earned, raw_max, scaled, pending FROM attempt_scores WHERE attempt_id = ?', attemptId);
  const listen = scores.find(x => x.skill === 'listening');
  /* The test paper: 2 Listening multiple-choice items, 1 answered correctly above.
     The blank one still counts in the denominator. */
  ok(listen && listen.raw_max === 2 && listen.raw_earned === 1, 'Marks 1 of 2 Listening items, the blank one included', JSON.stringify(listen));
  ok(listen && listen.scaled === 5, 'Linear conversion 1/2 → 5.0 on a scale of 10', String(listen && listen.scaled));
  const speak = scores.find(x => x.skill === 'speaking');
  ok(speak && !!speak.pending, 'Speaking is left pending rather than scored zero', JSON.stringify(speak));
  const overall = scores.find(x => x.skill === 'overall');
  ok(!overall || !!overall.pending, 'With fewer than four skills marked there is no overall score', JSON.stringify(overall));

  /* ---------- The exam runner really drives the engine ---------- */
  head('The exam runner');
  /* The backend is thoroughly checked above; this part asks one question: does the
     screen really drive that engine, or only draw something that looks like it. */
  const browser = await launchChromium({ args: ['--no-sandbox'] });
  try {
    const ctx = await browser.newContext();
    const uiErrors = [];
    ctx.on('weberror', e => uiErrors.push(String(e.error())));
    const page = await ctx.newPage();
    await enterCode(ctx, BASE, (await codeFor(testId)).code);
    await page.goto(BASE + '/prep/lam-bai/', { waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    ok(await page.locator('#runner').isVisible(), 'The runner opens on the sitting');
    ok((await page.locator('#ex-parts .chip').count()) === 2,
      'Both parts are shown', String(await page.locator('#ex-parts .chip').count()));

    /* Before entering a part there are no items — exactly as the server dictates */
    ok((await page.locator('[data-answer]').count()) === 0, 'No items before entering a part');
    await page.click('#ex-enter');
    await page.waitForTimeout(900);
    ok(await page.locator('#ex-part article').count() === 1 && /1\/2/.test(await page.textContent('#ex-part')),
      'Entering part F shows the first of its two items');
    ok(!/^ABC$/.test((await page.locator('#ex-part label').allTextContents()).join('')),
      'Replies nobody has recorded are still shown in words');
    const clock = (await page.locator('#ex-clock-text').textContent()).trim();
    ok(/^\d+:\d\d$/.test(clock), 'The clock is running on screen', clock);

    /* Answer one item and wait for autosave — there is no Save button, so if this
       stays silent the candidate cannot tell whether their work was kept. */
    await page.locator('[data-answer]').first().check();
    await page.waitForTimeout(1900);
    ok((await page.locator('#ex-saved').textContent()).trim() === 'Saved',
      'Autosaves and says so', (await page.locator('#ex-saved').textContent()).trim());

    /* Listening: one click must drop the remaining count, following the server */
    const first = async () => (await (await ctx.request.get(BASE + '/api/attempts/current')).json()).attempt.parts[0].items[0];
    const before = await first();
    await page.click('[data-pace-play]');
    await page.waitForTimeout(1200);
    const after = await first();
    ok(after.replaysLeft === before.replaysLeft - 1, 'Pressing Play spends a play on the server',
      before.replaysLeft + ' → ' + after.replaysLeft);

    /* Reload the page: the paper in progress must come back intact */
    await page.reload({ waitUntil: 'networkidle' });
    await page.waitForTimeout(900);
    ok(await page.locator('#runner').isVisible(), 'Reloading returns to the paper in progress');
    ok(after.answer && (await first()).answer === after.answer && /2\/2/.test(await page.textContent('#ex-part')),
      'A saved answer survives the reload, and the screen opens on the next item');

    /* Hand in through the interface */
    await page.click('#ex-submit');
    await page.waitForTimeout(400);
    ok(await page.locator('#submit-modal.show').count() === 1, 'It asks before handing in');
    await page.click('#sm-go');
    await page.waitForURL(u => u.pathname === '/prep/ket-qua/', { timeout: 10000 }).catch(() => {});
    ok(new URL(page.url()).pathname === '/prep/ket-qua/', 'Handing in opens the report', page.url());

    ok(uiErrors.length === 0, 'No JavaScript errors on the runner', uiErrors.join(' | '));
    await ctx.close();

    /* ---- The way in for a real candidate: a code typed on the home page ---- */
    head('Entering an exam code');
    const issued = await issueCode(BASE, { level: 1, name: 'Engine test candidate' });
    const ctx3 = await browser.newContext();
    const errs3 = [];
    ctx3.on('weberror', e => errs3.push(String(e.error())));
    const page3 = await ctx3.newPage();
    await page3.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page3.fill('#code', 'ZZZZ-ZZZZ-ZZZZ');
    await page3.click('#code-go');
    await page3.waitForTimeout(800);
    ok(/không đúng/i.test(await page3.locator('#code-err').innerText()), 'A wrong code is refused on the page, in words',
      await page3.locator('#code-err').innerText());
    await page3.fill('#code', issued.code.toLowerCase());
    await page3.click('#code-go');
    await page3.waitForURL(u => u.pathname === '/prep/lam-bai/', { timeout: 10000 }).catch(() => {});
    await page3.waitForTimeout(900);
    ok(new URL(page3.url()).pathname === '/prep/lam-bai/', 'A good code goes straight into the exam', page3.url());
    ok(await page3.locator('#runner').isVisible(), 'and the runner opens the Level 1 paper');
    await page3.click('#ex-submit');
    await page3.waitForTimeout(400);
    await page3.click('#sm-go');
    await page3.waitForURL(u => u.pathname === '/prep/ket-qua/', { timeout: 10000 }).catch(() => {});
    ok(page3.url().includes('/prep/ket-qua/?tin=' + issued.tin), 'Handing in lands on the report for its TIN', page3.url());
    await page3.waitForTimeout(800);
    ok(await page3.locator('#report').innerText().then(t => t.includes(issued.tin)), 'and the report shows the TIN');
    /* Single use: entering the same code again shows the result, never a new sitting. */
    await page3.goto(BASE + '/', { waitUntil: 'networkidle' });
    await page3.fill('#code', issued.code);
    await page3.click('#code-go');
    await page3.waitForURL(u => u.pathname === '/prep/ket-qua/', { timeout: 10000 }).catch(() => {});
    ok(page3.url().includes('tin=' + issued.tin), 'The same code again opens the report, not a second sitting', page3.url());
    ok(errs3.length === 0, 'No JavaScript errors on the way in', errs3.join(' | '));
    await ctx3.close();
  } finally {
    await browser.close();
  }

} catch (e) {
  fail++;
  console.log('✗ Unexpected error: ' + (e && e.stack ? e.stack : e));
} finally {
  /* ---------- Cleaning up ----------
     In `finally`, because it used to sit at the end of the `try`: one failed
     assertion anywhere above and the fixture stayed behind. And archived rather
     than deleted, because by now the paper has attempts against it — DELETE
     trips the foreign key and leaves a published "Engine test paper" sitting in
     the student catalogue next to the real one, which is exactly what was found
     there. Archiving takes it out of the catalogue and keeps the sittings it
     already owns. */
  if (testId) {
    const r = await admin.req('POST', '/api/admin/tests/' + testId + '/status', { status: 'archived' });
    ok(r.status === 200, 'The fixture paper leaves the catalogue when the suite ends', 'status ' + r.status);
    await admin.req('DELETE', '/api/admin/tests/' + testId);   // succeeds only if nothing sat it
  }
  for (const id of made.concat(speakQ ? [speakQ] : [])) {
    await admin.req('POST', '/api/admin/questions/' + id + '/status', { status: 'retired' });
  }
}

console.log('\n' + (pass + fail ? pass + '/' + (pass + fail) + ' checks passed' : 'no checks ran'));
if (fail) process.exit(1);
