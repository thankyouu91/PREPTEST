/**
 * Whole-server security middleware: the headers every response carries, and the
 * rate limit every write passes through.
 *
 * Both are here rather than sprinkled through the routers for the same reason:
 * a protection that has to be remembered at each call site is a protection that
 * will be missing from the next endpoint somebody adds. `scripts/test-security.mjs`
 * walks the router stacks and fails if a mutating route slips out from under
 * either of them, and `docs/SECURITY.md` carries the table it generates.
 */
'use strict';
const crypto = require('crypto');
const A = require('./auth');
/* Read lazily inside the check rather than at import: server/mail.js reads the
   settings table, and this module is required before the schema is ready. */
const mail = { enabled: () => { try { return require('./mail').enabled(); } catch (e) { return false; } } };

/* ------------------------------ Headers ------------------------------ */

/* microphone=(self) is the one capability the platform actually uses: the
   speaking parts record through MediaRecorder. Everything else is switched off,
   because a policy that allows what nobody asked for is not a policy. */
const PERMISSIONS_POLICY = [
  'accelerometer=()', 'autoplay=(self)', 'camera=()', 'display-capture=()',
  'encrypted-media=()', 'fullscreen=(self)', 'geolocation=()', 'gyroscope=()',
  'magnetometer=()', 'microphone=(self)', 'midi=()', 'payment=()',
  'picture-in-picture=()', 'usb=()', 'xr-spatial-tracking=()'
].join(', ');

/* An API response is data, never a document. Nothing in it should ever be
   allowed to load or run anything, and no page should be able to frame it. */
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox";

const HSTS = 'max-age=31536000; includeSubDomains';

/* ------------------------- How far to trust a proxy -------------------------
   How many reverse proxies sit in front of this process. Express turns this into
   how much of X-Forwarded-For it believes, and req.ip is what the sign-in lockout
   (auth.js throttleKey) and the write limit below are both keyed on.

   This was `true` — trust any X-Forwarded-For a client cares to send — which made
   both of those decorative. Five wrong passwords lock an account; rotate the header
   and the lock never engages, so `admin` could be guessed at without limit. Proved
   against a running server, and now pinned by test-security.mjs.

   0 is the safe default: req.ip is then the socket address, which a client cannot
   forge. Behind a real proxy that makes every request look like it came from the
   proxy, so the limit over-blocks rather than under-blocks — the right way to fail.
   Set TRUST_PROXY to the number of proxies in front (Cloud Run or one load
   balancer: 1). Anything that is not a finite number, including the string "true",
   resolves to 0 rather than being guessed at. */
function resolveTrustProxy(env) {
  const raw = (env || {}).TRUST_PROXY;
  const n = Number(raw);
  return raw !== undefined && raw !== '' && Number.isInteger(n) && n >= 0 ? n : 0;
}
const TRUST_PROXY = resolveTrustProxy(process.env);

/* -------------------- Two misconfigurations that stay silent --------------------
 *
 * Both of these were found on a real deployment, and neither announced itself.
 * They are checked here rather than at boot because neither is visible from the
 * environment alone — you have to see a request to know a proxy is in front, and
 * to know what scheme the visitor really used.
 *
 * Warned once each, on the first request that shows the problem. Once, because a
 * line per request is a line nobody reads; on a request, because that is the
 * first moment the truth is knowable.
 */
const warnedAbout = new Set();
function warnOnce(topic, ...lines) {
  if (warnedAbout.has(topic)) return;
  warnedAbout.add(topic);
  lines.forEach(l => console.warn('[config] ' + l));
}

/** For the tests: forget what has been said, so each case can be observed. */
function resetWarnings() { warnedAbout.clear(); }

