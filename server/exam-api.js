/**
 * Exam engine — the sitting itself.
 *
 * This is the half of the engine that has to be right, because none of it can
 * be trusted to the browser:
 *
 *   · Timing is stamped and checked here. A client clock can be wound back,
 *     a tab can be frozen and resumed, a request can be replayed. The deadline
 *     for a part is written when the candidate enters it and every later write
 *     is measured against it.
 *   · Replays are counted here. A play counter in JavaScript is a suggestion;
 *     a candidate who opens the console has infinite listens to a dictation.
 *   · Items go out with the answer key stripped. Nothing on this router ever
 *     serialises `answer` or `explanation` — the mark comes later, server side.
 *
 * What is deliberately NOT here: marking. Scoring lives in its own pass
 * (docs/SCORING.md, tiers 1-3) and runs over the saved answers after submit, so
 * a marking change never needs the candidate to sit the test again.
 */
'use strict';

const express = require('express');
const { asyncRoutes } = require('./async-route');
const { q, nowISO } = require('./db');
const A = require('./auth');
const storage = require('./storage');
const { papers, recording } = require('./paper');
const errors = require('./error-log');
const marking = require('./marking');

const router = asyncRoutes(express.Router());

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max || 400) : '');
const int = (v, dflt) => (Number.isFinite(+v) ? Math.trunc(+v) : dflt);
const bad = (res, msg) => res.status(400).json({ error: msg });

/** How many times an audio item may be played when the blueprint says nothing. */
const DEFAULT_REPLAYS = 2;

const EXAM_FORMATS = require('./data/exam-formats');

/**
 * How many times THIS part's audio may be played.
 *
 * VPET plays each recording once: "You will hear the sentence only once" (Part E)
 * and "It will be spoken once" (Part J), with no replay control described for any
 * other part either. The blueprint carries the number per part; two remains the
 * fallback for a family that publishes no part table, where nothing is known.
 */
function playsFor(familyId, part) {
  if (!familyId || !part) return DEFAULT_REPLAYS;
  const sec = EXAM_FORMATS.sectionOfPart(familyId, part);
  return sec && sec.plays ? sec.plays : DEFAULT_REPLAYS;
}

/* Parts whose answer is spoken. They are paced for a different reason from
   Part B: not to take a stimulus away, but because a spoken answer has a
   beginning and an end that somebody has to be told about. */
/* G is here for the same reason as the rest: the answer is a recording, so the
   item needs a clock of its own and a microphone that opens by itself.

   It used to reach its shape by accident, and the accident was wrong. Only the
   FIRST question of a Part G group carried audio — the passage, played once for
   all three — so the paced flow gave that item a listening phase and gave the
   other two nothing to listen to and a speaking window straight away. That
   looked like the guide's "one passage, then three answers", and it was not:
   the guide says "There will be three questions about the passage", and those
   questions are ASKED. A candidate reading them off the screen instead is
   sitting a reading item with a listening item's name on it.

   Each question now carries its own recording in `question_audio_key`, so every
   item of the group has a listening phase: the first plays the passage and then
   its question, the other two play just theirs. */
const SPOKEN_PARTS = ['G', 'H', 'I', 'J'];

/**
 * How this part paces the items inside it, or null for a part without a letter.
 *
 * The exam shows one item at a time, each with its own clock, and never goes
 * back. Part C is the one that shows two: a passage and its two questions share
 * three minutes, so `step` is 2 there.
 *
 * The numbers come from the blueprint's timing table, the same one that decides
 * how long the part itself runs, so the two can never drift apart.
 *
 * The part's own clock stays authoritative and stays on the server. This paces
 * what a candidate SEES inside that window; it is not a second enforcement
 * layer, and it does not pretend to be one.
 */
function pacingFor(familyId, part) {
  const t = part && EXAM_FORMATS.vpetTiming()[part];
  if (!t || !EXAM_FORMATS.sectionOfPart(familyId, part)) return null;
  return {
    read: t.read || 0,
    think: t.think || 0,
    answer: t.answer || t.groupAnswer,
    group: t.group || 1,
    step: t.groupAnswer ? t.group : 1,
    spoken: SPOKEN_PARTS.includes(part)
  };
}

