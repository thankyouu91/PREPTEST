#!/usr/bin/env node
/**
 * Exam codes: issue → enter → resume → hand in → report, and the race.
 *
 * Runs on whatever engine db.js picks: a throwaway SQLite file by default, or
 * Postgres when DATABASE_URL points at a migrated database (see test-pg-app).
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.DATABASE_URL && !process.env.PREP_DB) {
  process.env.PREP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'codes-')), 'test.sqlite');
}
const require_ = createRequire(import.meta.url);
const { q, nowISO, engine } = require_('../server/db.js');
const C = require_('../server/code-api.js');

let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++; console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
};
console.log('engine: ' + engine);

const issued = await C.issueCodes({ level: 1, candidates: [{ name: 'Nguyễn Văn A', dob: '01/12/1995' }, { name: '', dob: '' }, { name: 'C', dob: '' }] });
const issued2 = await C.issueCodes({ level: 2, candidates: [{ name: 'Trần B', dob: '' }] });
const yymm = nowISO().slice(2, 4) + nowISO().slice(5, 7);
const all = [...issued.codes, ...issued2.codes];
ok(all.every(c => /^\d{12}$/.test(c.tin) && c.tin.startsWith(yymm) && !c.tin.startsWith('9300')), 'TIN = YYMM + 8 digits', all.map(c => c.tin));
ok(new Set(all.map(c => c.tin)).size === all.length, 'TINs unique');
ok(await q.val('SELECT unlock_ref FROM codes WHERE code=?', issued2.codes[0].code) === 'vpet-c1-01', 'level 2 → vpet-c1-01');

/* The race: three simultaneous entries of one fresh code open exactly one sitting. */
const code = issued.codes[0];
const raced = await Promise.all([C.enterCode(code.code), C.enterCode(code.code), C.enterCode(code.code)]);
const codeId = await q.val('SELECT id FROM codes WHERE code=?', code.code);
ok(raced.every(r => r && r.attemptId === raced[0].attemptId && r.userId === raced[0].userId), 'concurrent entries share one attempt', raced);
ok(Number(await q.val('SELECT COUNT(*) c FROM attempts WHERE code_id=?', codeId)) === 1, 'exactly one attempt for the code');
const u = await q.get('SELECT u.username, u.name FROM users u JOIN codes c ON c.user_id=u.id WHERE c.id=?', codeId);
ok(u && u.username === 'code-' + codeId && u.name === 'Nguyễn Văn A', 'hidden user bound to the code', u);

/* Resume, in any spelling. */
const again = await C.enterCode(code.code.toLowerCase().replace(/-/g, ' '));
ok(again && again.attemptId === raced[0].attemptId, 'typed loosely, resumes the same attempt', again);

/* Refusals look identical. */
ok(await C.enterCode('ZZZZ-ZZZZ-ZZZZ') === null, 'unknown code → null');
await q.run("UPDATE codes SET status='revoked' WHERE code=?", issued.codes[2].code);
ok(await C.enterCode(issued.codes[2].code) === null, 'revoked code → null');
const legacy = await q.get("SELECT code FROM codes WHERE status='redeemed' AND tin IS NULL LIMIT 1");
if (legacy) ok(await C.enterCode(legacy.code) === null, 'legacy code of a real account → null (never signs in as them)');

/* Report while pending. */
let rep = await C.reportOf(code.tin);
ok(rep && rep.status === 'pending' && rep.overall === null && rep.level === 1 && rep.levelLabel === 'Level 1 (A1–B1+)', 'pending report', rep && rep.status);
ok(rep && rep.skills.map(s => s.skill).join() === 'speaking,listening,writing,reading', 'skills in order');

/* Handed in → entering again shows the result, never a second sitting. */
const at = nowISO();
await q.run("UPDATE attempts SET status='submitted', submitted_at=? WHERE id=?", at, raced[0].attemptId);
const done = await C.enterCode(code.code);
ok(done && done.done === true && done.tin === code.tin, 'after submit: done + tin', done);
ok(Number(await q.val('SELECT COUNT(*) c FROM attempts WHERE code_id=?', codeId)) === 1, 'still one attempt');

