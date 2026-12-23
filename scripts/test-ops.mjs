#!/usr/bin/env node
/**
 * The coordinator dashboard's figures (server/ops-api.js): readiness, code and
 * sitting counts per level, the live list, recent results, CEFR distribution.
 *
 * Runs on whatever engine db.js picks: a throwaway SQLite file by default, or
 * Postgres when DATABASE_URL points at a migrated database (as test-code-entry).
 */
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

if (!process.env.DATABASE_URL && !process.env.PREP_DB) {
  process.env.PREP_DB = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'ops-')), 'test.sqlite');
}
const require_ = createRequire(import.meta.url);
const db = require_('../server/db.js');
const { q, nowISO, engine } = db;
const C = require_('../server/code-api.js');
const ops = require_('../server/ops-api.js');

let pass = 0, fail = 0;
const ok = (c, name, detail) => {
  if (c) { pass++; console.log('✓ ' + name); return; }
  fail++; console.log('✗ ' + name + (detail === undefined ? '' : '  → ' + JSON.stringify(detail)));
};
console.log('engine: ' + engine);
if (engine === 'sqlite') await db.attachBankAudio(); else await db.connectEngine();

const before = await ops.dashboard(30);

/* Three Level 1 codes and two Level 2: one sitting live, one handed in and
   fully marked, one handed in with writing/speaking still owed. */
const l1 = (await C.issueCodes({ level: 1, candidates: [{ name: 'Ops Live' }, { name: 'Ops Marked' }, { name: 'Ops Unused' }] })).codes;
const l2 = (await C.issueCodes({ level: 2, candidates: [{ name: 'Ops Waiting' }, { name: 'Ops Unused 2' }] })).codes;

const live = await C.enterCode(l1[0].code);
// Open the first part, as the runner does, so the live list has a current part and a clock.
const firstPart = await q.get(`SELECT ap.id, s.name FROM attempt_parts ap JOIN sections s ON s.id=ap.section_id
                                WHERE ap.attempt_id=? ORDER BY s.sort, s.id LIMIT 1`, live.attemptId);
const ends = new Date(Date.now() + 300e3).toISOString();
await q.run('UPDATE attempt_parts SET started_at=?, ends_at=? WHERE id=?', nowISO(), ends, firstPart.id);

const marked = await C.enterCode(l1[1].code);
await q.run("UPDATE attempts SET status='submitted', submitted_at=? WHERE id=?", nowISO(), marked.attemptId);
for (const [skill, scaled] of [['speaking', 5], ['listening', 7], ['writing', 4], ['reading', 8], ['overall', 6]]) {
  await q.run('INSERT INTO attempt_scores (attempt_id, skill, raw_earned, raw_max, scaled, method, pending, at) VALUES (?,?,0,0,?,?,0,?)',
    marked.attemptId, skill, scaled, 'test', nowISO());
}
const waiting = await C.enterCode(l2[0].code);
await q.run("UPDATE attempts SET status='submitted', submitted_at=? WHERE id=?", nowISO(), waiting.attemptId);
for (const [skill, scaled, pending] of [['speaking', null, 1], ['listening', 6, 0], ['writing', null, 1], ['reading', 7, 0], ['overall', null, 1]]) {
  await q.run('INSERT INTO attempt_scores (attempt_id, skill, raw_earned, raw_max, scaled, method, pending, at) VALUES (?,?,0,0,?,?,?,?)',
    waiting.attemptId, skill, scaled, 'test', pending, nowISO());
}

const d = await ops.dashboard(30);
const diff = (lvl, k) => d.kpi[lvl][k] - before.kpi[lvl][k];

ok(diff(1, 'issued') === 3 && diff(2, 'issued') === 2 && diff('all', 'issued') === 5, 'issued per level', d.kpi);
ok(diff(1, 'unused') === 1 && diff(2, 'unused') === 1, 'unused per level', d.kpi);
ok(diff(1, 'live') === 1 && diff(2, 'live') === 0, 'one live sitting at Level 1', d.kpi);
ok(diff(1, 'submitted') === 1 && diff(2, 'submitted') === 1, 'handed in per level', d.kpi);
ok(diff(1, 'marked') === 1 && diff(1, 'waiting') === 0 && diff(2, 'marked') === 0 && diff(2, 'waiting') === 1, 'full result vs awaiting marking', d.kpi);
ok(Object.keys(d.kpi.all).every(k => d.kpi.all[k] === d.kpi[1][k] + d.kpi[2][k]), 'all = Level 1 + Level 2');

const row = d.live.find(x => x.code === l1[0].code);
ok(row && row.name === 'Ops Live' && row.tin === l1[0].tin && row.level === 1 && row.startedAt, 'live row: name, TIN, level, start', row);
ok(row && row.current && row.current.name === firstPart.name && row.current.secondsLeft > 250 && row.current.secondsLeft <= 300,
  'live row: current part and time left', row && row.current);
ok(row && row.partsTotal >= 10 && row.partsDone === 0, 'live row: parts done / total', row);
ok(!d.live.some(x => x.code === l1[1].code), 'a handed-in sitting is not live');
ok((await ops.live()).some(x => x.code === l1[0].code), 'live() on its own (the 30 s poll) sees the sitting');