/* An mcq whose replies are recorded is one the candidate HEARS (Part F): the
   browser is given letters, never the words, and the words are what is stored
   and marked. */
const LETTERS = 'ABCDEFGH';
const optionsOf = it => JSON.parse(it.options_json || '[]');
const heardReplies = it => it.type === 'mcq' && !!it.question_audio_key;
const toLetter = (it, answer) => heardReplies(it) ? LETTERS[optionsOf(it).indexOf(answer)] || '' : answer;
const fromLetter = (it, answer) =>
  it && heardReplies(it) && answer.length === 1 ? optionsOf(it)[LETTERS.indexOf(answer)] || '' : answer;

/* Spoken answers are recorded in the browser and uploaded as bytes. Same
   ceiling and same raw-body approach as the admin MP3 upload: no multipart
   parser, so no new dependency. */
const answerAudioBody = express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '10mb' });

/* ------------------------------------------------------------------ *
 * Helpers
 * ------------------------------------------------------------------ */

/** The attempt, only if it belongs to the caller. Anything else is a 404: an
    attempt id that exists must not be distinguishable from one that does not. */
async function ownAttempt(req) {
  const id = int(req.params.id, 0);
  if (!id) return null;
  return await q.get(`SELECT a.*, c.tin FROM attempts a LEFT JOIN codes c ON c.id = a.code_id
                       WHERE a.id=? AND a.user_id=?`, id, req.user.id) || null;
}

/* The part a candidate may write in right now. The rule is in the statement that
   writes, so a request that is fine costs one trip to the database and nothing
   can change between the check and the write. When it touches no row, whyNot()
   reads what stood in the way. Parameters: openArgs(). */
const OPEN = `a.id=? AND a.user_id=? AND a.status='in_progress'
  AND ap.started_at IS NOT NULL AND ap.closed_at IS NULL AND (ap.ends_at IS NULL OR ap.ends_at > ?)`;
const openArgs = (req, graceMs) =>
  [int(req.params.id, 0), req.user.id, new Date(Date.now() - (graceMs || 0)).toISOString()];

/** Why a question could not be written to: { status, body }, or null if it can be. */
async function whyNot(req, questionId, graceMs) {
  const att = await ownAttempt(req);
  if (!att) return { status: 404, body: { error: 'No such sitting.' } };
  if (att.status !== 'in_progress') return { status: 403, body: { error: 'This sitting has been handed in.' } };
  const part = await q.get(
    `SELECT ap.* FROM section_items si JOIN attempt_parts ap ON ap.section_id = si.section_id AND ap.attempt_id=?
      WHERE si.question_id=?`, att.id, questionId);
  if (!part) return { status: 404, body: { error: 'That question is not part of this sitting.' } };
  if (!partOpen(part, graceMs)) return { status: 403, body: { error: 'Time is up for this part.' } };
  return null;
}

/** How long after the clock a recording may still arrive: it was spoken in time. */
const UPLOAD_GRACE_MS = 30e3;

/**
 * How long a part is open for, in SECONDS.
 *
 * `sections.seconds` when it is set, because that is the only column that can
 * hold what VPET actually allows - 25 seconds an item in Part A, 15 in Part F.
 * Rounded to minutes those become 30 and 0, and ten such roundings do not
 * cancel out. Falls back to minutes for a paper built before the column existed.
 *
 * Every item gets a little more: the exam's figure is arithmetic over sound and
 * answers alone, and here somebody also presses Play, Record, Stop and Next and
 * waits for a save. Without it the last answer of Part G did not fit.
 */
function partWindow(s) {
  const own = s.seconds > 0 ? s.seconds : Math.max(0, (s.minutes || 0) * 60);
  return own && own + s.items.length * (EXAM_FORMATS.BUTTON_SECONDS[s.part] || 0);
}

/** Seconds left in a part; null when it has no timer or has not started. */
function secondsLeft(row) {
  if (!row || !row.ends_at) return null;
  return Math.max(0, Math.round((new Date(row.ends_at) - new Date()) / 1000));
}