function checkDeployment(req) {
  /* 1. A proxy in front, and TRUST_PROXY says there is none.
     req.ip is then the proxy's address for EVERY visitor, so the sign-in
     lockout and the write limit are keyed on one value shared by all of them:
     five wrong passwords from one person lock out everybody at once. The
     failure is a support ticket that says "nobody can sign in", fifteen
     minutes after one person mistyped. */
  if (TRUST_PROXY === 0 && (req.headers['x-forwarded-for'] || req.headers['x-forwarded-proto'])) {
    warnOnce('trust-proxy',
      'a reverse proxy is forwarding to this process (X-Forwarded-* is present) but TRUST_PROXY is 0.',
      'req.ip is therefore the proxy for every visitor, and the sign-in lockout and write',
      'limit are keyed on it — one person\'s five wrong passwords lock out everyone.',
      'Set TRUST_PROXY to the NUMBER of proxies in front (one load balancer or nginx: 1).');
  }

  /* 2. Secure cookies over plain HTTP.
     In production the session cookie carries Secure, so a browser on http://
     accepts it and never sends it back. The symptom is a sign-in that succeeds
     and lands straight back on the sign-in page, with nothing in any log. */
  const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim() ||
    (req.secure ? 'https' : 'http');
  if (proto === 'http' && A.cookieIsSecure(process.env, req)) {
    warnOnce('secure-cookie',
      'cookies are being issued with Secure, but this request arrived over plain HTTP.',
      'The browser will accept the session cookie and never send it back: signing in',
      'appears to work and lands straight back on the sign-in page.',
      'Terminate TLS in front of this and forward X-Forwarded-Proto: https — or, knowing',
      'what it costs, set FORCE_SECURE_COOKIE=0 until there is a certificate.');
  }

  /* 3. The mirror of 2, and the one that was missing on 26/08/2026.
     A request arrives over TLS and the cookie goes back WITHOUT Secure. Nothing
     breaks, nothing is logged, the site looks perfect — and every session cookie
     is one a browser will hand over on a plain-HTTP request. It stayed invisible
     for three minutes only because somebody happened to check the headers.
     `cookieIsSecure` now takes the request into account, so reaching this state
     means FORCE_SECURE_COOKIE=0 is deliberately holding the flag off. That can be
     a real decision, and it is still worth saying out loud on an HTTPS site. */
  if (proto === 'https' && !A.cookieIsSecure(process.env, req)) {
    warnOnce('insecure-cookie-over-tls',
      'this request arrived over HTTPS, but cookies are going out WITHOUT Secure.',
      'A browser will then send the session cookie over plain HTTP too, so anyone on',
      'the network can lift a signed-in session. Nothing here will fail or look wrong.',
      'FORCE_SECURE_COOKIE=0 is what is holding it off — remove it.');
  }

  /* 4. Password-reset links being handed to whoever asks.
     AUTH_DEV_LINKS makes `POST /api/auth/forgot` answer with the reset link
     itself. On a laptop that finishes a flow with no mail service behind it; on
     a real deployment it is an account takeover for every learner whose e-mail
     address is known, requested by an anonymous caller in one request. */
  if (process.env.AUTH_DEV_LINKS === '1' && A.publicDeployment(req)) {
    warnOnce('auth-dev-links',
      'AUTH_DEV_LINKS=1 on what looks like a real deployment: password-reset and',
      'verification links are being RETURNED IN THE RESPONSE to whoever asks for them.',
      'Anyone who knows a learner\'s e-mail address can take their account in one request.',
      'Remove AUTH_DEV_LINKS unless this is a laptop.');
  }

  /* 5. And its opposite, which is quiet in a different way: no mail service, so
     the link is neither shown nor sent, and a learner who forgets their password
     has no way back at all. The reset itself works; nothing delivers it. */
  if (!mail.enabled() && process.env.AUTH_DEV_LINKS !== '1' && A.publicDeployment(req)) {
    warnOnce('no-mail-service',
      'no mail service is configured (settings: mail driver), so verification and',
      'password-reset e-mails are not being delivered to anybody. The links are correctly',
      'NOT shown in the response — which leaves an administrator resetting passwords by',
      'hand as the only way back in. Configure SMTP.');
  }
}

/** The headers every response carries, whatever it is serving. */
function baseHeaders(req, res, next) {
  checkDeployment(req);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', PERMISSIONS_POLICY);
  /* CSP frame-ancestors already says this to anything modern; X-Frame-Options is
     for the browsers that do not read it. Keep both in step. */
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('X-Permitted-Cross-Domain-Policies', 'none');

  /* HSTS only over a connection that is already HTTPS. Sent over plain HTTP it
     is ignored by browsers, and sending it in development would pin localhost
     to HTTPS in the developer's own browser for a year. req.secure follows
     X-Forwarded-Proto only as far as TRUST_PROXY allows, so behind a correctly
     configured proxy this is the real scheme rather than whatever was claimed. */
  if (req.secure) res.setHeader('Strict-Transport-Security', HSTS);

  if (req.path.startsWith('/api')) {
    res.setHeader('Content-Security-Policy', API_CSP);
    /* A JSON body that a browser is willing to treat as a document is the whole
       basis of the old JSON-hijacking trick. Say what it is, once, centrally. */
    res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  }
  next();
}