/* Marked → ready, with bands and descriptors. */
for (const [skill, scaled] of [['speaking', 5], ['listening', 7], ['writing', 4], ['reading', 8], ['overall', 6]]) {
  await q.run('INSERT INTO attempt_scores (attempt_id, skill, raw_earned, raw_max, scaled, method, pending, at) VALUES (?,?,?,?,?,?,0,?)',
    raced[0].attemptId, skill, 0, 0, scaled, 'test', at);
}
rep = await C.reportOf(code.tin);
ok(rep.status === 'ready' && rep.overall && rep.overall.gse === 39 && rep.overall.cefr === 'A2+', 'ready: overall GSE/CEFR', rep.overall);
ok(rep.skills.every(s => !s.pending && Number.isInteger(s.gse) && s.cefr), 'every skill banded', rep.skills);
ok(rep.descriptors.overall.text && rep.descriptors.reading.tips.length === 2 && rep.descriptors.reading.about, 'descriptors filled', rep.descriptors.reading);
ok(rep.completedAt === at && rep.candidateName === 'Nguyễn Văn A' && rep.candidateDob === '01/12/1995', 'candidate + completion');

/* A paper handed in blank is scored at once: no skill waits on a marker. */
const marking = require_('../server/marking.js');
const blank = await C.enterCode(issued.codes[1].code);
await q.run("UPDATE attempts SET status='submitted', submitted_at=? WHERE id=?", nowISO(), blank.attemptId);
await marking.markAttempt(blank.attemptId);
const blankRep = await C.reportOf(issued.codes[1].tin);
ok(blankRep.status === 'ready' && blankRep.overall && blankRep.overall.gse === 10 && blankRep.note === null,
  'blank paper: every skill scored at the floor, ready', { status: blankRep.status, overall: blankRep.overall, skills: blankRep.skills });

/* Writing/speaking unmarked and no AI configured: final, not pending forever. */
const l2 = await C.enterCode(issued2.codes[0].code);
await q.run("UPDATE attempts SET status='submitted', submitted_at=? WHERE id=?", nowISO(), l2.attemptId);
for (const [skill, scaled, pending] of [['speaking', null, 1], ['listening', 6, 0], ['writing', null, 1], ['reading', 7, 0], ['overall', null, 1]]) {
  await q.run('INSERT INTO attempt_scores (attempt_id, skill, raw_earned, raw_max, scaled, method, pending, at) VALUES (?,?,?,?,?,?,?,?)',
    l2.attemptId, skill, 0, 0, scaled, 'test', pending, nowISO());
}
const noAi = await C.reportOf(issued2.codes[0].tin);
ok(noAi.status === 'ready' && noAi.overall === null && /Nói, Viết/.test(noAi.note || '')
  && noAi.skills.find(s => s.skill === 'writing').pending && noAi.skills.find(s => s.skill === 'reading').gse > 50,
  'no AI key: ready, overall null, note names Nói + Viết', { status: noAi.status, note: noAi.note });

/* Dictation (Part E is a `gap`): what a keyboard adds is not a wrong answer. */
const key = { type: 'gap', answer: 'The meeting has been moved to Thursday morning.' };
for (const typed of ['The meeting has been moved to Thursday morning .', '  the meeting has  been moved to thursday morning',
  '"The meeting has been moved to Thursday morning."']) {
  ok(marking.markItem(key, typed).earned === 1, 'dictation accepted: ' + JSON.stringify(typed), marking.markItem(key, typed));
}
ok(marking.markItem(key, 'The meeting has moved to Thursday morning.').earned === 0, 'dictation: a missing word is still wrong');
ok(marking.markItem({ type: 'gap', answer: "don't" }, 'Don\u2019t').earned === 1, 'a curly apostrophe is the same apostrophe');

/* A play counted only while the allowance has room, checked in the write: ten
   parallel plays of a once-only recording spend exactly one. */
const { spendPlay } = require_('../server/exam-api.js');
const sit = await C.enterCode((await C.issueCodes({ level: 1, candidates: [{ name: 'P' }] })).codes[0].code);
const item = await q.get(`SELECT si.question_id, si.section_id FROM section_items si JOIN attempt_parts ap ON ap.section_id=si.section_id
                           WHERE ap.attempt_id=? AND ap.part='E' LIMIT 1`, sit.attemptId);
await q.run('UPDATE attempt_parts SET started_at=? WHERE attempt_id=? AND section_id=?', new Date().toISOString(), sit.attemptId, item.section_id);
const asker = { params: { id: sit.attemptId }, user: { id: sit.userId } };
const plays = await Promise.all(Array.from({ length: 10 }, () => spendPlay(asker, item.question_id, false, 1)));
ok(plays.filter(p => p != null).length === 1, 'parallel plays: one allowed, the rest refused', plays);
ok(Number(await q.val('SELECT replays_used FROM attempt_answers WHERE attempt_id=? AND question_id=?', sit.attemptId, item.question_id)) === 1,
  'and the counter says 1');

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