/** True when the part is open for writing right now. */
function partOpen(row, graceMs) {
  if (!row || !row.started_at || row.closed_at) return false;
  if (!row.ends_at) return true;                        // no timer declared
  return new Date(row.ends_at).getTime() + (graceMs || 0) > Date.now();
}

/**
 * The state a runner needs, with nothing it must not have.
 *
 * Items carry the prompt and the options but never the answer: the options of
 * a multiple-choice item are on screen anyway, the answer is what marks it.
 */
async function attemptState(att) {
  const [paper, parts, answers] = await Promise.all([
    papers(),
    q.all('SELECT * FROM attempt_parts WHERE attempt_id=?', att.id),
    q.all('SELECT * FROM attempt_answers WHERE attempt_id=?', att.id)
  ]);
  const test = paper.tests.get(att.test_id);
  const mine = new Map(parts.map(p => [Number(p.section_id), p]));
  const byQuestion = new Map(answers.map(a => [a.question_id, a]));

  return {
    id: att.id,
    testId: att.test_id,
    testTitle: test ? test.title : att.test_id,
    familyId: test ? test.family_id : null,
    status: att.status,
    startedAt: att.started_at,
    submittedAt: att.submitted_at,
    tin: att.tin || null,
    /* The parts it was opened with: a paper rebuilt since then has other ones. */
    parts: [...paper.sections.values()].filter(s => test && mine.has(Number(s.id))).map(s => {
      const p = mine.get(Number(s.id));
      const items = s.items;
      const open = partOpen(p);
      const letter = p.part || s.part;
      const plays = playsFor(test.family_id, letter);
      /* The floor the guide sets for this part's writing, so the browser can show
         a word count against it instead of leaving the candidate to guess. */
      const bp = letter ? EXAM_FORMATS.sectionOfPart(test.family_id, letter) : null;
      const minWords = bp && bp.minWords ? bp.minWords : null;
      const pacing = letter ? pacingFor(test.family_id, letter) : null;
      return {
        sectionId: p.section_id,
        part: letter || null,
        plays,
        minWords,
        pacing,
        example: bp ? bp.example : null,
        name: s.name,
        skill: s.skill,
        type: s.type,
        minutes: Math.round(partWindow(s) / 60),
        startedAt: p.started_at,
        endsAt: p.ends_at,
        closedAt: p.closed_at,
        secondsLeft: secondsLeft(p),
        open,
        items: items.map(it => {
          const saved = byQuestion.get(it.id);
          const used = saved ? saved.replays_used : 0;
          return {
            questionId: it.id,
            prompt: it.prompt,
            type: it.type,
            options: heardReplies(it) ? optionsOf(it).map((_, i) => LETTERS[i]) : optionsOf(it),
            hasAudio: !!it.audio_key,
            replaysLeft: it.audio_key ? Math.max(0, plays - used) : null,
            /* The second recording: Part G's own question, asked after the passage
               its group shares, and Part F's three replies. */
            hasQuestionAudio: !!it.question_audio_key,
            questionPlaysLeft: it.question_audio_key
              ? Math.max(0, plays - (saved ? saved.question_replays_used || 0 : 0)) : null,
            answer: saved ? toLetter(it, saved.answer || '') : '',
            hasRecording: !!(saved && saved.audio_key)
          };
        })
      };
    })
  };
}

/**
 * The paper a sitting would open, or why it cannot be opened.
 * `{ test }` or `{ error: { status, body } }`.
 */
async function paperFor(testId) {
  const refuse = (status, error) => ({ error: { status, body: { error } } });
  const test = (await papers()).tests.get(testId);
  if (!test || test.status !== 'published') return refuse(404, 'No such published test.');
  if (test.family_status === 'coming_soon') return refuse(400, 'This exam is not open yet.');
  if (!test.sections.some(s => s.items.length)) return refuse(400, 'This paper has no questions yet.');
  return { test };
}

