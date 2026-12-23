/**
 * Authentication, and the guards around the admin area.
 *
 * - Passwords: scrypt (in Node already, so no native bcrypt) plus a random salt,
 *   compared with timingSafeEqual.
 * - Sessions: a random 32-byte token in an HttpOnly cookie; the database keeps only
 *   the token's HASH, so a leaked database cannot reconstruct a cookie.
 * - CSRF: double-submit. The prep_csrf cookie (readable by JS) must match the
 *   X-CSRF-Token header on every state-changing request.
 * - Against password guessing: failures are counted per IP and per account, with a
 *   15-minute temporary lock. Both the count and the lock live in the database,
 *   not in process memory, so a restart does not clear them and a second instance
 *   shares them.
 */
'use strict';
const crypto = require('crypto');
const { q, nowISO, audit } = require('./db');

const SESSION_HOURS = 8;
const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 };

/* ----------------------------- Passwords ----------------------------- */
function hashPassword(pw) {
  const salt = crypto.randomBytes(16);
  const key = crypto.scryptSync(pw, salt, SCRYPT.keylen, { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p });
  return ['scrypt', SCRYPT.N, SCRYPT.r, SCRYPT.p, salt.toString('base64'), key.toString('base64')].join('$');
}

function verifyPassword(pw, stored) {
  if (!stored) return false;
  const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const salt = Buffer.from(saltB64 || '', 'base64');
  const expected = Buffer.from(keyB64 || '', 'base64');
  /* A stored hash whose key segment is empty asks scryptSync for a zero-length
     key, and timingSafeEqual of two empty buffers is true — so a row somebody
     blanked by hand would accept every password. Nothing this module writes is
     shorter than SCRYPT.keylen; nothing shorter is a hash. */
  if (expected.length < 32 || !salt.length) return false;
  let actual;
  try {
    actual = crypto.scryptSync(pw, salt, expected.length, { N: +N, r: +r, p: +p });
  } catch (e) { return false; }
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/* ------------------------------ Cookie ------------------------------ */
function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    /* One bad pair must not take the process down. decodeURIComponent throws
       on a stray percent sign, and the jar is shared with whatever else lives
       on the domain — another application's cookie, or one edited by hand.
       Measured on 58912e2, the version before this try: ensureCsrfCookie()
       calls this from inside the HTML file-read callback, outside anything
       Express catches, so the URIError became an uncaughtException —
       "[lifecycle] FATAL uncaughtException: URI malformed", exit 1, every open
       connection dropped. One browser carrying a stale cookie from another
       application on the domain was a restart per page view, for a value this
       server never set and never reads. */
    try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
    catch (e) { /* not ours, and not worth an outage */ }
  }
  return out;
}

/**
 * Did this request reach us over TLS — whatever the environment claims?
 *
 * Deliberately NOT `req.secure` alone. `req.secure` believes X-Forwarded-Proto
 * only as far as TRUST_PROXY allows, and the failure this exists to survive is
 * precisely the one where the environment went missing: no NODE_ENV, and no
 * TRUST_PROXY either, so `req.secure` reads false on a request that genuinely
 * arrived over HTTPS. Reading the header directly is the only thing that still
 * knows the truth at that moment.
 *
 * Trusting an unverified header is safe HERE and nowhere else, because of the
 * direction it can be wrong in. A forged `X-Forwarded-Proto: https` can only
 * make the sender's OWN cookie carry Secure — a restriction, not a permission,
 * and one that hurts nobody but the forger. Compare req.ip, where believing the
 * same class of header hands an attacker somebody else's rate-limit bucket;
 * that one stays gated on TRUST_PROXY.
 */
function arrivedOverTls(req) {
  if (!req) return false;
  if (req.secure) return true;
  const claimed = req.headers && req.headers['x-forwarded-proto'];
  return String(claimed || '').split(',')[0].trim().toLowerCase() === 'https';
}

/* Secure on in production, without needing a second switch — and on any request
   that actually came over TLS, whether or not the environment says so.
 *
   It used to be `FORCE_SECURE_COOKIE === '1'` alone, so NODE_ENV=production by
   itself shipped session cookies that a browser would send over plain HTTP —
   two switches for one intention, which is how a deployment goes out unprotected
   while looking configured. Production then opted in by itself, which was better
   and still not enough: it made the flag depend on ONE environment variable
   surviving, and on 26/08/2026 that variable did not. A file-permission mistake
   left the process without NODE_ENV, the site kept serving happily over HTTPS,
   and every session cookie went out without Secure. Nothing failed, nothing was
   logged, and the only reason it was caught is that somebody looked.
 *
   So the request itself now gets a vote, and it is the deciding one. A missing
   variable can no longer downgrade a connection that is demonstrably encrypted.
   The env var stays as an explicit override in both directions: '1' to force it
   on for a dev box behind a TLS proxy, '0' to force it off if a production run
   ever has to serve plain HTTP on purpose — and security.js says so out loud
   when that override is what is holding Secure off. */
