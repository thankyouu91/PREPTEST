#!/usr/bin/env node
/**
 * Put the test database into the state the gate expects, before the server starts.
 *
 * This used to be a `node -e "…"` inside scripts/verify.sh and it should never
 * have been. The script is shell-quoted with double quotes, so the moment the
 * JavaScript inside it needed a double quote or a backtick, the shell ate them:
 * a template literal became command substitution and the whole block failed. It
 * was also suffixed `2>/dev/null || true`, so it failed SILENTLY, and the first
 * anybody knew was ten browser suites going red for a reason that had nothing to
 * do with what they test.
 *
 * A file has no quoting problem and its exit code is honest. Every step here is
 * printed, so "it did not run" and "it ran and did nothing" stop looking the same.
 *
 * Everything below touches the TEST database only, and none of it is something
 * the product does to itself.
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const { q } = require('../server/db.js');

const say = m => console.log('   ' + m);

/* 1. Sign-in lockouts and rate-limit hits carried over from an earlier run.
      The suite signs in wrongly on purpose — that is how it proves a refused
      sign-in says the same thing whether or not the account exists — and since
      those counters moved into the database they survive between runs. Two runs
      inside a quarter of an hour then turn a 401 into a 429 and the gate goes
      red for a reason that is not in the code. */
const locks = await q.val('SELECT COUNT(*) c FROM throttle_locks');
await q.run('DELETE FROM throttle_locks');
await q.run('DELETE FROM throttle_hits');
say(locks ? 'cleared ' + locks + ' carried-over sign-in lockout(s)' : 'no carried-over lockouts');

/* 2. Test papers left behind by a suite that threw before its own cleanup.
      scripts/test-admin.mjs creates "Automated test paper" and archives it at
      the end; when it dies in the middle, the row stays PUBLISHED with a
      section called Reading and no blueprint part letter, and every later run
      of test-items.mjs fails on it. That is a run failing because of what the
      PREVIOUS run left behind, which is the whole reason this file exists.
      Archived rather than deleted: DELETE trips a foreign key once anything has
      been sat against the paper, and archiving is enough to take it out of the
      catalogue and out of the blueprint checks. */
const strays = await q.all(
  "SELECT id FROM tests WHERE status = 'published' AND id LIKE '%automated-test-paper%'");
for (const t of strays) {
  await q.run("UPDATE tests SET status = 'archived' WHERE id = ?", t.id);
}
say(strays.length ? 'archived ' + strays.length + ' stray test paper(s)' : 'no stray test papers');

/* 3. Questions left behind by earlier runs.
      The suites create questions — to attach audio to, to test the editor, to
      fill a draft paper — and most of them are never removed. They accumulate:
      by the time this was written the gate database held 284 seeded bank items
      and 274 leftovers, nearly twice the intended size.

      That is not merely untidy, and it caused a real false alarm. The admin
      question listing is capped at 200 rows a page, so once the bank plus the
      residue passed 200 the Part G items — which are old, and the listing is
      newest-first — fell off the end, and test-admin.mjs reported "this group
      has 0 recordings" about a bank that was perfectly intact. A gate failing
      because of what previous runs left behind is exactly what this file is
      for. (The truncation guard in that suite was also wrong and has been
      fixed; both had to be, because either one alone still fails eventually.)

      Only rows with no `ext_key` — nothing the seed authored — and only those
      no paper points at, so a question that has been sat against is left alone
      and the foreign key cannot trip. */
const leftover = await q.all(
  `SELECT id FROM questions
    WHERE ext_key IS NULL
      AND id NOT IN (SELECT question_id FROM section_items)`);
for (const row of leftover) {
  await q.run('DELETE FROM questions WHERE id = ?', row.id);
}
say(leftover.length
  ? 'removed ' + leftover.length + ' question(s) left by earlier runs'
  : 'no leftover questions');
