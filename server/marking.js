/**
 * Marking — turning a finished sitting into a score.
 *
 * Three separate tiers, exactly as docs/SCORING.md §2.2 lays out, because
 * mixing them is how a scoring engine ends up impossible to change:
 *
 *   1. Mark each item      → { earned, max, note }
 *   2. Add up per skill    → raw earned / raw max
 *   3. Convert to the scale the exam publishes
 *
 * Only tier 3 knows what a VPET band is. Only tier 1 knows what a gap-fill
 * answer looks like. That separation is what lets the band table change without
 * touching the marker, and a new item type arrive without touching the bands.
 *
 * Two rules from that document shape everything here:
 *
 *   · "Return whatever can be marked" — multiple choice and gap-fill are marked
 *     the moment the paper is handed in; writing and speaking are left pending
 *     for the AI/reviewer pass and the skill is flagged rather than scored as
 *     zero. Scoring an unmarked essay as zero would be a lie that looks like a
 *     result.
 *   · "Always explicable" — every item keeps earned, max and a note, so a
 *     disputed score can be traced back to the item that caused it.
 *
 * Marking is re-runnable on purpose. It reads the stored answers and overwrites
 * the stored scores, so fixing a marker means re-running it over old sittings
 * rather than asking anyone to sit the test again.
 */
'use strict';

const { q, tx, nowISO } = require('./db');

/** Item types a machine can mark outright. The rest wait for a rubric (AI or human). */
const AUTO_TYPES = ['mcq', 'gap'];

/* ------------------------------------------------------------------ *
 * Tier 1 — one item
 * ------------------------------------------------------------------ */

/**
 * Normalise a string before comparing: collapse whitespace, ignore case, strip
 * punctuation from both ends. Someone who typed an extra full stop has not given a
 * wrong answer.
 */