function cookieIsSecure(env, req) {
  const forced = (env || {}).FORCE_SECURE_COOKIE;
  if (forced === '1') return true;
  if (forced === '0') return false;
  if (arrivedOverTls(req)) return true;
  return (env || {}).NODE_ENV === 'production';
}

function setCookie(res, name, value, opts) {
  opts = opts || {};
  const bits = [`${name}=${encodeURIComponent(value)}`, 'Path=/', 'SameSite=Strict'];
  if (opts.httpOnly !== false) bits.push('HttpOnly');
  if (opts.maxAge != null) bits.push('Max-Age=' + opts.maxAge);
  /* res.req is Express's back-reference to the request being answered. Reading
     it here rather than threading a `req` through a dozen call sites keeps every
     caller unchanged, and means no future one can forget to pass it. */
  if (cookieIsSecure(process.env, res && res.req)) bits.push('Secure');
  const prev = res.getHeader('Set-Cookie');
  const list = prev ? (Array.isArray(prev) ? prev.slice() : [prev]) : [];
  list.push(bits.join('; '));
  res.setHeader('Set-Cookie', list);
}

/* ------------------------------ Sessions ------------------------------ */
const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');

async function createSession(adminId, req, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const expires = new Date(Date.now() + SESSION_HOURS * 3600e3).toISOString();
  await q.run('INSERT INTO sessions (token_hash, admin_id, created_at, expires_at, ip, ua) VALUES (?,?,?,?,?,?)',
    sha256(token), adminId, nowISO(), expires, req.ip || null, (req.headers['user-agent'] || '').slice(0, 200));
  setCookie(res, 'prep_admin', token, { maxAge: SESSION_HOURS * 3600 });
  setCookie(res, 'prep_csrf', crypto.randomBytes(24).toString('base64url'),
    { httpOnly: false, maxAge: SESSION_HOURS * 3600 });
  return token;
}

async function destroySession(req, res) {
  const token = parseCookies(req).prep_admin;
  if (token) await q.run('DELETE FROM sessions WHERE token_hash=?', sha256(token));
  setCookie(res, 'prep_admin', '', { maxAge: 0 });
  setCookie(res, 'prep_csrf', '', { httpOnly: false, maxAge: 0 });
}

async function currentAdmin(req) {
  const token = parseCookies(req).prep_admin;
  if (!token) return null;
  const row = await q.get(
    `SELECT a.id, a.username, a.name, a.role, s.expires_at
       FROM sessions s JOIN admins a ON a.id = s.admin_id
      WHERE s.token_hash = ? AND a.active = 1`, sha256(token));
  if (!row) return null;
  if (row.expires_at <= nowISO()) {                 // an expired session is cleared out on sight
    await q.run('DELETE FROM sessions WHERE token_hash=?', sha256(token));
    return null;
  }
  return { id: row.id, username: row.username, name: row.name, role: row.role };
}

/** Sweep out expired sessions and spent throttle rows (called periodically) */
async function purgeSessions() {
  await q.run('DELETE FROM sessions WHERE expires_at <= ?', nowISO());
  await q.run('DELETE FROM user_sessions WHERE expires_at <= ?', nowISO());
  /* Throttle rows are the only table here that grows with ordinary traffic
     rather than with people, so it is the one that needs sweeping rather than
     merely tidying. The longest window any caller asks for is an hour, so two
     hours is well clear of anything still being counted. */
  await q.run('DELETE FROM throttle_hits WHERE at <= ?', new Date(Date.now() - 2 * 3600e3).toISOString());
  await require('./error-log').purge();
  await q.run('DELETE FROM throttle_locks WHERE locked_until IS NOT NULL AND locked_until <= ?', nowISO());
}

/* --------------------------- Student sessions ---------------------------
   A cookie of its own (prep_user) and a table of its own (user_sessions), so the
   student area and the admin area can never pick up each other's session. Same
   mechanism: a 32-byte token, only its hash stored, HttpOnly + SameSite=Strict. */
const USER_SESSION_DAYS = 14;

