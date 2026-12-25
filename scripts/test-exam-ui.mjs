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
import { postWithCsrf } from './_csrf.mjs';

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

  const state = async () => (await (await ctx.request.get(BASE + '/api/attempts/' + made.attemptId)).json()).attempt;
  const part = async letter => (await state()).parts.find(p => p.part === letter);
  const post = (sec, what) => postWithCsrf(ctx, BASE, '/api/attempts/' + made.attemptId + '/parts/' + sec + '/' + what, {});
  /* The parts run in order, so everything before this one is closed first. */
  const goTo = async letter => {
    for (const p of (await state()).parts) if (p.part < letter && !p.closedAt) await post(p.sectionId, 'close');
    await page.goto(BASE + '/prep/lam-bai/', { waitUntil: 'networkidle' });
    await page.waitForSelector('#ex-enter');
  };

  const early = await post((await part('B')).sectionId, 'start');
  ok(early.status() === 409, 'Part B cannot be entered before Part A is done', String(early.status()));
  await goTo('B');
  ok(await page.locator('#ex-parts button').count() === 0
    && /Part B/.test(await page.textContent('#ex-parts [aria-current="step"]')),
    'The parts are a progress line, not a menu');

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
    await goTo(letter);
    const text = await page.textContent('#ex-part') || '';
    await page.click('#ex-enter');
    await page.waitForSelector('#ex-next');
    return text;
  };
  const phase = (want, ms) => page.waitForFunction(w => PrepRunner.pace && PrepRunner.pace.phase === w, want, { timeout: ms || 60000 });
  const asked = [];
  /* Eight times speed: the order is under test, not the listening. */
  const fast = () => page.evaluate(() => {
    const play = HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play = function () { this.playbackRate = 8; return play.call(this); };
  });
  page.on('dialog', d => { asked.push(d.message()); d.dismiss(); });

  head('Part C: one passage, its two questions, three minutes');
  const cStart = await open('C');
  ok(/3 minutes for each passage/.test(cStart.replace(/\s+/g, ' ')) && /Example/.test(cStart),
    'The start screen says the pace and shows an example', cStart.slice(0, 300));
  const c = (await part('C')).items;
  ok(await page.locator('#ex-part input[type=radio]').count() === 8 && /1\/3/.test(await page.textContent('#ex-part')),
    'Two questions of four options are on screen, passage 1 of 3');
  const [text, one] = c[0].prompt.split(/\n\n(?=[^]*$)/);
  const shownC = await page.textContent('#ex-part');
  ok(shownC.split(text).length === 2 && shownC.includes(one) && c[1].prompt.startsWith(text),
    'The passage is printed once, above both questions');
  await page.locator('#ex-part input[type=radio]').first().check();
  await page.click('#ex-next');
  await page.waitForTimeout(400);
  ok(asked.length === 1 && await page.evaluate(() => PrepRunner.pace.index) === 0,
    'Leaving a question blank asks first', JSON.stringify(asked));
  await page.locator('#ex-part input[type=radio]').last().check();
  await page.click('#ex-next');
  await page.waitForFunction(() => PrepRunner.pace.index === 2);
  ok((await part('C')).items.slice(0, 2).every(i => i.answer), 'Both answers are saved, and the next passage follows');
  asked.length = 0;

  head('Part E: hear it, then type it');
  await open('E');
  ok(await page.locator('#ex-part input').count() === 0, 'There is nowhere to type while the sentence is still to be heard');
  await fast();
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(await page.locator('#ex-part input[data-answer]').count() === 1 && parseInt(await page.textContent('[data-pace-left]'), 10) >= 23,
    'Then the box is there, with twenty-five seconds');

  head('Part F: the replies are heard, not read');
  const fStart = await open('F');
  ok(/8 seconds to answer/.test(fStart.replace(/\s+/g, ' ')) && /not shown/.test(fStart), 'The start screen says so', fStart.slice(0, 300));
  const f = (await part('F')).items;
  ok(f.every(i => i.options.join('') === 'ABC' && i.hasAudio && i.hasQuestionAudio),
    'The server sends letters, and two recordings an item', JSON.stringify(f[0]));
  await page.locator('#ex-part input[type=radio]').nth(1).check();
  await fast();
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(await page.locator('#ex-part input[type=radio]').nth(1).isChecked(), 'A choice made while listening survives the end of the recording');
  const left = parseInt(await page.textContent('[data-pace-left]'), 10);
  ok(left <= 8 && left >= 6, 'Then the eight seconds run', String(left));
  await page.evaluate(() => { PrepRunner.pace.endsAt = Date.now(); });
  await page.waitForFunction(() => PrepRunner.pace.index === 1);
  ok((await part('F')).items[0].answer === 'B', 'Time running out saves the letter and goes on', (await part('F')).items[0].answer);
  asked.length = 0;

  head('Part G: the questions are there before the passage plays');
  await open('G');
  ok(await page.locator('#ex-part ol li').count() === 3, 'All three questions of the passage are listed',
    String(await page.locator('#ex-part ol li').count()));
  ok(await page.locator('#ex-part ol li.font-bold').count() === 1, 'and the one being asked stands out');

  /* A reload mid-part used to fetch the question twice and open the microphone
     over it. */
  const got = [];
  page.on('response', r => { if (/\/(question-)?audio$/.test(r.url())) got.push(r.url().split('/').pop() + ' ' + r.status()); });
  await fast();
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(got.join() === 'audio 200,question-audio 200', 'Play gives the passage, then the question, once each', got.join());
  got.length = 0;
  await page.reload({ waitUntil: 'networkidle' });
  await page.click('[data-pace-play]');
  await phase('answer');
  ok(got.join() === 'audio 429,question-audio 429' && /already been played/.test(await page.textContent('#ex-part')),
    'After a reload what was played is not played again, and the screen says so', got.join());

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

  head('Part I: two situations, and the first does not end the part');
  const iStart = await open('I');
  ok(/2 items, one after another/.test(iStart), 'The start screen says there are two', iStart.slice(0, 160));
  ok(/1\/2/.test(await page.textContent('#ex-part')) && /Next item/.test(await page.textContent('#ex-next')),
    'The first one says 1/2 and leads to the next');
  await page.click('[data-pace-play]');
  await phase('think');
  ok(true, 'The situation is read out, then there is time to think');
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
