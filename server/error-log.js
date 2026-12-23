/**
 * What went wrong, counted per day, for the daily report (server/ops-api.js).
 *
 * The same trouble five hundred times is one row with a number on it, so a bad
 * day cannot fill the database. Kept in memory for a few seconds first: noting an
 * error costs the request nothing, and what happens while the database is away is
 * written once it is back.
 */
'use strict';
const { q, nowISO } = require('./db');

const FLUSH_MS = 10e3;
const MOST = 500;
const KEEP_DAYS = 90;
let waiting = new Map();

/** The date in Vietnam, where the exams are. */
const dayOf = ms => new Date(ms + 7 * 3600e3).toISOString().slice(0, 10);

/** @param source server | slow | marking | browser | crash | start */
function note(source, message, n = 1, at = nowISO()) {
  /* Request ids, codes and TINs would make every row unique, and do not belong here. */
  const text = String(message || '(không có nội dung)').replace(/(?=[\w-]*\d)[\w-]{9,}/g, '…').slice(0, 200);
  const day = dayOf(Date.parse(at));
  const key = [day, source, text].join('\n');
  const old = waiting.get(key);
  if (!old && waiting.size >= MOST) return;
  waiting.set(key, { day, source, text, n: (old ? old.n : 0) + n, at });
}

async function flush() {
  const rows = [...waiting.values()];
  if (!rows.length) return;
  waiting = new Map();
  try {
    await q.run(`INSERT INTO error_log (day,source,message,n,last_at) VALUES ${rows.map(() => '(?,?,?,?,?)').join(',')}
      ON CONFLICT(day,source,message) DO UPDATE SET n=error_log.n+excluded.n, last_at=excluded.last_at`,
    ...rows.flatMap(r => [r.day, r.source, r.text, r.n, r.at]));
  } catch (e) {
    console.error('[errors] not written yet: ' + (e && e.message));
    for (const r of rows) note(r.source, r.text, r.n, r.at);
  }
}
setInterval(flush, FLUSH_MS).unref();

const purge = () => q.run('DELETE FROM error_log WHERE day < ?', dayOf(Date.now() - KEEP_DAYS * 864e5));

module.exports = { note, flush, purge, dayOf };