/** The attempt row and one row per part. Runs inside the caller's transaction. */
async function openAttempt(userId, testId, codeId) {
  const at = nowISO();
  const r = await q.run(
    `INSERT INTO attempts (user_id,test_id,code_id,status,started_at,updated_at)
     VALUES (?,?,?,'in_progress',?,?)`,
    userId, testId, codeId, at, at);
  const attemptId = Number(r.lastInsertRowid);
  await q.run(
    `INSERT INTO attempt_parts (attempt_id,section_id,part)
     SELECT a.id, s.id, NULLIF(s.part, '') FROM attempts a JOIN sections s ON s.test_id=a.test_id
      WHERE a.id=? ORDER BY s.sort, s.id`, attemptId);
  return attemptId;
}

/* ------------------------------------------------------------------ *
 * Resume
 * ------------------------------------------------------------------ */

/** The unfinished sitting, if there is one — used to resume after closing the browser. */
router.get('/attempts/current', A.requireUser, async (req, res) => {
  const att = await q.get(
    `SELECT a.*, c.tin FROM attempts a LEFT JOIN codes c ON c.id = a.code_id
      WHERE a.user_id=? AND a.status='in_progress' ORDER BY a.id DESC LIMIT 1`,
    req.user.id);
  if (!att) return res.json({ attempt: null });
  res.set('Cache-Control', 'no-store').json({ attempt: await attemptState(att) });
});

router.get('/attempts/:id', A.requireUser, async (req, res) => {
  const att = await ownAttempt(req);
  if (!att) return res.status(404).json({ error: 'No such sitting.' });
  res.set('Cache-Control', 'no-store').json({ attempt: await attemptState(att) });
});

/* ------------------------------------------------------------------ *
 * Per-part timer
 * ------------------------------------------------------------------ */

/**
 * Enter a part and start its clock.
 *
 * The deadline is computed and stored here rather than sent by the client, and
 * entering a part that has already run is not a way to get a fresh clock.
 *
 * Parts run in the paper's order: one cannot be entered while an earlier one
 * still has time or has not been sat. A part with no questions in it is skipped.
 */
router.post('/attempts/:id/parts/:sectionId/start', A.requireUser, A.csrfGuard, async (req, res) => {
  const sectionId = int(req.params.sectionId, 0);
  const section = (await papers()).sections.get(sectionId);
  const secs = section ? partWindow(section) : 0;
  const at = new Date();
  const ends = secs ? new Date(at.getTime() + secs * 1000).toISOString() : null;
  const fresh = await q.get(
    `UPDATE attempt_parts SET started_at=?, ends_at=?
      WHERE section_id=? AND started_at IS NULL AND closed_at IS NULL
        AND attempt_id=(SELECT id FROM attempts WHERE id=? AND user_id=? AND status='in_progress')
        AND NOT EXISTS (SELECT 1 FROM attempt_parts e JOIN sections es ON es.id = e.section_id
          WHERE e.attempt_id = attempt_parts.attempt_id
            AND es.sort < (SELECT sort FROM sections WHERE id = attempt_parts.section_id)
            AND e.closed_at IS NULL AND (e.ends_at IS NULL OR e.ends_at > ?)
            AND EXISTS (SELECT 1 FROM section_items si WHERE si.section_id = es.id))
      RETURNING id`, at.toISOString(), ends, sectionId, int(req.params.id, 0), req.user.id, at.toISOString());
  if (fresh) return res.json({ sectionId, startedAt: at.toISOString(), endsAt: ends, secondsLeft: secs || null });

  const { row, refused } = await partOf(req, sectionId);
  if (refused) return res.status(refused.status).json(refused.body);
  if (row.closed_at) return bad(res, 'This part has finished.');
  if (!row.started_at) return res.status(409).json({ error: 'Finish the part before this one first.' });
  /* Re-entering an open part is perfectly normal (a page reload, a dropped
     connection); it must never grant a fresh clock. */
  res.json({ sectionId, startedAt: row.started_at, endsAt: row.ends_at, secondsLeft: secondsLeft(row) });
});