async function createUserSession(userId, req, res) {
  const token = crypto.randomBytes(32).toString('base64url');
  const maxAge = USER_SESSION_DAYS * 86400;
  const expires = new Date(Date.now() + maxAge * 1000).toISOString();
  await q.run('INSERT INTO user_sessions (token_hash, user_id, created_at, expires_at, ip, ua) VALUES (?,?,?,?,?,?)',
    sha256(token), userId, nowISO(), expires, req.ip || null, (req.headers['user-agent'] || '').slice(0, 200));
  remember(sha256(token), userId);
  setCookie(res, 'prep_user', token, { maxAge });
  setCookie(res, 'prep_csrf', crypto.randomBytes(24).toString('base64url'), { httpOnly: false, maxAge });
  return token;
}

/* Every HTML page carries a CSRF token, signed in or not, so csrfGuard covers
   entering a code and signing in too. Those rotate it. */
function ensureCsrfCookie(req, res) {
  if (parseCookies(req).prep_csrf) return false;
  setCookie(res, 'prep_csrf', crypto.randomBytes(24).toString('base64url'),
    { httpOnly: false, maxAge: USER_SESSION_DAYS * 86400 });
  return true;
}

/* Who a candidate's cookie belongs to never changes, and every click asks. The
   sitting itself is checked in the database each time (server/exam-api.js), so a
   session remembered a few minutes too long opens nothing. Administrators are not
   remembered: signing one out has to work at once. */
const REMEMBER_MS = 5 * 60e3;
const remembered = new Map();                    // token hash → { id, until }

async function currentUser(req) {
  const token = parseCookies(req).prep_user;
  if (!token) return null;
  const hash = sha256(token);
  const known = remembered.get(hash);
  if (known && known.until > Date.now()) return { id: known.id };
  const row = await q.get(
    `SELECT u.id FROM user_sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.expires_at > ? AND u.status = 'active'`, hash, nowISO());
  if (!row) { remembered.delete(hash); return null; }
  remember(hash, row.id);
  return { id: row.id };
}

function remember(hash, id) {
  if (remembered.size > 10000) remembered.clear();
  remembered.set(hash, { id, until: Date.now() + REMEMBER_MS });
}

async function requireUser(req, res, next) {
  const user = await currentUser(req);
  if (!user) return res.status(401).json({ error: 'Not signed in, or the session has expired.' });
  req.user = user;
  next();
}

/* --------------------------- Against guessing ---------------------------
   Both the lockout and the sliding window live in the database. They used to be
   two Maps in this process's memory, which was wrong twice over: a restart wiped
   every lockout — and a counter that forgets is a counter that helps whoever is
   guessing — and across more than one instance the lockout silently became five
   attempts PER INSTANCE.

   Reading and writing on every failed sign-in and every write request is the
   cost. It is a handful of indexed statements against a local database, which
   is the same order of cost as the scrypt verification standing next to it. */
const LOCK_MS = 15 * 60e3;

/**
 * How many failed sign-ins lock a name for fifteen minutes.
 *
 * Not configurable, and deliberately so. This was briefly an environment
 * variable the test gate could raise, on the theory that the gate's own
 * deliberate wrong passwords were locking an account a later step needed. They
 * are not: the bucket below is IP × USERNAME, so each throwaway name in the
 * suite carries its own count. A number the gate can turn off is a number the
 * gate stops testing.
 */
const MAX_ATTEMPTS = 5;

function throttleKey(req, username) {
  return (req.ip || '?') + '|' + String(username || '').toLowerCase();
}

/** Seconds still to wait, or 0 when not locked. Clears a lock that has run out. */
async function isLocked(key) {
  const row = await q.get('SELECT locked_until FROM throttle_locks WHERE bucket=?', key);
  if (!row || !row.locked_until) return 0;
  const left = Date.parse(row.locked_until) - Date.now();
  if (left > 0) return Math.ceil(left / 1000);
  await q.run('DELETE FROM throttle_locks WHERE bucket=?', key);
  return 0;
}

async function noteFailure(key) {
  /* One statement so two processes cannot both read 4 and both write 5. */
  await q.run(`INSERT INTO throttle_locks (bucket, fails) VALUES (?, 1)
         ON CONFLICT(bucket) DO UPDATE SET fails = throttle_locks.fails + 1`, key);
  const fails = await q.val('SELECT fails FROM throttle_locks WHERE bucket=?', key);
  if (fails >= MAX_ATTEMPTS) {
    await q.run('UPDATE throttle_locks SET fails=0, locked_until=? WHERE bucket=?',
      new Date(Date.now() + LOCK_MS).toISOString(), key);
  }
}

