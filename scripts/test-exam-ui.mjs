/**
 * The exam screen, driven by a real browser.
 *
 * Run with the server up: node scripts/test-exam-ui.mjs
 *
 * Everything else that tests the exam tests the API: a sitting opens, an answer
 * saves, a clock expires. None of that can see the thing this file is about -
 * what a candidate is looking at, and when. Part B is the case that made this
 * necessary. The API is identical whether the passage is on the screen or gone;
 * the difference between a memory task and a copying task lives entirely in the
 * browser, and only a browser can tell them apart.
 *
 * Kept separate from scripts/audit.mjs, which sweeps every page for overflow and
 * contrast. This one drives one screen through a sequence and asserts what it
 * shows at each step.
 */
import { launchChromium } from './_browser.mjs';
import { issueCode, enterCode } from './_code.mjs';

const BASE = process.env.BASE_URL || 'http://localhost:3000';
let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++; console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + detail));
};
const head = t => console.log('\n\x1b[1m== ' + t + ' ==\x1b[0m');

const browser = await launchChromium({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, permissions: ['microphone'] });
const page = await ctx.newPage();
const errs = [];
page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
page.on('pageerror', e => errs.push('PAGEERROR ' + e.message));

try {
  head('Part B: the passage goes away');

  /* A sitting of its own, opened the way a candidate opens one: a fresh Level 1
     code (paper vpet-b1-01) entered on the home page. Reusing whatever sitting
     happens to be open would make this test depend on the suite before it. */
  const { code } = await issueCode(BASE, { level: 1, name: 'Exam UI test' });
  const made = await enterCode(ctx, BASE, code);
  ok(!!(made && made.attemptId), 'A sitting opens', JSON.stringify(made).slice(0, 140));

  await page.goto(BASE + '/prep/lam-bai/', { waitUntil: 'networkidle' });
  await page.locator('button', { hasText: /Part B/ }).first().click();
  await page.waitForTimeout(400);

  /* The rule has to be stated BEFORE the clock starts. By the time a candidate
     could discover that the passage disappears, it has disappeared. */
  const startText = await page.textContent('#ex-part');
  ok(/seconds to read it/.test(startText || ''),
    'The start screen says the passage disappears', (startText || '').slice(0, 180));

  await page.click('#ex-enter');
  await page.waitForTimeout(800);

  ok(await page.locator('[data-pace-left]').count() === 1,
    'The item has a clock of its own, not just the part');
  ok(/Read and remember/.test(await page.textContent('#ex-part') || ''),
    'It opens in the reading phase');

  const passage = (await page.textContent('#ex-part') || '')
    .replace(/[\s\S]*Read and remember/, '')
    .replace(/The passage disappears[\s\S]*/, '').trim();
  ok(passage.length > 40, 'The passage is on screen while reading', passage.slice(0, 80));
  ok(await page.locator('#ex-part textarea').count() === 0,
    'And there is nowhere to write yet - reading is reading');

  /* Wind the item clock rather than wait thirty real seconds. The transition is
     what is under test, not setTimeout. */
  await page.evaluate(() => { PrepRunner.pace.endsAt = Date.now(); });
  await page.waitForTimeout(700);

  const after = await page.textContent('#ex-part') || '';
  ok(/own words/.test(after), 'It moves on to the writing phase', after.slice(0, 140));
  ok(await page.locator('#ex-part textarea').count() === 1, 'And now there is somewhere to write');

  /* The check the whole change exists for. Long words only: "the" and "a" occur
     in the surrounding furniture and would match no matter what. */
  const words = passage.split(/\s+/).filter(w => w.length > 5).slice(0, 6);
  ok(words.length >= 3, 'The passage has enough distinctive words to look for', words.join(' '));
  ok(words.filter(w => after.includes(w)).length === 0,
    'The passage is gone from the screen',
    'still there: ' + JSON.stringify(words.filter(w => after.includes(w))));
  /* Removed, not hidden. A class that hides it leaves it in the page for anyone
     who opens the inspector, which is most of the way to not having done this. */
  const html = await page.innerHTML('#ex-part');
  ok(words.filter(w => html.includes(w)).length === 0,
    'And gone from the markup, not merely hidden by a class');

  /* One passage at a time: the other two must not be reachable either. */
  ok(await page.locator('#ex-part article').count() === 1,
    'Only one passage is on the page at all',
    String(await page.locator('#ex-part article').count()));
  ok(errs.length === 0, 'Part B raised no console errors', JSON.stringify(errs).slice(0, 240));

  /* The candidate runs a spoken item: Play, Record, Stop, Next. Real sound and a
     fake microphone, because a sitting was lost to exactly what a mocked player
     cannot show - a screen that moved on in silence. */
  const open = async letter => {
    await page.goto(BASE + '/prep/lam-bai/', { waitUntil: 'networkidle' });
    await page.locator('button', { hasText: new RegExp('Part ' + letter) }).first().click();
    await page.waitForSelector('#ex-enter');
    const text = await page.textContent('#ex-part') || '';
    await page.click('#ex-enter');
    await page.waitForSelector('#ex-next');
    return text;
  };
  const phase = (want, ms) => page.waitForFunction(w => PrepRunner.pace && PrepRunner.pace.phase === w, want, { timeout: ms || 60000 });
  const part = async letter => (await (await ctx.request.get(BASE + '/api/attempts/' + made.attemptId)).json())
    .attempt.parts.find(p => p.part === letter);
  const asked = [];
  page.on('dialog', d => { asked.push(d.message()); d.dismiss(); });

  head('Part H: Play, Record, Stop, Next');

  const hStart = await open('H');
  ok(/10 items, one after another/.test(hStart), 'The start screen says how many items there are', hStart.slice(0, 200));
  ok(/Press Play/.test(hStart) && /Press Record/.test(hStart) && /Press Stop/.test(hStart), 'and which buttons to press');

  await page.waitForTimeout(700);
  ok((await part('H')).items[0].replaysLeft === 1, 'Nothing plays until Play is pressed');
  await page.route('**/items/*/audio', r => r.abort());
  await page.click('[data-pace-play]');
  await page.waitForFunction(() => /did not load/.test(document.querySelector('[data-play-state]').textContent));
  ok(await page.isEnabled('[data-pace-play]'), 'A recording that does not load can be played again');
  await page.unroute('**/items/*/audio');

  /* The browser refusing to sound must not cost the one play. */
  await page.evaluate(() => { window.__play = Audio.prototype.play; HTMLMediaElement.prototype.play = () => Promise.reject(new Error('no')); });
  await page.click('[data-pace-play]');
  await page.waitForFunction(() => /No sound/.test(document.querySelector('[data-play-state]').textContent));
  ok(true, 'A play the browser refuses says so instead of moving on in silence');
  await page.evaluate(() => { HTMLMediaElement.prototype.play = window.__play; });
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(true, 'and the next press plays it through');

  ok(await page.locator('[data-rec]').textContent().then(t => /Record/.test(t)), 'Then there is a Record button');
  await page.waitForTimeout(600);
  ok(!await page.evaluate(() => !!PrepRunner._rec), 'The microphone stays shut until it is pressed');
  await page.click('#ex-next');
  ok(asked.length === 1 && await page.evaluate(() => PrepRunner.pace.index) === 0,
    'Next without a recording asks first, and staying stays', JSON.stringify(asked));

  await page.click('[data-rec]');
  await page.waitForFunction(() => /Stop/.test(document.querySelector('[data-rec]').textContent));
  await page.waitForTimeout(1200);
  await page.click('[data-rec]');
  await page.waitForFunction(() => /saved/.test(document.querySelector('[data-rec-state]').textContent));
  ok((await part('H')).items[0].hasRecording, 'Stop saves the answer without waiting for the clock');
  await page.click('#ex-next');
  await page.waitForFunction(() => PrepRunner.pace.index === 1 && PrepRunner.pace.phase === 'listen');
  ok(asked.length === 1, 'Next then goes on without a question');

  await page.click('[data-pace-play]');
  await phase('answer');
  await page.click('[data-rec]');
  await page.waitForFunction(() => !!PrepRunner._rec);
  await page.waitForTimeout(800);
  await page.click('#ex-next');
  await page.waitForFunction(() => PrepRunner.pace.index === 2);
  ok((await part('H')).items[1].hasRecording, 'Next while still recording keeps the recording');

  const before = await page.evaluate(() => document.querySelector('#ex-clock-text').textContent);
  const real = (await part('H')).secondsLeft;
  const [m, sec] = before.split(':').map(Number);
  ok(Math.abs(m * 60 + sec - real) <= 2, 'The part clock does not jump back at each item', before + ' against ' + real + 's');

  /* A muted headset gives a live, silent track and no error. */
  await page.evaluate(() => {
    window.__gum = navigator.mediaDevices.getUserMedia;
    navigator.mediaDevices.getUserMedia = async () => new AudioContext().createMediaStreamDestination().stream;
  });
  await page.click('[data-pace-play]');
  await phase('answer');
  const recText = () => page.textContent('[data-rec-state]');
  await page.click('[data-rec]');
  await page.waitForFunction(() => /cannot hear/.test(document.querySelector('[data-rec-state]').textContent), null, { timeout: 8000 });
  ok(true, 'A silent microphone is pointed out while recording');
  await page.click('[data-rec]');
  await page.waitForFunction(() => /heard nothing/.test(document.querySelector('[data-rec-state]').textContent));
  ok(await page.isEnabled('[data-rec]'), 'and the silent answer can be recorded again', await recText());
  await page.evaluate(() => { navigator.mediaDevices.getUserMedia = window.__gum; });
  await page.click('[data-rec]');
  await page.waitForFunction(() => !!PrepRunner._rec);
  await page.waitForTimeout(2500);
  await page.click('[data-rec]');
  await page.waitForFunction(() => /saved/.test(document.querySelector('[data-rec-state]').textContent));
  ok(!await page.isEnabled('[data-rec]'), 'A take with sound is saved, and is the one take');

  head('Part G: the questions are there before the passage plays');
  await open('G');
  ok(await page.locator('#ex-part ol li').count() === 3, 'All three questions of the passage are listed',
    String(await page.locator('#ex-part ol li').count()));
  ok(await page.locator('#ex-part ol li.font-bold').count() === 1, 'and the one being asked stands out');

  /* A reload mid-part used to fetch the question twice and open the microphone
     over it. Eight times speed: the order is under test, not the listening. */
  const got = [];
  page.on('response', r => { if (/\/(question-)?audio$/.test(r.url())) got.push(r.url().split('/').pop() + ' ' + r.status()); });
  const fast = () => page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { this.playbackRate = 8; return play.call(this); };
  });
  await fast();
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(got.join() === 'audio 200,question-audio 200', 'Play gives the passage, then the question, once each', got.join());
  got.length = 0;
  await page.reload({ waitUntil: 'networkidle' });
  await page.locator('button', { hasText: /Part G/ }).first().click();
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(got.join() === 'audio 429,question-audio 429' && /already been played/.test(await page.textContent('#ex-part')),
    'After a reload what was played is not played again, and the screen says so', got.join());

  head('Part I: two situations, and the first does not end the part');
  const iStart = await open('I');
  ok(/2 items, one after another/.test(iStart), 'The start screen says there are two', iStart.slice(0, 160));
  ok(/1\/2/.test(await page.textContent('#ex-part')) && /Next item/.test(await page.textContent('#ex-next')),
    'The first one says 1/2 and leads to the next');
  await page.click('[data-pace-ready]');
  await phase('answer');
  await page.click('[data-rec]');
  await page.waitForFunction(() => !!PrepRunner._rec);
  await page.waitForTimeout(800);
  /* The clock running out mid-sentence is still an answer. */
  await page.evaluate(() => { PrepRunner.part(PrepRunner.activeSection).clockEnds = Date.now(); });
  await page.waitForFunction(() => !PrepRunner._rec);
  await page.waitForTimeout(800);
  ok((await part('I')).items[0].hasRecording, 'Speech cut off by the part clock is saved');

  ok(errs.filter(e => !/ERR_FAILED|429/.test(e)).length === 0, 'No console errors', JSON.stringify(errs).slice(0, 240));
} catch (e) {
  fail++;
  console.log('\n✗ The suite threw: ' + (e && e.stack ? e.stack : e));
} finally {
  await browser.close();
}

console.log(`\n${fail ? '\x1b[31m' : '\x1b[32m'}${pass} passed, ${fail} failed\x1b[0m`);
process.exit(fail ? 1 : 0);