/** Finish a part early — no going back, exactly as in the real room. */
router.post('/attempts/:id/parts/:sectionId/close', A.requireUser, A.csrfGuard, async (req, res) => {
  const sectionId = int(req.params.sectionId, 0);
  const at = nowISO();
  const closed = await q.get(
    `UPDATE attempt_parts SET closed_at=? WHERE section_id=? AND closed_at IS NULL
        AND attempt_id=(SELECT id FROM attempts WHERE id=? AND user_id=? AND status='in_progress')
      RETURNING id`, at, sectionId, int(req.params.id, 0), req.user.id);
  if (closed) return res.json({ ok: true, closedAt: at });

  const { row, refused } = await partOf(req, sectionId);
  if (refused) return res.status(refused.status).json(refused.body);
  res.json({ ok: true, closedAt: row.closed_at });
});

/** A part of the caller's running sitting, or why it cannot be entered. */
async function partOf(req, sectionId) {
  const att = await ownAttempt(req);
  if (!att) return { refused: { status: 404, body: { error: 'No such sitting.' } } };
  if (att.status !== 'in_progress') return { refused: { status: 400, body: { error: 'This sitting has been handed in.' } } };
  const row = await q.get('SELECT * FROM attempt_parts WHERE attempt_id=? AND section_id=?', att.id, sectionId);
  return row ? { row } : { refused: { status: 404, body: { error: 'No such part in this sitting.' } } };
}

/* ------------------------------------------------------------------ *
 * Autosave
 * ------------------------------------------------------------------ */

/**
 * Save answers as they are typed.
 *
 * Accepts a batch so a runner can flush several fields at once. Every answer is
 * checked against its own part's clock: a batch that arrives after the part
 * closed is refused item by item, and the response says which ones were kept,
 * so the runner can show the candidate the truth instead of a silent loss.
 */
router.patch('/attempts/:id/answers', express.json({ limit: '256kb' }), A.requireUser, A.csrfGuard, async (req, res) => {
  const list = Array.isArray(req.body && req.body.answers) ? req.body.answers.slice(0, 200) : [];
  if (!list.length) return bad(res, 'There are no answers to save.');

  /* The last answer to a question wins; one statement may not write a row twice. */
  const items = new Map([...(await papers()).sections.values()].flatMap(s => s.items.map(i => [Number(i.id), i])));
  const answers = new Map(list.map(a => {
    const id = int(a && a.questionId, 0);
    return [id, fromLetter(items.get(id), str(a && a.answer, 20000))];
  }));
  const at = nowISO();
  const saved = (await q.all(
    `INSERT INTO attempt_answers (attempt_id,question_id,section_id,answer,updated_at)
     SELECT ap.attempt_id, si.question_id, ap.section_id, v.column2, ?
       FROM attempts a JOIN attempt_parts ap ON ap.attempt_id = a.id
       JOIN section_items si ON si.section_id = ap.section_id
       JOIN (VALUES ${[...answers].map(() => '(?,?)').join(',')}) v ON CAST(v.column1 AS INTEGER) = si.question_id
      WHERE ${OPEN}
     ON CONFLICT(attempt_id,question_id) DO UPDATE SET answer=excluded.answer, updated_at=excluded.updated_at
     RETURNING question_id`, at, ...[...answers].flat(), ...openArgs(req))).map(r => Number(r.question_id));

  const rejected = [];
  for (const questionId of answers.keys()) {
    if (saved.includes(questionId)) continue;
    const no = await whyNot(req, questionId);
    if (no && no.body.error === 'No such sitting.') return res.status(404).json(no.body);
    if (no && no.body.error === 'This sitting has been handed in.') return bad(res, 'This sitting has been handed in and cannot be changed.');
    rejected.push({ questionId, reason: no && no.status === 404 ? 'not-in-attempt' : 'part-closed' });
  }
  res.json({ saved, rejected, savedAt: at });
});

/* ------------------------------------------------------------------ *
 * Audio: prompt playback and spoken answers
 * ------------------------------------------------------------------ */