async function clearFailures(key) { await q.run('DELETE FROM throttle_locks WHERE bucket=?', key); }

/** Every lockout, cleared. The escape hatch for an administrator locked out. */
async function clearAllLocks() {
  const n = await q.val('SELECT COUNT(*) c FROM throttle_locks');
  await q.run('DELETE FROM throttle_locks');
  return n;
}

/* --------------------- Shared rate limiting ---------------------
   A sliding window over one row per hit. A counter column would be cheaper and
   wrong: the window has to know WHEN each hit landed, and COUNT(*) over a time
   range is race-free between processes in a way that read-modify-write on a
   shared row is not. */

/** Returns 0 while there is room, or the seconds to wait once the cap is hit.
    Spends nothing: the caller calls rateLimitNote() for what should count. */
async function rateLimitPeek(key, max, windowMs) {
  const now = Date.now();
  const cutoff = new Date(now - windowMs).toISOString();
  /* A plain COUNT(*), and it was nearly replaced with a LIMIT-bounded subquery
     before the replacement was measured properly. The worry was that the scan
     grows with the bucket, so the check would cost more exactly as the caller
     got busier. Measured on this box with the read ceiling at 1200/min:
     0.094 ms against a fresh bucket, 0.106 ms with 145,200 rows in it — because
     `idx_throttle_hits (bucket, at)` means aged-out rows are never visited, and
     because a bucket cannot hold more than `max` rows INSIDE the window: at the
     cap, its callers stop calling rateLimitNote(). The scan is already bounded
     by the cap itself. Left alone. */
  const hits = await q.val('SELECT COUNT(*) c FROM throttle_hits WHERE bucket=? AND at > ?', key, cutoff);
  if (hits < max) return 0;
  const oldest = await q.val('SELECT MIN(at) m FROM throttle_hits WHERE bucket=? AND at > ?', key, cutoff);
  /* Never 0 while the cap is reached: the caller reads 0 as "go ahead", so a
     window expiring within the current second must still answer "wait 1". */
  return Math.max(1, Math.ceil((windowMs - (now - Date.parse(oldest))) / 1000));
}

/** Spend one allowance against a key. */
async function rateLimitNote(key) {
  await q.run('INSERT INTO throttle_hits (bucket, at) VALUES (?,?)', key, nowISO());
}

/* ---------------------- Second factor, admin side ----------------------
   The engine is in server/totp.js, checked against the RFC 6238 vectors. What
   lives here is the part that touches accounts: whether one is enrolled, and
   the recovery codes that stop enrolment from being a way to lock yourself out
   of your own platform for ever. */
const totp = require('./totp');

const totpEnabled = admin => !!(admin && admin.totp_secret && admin.totp_enabled_at);

/**
 * Check a submitted second factor against an administrator row.
 *
 * Returns 'totp', 'recovery', or null. A successful TOTP burns its counter so
 * the same code cannot be presented twice within its 30-second life; a
 * successful recovery code is spent outright.
 */
async function verifySecondFactor(admin, submitted) {
  const code = String(submitted || '').replace(/[\s-]/g, '');
  if (!code) return null;

  const counter = totp.verify(admin.totp_secret, code, { lastCounter: admin.totp_last_counter });
  if (counter !== null) {
    await q.run('UPDATE admins SET totp_last_counter=? WHERE id=?', counter, admin.id);
    return 'totp';
  }

  /* Recovery codes are longer than six digits, so a TOTP attempt never
     accidentally consumes one and the two never collide. */
  const row = await q.get(
    'SELECT code_hash FROM admin_recovery_codes WHERE admin_id=? AND code_hash=? AND used_at IS NULL',
    admin.id, sha256(code.toUpperCase()));
  if (row) {
    await q.run('UPDATE admin_recovery_codes SET used_at=? WHERE code_hash=?', nowISO(), row.code_hash);
    return 'recovery';
  }
  return null;
}

/** Mint a fresh set of recovery codes, replacing any that are left. Returns them once. */
async function issueRecoveryCodes(adminId, howMany = 10) {
  await q.run('DELETE FROM admin_recovery_codes WHERE admin_id=?', adminId);
  const codes = [];
  for (let i = 0; i < howMany; i++) {
    /* Base32 alphabet, so nothing reads as both a letter and a digit when it is
       copied off a screen by hand at the worst possible moment. */
    const raw = totp.base32Encode(crypto.randomBytes(10)).slice(0, 16);
    const shown = raw.slice(0, 4) + '-' + raw.slice(4, 8) + '-' + raw.slice(8, 12) + '-' + raw.slice(12, 16);
    codes.push(shown);
    await q.run('INSERT INTO admin_recovery_codes (code_hash, admin_id, created_at) VALUES (?,?,?)',
      sha256(raw), adminId, nowISO());
  }
  return codes;
}