function norm(s) {
  return String(s == null ? '' : s)
    .replace(/[\u2018\u2019]/g, "'")            // a phone keyboard's curly apostrophe is the same apostrophe
    .replace(/[\u201C\u201D]/g, '"')
    .toLowerCase()
    /* Whitespace in the class too: "morning ." must not leave "morning " behind. */
    .replace(/^[\s.,;:!?'"()\[\]]+|[\s.,;:!?'"()\[\]]+$/g, '')
    .replace(/\s+/g, ' ');
}

/**
 * Mark one item.
 *
 * Returns null when the type is not machine-markable — the caller must treat
 * that as "not yet marked", never as zero.
 */
function markItem(question, answerText) {
  if (!AUTO_TYPES.includes(question.type)) return null;

  const given = norm(answerText);
  if (!given) return { earned: 0, max: 1, note: 'Left blank' };

  if (question.type === 'mcq') {
    const ok = given === norm(question.answer);
    return { earned: ok ? 1 : 0, max: 1, note: ok ? 'Correct' : 'Wrong' };
  }

  /* gap: an answer key may list variants separated by '|' (color|colour).
     Matching any one of them is correct — these are spellings of the same answer,
     not two different answers. */
  const variants = String(question.answer || '').split('|').map(norm).filter(Boolean);
  if (!variants.length) return { earned: 0, max: 1, note: 'This item has no answer key' };
  const ok = variants.includes(given);
  return { earned: ok ? 1 : 0, max: 1, note: ok ? 'Correct' : 'Wrong' };
}

/* ------------------------------------------------------------------ *
 * Tier 3 — raw score to the published scale
 * ------------------------------------------------------------------ */

/**
 * VPET uses the `linear` conversion (docs/SCORING.md §2.2): raw/max × 10, rounded to
 * 0.5. No items means no mark — this returns null rather than 0, because 0 is a
 * result and "there was nothing to mark" is not.
 */
function linearScale(earned, max) {
  if (!max) return null;
  return Math.round((earned / max) * 10 * 2) / 2;
}

/** The mean of the skill marks, rounded to 0.5 (docs/SCORING.md §1.1). */
function meanHalf(values) {
  const list = values.filter(v => typeof v === 'number');
  if (!list.length) return null;
  return Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 2) / 2;
}

/* ------------------------------------------------------------------ *
 * Tier 2 + orchestration
 * ------------------------------------------------------------------ */

/**
 * Mark everything markable in a sitting and store the result.
 *
 * Safe to call more than once: the per-item trace and the per-skill rows are
 * overwritten, never appended to.
 */
async function markAttempt(attemptId) {
  const att = await q.get('SELECT * FROM attempts WHERE id=?', attemptId);
  if (!att) return;

  /* Every item in the paper, with its stored answer if there is one. LEFT JOIN, not
     JOIN: a blank item still belongs in the denominator, or leaving more blank would
     raise the mark. */
  const rows = await q.all(
    `SELECT si.question_id, ap.section_id, s.skill,
            qs.type, qs.answer, qs.part, qs.level,
            aa.id answer_id, aa.answer given, aa.audio_key, aa.earned, aa.max_score
       FROM attempt_parts ap
       JOIN sections s ON s.id = ap.section_id
       JOIN section_items si ON si.section_id = ap.section_id
       JOIN questions qs ON qs.id = si.question_id
       LEFT JOIN attempt_answers aa ON aa.attempt_id = ap.attempt_id AND aa.question_id = si.question_id
      WHERE ap.attempt_id = ?`, attemptId);

  const bySkill = new Map();
  const stored = new Map();             // mark -> the answer rows that got it
  const at = nowISO();

  /* A skill where the candidate answered nothing at all has nothing to send to
     a rubric marker, so it is scored now — zero, the bottom of the paper's range —
     rather than left pending for a marker that may never be configured. */
  const answered = new Set(rows.filter(r => (r.given && String(r.given).trim()) || r.audio_key).map(r => r.skill));

  await tx(async () => {
    for (const r of rows) {
      const bucket = bySkill.get(r.skill) ||
        { earned: 0, max: 0, pending: 0, marked: 0 };
      bySkill.set(r.skill, bucket);

      let mark = markItem({ type: r.type, answer: r.answer }, r.given);

      /* Not machine-markable, but somebody - or something - has already marked it
         against a rubric and written the result on the row. Rubric marks are on
         the same 0-1 scale per item as everything else, so they join the same
         bucket and the skill can finish. Before server/ai-marking.js existed
         nothing ever wrote these, which is why `overall` was null on every paper
         ever submitted. */
      if (!mark && r.earned != null && r.max_score) {
        mark = { earned: r.earned, max: r.max_score, note: null, alreadyStored: true };
      }

      if (!mark && !answered.has(r.skill)) mark = { earned: 0, max: 1, note: 'Left blank' };

      if (!mark) {
        /* Writing and Speaking: waiting on a rubric. Counted separately so we know the skill is unfinished. */
        bucket.pending += 1;
        continue;
      }
      bucket.earned += mark.earned;
      bucket.max += mark.max;
      bucket.marked += 1;

      /* Only leave a trail for items that already have an answer row. A wholly blank
         item has no row at all; it still counts in the denominator above, and there
         is no reason to create an empty row just to record "0". */
      if (r.answer_id && !mark.alreadyStored) {
        const key = JSON.stringify([mark.earned, mark.max, mark.note]);
        if (!stored.has(key)) stored.set(key, []);
        stored.get(key).push(r.answer_id);
      }
    }

    /* A paper has a handful of distinct marks (right, wrong, blank), so this is a
       handful of statements. One per item was nine seconds a paper with the
       database 80 ms away, holding a pooled connection the whole time. */
    for (const [key, ids] of stored) {
      await q.run(`UPDATE attempt_answers SET earned=?, max_score=?, mark_note=?, marked_at=?
                    WHERE id IN (${ids.map(() => '?').join(',')})`, ...JSON.parse(key), at, ...ids);
    }

    const scaled = [];
    const scores = [];
    for (const [skill, b] of bySkill) {
      const value = b.pending ? null : linearScale(b.earned, b.max);
      if (value != null) scaled.push(value);
      scores.push([attemptId, skill, b.earned, b.max, value, 'linear', b.pending, at]);
    }

    /* An overall mark only means anything once everything markable is marked.
    Averaging half a paper and calling it the total is a wrong number in the
    costume of a result.

    Note what this is NOT: it is not a check that the paper has all four skills.
    The mean of what a paper contains is arithmetic and is always true of that
    paper. What cannot be read off part of a paper is the BAND — that is a claim
    about a whole VPET sitting, and it is withheld by the report (server/code-api.js). */
    const allSkills = [...bySkill.values()];
    const complete = allSkills.length > 0 && allSkills.every(b => !b.pending);
    scores.push([attemptId, 'overall', 0, 0, complete ? meanHalf(scaled) : null, 'mean_round_half', complete ? 0 : 1, at]);
    await q.run(
      `INSERT INTO attempt_scores (attempt_id,skill,raw_earned,raw_max,scaled,method,pending,at)
       VALUES ${scores.map(() => '(?,?,?,?,?,?,?,?)').join(',')}
       ON CONFLICT(attempt_id,skill) DO UPDATE SET
         raw_earned=excluded.raw_earned, raw_max=excluded.raw_max, scaled=excluded.scaled,
         method=excluded.method, pending=excluded.pending, at=excluded.at`, ...scores.flat());
  });
}

module.exports = { markAttempt, markItem, linearScale, meanHalf, AUTO_TYPES };