/**
 * Play the prompt audio for one item, and spend one replay doing it.
 *
 * The count is decided and stored here. Anything the browser tracks is a
 * courtesy display; a candidate with the network tab open would otherwise have
 * a dictation on loop.
 */
router.get('/attempts/:id/items/:questionId/:slot(audio|question-audio)', A.requireUser, async (req, res) => {
  const questionId = int(req.params.questionId, 0);
  /* Which of the item's two recordings this is. `audio` is the stimulus — the
     sentence, the story, or for Part G the passage the group shares. `question-
     audio` is Part G's own question or Part F's replies. They count separately:
     hearing question two must not spend the single play of the passage it is
     asking about. */
  const isQuestion = req.params.slot === 'question-audio';
  const paper = await papers();
  const section = [...paper.sections.values()].find(s => s.items.some(i => Number(i.id) === questionId));
  const item = section && section.items.find(i => Number(i.id) === questionId);
  const key = item && (isQuestion ? item.question_audio_key : item.audio_key);

  /* Only spend a play once the file has definitely been read: charging for a
     disk failure costs the candidate a play for the system's mistake. */
  let body, broken;
  if (key) {
    try { body = await recording(key); } catch (e) { broken = e; }
  }
  const plays = section ? playsFor((paper.tests.get(section.test_id) || {}).family_id, section.part) : 0;
  const left = body && await spendPlay(req, questionId, isQuestion, plays);
  if (left == null) {
    const no = await whyNot(req, questionId);
    if (no) return res.status(no.status).json(no.body);
    if (!key) return res.status(404).json({ error: 'This item has no audio file.' });
    if (broken) {
      console.error('[exam] audio read failed', broken);
      res.locals.why = broken.message;
      return res.status(502).json({ error: 'The audio file could not be read.' });
    }
    return res.status(429).json({
      error: plays === 1
        ? 'This recording plays once, and it has been played.'
        : 'You have used every replay for this item.',
      replaysLeft: 0
    });
  }

  res.set('Content-Type', 'audio/mpeg')
    .set('Content-Length', String(body.length))
    /* An exam paper carries its own answers: it must not sit in a shared cache, nor
       a private one, because a cached copy is a replay that was never counted. */
    .set('Cache-Control', 'private, no-store')
    .set('X-Replays-Left', String(left))
    .send(body);
});

/** Count one play if the part is open and the allowance has room. Returns the
    plays left, or undefined when it was refused. One statement, so requests
    racing each other cannot all pass. */
async function spendPlay(req, questionId, isQuestion, plays) {
  const counter = isQuestion ? 'question_replays_used' : 'replays_used';
  const row = await q.get(
    `INSERT INTO attempt_answers (attempt_id,question_id,section_id,${counter},updated_at)
     SELECT ap.attempt_id, si.question_id, ap.section_id, 1, ?
       FROM attempts a JOIN attempt_parts ap ON ap.attempt_id = a.id
       JOIN section_items si ON si.section_id = ap.section_id AND si.question_id=?
      WHERE ${OPEN}
     ON CONFLICT(attempt_id,question_id) DO UPDATE SET ${counter} = attempt_answers.${counter} + 1, updated_at=excluded.updated_at
      WHERE attempt_answers.${counter} < ?
     RETURNING ${counter} AS used`, nowISO(), questionId, ...openArgs(req), plays);
  return row && Math.max(0, plays - row.used);
}

