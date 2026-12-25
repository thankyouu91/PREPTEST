/**
 * The data layer — SQLite embedded through node:sqlite (no native dependency).
 * Database file: data/prep.sqlite (gitignored, created and seeded on the first run).
 *
 * Conventions:
 * - Every query is a prepared statement with bound parameters (against SQL injection).
 * - A *_json column holds a JSON string; read it back with jparse().
 * - Times are stored as ISO-8601 UTC strings, so comparing and sorting is textual.
 */
'use strict';
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
/* The published part tables. A paper's shape is read from here and never
   written down a second time — see buildPaperFromBlueprint(). */
const EXAM_FORMATS = require('./data/exam-formats');

const DATA_DIR = path.join(__dirname, '..', 'data');
const DB_FILE = process.env.PREP_DB || path.join(DATA_DIR, 'prep.sqlite');

if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(DB_FILE), { recursive: true });

const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');

/* ---------------------- Two pragmas that are worth measuring ----------------------
 *
 * `synchronous` decides how often SQLite waits for the disk to confirm a write.
 * Measured on this project's own storage layer, one autocommit write at a time,
 * which is what a single autosave request does:
 *
 *     synchronous = FULL     0.246 ms per write    ~4,060 writes/s
 *     synchronous = NORMAL   0.026 ms per write   ~37,990 writes/s
 *
 * Nine times, for one line — and NORMAL is not a corner cut. Under WAL, SQLite
 * documents NORMAL as safe against corruption; what it gives up is durability
 * of the most recent transactions if the *operating system* dies or the machine
 * loses power. A crash of this process alone loses nothing, because the WAL is
 * already written — it is only the fsync that is deferred. FULL is the right
 * default for a rollback journal and an over-payment under WAL.
 *
 * The trade is worth naming plainly: in exchange for the throughput, a power
 * cut can cost the last few seconds of answers. That is recoverable — a learner
 * re-answers a question — and it is now backed by an actual backup, which it
 * was not before Block 0. Set PREP_SYNCHRONOUS=FULL to buy the durability back.
 *
 * `busy_timeout` is not an optimisation, it is a precondition. It is zero by
 * default, which means the instant two connections want the write lock the
 * loser gets SQLITE_BUSY immediately and the query throws. With one process
 * that almost never happens; with the cluster of Block 7 it happens constantly.
 * Five seconds is a ceiling to survive contention, not a target to sit at:
 * node:sqlite is synchronous, so a connection waiting on this lock blocks its
 * whole event loop for the duration. If waits ever get near it, that is the
 * signal to move to Postgres rather than to raise the number. */
const SYNCHRONOUS = (process.env.PREP_SYNCHRONOUS || 'NORMAL').toUpperCase();
/* OFF is deliberately not on this list. It is the setting where an OS crash can
   leave a *corrupt* database rather than merely a stale one, and no gain it
   offers over NORMAL is worth that on a system holding people's accounts. An
   env var that accepts it is an env var somebody eventually sets. */
if (!['NORMAL', 'FULL', 'EXTRA'].includes(SYNCHRONOUS)) {
  throw new Error('PREP_SYNCHRONOUS must be NORMAL, FULL or EXTRA — got ' + SYNCHRONOUS);
}
db.exec('PRAGMA synchronous = ' + SYNCHRONOUS);
db.exec('PRAGMA busy_timeout = ' + Number(process.env.PREP_BUSY_TIMEOUT_MS || 5000));

/* ============================== SCHEMA ==============================
   Held in a named constant rather than passed straight to db.exec(), because
   there is now a second reader: server/schema.js translates this same text into
   PostgreSQL for the move off SQLite. One definition, two dialects — a schema
   copied into a second file is a schema that is wrong within a month. */
const ERROR_LOG_SQL = `CREATE TABLE IF NOT EXISTS error_log (
  day     TEXT NOT NULL,
  source  TEXT NOT NULL,
  message TEXT NOT NULL,
  n       INTEGER NOT NULL,
  last_at TEXT NOT NULL,
  PRIMARY KEY (day, source, message)
);`;

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS admins (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'editor',          -- owner | editor
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,                  -- only the token's hash is stored
  admin_id INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  ua TEXT
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  pass_hash TEXT,
  verified INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',        -- active | locked
  interests_json TEXT NOT NULL DEFAULT '[]',
  note TEXT,
  created_at TEXT NOT NULL,
  last_login_at TEXT
);

-- Student sessions. Kept apart from the admin sessions table so neither area
-- can ever pick up the other's session; again, only the token's HASH is stored.
CREATE TABLE IF NOT EXISTS user_sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  ua TEXT
);

-- Sign-in lockout and sliding-window rate limiting.
--
-- These lived in two Maps in one process's memory, which was wrong in two ways
-- at once. A restart wiped every lockout, so the answer to "I am locked out"
-- was "restart the server" -- and it is the attacker who benefits most from a
-- counter that forgets. And on more than one instance the lockout becomes five
-- guesses PER INSTANCE, which quietly undoes it at exactly the moment there is
-- enough traffic to need it.
--
-- One row per hit rather than a counter or a JSON array: a sliding window needs
-- the individual timestamps, and COUNT(*) over a time range is race-free between
-- processes in a way that read-modify-write on a shared row is not.
CREATE TABLE IF NOT EXISTS throttle_hits (
  bucket TEXT NOT NULL,
  at     TEXT NOT NULL                           -- ISO 8601: sorts chronologically
);

CREATE INDEX IF NOT EXISTS idx_throttle_hits ON throttle_hits(bucket, at);

CREATE TABLE IF NOT EXISTS throttle_locks (
  bucket       TEXT PRIMARY KEY,
  fails        INTEGER NOT NULL DEFAULT 0,
  locked_until TEXT                              -- null while merely counting
);

CREATE INDEX IF NOT EXISTS idx_throttle_locks_until ON throttle_locks(locked_until);

