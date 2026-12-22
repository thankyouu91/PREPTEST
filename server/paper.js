/**
 * Every paper with its parts, items and recordings, kept in memory.
 *
 * All candidates read the same few papers and nobody but an administrator
 * changes them, while the database is 80 ms away: reading them once a minute
 * instead of at every click is most of what makes the exam screen answer fast.
 */
'use strict';
const { q } = require('./db');
const storage = require('./storage');

/* An edit clears the copy of the container it was made on (server/api.js);
   the others notice within a minute. */
const FRESH_MS = 60e3;
let copy = null;
let until = 0;

const forget = () => { copy = null; };

/** `{ tests: Map(id → test with .sections), sections: Map(id → section with .items) }` */
function papers() {
  if (!copy || Date.now() > until) {
    until = Date.now() + FRESH_MS;
    const mine = copy = read().catch(e => { if (copy === mine) copy = null; throw e; });
  }
  return copy;
}

async function read() {
  const [tests, sections, items] = await Promise.all([
    q.all('SELECT t.*, f.status AS family_status FROM tests t LEFT JOIN families f ON f.id = t.family_id'),
    q.all('SELECT * FROM sections ORDER BY sort, id'),
    q.all(`SELECT si.section_id, qs.id, qs.prompt, qs.type, qs.options_json, qs.audio_key, qs.question_audio_key
             FROM section_items si JOIN questions qs ON qs.id = si.question_id ORDER BY si.sort, si.id`)
  ]);
  const out = {
    tests: new Map(tests.map(t => [t.id, { ...t, sections: [] }])),
    sections: new Map(sections.map(s => [Number(s.id), { ...s, items: [] }]))
  };
  for (const s of out.sections.values()) { const t = out.tests.get(s.test_id); if (t) t.sections.push(s); }
  for (const i of items) { const s = out.sections.get(Number(i.section_id)); if (s) s.items.push(i); }
  return out;
}

/* The bank's recordings, 20 MB in all. A new recording gets a new key, so a copy
   is never out of date.
   shortcut: dropped all at once when it is full, evict by age if the bank grows. */
const HOLD_BYTES = 200e6;
const held = new Map();
let heldBytes = 0;

async function recording(key) {
  if (held.has(key)) return held.get(key);
  const { body } = await storage.get(key);
  if (heldBytes + body.length > HOLD_BYTES) { held.clear(); heldBytes = 0; }
  if (!held.has(key)) heldBytes += body.length;
  held.set(key, body);
  return body;
}

module.exports = { papers, forget, recording };