/* ---------------------------- Write throttle ---------------------------- */

/* A ceiling, not a quota: an administrator working quickly, or an exam runner
   autosaving on a debounce, must never meet it. What it stops is a script — a
   credential-stuffing loop, a code-guessing sweep, a bulk-delete run against a
   stolen session. Endpoints that need a tighter limit still set their own
   inside the handler; this is the floor underneath all of them. */
const WRITE_PER_MIN = Math.max(1, parseInt(process.env.WRITE_PER_MIN, 10) || 300);
const WINDOW_MS = 60e3;
const SAFE = ['GET', 'HEAD', 'OPTIONS'];

/* Keyed on the session cookie rather than the resolved account, so the limiter
   costs no database lookup: whoever holds the cookie is who is being counted,
   which is exactly the unit a stolen session is spent in. Hashed because a
   session token should not sit in an in-process map key. Signed out, the key
   falls back to the address. */
function writeKey(req) {
  const c = A.parseCookies(req);
  const session = c.prep_admin || c.prep_user || '';
  const who = session
    ? crypto.createHash('sha256').update(session).digest('hex').slice(0, 16)
    : 'anon';
  return 'write|' + (req.ip || '?') + '|' + who;
}

async function writeLimit(req, res, next) {
  if (SAFE.includes(req.method)) return next();
  /* A whole exam room enters its codes from one address in the same minute. This
     route counts its own wrong guesses, per address (ENTER_MISSES). */
  if (req.path === '/api/code/enter') return next();
  const wait = await A.rateLimit(writeKey(req), WRITE_PER_MIN, WINDOW_MS);
  if (wait) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({
      error: 'Too many requests. Wait ' + wait + ' second' + (wait === 1 ? '' : 's') + ' and try again.'
    });
  }
  next();
}

/* ---------------------------- Read throttle -----------------------------
 *
 * Block 8. Until now only writes were counted, and `SAFE` above says why that
 * looked reasonable: a GET changes nothing. But a GET still costs a database
 * round trip and a slot on a synchronous event loop, and one signed-in script
 * pulling the same paper in a loop is a denial of service that leaves the audit
 * log clean and every write limit untouched.
 *
 * Three deliberate narrowings, and each one is the difference between a limit
 * that helps and a limit that gets in the way:
 *
 * **Only `/api/`.** Pages, the stylesheet and the fonts go through express's
 * static handler and cost almost nothing; counting them would put a database
 * write in front of every image on the site.
 *
 * **Only when signed in.** An anonymous caller can reach `/api/catalog` and
 * little else — public catalogue data, the same for everyone. Metering it would
 * key the limit on the IP address, and one school behind one NAT is then one
 * shared allowance for forty learners. Anonymous flooding is a job for the edge
 * (see docs/VAN-HANH.md); this is about what an ACCOUNT can do.
 *
 * **Generous.** Loading a paper is a handful of calls, the dashboard about six.
 * A learner cannot reach this in a day of honest work. What it stops is the
 * loop — and unlike the write limit, it has to be high enough that the exam
 * runner polling for its marks never sees it, because a 429 mid-exam is worse
 * than the traffic it prevents.
 */
const READ_PER_MIN = Math.max(1, parseInt(process.env.READ_PER_MIN, 10) || 1200);

function readKey(req) {
  const c = A.parseCookies(req);
  const session = c.prep_admin || c.prep_user || '';
  if (!session) return null;
  return 'read|' + crypto.createHash('sha256').update(session).digest('hex').slice(0, 16);
}

async function readLimit(req, res, next) {
  if (!SAFE.includes(req.method)) return next();          // writeLimit's business
  if (!req.path.startsWith('/api/')) return next();
  const key = readKey(req);
  if (!key) return next();
  const wait = await A.rateLimit(key, READ_PER_MIN, WINDOW_MS);
  if (wait) {
    res.setHeader('Retry-After', String(wait));
    return res.status(429).json({
      error: 'Too many requests. Wait ' + wait + ' second' + (wait === 1 ? '' : 's') + ' and try again.'
    });
  }
  next();
}

module.exports = {
  baseHeaders, writeLimit, writeKey, readLimit, readKey,
  checkDeployment, resetWarnings,
  resolveTrustProxy, TRUST_PROXY,
  PERMISSIONS_POLICY, API_CSP, HSTS, WRITE_PER_MIN, READ_PER_MIN, WINDOW_MS
};