const recoveryCodesLeft = async adminId =>
  await q.val('SELECT COUNT(*) c FROM admin_recovery_codes WHERE admin_id=? AND used_at IS NULL', adminId);

/* ------------------------------ Middleware ------------------------------ */
async function requireAdmin(req, res, next) {
  const admin = await currentAdmin(req);
  if (!admin) return res.status(401).json({ error: 'Not signed in, or the session has expired.' });
  req.admin = admin;
  next();
}

/** Check CSRF on every state-changing method */
function csrfGuard(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const cookie = parseCookies(req).prep_csrf;
  const header = req.headers['x-csrf-token'];
  if (!cookie || !header || cookie !== header) {
    return res.status(403).json({ error: 'Invalid CSRF token. Reload the page and try again.' });
  }
  next();
}

/** Password rule: at least 8 characters, with both letters and digits. */
function passwordProblem(pw) {
  if (typeof pw !== 'string' || pw.length < 8) return 'Password needs at least 8 characters.';
  if (pw.length > 200) return 'That password is too long.';
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return 'Password needs both letters and numbers.';
  return null;
}

/* --------------------- The seed administrator account --------------------- */

/**
 * The first-run password when ADMIN_PASSWORD is not set.
 *
 * Generated, never a constant. A default password written into a file that
 * ships in a public repository is not a default, it is a published credential:
 * anybody who can read the source can sign in to any install whose operator
 * never got round to changing it. This makes one nobody has seen before and
 * prints it once, which is the only moment it exists in readable form.
 */
function generatedPassword() {
  return 'Vpet-' + crypto.randomBytes(9).toString('base64url');
}

async function ensureSeedAdmin() {
  if (await q.val('SELECT COUNT(*) c FROM admins')) return null;

  const envPw = process.env.ADMIN_PASSWORD;
  const isProd = process.env.NODE_ENV === 'production';
  if (isProd && !envPw) {
    throw new Error(
      'No administrator account exists. In production, ADMIN_PASSWORD must be set before the first run.'
    );
  }
  const username = process.env.ADMIN_USERNAME || 'admin';
  const password = envPw || generatedPassword();

  /* Another server starting at the same moment may have made it already. */
  const made = await q.run('INSERT OR IGNORE INTO admins (username,name,pass_hash,role,active,created_at) VALUES (?,?,?,?,1,?)',
    username, process.env.ADMIN_NAME || 'Administrator', hashPassword(password), 'owner', nowISO());
  if (!made.changes) return null;
  await audit(null, 'admin.seed', 'admins/' + username, { source: envPw ? 'env' : 'default-dev' });

  if (!envPw) {
    console.warn(
      '\n⚠  Seed administrator account created: ' + username + ' / ' + password +
      '\n   Generated for this install and printed ONCE — it is stored only as a hash,' +
      '\n   so nothing can read it back. Write it down, or set ADMIN_PASSWORD instead.' +
      '\n   Lost it? node scripts/accounts.js reset-admin\n'
    );
  }
  return { username, password: envPw ? null : password };
}

/** Remind the operator which administrator accounts exist, so nobody is left guessing.
    Prints NAMES only, never passwords — the database holds hashes, so it could not anyway. */
async function reportAdminAccounts() {
  if (process.env.NODE_ENV === 'production') return;
  const admins = await q.all('SELECT username FROM admins WHERE active=1 ORDER BY id');
  if (!admins.length) return;
  console.log('   · Admin:  ' + admins.map(a => a.username).join(', ') +
    '  (forgotten the password? run: node scripts/accounts.js reset-admin)');
}

module.exports = {
  hashPassword, verifyPassword,
  parseCookies, setCookie, cookieIsSecure, arrivedOverTls,
  createSession, destroySession, currentAdmin, purgeSessions,
  createUserSession, currentUser, requireUser, ensureCsrfCookie,
  throttleKey, isLocked, noteFailure, clearFailures, clearAllLocks,
  totpEnabled, verifySecondFactor, issueRecoveryCodes, recoveryCodesLeft,
  rateLimitPeek, rateLimitNote,
  requireAdmin, csrfGuard,
  ensureSeedAdmin, reportAdminAccounts, generatedPassword, passwordProblem
};