/** A recorded answer (parts H, I, J). Raw bytes, no multipart. */
router.post('/attempts/:id/items/:questionId/recording',
  A.requireUser, A.csrfGuard, answerAudioBody, async (req, res) => {
    const questionId = int(req.params.questionId, 0);
    const item = await q.get(
      `SELECT ap.attempt_id, ap.section_id, aa.audio_key
         FROM attempts a JOIN attempt_parts ap ON ap.attempt_id = a.id
         JOIN section_items si ON si.section_id = ap.section_id AND si.question_id=?
         LEFT JOIN attempt_answers aa ON aa.attempt_id = a.id AND aa.question_id = si.question_id
        WHERE ${OPEN}`, questionId, ...openArgs(req, UPLOAD_GRACE_MS));
    if (!item) {
      const no = await whyNot(req, questionId, UPLOAD_GRACE_MS) || { status: 409, body: { error: 'The recording could not be saved.' } };
      return res.status(no.status).json(no.body);
    }

    const body = req.body;
    if (!body || !body.length) return bad(res, 'No recording data was received.');

    let stored;
    try {
      stored = await storage.putRecording(body, req.headers['content-type']);
    } catch (e) {
      if (e && e.code === 'INVALID_AUDIO') return bad(res, e.message);
      console.error('[exam] recording save failed', e);
      res.locals.why = e.message;
      return res.status(502).json({ error: 'The recording could not be saved.' });
    }

    const at = nowISO();
    await q.run(
      `INSERT INTO attempt_answers (attempt_id,question_id,section_id,audio_key,updated_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(attempt_id,question_id) DO UPDATE SET audio_key=excluded.audio_key, updated_at=excluded.updated_at`,
      item.attempt_id, questionId, item.section_id, stored.key, at);
    /* On a re-record nothing points at the old file — delete it rather than letting the store fill with orphans. */
    if (item.audio_key) await storage.remove(item.audio_key).catch(() => {});

    res.status(201).json({ ok: true, bytes: body.length, savedAt: at });
  });

/* ------------------------------------------------------------------ *
 * Submit
 * ------------------------------------------------------------------ */

/**
 * Hand the paper in.
 *
 * Marking does not happen here. The sitting closes, every part closes with it,
 * and the answers sit waiting for the scoring pass — which means a fix to the
 * marker can be re-run over old sittings without asking anyone to sit again.
 */
router.post('/attempts/:id/submit', A.requireUser, A.csrfGuard, async (req, res) => {
  const att = await ownAttempt(req);
  if (!att) return res.status(404).json({ error: 'No such sitting.' });
  const { tin } = att;
  const run = require('./ai-marking-run');
  const at = nowISO();
  const closed = await q.run(
    "UPDATE attempts SET status='submitted', submitted_at=?, updated_at=? WHERE id=? AND status='in_progress'", at, at, att.id);
  /* On the marking list before the receipt goes out. If this process dies in
     between, adopt() finds the paper at the next start; if only this write
     fails, the runner asks again and lands here a second time. */
  if (!closed.changes) {
    await run.enqueue(att.id);
    return res.json({ ok: true, alreadySubmitted: true, submittedAt: att.submitted_at || at, tin });
  }
  /* Mark what a machine can mark straight away (multiple choice, gap fill).
  Writing and Speaking are left pending — marking them zero is a lie wearing
  the costume of a result. Marking re-runs, so fixing the marker never means
  sitting the test again. */
  const [{ answered, total }] = await Promise.all([
    marking.markAttempt(att.id),
    run.enqueue(att.id),
    q.run('UPDATE attempt_parts SET closed_at=? WHERE attempt_id=? AND closed_at IS NULL', at, att.id)
  ]);

  res.json({ ok: true, submittedAt: at, answered, total, tin });

  /* Writing and speaking go to the rubric marker AFTER the receipt has gone. A
     dozen model calls is a minute the candidate would otherwise spend on a
     spinner, and a closed tab would lose the lot. Deliberately not awaited; the
     result screen fills in as the marks land. No-op when no key is configured. */
  run.kick(att.id);
});

/** What failed on the candidate's own screen, for the daily report. */
router.post('/browser-error', express.json({ limit: '4kb' }), A.requireUser, A.csrfGuard, (req, res) => {
  errors.note('browser', str(req.body && req.body.message, 200));
  res.json({ ok: true });
});

/** People inside a part at this moment: what the Worker sizes the servers by. */
const sitting = async () => Number(await q.val(
  'SELECT COUNT(*) c FROM attempt_parts WHERE closed_at IS NULL AND ends_at > ?', nowISO()));

module.exports = router;
module.exports.sitting = sitting;
module.exports.openAttempt = openAttempt;
module.exports.paperFor = paperFor;
module.exports.spendPlay = spendPlay;