-- One-use recovery codes for an administrator who has lost their authenticator.
--
-- Without these, enrolling a second factor is a way to lock yourself out of your
-- own platform permanently, and the honest advice would be "do not turn it on".
-- Only the HASH is stored, for the same reason session tokens are: a leaked
-- database must not hand over a working way in.
CREATE TABLE IF NOT EXISTS admin_recovery_codes (
  code_hash TEXT PRIMARY KEY,
  admin_id  INTEGER NOT NULL REFERENCES admins(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  used_at   TEXT
);

CREATE INDEX IF NOT EXISTS idx_recovery_admin ON admin_recovery_codes(admin_id, used_at);

CREATE TABLE IF NOT EXISTS families (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  sub TEXT NOT NULL,
  format TEXT NOT NULL,
  skills_json TEXT NOT NULL DEFAULT '[]',
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tests (
  id TEXT PRIMARY KEY,
  family_id TEXT NOT NULL REFERENCES families(id),
  title TEXT NOT NULL,
  level TEXT NOT NULL,
  duration_min INTEGER NOT NULL DEFAULT 0,
  scoring TEXT NOT NULL DEFAULT '',
  guide_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'draft',         -- draft | published | archived
  build_mode TEXT NOT NULL DEFAULT 'manual',    -- manual | auto
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  created_by INTEGER REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  test_id TEXT NOT NULL REFERENCES tests(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  skill TEXT NOT NULL,                          -- listening | reading | writing | speaking
  type TEXT NOT NULL,
  minutes INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS questions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  family_id TEXT NOT NULL REFERENCES families(id),
  skill TEXT NOT NULL,
  level TEXT NOT NULL,
  type TEXT NOT NULL,                           -- mcq | gap | essay | speaking
  prompt TEXT NOT NULL,
  options_json TEXT NOT NULL DEFAULT '[]',
  answer TEXT NOT NULL DEFAULT '',
  explanation TEXT NOT NULL DEFAULT '',
  tags_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',        -- active | retired
  created_at TEXT NOT NULL,
  created_by INTEGER REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS section_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  section_id INTEGER NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id) ON DELETE CASCADE,
  sort INTEGER NOT NULL DEFAULT 0,
  UNIQUE (section_id, question_id)
);

CREATE TABLE IF NOT EXISTS batches (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  unlock_type TEXT NOT NULL,
  unlock_ref TEXT NOT NULL,
  qty INTEGER NOT NULL,
  expires_at TEXT,
  created_at TEXT NOT NULL,
  created_by INTEGER REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS codes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  code TEXT NOT NULL UNIQUE,
  batch_id INTEGER REFERENCES batches(id) ON DELETE SET NULL,
  unlock_type TEXT NOT NULL,                    -- test | family | bundle
  unlock_ref TEXT NOT NULL,                     -- test id / family id / a comma-separated list of ids
  status TEXT NOT NULL DEFAULT 'unused',        -- unused | redeemed | revoked
  expires_at TEXT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  redeemed_at TEXT,
  note TEXT,
  created_at TEXT NOT NULL,
  created_by INTEGER REFERENCES admins(id)
);

CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  admin_id INTEGER REFERENCES admins(id) ON DELETE SET NULL,
  admin_name TEXT,
  action TEXT NOT NULL,
  target TEXT,
  meta_json TEXT NOT NULL DEFAULT '{}',
  ip TEXT,
  at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id),
  test_id TEXT NOT NULL REFERENCES tests(id),
  code_id INTEGER REFERENCES codes(id),         -- the exam code that opened it
  status TEXT NOT NULL DEFAULT 'in_progress',   -- in_progress | submitted
  started_at TEXT NOT NULL,
  submitted_at TEXT,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS attempt_parts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  section_id INTEGER NOT NULL REFERENCES sections(id),
  part TEXT,
  started_at TEXT,                              -- NULL until the candidate enters it
  ends_at TEXT,                                 -- stamped from started_at + minutes
  closed_at TEXT,
  UNIQUE (attempt_id, section_id)
);

CREATE TABLE IF NOT EXISTS attempt_answers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  section_id INTEGER NOT NULL REFERENCES sections(id),
  answer TEXT NOT NULL DEFAULT '',
  audio_key TEXT,                               -- spoken answer, in the storage adapter
  replays_used INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  UNIQUE (attempt_id, question_id)
);

CREATE TABLE IF NOT EXISTS attempt_scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  skill TEXT NOT NULL,                          -- listening | reading | writing | speaking | overall
  raw_earned REAL NOT NULL DEFAULT 0,
  raw_max REAL NOT NULL DEFAULT 0,
  scaled REAL,                                  -- on the exam's own scale (VPET: 0-10 in steps of 0.5)
  method TEXT NOT NULL DEFAULT '',              -- the conversion table used
  pending INTEGER NOT NULL DEFAULT 0,           -- 1 = items are still waiting on a human or AI marker
  at TEXT NOT NULL,
  UNIQUE (attempt_id, skill)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

/* Papers whose writing and speaking are still owed a mark.

   The marking pass used to live entirely in process memory: a queue, an array,
   and two callers — a submit, and an administrator pressing a button. Which
   meant a restart during a pass, and every deploy is one, dropped that work
   with nothing left behind that knew to pick it up. The candidate kept a null
   band for ever and nobody could see why.

   So the intention to mark a paper is written down. A row here says "this paper
   still owes marks, try again after next_try"; the row is deleted the moment
   nothing is outstanding. The try count drives the backoff, so a model that is
   down is retried soon and a paper that can never be finished — speaking with
   no transcription service configured — settles to once a day and costs nothing
   until somebody fixes the setting. */
CREATE TABLE IF NOT EXISTS ai_marking_backlog (
  attempt_id INTEGER PRIMARY KEY REFERENCES attempts(id) ON DELETE CASCADE,
  tries      INTEGER NOT NULL DEFAULT 0,
  next_try   TEXT NOT NULL,
  last_note  TEXT,
  updated_at TEXT NOT NULL
);

${ERROR_LOG_SQL}

/* One row per criterion per marked item — the working behind a Writing or
   Speaking mark, kept so a learner can see WHY, and so a disputed score can be
   traced (docs/SCORING.md §2.1, principle 4).

   evidence is a span quoted from the candidate's OWN answer, and it is stored
   only after server/rubric.js has found it there: a marking service is a
   language model, and a quotation it invented looks exactly like proof.

   rubric_version is not decoration. Criteria will change, and rescoring old
   marks when they do would erase the learner's record of getting better; each
   score keeps the version it was made under. */
CREATE TABLE IF NOT EXISTS rubric_scores (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  attempt_id  INTEGER NOT NULL REFERENCES attempts(id) ON DELETE CASCADE,
  question_id INTEGER NOT NULL REFERENCES questions(id),
  criterion   TEXT NOT NULL,
  score       REAL NOT NULL,
  evidence    TEXT,
  comment     TEXT,
  version     TEXT NOT NULL,
  marked_by   TEXT NOT NULL DEFAULT 'ai',
  at          TEXT NOT NULL,
  UNIQUE (attempt_id, question_id, criterion)
);
CREATE INDEX IF NOT EXISTS idx_rs_attempt ON rubric_scores (attempt_id);

/* One row per outgoing call to a model provider. A LEDGER, not a cache: it is
   what the daily spend ceilings in server/ai-budget.js are counted from, and
   the reason it is its own table rather than a count of rubric_scores is that
   a mark is a call that SUCCEEDED. A call that timed out after the model had
   already generated its answer costs exactly the same and leaves no mark, so
   counting results would let a failing provider bill without limit while the
   ceiling reported plenty of room. The row is written BEFORE the request goes
   out, for the same reason. */
CREATE TABLE IF NOT EXISTS ai_calls (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,            -- 'mark' | 'transcribe'
  user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
  attempt_id TEXT,
  outcome    TEXT NOT NULL DEFAULT 'started'
);

