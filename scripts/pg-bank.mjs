#!/usr/bin/env node
/**
 * Bring a live PostgreSQL up to date with the item bank and the two papers.
 *
 *   DATABASE_URL=postgres://…  node scripts/pg-bank.mjs         (says what it WOULD do)
 *   DATABASE_URL=postgres://…  node scripts/pg-bank.mjs --yes   (does it, or none of it)
 *
 * A deploy carries new code and new recordings but not new questions: on Postgres
 * the seed fills a scratch SQLite file, and pg-migrate.mjs copies only rows that
 * are not there yet. Run this BEFORE deploying a build that changes the bank; the
 * recordings are attached by the server when it starts.
 *
 * A part somebody has already sat is never rewritten. Marks and reports read a
 * sitting's questions through its section, so changing the items underneath would
 * change old results. The old part moves to an archived paper with its sittings,
 * and the live paper gets a new one.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

if (!process.env.DATABASE_URL) { console.error('DATABASE_URL is not set.'); process.exit(1); }
const WRITE = process.argv.includes('--yes');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'pg-bank-'));
process.env.PREP_DB = path.join(tmp, 'seed.sqlite');
const require = createRequire(import.meta.url);
const { db: seed, q, tx, pg, connectEngine } = require('../server/db.js');
const { SEED_TESTS } = require('../server/data/seed-tests.js');

const COLS = ['family_id', 'skill', 'level', 'type', 'part', 'group_key', 'prompt', 'options_json', 'answer',
  'explanation', 'tags_json', 'source', 'licence', 'script', 'model_answer'];
const TEST = ['title', 'level', 'duration_min', 'scoring', 'guide_json'];
const PART = ['name', 'skill', 'type', 'part', 'minutes', 'seconds'];
const differs = (a, b, cols) => cols.some(c => String(a[c] ?? '') !== String(b[c] ?? ''));
const DRY = new Error('dry run');

try {
  await connectEngine();
  await tx(async () => {
    const at = new Date().toISOString();

    const bank = seed.prepare("SELECT * FROM questions WHERE ext_key IS NOT NULL AND status='active'").all();
    const live = new Map((await q.all("SELECT * FROM questions WHERE ext_key IS NOT NULL AND ext_key<>''")).map(r => [r.ext_key, r]));
    const added = [], changed = [];
    for (const r of bank) {
      const old = live.get(r.ext_key);
      if (old && !differs(old, r, COLS)) continue;
      (old ? changed : added).push(r.ext_key);
      await q.run(
        `INSERT INTO questions (ext_key,${COLS.join(',')},status,created_at)
         VALUES (?,${COLS.map(() => '?').join(',')},'active',?)
         ON CONFLICT(ext_key) DO UPDATE SET ${COLS.map(c => c + '=excluded.' + c).join(',')}`,
        r.ext_key, ...COLS.map(c => r[c]), at);
    }
    const kept = new Set(bank.map(r => r.ext_key));
    const retired = [...live.values()].filter(r => r.status === 'active' && !kept.has(r.ext_key)).map(r => r.ext_key);
    for (const k of retired) await q.run("UPDATE questions SET status='retired' WHERE ext_key=?", k);
    console.log(`Questions: ${added.length} new, ${changed.length} changed, ${retired.length} retired`);
    if (changed.length) console.log('  changed: ' + changed.join(' '));

    const idOf = new Map((await q.all('SELECT id, ext_key FROM questions WHERE ext_key IS NOT NULL')).map(r => [r.ext_key, r.id]));
    for (const { id } of SEED_TESTS) {
      const want = seed.prepare('SELECT * FROM tests WHERE id=?').get(id);
      const have = await q.get('SELECT * FROM tests WHERE id=?', id);
      if (!have) throw new Error('There is no paper ' + id + '. Run: npm run pg:migrate');
      if (differs(have, want, TEST)) {
        await q.run(`UPDATE tests SET ${TEST.map(c => c + '=?').join(',')}, updated_at=? WHERE id=?`, ...TEST.map(c => want[c]), at, id);
      }
      const done = [];
      for (const s of seed.prepare('SELECT * FROM sections WHERE test_id=? ORDER BY sort').all(id)) {
        const ids = seed.prepare(`SELECT qs.ext_key FROM section_items si JOIN questions qs ON qs.id=si.question_id
          WHERE si.section_id=? ORDER BY si.sort`).all(s.id).map(r => Number(idOf.get(r.ext_key)));
        let cur = await q.get('SELECT * FROM sections WHERE test_id=? AND sort=? ORDER BY id LIMIT 1', id, s.sort);
        const held = cur ? (await q.all('SELECT question_id FROM section_items WHERE section_id=? ORDER BY sort', cur.id))
          .map(r => Number(r.question_id)) : [];
        const sameItems = cur && held.join() === ids.join();
        if (sameItems && !differs(cur, s, PART)) continue;
        if (cur && !sameItems && await q.val('SELECT 1 FROM attempt_parts WHERE section_id=? LIMIT 1', cur.id)) {
          const old = id + '-' + at.slice(0, 10);
          await q.run(`INSERT INTO tests (id,family_id,title,level,duration_min,scoring,guide_json,status,build_mode,created_at,updated_at)
            VALUES (?,?,?,?,?,?,?,'archived','manual',?,?) ON CONFLICT(id) DO NOTHING`,
            old, have.family_id, have.title + ' · trước ' + at.slice(0, 10), have.level, have.duration_min, have.scoring, have.guide_json, at, at);
          await q.run('UPDATE sections SET test_id=? WHERE id=?', old, cur.id);
          cur = null;
        }
        if (cur) {
          await q.run(`UPDATE sections SET ${PART.map(c => c + '=?').join(',')} WHERE id=?`, ...PART.map(c => s[c]), cur.id);
        } else {
          await q.run(`INSERT INTO sections (test_id,sort,${PART.join(',')}) VALUES (?,?,${PART.map(() => '?').join(',')})`,
            id, s.sort, ...PART.map(c => s[c]));
          cur = await q.get('SELECT id FROM sections WHERE test_id=? AND sort=? ORDER BY id DESC LIMIT 1', id, s.sort);
        }
        if (!sameItems) {
          await q.run('DELETE FROM section_items WHERE section_id=?', cur.id);
          for (const [i, qid] of ids.entries()) {
            await q.run('INSERT INTO section_items (section_id,question_id,sort) VALUES (?,?,?)', cur.id, qid, i);
          }
        }
        done.push(s.part);
      }
      console.log(`${id}: ` + (done.length ? 'parts rebuilt ' + done.join(' ') : 'already up to date'));
    }
    if (!WRITE) throw DRY;
  });
  console.log('Done.');
} catch (e) {
  if (e !== DRY) throw e;
  console.log('Nothing was written. Add --yes to do it.');
} finally {
  if (pg) await pg.close();
  fs.rmSync(tmp, { recursive: true, force: true });
}