const rm = d.recent.find(x => x.code === l1[1].code);
const rw = d.recent.find(x => x.code === l2[0].code);
ok(rm && rm.overall && rm.overall.gse === 39 && rm.overall.cefr === 'A2+' && rm.waiting.length === 0, 'recent: marked result with GSE · CEFR', rm);
ok(rw && rw.overall === null && rw.waiting.join() === 'speaking,writing' && rw.level === 2, 'recent: awaiting skills named', rw);
ok(d.recent.length <= 12, 'recent is capped');

ok(d.distribution[1].map(b => b.cefr).join() === 'below A1,A1,A2,A2+,B1,B1+', 'Level 1 bins', d.distribution[1]);
ok(d.distribution[2].map(b => b.cefr).join() === '≤ B1+,B2,B2+,C1,C2', 'Level 2 bins', d.distribution[2]);
const a2p = (dd) => dd.distribution[1].find(b => b.cefr === 'A2+').n;
ok(a2p(d) - a2p(before) === 1, 'the marked Level 1 result lands in A2+');
ok(d.distribution[2].reduce((a, b) => a + b.n, 0) === before.distribution[2].reduce((a, b) => a + b.n, 0), 'an unmarked result is not in the bars');

/* The daily report: the same trouble is one row with a number, secrets do not get in. */
const errors = require_('../server/error-log.js');
const quiet = (await ops.daily())[0].errors;
for (let i = 0; i < 3; i++) errors.note('server', '500 GET /x req_' + i + 'abcdefghijk: broke');
errors.note('browser', 'mã ABCD-1234-WXYZ');
errors.note('start', 'Máy chủ khởi động');
await errors.flush();
errors.note('server', '500 GET /x req_9abcdefghijk: broke');
await errors.flush();
const week = await ops.daily();
const broke = week[0].list.find(e => /broke/.test(e.message));
ok(week.length === 7 && week[0].day === errors.dayOf(Date.now()), 'daily report: seven days, today first');
ok(broke && broke.n === 4 && broke.message === '500 GET /x …: broke', 'the same error four times is one row saying 4', broke);
ok(week[0].list.some(e => e.message === 'mã …'), 'an exam code is not kept in the error log', week[0].list);
ok(week[0].errors - quiet === 5, 'a start is listed but is not an error', week[0].errors - quiet);
ok(week[0].submitted >= 2 && week[0].marked >= 1 && week[0].marked < week[0].submitted, 'hand-ins and finished marks are counted by day', week[0]);
ok(errors.dayOf(Date.parse('2026-12-22T17:30:00Z')) === '2026-12-23', 'the day changes at midnight in Vietnam');

const r = d.readiness;
const st = k => (r.items.find(i => i.key === k) || {}).state;
ok(['writing', 'speaking', 'storage', 'paper1', 'paper2'].every(k => st(k)), 'every readiness item is present', r.items.map(i => i.key));
ok(r.items.every(i => ['ok', 'warn', 'bad', 'off'].includes(i.state) && i.label && i.detail), 'items carry state, label, detail');
ok(r.items.every(i => i.state === 'ok' || i.state === 'off' || !i.href || String(i.href).startsWith('/admin/')), 'fix links go to admin pages');
ok(st('writing') === 'warn' && st('speaking') === 'warn', 'no AI key: Writing and Speaking warn, not block');
if (engine === 'sqlite') {
  ok(st('paper1') === 'ok' && st('paper2') === 'ok', 'seeded papers are complete with audio', r.items.filter(i => i.key.startsWith('paper')));
  ok(st('storage') === 'ok', 'disk storage reads a recording back', r.items.find(i => i.key === 'storage'));
  ok(r.ready === true, 'ready when nothing is "bad"');

  // Take one recording away: the paper and the summary go red, and the link points at the bank.
  const qid = await q.val(`SELECT qs.id FROM sections s JOIN section_items si ON si.section_id=s.id JOIN questions qs ON qs.id=si.question_id
                            WHERE s.test_id='vpet-b1-01' AND s.part='E' LIMIT 1`);
  const keep = await q.val('SELECT audio_key FROM questions WHERE id=?', qid);
  await q.run('UPDATE questions SET audio_key=NULL WHERE id=?', qid);
  const r2 = await ops.readiness();
  const p1 = r2.items.find(i => i.key === 'paper1');
  ok(p1.state === 'bad' && /Phần E thiếu 1 file nghe/.test(p1.detail) && p1.href === '/admin/ngan-hang/' && r2.ready === false,
    'a missing recording turns the paper red', p1);
  await q.run('UPDATE questions SET audio_key=? WHERE id=?', keep, qid);

  await q.run("UPDATE tests SET status='draft' WHERE id='vpet-c1-01'");
  const p2 = (await ops.readiness()).items.find(i => i.key === 'paper2');
  ok(p2.state === 'bad' && /chưa xuất bản/.test(p2.detail) && p2.href === '/admin/de-thi/vpet-c1-01/', 'an unpublished paper is red, linked to its builder', p2);
  await q.run("UPDATE tests SET status='published' WHERE id='vpet-c1-01'");
}

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