CREATE INDEX IF NOT EXISTS idx_q_filter  ON questions (family_id, skill, level, status);
CREATE INDEX IF NOT EXISTS idx_codes_st  ON codes (status, expires_at);
CREATE INDEX IF NOT EXISTS idx_sec_test  ON sections (test_id, sort);
CREATE INDEX IF NOT EXISTS idx_audit_at  ON audit (at DESC);
CREATE INDEX IF NOT EXISTS idx_att_user  ON attempts (user_id, status);
CREATE INDEX IF NOT EXISTS idx_att_ans   ON attempt_answers (attempt_id);
CREATE INDEX IF NOT EXISTS idx_att_score ON attempt_scores (attempt_id);
CREATE INDEX IF NOT EXISTS idx_ai_due    ON ai_marking_backlog (next_try);
CREATE INDEX IF NOT EXISTS idx_ai_calls   ON ai_calls (at DESC);
CREATE INDEX IF NOT EXISTS idx_ai_calls_u ON ai_calls (user_id, at DESC);
`;
db.exec(SCHEMA_SQL);

/* ============================ MIGRATIONS ============================
   CREATE TABLE IF NOT EXISTS never adds a column to a table that already
   exists, so databases created before a column was introduced would keep the
   old shape and every query touching that column would throw. Each entry
   below is checked against the live table and applied only when missing, so
   the same code boots a fresh database and an old one. */
/* Every migration records itself as it runs. server/schema.js needs this list to
   build the same tables on Postgres, and a hand-kept copy of it was wrong within
   five minutes of being written — it missed six columns. Collected here by the
   calls themselves, it cannot be missing one. */
const ADDED_COLUMNS = [];
const ADDED_INDEXES = [];

function addColumnIfMissing(table, column, definition) {
  ADDED_COLUMNS.push([table, column, definition]);
  const have = db.prepare(`PRAGMA table_info(${table})`).all().some(c => c.name === column);
  if (!have) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}

/** An index created beside a late column, recorded for the same reason. */
function addIndex(sql) {
  ADDED_INDEXES.push(sql);
  db.exec(sql);
}

/* Only one exam family is buildable right now; the rest are parked as
   coming_soon so the catalogue can show them without offering tests. */
addColumnIfMissing('families', 'status', "TEXT NOT NULL DEFAULT 'ready'");

/* VPET parts E, F, G, H and J play an MP3 to the candidate, so a question can
   own one audio file. Only the storage key lives here — the bytes are in
   whichever storage driver is configured (see server/storage.js). */
/* An exam code is now one sitting for one named candidate, and its result is
   looked up by a Test Identification Number printed on the report. UNIQUE comes
   from an index: SQLite's ALTER cannot add it. */
addColumnIfMissing('codes', 'candidate_name', 'TEXT');
addColumnIfMissing('codes', 'candidate_dob', 'TEXT');
addColumnIfMissing('codes', 'tin', 'TEXT');
addIndex('CREATE UNIQUE INDEX IF NOT EXISTS idx_codes_tin ON codes (tin)');

/* Second factor on the administrator sign-in. Added as columns rather than a
   table because there is exactly one per administrator, and a NULL secret is a
   complete and correct answer for "not enrolled". totp_last_counter is what
   makes a code single-use: a code stays valid for its whole 30-second step, so
   without it one glimpsed over a shoulder could be replayed. */
addColumnIfMissing('admins', 'totp_secret', 'TEXT');
addColumnIfMissing('admins', 'totp_enabled_at', 'TEXT');
addColumnIfMissing('admins', 'totp_last_counter', 'INTEGER');

addColumnIfMissing('questions', 'audio_key', 'TEXT');
addColumnIfMissing('questions', 'audio_bytes', 'INTEGER');
addColumnIfMissing('questions', 'audio_at', 'TEXT');
/* Which bundled recording is attached, by content hash. Without it the only way
   to know whether a re-recorded `say` has reached the database is to compare
   bytes, and attachBankAudio() would either re-upload all forty-four files on
   every boot or never notice a change. */
addColumnIfMissing('questions', 'audio_sha', 'TEXT');

/* Part G's spoken QUESTIONS, which are a second recording per item.
 *
 * `audio_key` is the item's stimulus — Part E's sentence, Part H's sentence,
 * Part J's story, and for Part G the passage its whole group shares. That left
 * Part G's three questions with no recording of their own, so the passage
 * played and then the candidate READ the questions off the screen. The real
 * part asks them out loud: a passage, then question one, answer, question two,
 * answer, question three, answer. Reading them instead quietly turns a
 * listening item into a reading one.
 *
 * A second slot rather than a second row: the paper is 58 items and a passage
 * is not one of them. Only Part G fills these today, and nothing else has to
 * know they exist. */
addColumnIfMissing('questions', 'question_audio_key', 'TEXT');
addColumnIfMissing('questions', 'question_audio_bytes', 'INTEGER');
addColumnIfMissing('questions', 'question_audio_at', 'TEXT');
addColumnIfMissing('questions', 'question_audio_sha', 'TEXT');

/* Playing Part G's spoken question must not spend the passage's single play.
   `replays_used` counts the stimulus; this counts the question, so the two
   budgets are independent and a candidate who hears question two has not
   thereby used up the passage they are answering about. */
addColumnIfMissing('attempt_answers', 'question_replays_used', 'INTEGER NOT NULL DEFAULT 0');

/* Which lettered VPET part an item belongs to (A-J), or NULL for families that
   have no part table. Skill alone cannot separate them: parts B and D are both
   writing essays, F and G are both listening multiple choice, H and J are both
   spoken answers to audio. Drawing those from one skill-wide pool builds an
   exam that looks right and asks the wrong things - a "repeat this sentence"
   item landing in "retell the story". The letter is what keeps each part
   drawing from its own pool. */
addColumnIfMissing('questions', 'part', 'TEXT');
addIndex('CREATE INDEX IF NOT EXISTS idx_q_part ON questions (family_id, part, status)');

/* A stable key for authored items, so the item bank can be re-seeded in place.
   The other content tables are reloaded by clearing them, which cannot work
   here: section_items holds a foreign key into questions, so clearing the bank
   would empty every test built from it. An external key gives each authored
   item an identity that survives, and the seed upserts against it — correcting
   a typo in an item reaches a running database without disturbing the tests
   that already use it, and without touching anything an admin wrote by hand.
   Existing rows keep NULL here; SQLite treats NULLs as distinct, so the unique
   index does not collide across them. */
addColumnIfMissing('questions', 'ext_key', 'TEXT');
/* Questions that share one stimulus.
   Part G is the reason: "You will hear a passage ... There will be three
   questions about the passage." One recording, heard once, three answers. The
   blueprint has said `group: 3` since the timing was corrected - the arithmetic
   already treats it as two groups of three rather than six items - but nothing
   in the database could express which three, so the paper was six unrelated
   passages wearing the part's name.
   Null for every part that is genuinely item-by-item, which is most of them. */
addColumnIfMissing('questions', 'group_key', 'TEXT');
addColumnIfMissing('questions', 'source', 'TEXT');
addColumnIfMissing('questions', 'licence', 'TEXT');
addIndex('CREATE UNIQUE INDEX IF NOT EXISTS idx_q_ext_key ON questions (ext_key)');

/* What the recording SAYS, on the row.
   The marker needs it: Part H is scored by comparing the transcript with the
   sentence the candidate heard, and Parts G and J are judged against the
   passage or story. Until now that text lived only in the authored file,
   looked up by ext_key — so an item written on the bank screen, which has no
   ext_key, was marked with nothing to compare against. `model_answer` is Part
   G's short correct reply, a reference for the marker and never a key: the
   `answer` column stays empty on every rubric-marked item, and must. */
addColumnIfMissing('questions', 'script', 'TEXT');
addColumnIfMissing('questions', 'model_answer', 'TEXT');

/* A section on a built test remembers which lettered part it is, so re-drawing
   its items later pulls from the same pool the generator used. Reading the
   letter back out of the section name would break the moment an admin renames
   it, which they are free to do. */
addColumnIfMissing('sections', 'part', 'TEXT');
/* The clock a part really gets. `minutes` cannot hold it: VPET times Part A at 25
   seconds an item and Part F at 15, so a minutes-only window is either generous
   or short by up to half a minute on every part, and the ten roundings do not
   cancel. `minutes` stays for the admin screen and the study pack; the deadline
   comes from here whenever it is set. */
addColumnIfMissing('sections', 'seconds', 'INTEGER');

/* The marking trail for each item (docs/SCORING.md §2.4). A mark has to be
explicable: when a candidate disputes one, it must be possible to see which items
were right, which were wrong and why — not just a final number. */
addColumnIfMissing('attempt_answers', 'earned', 'REAL');
addColumnIfMissing('attempt_answers', 'max_score', 'REAL');
addColumnIfMissing('attempt_answers', 'mark_note', 'TEXT');
addColumnIfMissing('attempt_answers', 'marked_at', 'TEXT');
/* The caps that fired on this item, as JSON, so the result screen can show each
   one in the reader's own language.

   They were already being explained — server/ai-marking-run.js appends each
   cap's sentence to mark_note — but only ever the English one, on a platform
   whose candidates are Vietnamese. Every cap in server/rubric.js has carried a
   `vi` since it was written and not one of them had ever reached a screen. That
   is worst for the newest cap, which tells somebody their answer was copied:
   an accusation nobody can read is punishment without the part that teaches.
   Nullable, and the note keeps its English sentences, so a mark made before
   this column existed still explains itself. */
addColumnIfMissing('attempt_answers', 'mark_caps', 'TEXT');

/* ============================== HELPERS ============================== */
const nowISO = () => new Date().toISOString();
const jparse = (s, fb) => { try { return JSON.parse(s); } catch (e) { return fb; } };

/* ============================ THE QUERY LAYER ============================
   Two interfaces over one engine, and the difference is the whole point.

   `qs` is synchronous and private to this file. The schema, the migrations and
   the seed below run once at require() time, before anything is listening, and
   CommonJS has no top-level await to offer them — so boot stays synchronous and
   stays here.

   `q` is asynchronous and is what every request goes through. SQLite answers
   synchronously underneath, so today the promise is already settled by the time
   it is handed back; the point is that the *call sites* no longer assume it.
   Postgres cannot answer synchronously, and rewriting several hundred callers
   in the same change that swaps the engine would mean a migration where a
   failure could be either. This slice moves the interface with the engine held
   still, so the test suite is a real answer at every step. */
const qs = {
  all(sql, ...p) { return db.prepare(sql).all(...p); },
  get(sql, ...p) { return db.prepare(sql).get(...p); },
  run(sql, ...p) { return db.prepare(sql).run(...p); },
  val(sql, ...p) { const r = db.prepare(sql).get(...p); return r ? Object.values(r)[0] : null; }
};

/* An async interface over one shared connection has a hazard a synchronous one
   cannot have: a transaction is now open across await points, so a statement
   belonging to some other request can land between BEGIN and COMMIT and be
   committed — or rolled back — with it. Two things keep that from happening.
   AsyncLocalStorage marks the calls that genuinely belong to the open
   transaction, and everything else waits for it to finish. Transactions
   themselves queue, because SQLite has no nested BEGIN.

   This is not scaffolding thrown away in the next slice: a pooled Postgres
   client has exactly this shape, where in-transaction statements go to the
   held client and the rest to the pool. Here "the pool" is one connection, so
   the rest waits instead. */
const { AsyncLocalStorage } = require('node:async_hooks');
const txScope = new AsyncLocalStorage();
let openTx = null;                 // { token, done } while a transaction runs
let txQueue = Promise.resolve();   // transactions run one at a time

/** Hold a statement that does not belong to the transaction currently open. */
async function outsideTx() {
  // A loop, not an if: the next queued transaction may start while we wait.
  while (openTx && txScope.getStore() !== openTx.token) await openTx.done;
}

const sqliteQ = {
  async all(sql, ...p) { await outsideTx(); return qs.all(sql, ...p); },
  async get(sql, ...p) { await outsideTx(); return qs.get(sql, ...p); },
  async run(sql, ...p) { await outsideTx(); return qs.run(sql, ...p); },
  async val(sql, ...p) { await outsideTx(); return qs.val(sql, ...p); }
};

/* ---------------------- Which engine answers a request ----------------------
 *
 * `DATABASE_URL` (or `PG_URL`) present means Postgres. Chosen here, at the top,
 * rather than at the export at the bottom, and that placement is the whole
 * point: `audit()` and `attachBankAudio()` further down close over `q`, so a
 * switch made later would have left those two writing to the SQLite file while
 * every other statement went to Postgres. An audit trail landing in a scratch
 * file nobody reads is precisely the sort of half-migration that looks fine.
 *
 * A facade rather than a reassignment, so `q` stays a `const` that every
 * reference in this file and every importer already points at.
 *
 * Note what does NOT switch: `qs`, the synchronous interface the schema, the
 * migrations and the seed below use. Those still run against SQLite on the way
 * up, because the seed is the only definition of the starter content there is
 * and it is written synchronously. On Postgres that local file is scratch —
 * `scripts/pg-migrate.mjs` runs this same boot and then copies the result
 * across, which is the deploy step, done once and on purpose rather than by
 * ten containers racing to CREATE TABLE.
 */
/* `DATABASE_URL` ONLY, and never `PG_URL`. The two variables mean different
   things and conflating them was a live bug for about an hour:

     DATABASE_URL  this deployment runs on Postgres
     PG_URL        here is a Postgres the TESTS may use

   scripts/verify.sh starts a throwaway cluster and `eval`s its `export PG_URL`,
   which then persists for the whole script — including `node server.js`. With
   both names switching the engine, the gate's own server quietly came up on a
   scratch database holding a different seed and different passwords, and a
   dozen student suites would have gone red for a reason nowhere near them. */
/* Two ways to be told to use PostgreSQL, because two kinds of deployment ask
   differently. `DATABASE_URL` is one string and is what a laptop, the test
   suite and a self-hosted server use. `PGHOST` and its siblings are what a
   managed database wants: there the password rotates on its own schedule and
   has no business being inside a URL, so it is fetched per connection from the
   secret `DB_PASSWORD_SECRET` names. Either one switches the engine; neither
   changes a line of the several hundred call sites above.

   `PG_URL` deliberately does NOT switch it. That variable belongs to the
   PostgreSQL test suites, and `scripts/verify.sh` exports it for the whole run
   — honouring it here would put the gate's own server on a scratch database. */
const PG_DSN = process.env.DATABASE_URL || '';
const PG_PARTS = !PG_DSN && !!process.env.PGHOST;
const pgHandle = (PG_DSN || PG_PARTS)
  ? require('./pg').createPg(PG_DSN ? { url: PG_DSN } : {})
  : null;
const engine = pgHandle ? 'postgres' : 'sqlite';
const live = pgHandle ? pgHandle.q : sqliteQ;

const q = {
  all: (sql, ...p) => live.all(sql, ...p),
  get: (sql, ...p) => live.get(sql, ...p),
  run: (sql, ...p) => live.run(sql, ...p),
  val: (sql, ...p) => live.val(sql, ...p)
};

/** Run several statements in one transaction (node:sqlite has no transaction API yet) */
function txSync(fn) {
  db.exec('BEGIN');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

/**
 * Run `fn` inside one transaction. `fn` may be async; every `q` call it makes,
 * however deep, is part of the transaction, and every `q` call made elsewhere
 * waits until it has committed or rolled back.
 */
function sqliteTx(fn) {
  /* Already inside one: join it rather than deadlocking on our own queue.
     SQLite would refuse a nested BEGIN anyway, so joining is also the only
     behaviour that could have worked. */
  if (txScope.getStore()) return (async () => fn())();

  const run = async () => {
    const token = {};
    let settle;
    openTx = { token, done: new Promise(r => { settle = r; }) };
    db.exec('BEGIN');
    try {
      const out = await txScope.run(token, fn);
      db.exec('COMMIT');
      return out;
    } catch (e) {
      db.exec('ROLLBACK');
      throw e;
    } finally {
      openTx = null;
      settle();
    }
  };

  const started = txQueue.then(run);
  txQueue = started.then(() => {}, () => {});   // the queue itself never rejects
  return started;
}

/* The same switch as `q` above, and it has to be a wrapper for the same
   reason: `tx` is imported by name in four modules and called inside this one,
   so reassigning it later would leave some callers holding the SQLite version.
   The two implementations have the same contract — join an open transaction
   rather than nesting, roll back on a throw — and differ where they should:
   under SQLite every other statement in the process waits for the open
   transaction because there is one connection, and under Postgres they do not. */
const tx = pgHandle ? pgHandle.tx : sqliteTx;

/** Mint a code as XXXX-XXXX-XXXX, leaving out the confusable characters (I, O, 0, 1) */
const CODE_ALPHA = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeCode() {
  const chunk = () => Array.from(crypto.randomBytes(4))
    .map(b => CODE_ALPHA[b % CODE_ALPHA.length]).join('');
  return chunk() + '-' + chunk() + '-' + chunk();
}

/* Async like everything else on the request path, and awaited by its callers
   rather than left to run whenever: an audit entry started inside a
   transaction and finished outside it records the wrong thing about a write
   that was rolled back. */
async function audit(req, action, target, meta) {
  const a = req && req.admin;
  await q.run(
    'INSERT INTO audit (admin_id, admin_name, action, target, meta_json, ip, at) VALUES (?,?,?,?,?,?,?)',
    a ? a.id : null, a ? a.username : 'system', action, target || null,
    JSON.stringify(meta || {}), (req && req.ip) || null, nowISO()
  );
}

/* ============================== SEED ============================== */
/* VPET is the only family being built right now; every other family is parked
   as coming_soon. Columns: id, name, sub, format, skills, sort, status. */
const FAMILIES = [
  ['vpet',  'VPET',  'Versant Professional English Test', 'Parts A-J, 58 items, AI scored speaking', ['listening','reading','writing','speaking'], 1, 'ready'],
  ['vept',  'VEPT',  'Vietnam English Proficiency Test', '4 skills, CEFR aligned', ['listening','reading','writing','speaking'], 2, 'coming_soon'],
  ['ote',   'OTE',   'Oxford Test of English',    'Adaptive, 4 modules, CEFR A2-B2', ['listening','reading','writing','speaking'], 3, 'coming_soon'],
  ['toeic', 'TOEIC', 'Test of English for International Communication', 'L&R / S&W, 990 point scale', ['listening','reading'], 4, 'coming_soon'],
  ['ielts', 'IELTS', 'International English Language Testing System',   '4 skills, band 0-9', ['listening','reading','writing','speaking'], 5, 'coming_soon'],
  ['pte',   'PTE',   'Pearson Test of English',   'Computer based, AI scored, 10-90 scale', ['listening','reading','writing','speaking'], 6, 'coming_soon']
];

/* Metadata only — the parts come from the blueprint. See the header of
   server/data/seed-tests.js for why the list lives in its own file. */
const { SEED_TESTS } = require('./data/seed-tests');

/* ------------------------------------------------------------------ *
 * Building a paper from the published blueprint
 * ------------------------------------------------------------------ */

/** The one full-length format a family publishes, or null. */
function fullFormatOf(familyId) {
  return EXAM_FORMATS.FORMATS.find(f => f.familyId === familyId && f.kind === 'full') || null;
}

/**
 * The parts a paper *should* have, and the exact questions each should hold.
 *
 * Two rules decide the items, and both exist because breaking either is what
 * broke the demo paper:
 *
 *   · A part draws only from questions tagged with its own letter. Drawing by
 *     skill instead looks reasonable until you notice three parts share a skill
 *     — A, B and D are all `writing` — and each then receives the same rows.
 *   · A question used by one part is off the table for the rest of the paper.
 *     Nothing else stops the same item appearing twice, and a duplicate is
 *     worse than it sounds: `attempt_answers` is keyed (attempt, question), so
 *     answering it in the later part overwrites the answer given in the earlier
 *     one.
 *
 * Where the bank cannot fill a part, the part is left short rather than padded
 * from somewhere else. A short part is visible and countable; a padded one asks
 * the wrong questions while looking complete.
 */
function plannedPaper(familyId, level) {
  const fmt = fullFormatOf(familyId);
  if (!fmt) return null;

  const used = new Set();
  return fmt.sections.map((bp, sort) => {
    const typeSql = bp.types && bp.types.length
      ? ` AND type IN (${bp.types.map(() => '?').join(',')})` : '';
    /* `ext_key IS NOT NULL` restricts this to the authored bank in
       server/data/vpet-items.js. A shipped paper is built from shipped content,
       and everything else in the questions table is not that: the exam-engine
       suite mints a couple of Part F items through the admin API on every run
       and retires them on the way out, so without this the demo paper's Part F
       would hold two items called "Engine test listening item 0" for as long as
       the suite's fixtures happened to be active, and none the rest of the time.
       A paper whose contents depend on whether a test ran recently is not a
       paper. Admin-authored papers are built by /admin/tests/generate, which
       draws from everything and is right to.

       Level is a preference, not a filter: a B1 paper prefers B1 items and falls
       back rather than leaving a part empty over a level mismatch. */
    const pool = qs.all(
      `SELECT id, group_key FROM questions
        WHERE family_id=? AND part=? AND status='active'
          AND ext_key IS NOT NULL AND ext_key<>''${typeSql}
        ORDER BY (level=?) DESC, id`,
      familyId, bp.part, ...(bp.types || []), level);

    /* Whole groups or none of them.
       Part G is three questions about ONE passage, and only the first of the
       three carries the recording. Taking them one at a time works only as long
       as they happen to be adjacent in id order - and the day a question is
       retired, or the bank is reordered, the draw splits a group and a
       candidate is asked about a passage they were never played. It would look
       like a content bug for weeks.
       A group that will not fit in what is left of the part is skipped rather
       than truncated, and the next one is tried. */
    const ids = [];
    const takenGroups = new Set();
    for (const row of pool) {
      if (ids.length >= bp.items) break;
      if (used.has(row.id)) continue;
      if (!row.group_key) { used.add(row.id); ids.push(row.id); continue; }
      if (takenGroups.has(row.group_key)) continue;
      const members = pool.filter(r => r.group_key === row.group_key && !used.has(r.id));
      if (ids.length + members.length > bp.items) continue;
      takenGroups.add(row.group_key);
      for (const m of members) { used.add(m.id); ids.push(m.id); }
    }
    return { sort, bp, ids };
  });
}

/**
 * Make the stored paper match plannedPaper(), and say so when it could not.
 *
 * Runs on every boot, so the production database is repaired rather than only
 * new installs — but it rewrites nothing that is already right, because a paper
 * rebuilt underneath a sitting in progress is a paper whose candidate loses
 * their place.
 *
 * Returns a list of parts the bank could not fill, `[]` when the paper is
 * complete, and null when there is no blueprint or no such test.
 */
function buildPaperFromBlueprint(testId, familyId, level) {
  const plan = plannedPaper(familyId, level);
  if (!plan) return null;
  if (!qs.val('SELECT 1 FROM tests WHERE id=?', testId)) return null;

  const at = nowISO();
  let changed = 0;

  for (const { sort, bp, ids } of plan) {
    const cur = qs.get(
      'SELECT id, name, skill, type, minutes, seconds, part FROM sections WHERE test_id=? AND sort=?',
      testId, sort);

    let secId;
    if (!cur) {
      qs.run('INSERT INTO sections (test_id,name,skill,type,minutes,seconds,sort,part) VALUES (?,?,?,?,?,?,?,?)',
        testId, bp.name, bp.skill, bp.type, bp.minutes, bp.seconds, sort, bp.part);
      secId = qs.val('SELECT id FROM sections WHERE test_id=? AND sort=?', testId, sort);
      changed++;
    } else {
      secId = cur.id;
      /* Minutes come from the blueprint too, with no exception for a value already
         stored. The first draft of this kept whatever was there, reasoning that the
         part table publishes item counts rather than timings and an admin may
         legitimately retime a part. The production box showed what that reasoning
         costs: its first four sections still carried 25, 35, 40 and 12 minutes from
         the retired four-block paper, so the rebuilt paper was correctly lettered
         A to J and ran 112 minutes. Those numbers were not somebody's choice, they
         were debris, and no rule could tell the two apart.
         An admin who wants different timings builds their own paper through
         /admin/tests/generate; this function only ever touches SEED_TESTS. */
      if (cur.name !== bp.name || cur.skill !== bp.skill || cur.type !== bp.type
          || cur.part !== bp.part || cur.minutes !== bp.minutes || cur.seconds !== bp.seconds) {
        qs.run('UPDATE sections SET name=?, skill=?, type=?, part=?, minutes=?, seconds=? WHERE id=?',
          bp.name, bp.skill, bp.type, bp.part, bp.minutes, bp.seconds, secId);
        changed++;
      }
    }

    const have = qs.all('SELECT question_id FROM section_items WHERE section_id=? ORDER BY sort', secId)
      .map(r => r.question_id);
    if (have.length === ids.length && have.every((id, i) => id === ids[i])) continue;

    qs.run('DELETE FROM section_items WHERE section_id=?', secId);
    const insI = db.prepare('INSERT INTO section_items (section_id,question_id,sort) VALUES (?,?,?)');
    ids.forEach((id, j) => insI.run(secId, id, j));
    changed++;
  }

  /* A paper built by the old code can carry parts the blueprint does not have.
     They go — unless somebody has already sat them, in which case dropping the
     row would take their answers with it (or, with foreign keys on, simply
     throw). Loud is the right answer there, not clever. */
  const extra = qs.all('SELECT id, name FROM sections WHERE test_id=? AND sort>=?', testId, plan.length);
  for (const s of extra) {
    const sat = qs.val('SELECT 1 FROM attempt_parts WHERE section_id=? LIMIT 1', s.id)
      || qs.val('SELECT 1 FROM attempt_answers WHERE section_id=? LIMIT 1', s.id);
    if (sat) {
      console.warn(`[paper] ${testId}: "${s.name}" is not in the blueprint but has been sat; left in place.`);
      continue;
    }
    qs.run('DELETE FROM sections WHERE id=?', s.id);
    changed++;
  }

  /* From the seconds: ten parts each rounded to a minute add up to a minute too many. */
  const minutes = Math.round(qs.val('SELECT COALESCE(SUM(COALESCE(seconds, minutes*60)),0) FROM sections WHERE test_id=?', testId) / 60);
  if (qs.val('SELECT duration_min FROM tests WHERE id=?', testId) !== minutes) {
    qs.run('UPDATE tests SET duration_min=?, updated_at=? WHERE id=?', minutes, at, testId);
    changed++;
  }

  const short = plan.filter(p => p.ids.length < p.bp.items)
    .map(p => `${p.bp.part} ${p.ids.length}/${p.bp.items}`);

  if (changed) {
    const total = plan.reduce((a, p) => a + p.ids.length, 0);
    const want = plan.reduce((a, p) => a + p.bp.items, 0);
    console.warn(`[paper] ${testId} rebuilt from the blueprint: ${plan.length} parts, ${total}/${want} items.`);
  }
  if (short.length) {
    console.warn(`[paper] ${testId}: the bank cannot fill ${short.length} part(s) — ${short.join(', ')}.`
      + ' Write the missing items (see docs/VPET-BLUEPRINT.md); the paper stays short until then.');
  }
  return short;
}

/**
 * Put the bank's bundled recordings into whatever store this install uses.
 *
 * Parts E to J are audio items: the words are in `say`, the recording
 * is committed at server/data/audio/<key>.mp3 by scripts/make-vpet-audio.mjs,
 * and the question row needs the storage key of a copy that server/storage.js
 * can serve. That copy is what this makes.
 *
 * Asynchronous, and therefore NOT part of seed(). Every storage driver except
 * the local disk one talks over the network, so the upload cannot happen at
 * require() time with the rest of the seeding. server.js awaits it in the block
 * that already runs before listen(), so nothing is ever served an item whose
 * audio has not landed.
 *
 * Idempotent by content hash: a recording already attached is skipped, a
 * re-recorded one replaces its predecessor and the old object is deleted. A
 * failure is reported and skipped rather than thrown - one unreachable bucket
 * must not stop the server from starting.
 */
async function attachBankAudio() {
  const storage = require('./storage');
  const dir = path.join(__dirname, 'data', 'audio');
  if (!fs.existsSync(dir)) return { attached: 0, missing: 0, failed: 0 };

  /* One recording per GROUP, matching scripts/make-vpet-audio.mjs.
     Part G's three questions each carry the passage so the marker can see it,
     but only the first is rendered and only the first is played - the exam
     plays a passage once. Counting the other two as "missing" would print a
     warning telling an operator to run `npm run audio:vpet`, which will not
     produce them, about a state that is correct. */
  const seenGroup = new Set();
  const bank = require('./data/vpet-items').rows();
  const items = bank.filter(r => {
    if (!r.say) return false;
    if (!r.group) return true;
    if (seenGroup.has(r.group)) return false;
    seenGroup.add(r.group);
    return true;
  });
  /* Part G's questions and Part F's replies, one per item — see slotFor() below. */
  for (const r of bank) if (r.sayNext) items.push({ key: r.key + '-q', part: r.part });
  let attached = 0, missing = 0, failed = 0;

  /* `<item key>-q.mp3` belongs in the item's SECOND audio slot, so the two can be
     played one after the other without either spending the other's single play. */
  const slotFor = key => key.endsWith('-q')
    ? { ext: key.slice(0, -2), key: 'question_audio_key', bytes: 'question_audio_bytes',
        at: 'question_audio_at', sha: 'question_audio_sha' }
    : { ext: key, key: 'audio_key', bytes: 'audio_bytes', at: 'audio_at', sha: 'audio_sha' };

  const stored = new Map((await q.all(
    `SELECT id, ext_key, audio_key, audio_sha, question_audio_key, question_audio_sha
       FROM questions WHERE ext_key IS NOT NULL`)).map(r => [r.ext_key, r]));

  for (const it of items) {
    const file = path.join(dir, it.key + '.mp3');
    if (!fs.existsSync(file)) { missing++; continue; }

    const slot = slotFor(it.key);
    const buf = fs.readFileSync(file);
    const sha = crypto.createHash('sha256').update(buf).digest('hex').slice(0, 16);
    const held = stored.get(slot.ext);
    if (!held) { missing++; continue; }
    const row = { id: held.id, k: held[slot.key], sha: held[slot.sha] };
    if (row.k && row.sha === sha) continue;

    try {
      const put = await storage.put(buf, 'audio/mpeg');
      await q.run(
        `UPDATE questions SET ${slot.key}=?, ${slot.bytes}=?, ${slot.at}=?, ${slot.sha}=? WHERE id=?`,
        put.key, put.bytes, nowISO(), sha, row.id);
      /* Only after the new one is safely recorded, so a crash in between leaves a
         stray object rather than a question pointing at nothing. */
      if (row.k && row.k !== put.key) {
        try { await storage.remove(row.k); } catch (e) { /* an orphan is not worth failing over */ }
      }
      attached++;
    } catch (e) {
      failed++;
      console.warn(`[audio] ${it.key}: could not be stored (${e && e.message}).`);
    }
  }

  if (attached) console.warn(`[audio] ${attached} bank recording(s) stored via ${storage.driverName()}.`);
  if (missing) {
    console.warn(`[audio] ${missing} item(s) have no recording on disk.`
      + ' Run `npm run audio:vpet` and commit what it writes.');
  }
  return { attached, missing, failed };
}

/** First-run seed (idempotent: it only runs while a table is empty) */
function seed() {
  const at = nowISO();

  /* Families are reference data: nothing in the admin UI edits them, so the
     table is reconciled with FAMILIES on every boot. That keeps an existing
     database in step when a family is renamed or parked as coming_soon,
     instead of only ever seeding an empty table. */
  const insFam = db.prepare(
    'INSERT INTO families (id,name,sub,format,skills_json,sort,status) VALUES (?,?,?,?,?,?,?)');
  const updFam = db.prepare(
    'UPDATE families SET name=?, sub=?, format=?, skills_json=?, sort=?, status=? WHERE id=?');
  for (const [id, name, sub, format, skills, sort, status] of FAMILIES) {
    const skillsJson = JSON.stringify(skills);
    if (qs.val('SELECT 1 FROM families WHERE id=?', id)) {
      updFam.run(name, sub, format, skillsJson, sort, status, id);
    } else {
      insFam.run(id, name, sub, format, skillsJson, sort, status);
    }
  }

  seedVpetItems();

  /* The seeded papers, reconciled on EVERY boot rather than only on an empty
     database — for the same reason the parts below are, and it took shipping the
     bug to see it.

     This block used to be wrapped in `if (!COUNT(*) FROM tests)`. That guard is
     true exactly once in a database's life, so adding a paper to SEED_TESTS
     added it to new installs and to nothing else: every existing database — the
     production box, every developer's copy, the gate's own — silently kept the
     old list. Level 2 was added to the list, the gate went green on the
     nine-hundred-line paper suite, and the paper was not in the database at all.
     Nothing failed, because the one function that would have noticed
     (buildPaperFromBlueprint) opens with `if (!SELECT 1 FROM tests) return null`
     and returns quietly. A missing paper looked exactly like a finished one.

     What is reconciled, and what is deliberately not:

       id, family, title, level   The seed's, always. `level` is not cosmetic —
                                  server/bands.js reads it to decide which of the
                                  two VPET instruments a sitting was, so a row
                                  that drifts from this list reports a candidate
                                  at the wrong CEFR level.
       duration / scoring / guide The blueprint's, always. The parts are already
                                  rebuilt from it every boot; leaving the paper's
                                  stated duration behind is how a paper comes to
                                  claim 112 minutes over ten parts adding to 58.
       status                     NOT touched once the row exists. Taking a
                                  broken paper out of the catalogue is an
                                  operator's decision, and a seed that republished
                                  it on the next restart would overrule the person
                                  who did it. Only a row being created for the
                                  first time takes its status from the list. */
  const insT = db.prepare(`INSERT INTO tests
    (id,family_id,title,level,duration_min,scoring,guide_json,status,build_mode,created_at,updated_at)
    VALUES (?,?,?,?,?,?,?,?,'manual',?,?)`);
  let added = 0, retitled = 0;
  for (const t of SEED_TESTS) {
    const fmt = fullFormatOf(t.family);
    const mins = fmt ? EXAM_FORMATS.totalMinutes(fmt) : 0;
    const scoring = fmt ? fmt.scoring : '';
    const guide = JSON.stringify(fmt ? fmt.guide : []);
    const cur = qs.get('SELECT family_id, title, level, duration_min, scoring, guide_json FROM tests WHERE id=?', t.id);

    if (!cur) {
      insT.run(t.id, t.family, t.title, t.level, mins, scoring, guide, t.status, at, at);
      added++;
      continue;
    }
    if (cur.family_id === t.family && cur.title === t.title && cur.level === t.level
        && cur.duration_min === mins && cur.scoring === scoring && cur.guide_json === guide) continue;

    qs.run('UPDATE tests SET family_id=?, title=?, level=?, duration_min=?, scoring=?, guide_json=?, updated_at=? WHERE id=?',
      t.family, t.title, t.level, mins, scoring, guide, at, t.id);
    retitled++;
  }
  if (added) console.warn(`[seed] ${added} seeded paper(s) added to this database.`);
  if (retitled) console.warn(`[seed] ${retitled} seeded paper(s) brought back in step with the list.`);

  /* The parts themselves are built from the blueprint, on every boot rather than
     only on a fresh database — the paper this repairs is already sitting on the
     production box, and a fix that only runs on an empty database would never
     reach it.

     Guarded, because this is the seed's only write that happens on EVERY boot
     rather than on an empty database. That difference matters: another process
     holding the file (a deploy where the old server has not exited yet, a script
     mid-run) turns a write into `SQLITE_BUSY`, and an unguarded one takes the
     new server down with it. A repair that cannot run right now must not stop
     the server from starting; the paper keeps whatever shape it had and the next
     clean boot fixes it. */
  for (const t of SEED_TESTS) {
    try {
      buildPaperFromBlueprint(t.id, t.family, t.level);
    } catch (e) {
      console.warn(`[paper] ${t.id}: could not be rebuilt from the blueprint this boot`
        + ` (${e && e.message}). Serving it as stored; scripts/test-paper.mjs will say if it is wrong.`);
    }
  }

  qs.run("INSERT INTO settings (key,value) VALUES ('brand.name','Test Prep') ON CONFLICT(key) DO NOTHING");
}

/* The VPET item bank.
   Upserted on ext_key rather than cleared and reloaded, because section_items
   holds a foreign key into questions: clearing the bank would empty every test
   built from it. An admin's own edits to prompt or status are left alone — only
   the authored rows carry an ext_key, and only those are touched. */
function seedVpetItems() {
  const rows = require('./data/vpet-items').rows();
  const at = nowISO();
  const ins = db.prepare(`INSERT INTO questions
      (ext_key, family_id, skill, level, type, part, group_key, prompt, options_json, answer,
       explanation, tags_json, source, licence, script, model_answer, status, created_at)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?, 'active', ?)
    ON CONFLICT(ext_key) DO UPDATE SET
      skill=excluded.skill, level=excluded.level, type=excluded.type,
      part=excluded.part, group_key=excluded.group_key, prompt=excluded.prompt,
      options_json=excluded.options_json,
      answer=excluded.answer, explanation=excluded.explanation,
      tags_json=excluded.tags_json, source=excluded.source, licence=excluded.licence,
      script=excluded.script, model_answer=excluded.model_answer`);

  let n = 0;
  txSync(() => {
    for (const r of rows) {
      const before = qs.val('SELECT 1 FROM questions WHERE ext_key=?', r.key);
      /* `say` and `modelAnswer` travel to the row, so the marker reads the
         same text for an authored item as for one written on the screen. */
      ins.run(r.key, 'vpet', r.skill, r.level, r.type, r.part, r.group || null, r.prompt,
        JSON.stringify(r.options), r.answer, r.explanation,
        JSON.stringify(r.tags), r.source, r.licence, r.say || null, r.modelAnswer || null, at);
      if (!before) n++;
    }
  });
  /* Anything authored that is no longer in the bank gets retired.
     The upsert above keys on ext_key, so RENAMING an item does not replace the
     old row - it inserts a second one and leaves the first behind, active, in
     the pool the paper draws from. That is not hypothetical: renaming Part G's
     keys to the bank convention left twenty-four orphans, and the next paper
     built from the blueprint drew six questions from a group of what looked
     like six because two generations were sitting in the same group.
     Retired rather than deleted: a sitting already taken points at these rows
     and its result would lose its questions. */
  const live = new Set(rows.map(r => r.key));
  const orphans = qs.all(
    "SELECT id, ext_key FROM questions WHERE ext_key IS NOT NULL AND ext_key<>'' AND status='active'")
    .filter(r => !live.has(r.ext_key));
  if (orphans.length) {
    txSync(() => {
      for (const o of orphans) db.prepare("UPDATE questions SET status='retired' WHERE id=?").run(o.id);
    });
    console.warn(`[seed] ${orphans.length} bank item(s) retired: no longer in the authored bank.`);
  }
  if (n) console.warn(`[seed] ${n} VPET bank item(s) added.`);
}

seed();

/**
 * Prove the connection before anything is served.
 *
 * Called by server.js and awaited before `listen`. On SQLite it is a no-op that
 * still returns the same shape, so the caller needs no branch. On Postgres it
 * fails LOUDLY and early: a process that starts, binds the port and then errors
 * on every request is worse than one that never came up, because a health check
 * on the port alone would call it well.
 */
async function connectEngine() {
  if (engine !== 'postgres') return { engine, file: DB_FILE };
  const info = await pgHandle.connect();
  /* If the schema is not there, the deploy step has not been run. Saying that
     is more use than three hundred "relation does not exist" errors. */
  const n = await pgHandle.q.val(
    "SELECT COUNT(*) c FROM information_schema.tables WHERE table_schema = current_schema()");
  if (Number(n) === 0) {
    throw new Error('PostgreSQL is reachable but empty. Run: PG_URL=… npm run pg:migrate -- --yes');
  }

  /* Supabase publishes the public schema on an address of its own, open to anybody
     with the project's public key, unless a table has row security. This program
     owns the tables, and row security does not apply to the owner.
     The error log is made here because it is newer than the live database. */
  try {
    await pgHandle.pool.query(ERROR_LOG_SQL);
    await pgHandle.pool.query(`DO $$ DECLARE t regclass; BEGIN
      FOR t IN SELECT oid FROM pg_class WHERE relnamespace = current_schema()::regnamespace AND relkind = 'r' AND NOT relrowsecurity
      LOOP EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', t); END LOOP; END $$`);
  } catch (e) {
    console.error('[db] row security or the error log could not be set up: ' + (e && e.message));
  }

  /* Present is not the same as current.
   *
   * addColumnIfMissing() runs ALTER TABLE against the SQLite handle, which on a
   * Postgres deployment is a scratch file. The live schema gets those columns
   * only through fullPostgresDdl(), which only scripts/pg-migrate.mjs runs. So a
   * deploy that adds a column and skips the migrate step comes up perfectly
   * healthy and is wrong in a way nothing points at: a SELECT * hands back a row
   * without the column, the reader sees `undefined` and treats it as false, and
   * the first write to it is a 500 on whichever route the person happened to
   * use. A learner's notification preferences reading "all off" is not an error
   * anybody reports — it just looks like the setting.
   *
   * Checked against ADDED_COLUMNS rather than a list written here, so a column
   * added in six months is covered by having been added. Counting tables could
   * never have caught this; the tables were all there.
   *
   * The gate cannot see this either: every Postgres suite builds its schema
   * fresh from fullPostgresDdl and therefore always has the columns. */
  const want = new Map();
  for (const [table, column] of ADDED_COLUMNS) {
    if (!want.has(table)) want.set(table, new Set());
    want.get(table).add(column.toLowerCase());
  }
  const have = await pgHandle.q.all(
    'SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = current_schema()');
  const seen = new Map();
  for (const r of have) {
    const t = String(r.table_name);
    if (!seen.has(t)) seen.set(t, new Set());
    seen.get(t).add(String(r.column_name).toLowerCase());
  }
  const missing = [];
  for (const [table, cols] of want) {
    const got = seen.get(table);
    if (!got) continue;                       // the table itself is absent; the count check owns that
    for (const c of cols) if (!got.has(c)) missing.push(table + '.' + c);
  }
  if (missing.length) {
    throw new Error('PostgreSQL is behind this build by ' + missing.length + ' column(s): '
      + missing.slice(0, 8).join(', ') + (missing.length > 8 ? ', …' : '')
      + '. Run the deploy step: PG_URL=… npm run pg:migrate -- --yes');
  }

  return { engine, tables: Number(n), idTables: info.idTables.length };
}

module.exports = { db, q, tx, engine, connectEngine, pg: pgHandle,
  /* The SQLite interface by name, whatever engine is configured. Exported for
     scripts/test-pg-driver.mjs alone: that suite's whole method is running an
     operation on BOTH engines and comparing, and once `q` follows DATABASE_URL
     it would otherwise have been comparing Postgres with itself and passing. */
  sqliteQ,
  nowISO, jparse, makeCode, audit, DB_FILE,
  SCHEMA_SQL, ADDED_COLUMNS, ADDED_INDEXES,
  /* Exported for scripts/test-paper.mjs, which checks a stored paper against
     the same plan the builder works from. */
  fullFormatOf, plannedPaper, buildPaperFromBlueprint, attachBankAudio };
