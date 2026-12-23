/**
 * Test Prep — server.
 *
 * Candidates enter an exam code on the landing page, sit the paper and read the
 * report by TIN; staff work in /admin. HTML always goes through
 * serveHtmlWithNonce(), so every page carries a strict CSP.
 */
const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const api = require('./server/api');
const examApi = require('./server/exam-api');
const A = require('./server/auth');
const security = require('./server/security');
const lifecycle = require('./server/lifecycle');
const db = require('./server/db');
const errors = require('./server/error-log');
const { q, attachBankAudio } = db;
const { asyncRoutes } = require('./server/async-route');

/* Every handler registered on this app is wrapped so a rejected promise
   becomes next(err) instead of a request that hangs. See server/async-route.js. */
const app = asyncRoutes(express());
app.disable('x-powered-by');
/* Never `true` here — see the note on resolveTrustProxy in server/security.js.
   req.ip is what the sign-in lockout and the write limit are keyed on, so
   trusting any X-Forwarded-For turns both of them off. */
app.set('trust proxy', security.TRUST_PROXY);

/* Security first, before anything can answer. Both of these are deliberately
   global: a header set per handler is a header the next handler forgets, and a
   rate limit attached per route is a rate limit the next route does without.
   See server/security.js and docs/SECURITY.md. */
app.use(errorReport);
app.use(security.baseHeaders);
app.use(security.writeLimit);
app.use(security.readLimit);

/* Every answer that failed or took too long goes into the daily report. A recording
   is not timed: how long it takes is the candidate's own connection. */
const SLOW_MS = 3000;
function errorReport(req, res, next) {
  const from = Date.now();
  res.on('finish', () => {
    const what = req.method + ' ' + req.originalUrl.split('?')[0].replace(/\d+/g, '#');
    if (res.statusCode >= 500) errors.note('server', res.statusCode + ' ' + what + (res.locals.why ? ': ' + res.locals.why : ''));
    else if (Date.now() - from > SLOW_MS && !what.endsWith('/recording')) errors.note('slow', what);
  });
  next();
}

const PUB = path.join(__dirname, 'public');
const PORT = process.env.PORT || 3000;

/* ---------------- Health ----------------
   Registered before everything else, because a health check that depends on the
   rest of the application is measuring the wrong thing.

   It does a real database round-trip on purpose. A handler that answers 200
   from memory reports "the process is up", which the platform already knows —
   what it cannot see is a process that is listening while its database has gone
   away, and that is precisely the state worth restarting.

   It says nothing else. No version, no path, no error text: an unauthenticated
   endpoint is an unauthenticated endpoint, and every detail it volunteers is a
   detail somebody gets for free. The reason a check failed goes to the log,
   where the operator is, not to the caller. */
app.get('/healthz', async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  try {
    if (await q.val('SELECT 1 AS one') !== 1) throw new Error('the database answered, but not with 1');
    /* The Worker that starts this container asks as host "container", and needs to
       know which country it landed in, how many papers wait to be marked and how
       many people are in the middle of one
       (cloudflare/src/index.js). Nobody outside can send that host. */
    res.json(req.headers.host === 'container'
      ? { ok: true, country: process.env.CLOUDFLARE_COUNTRY_A2, papers: await require('./server/ai-marking-run').load(),
          sitting: await examApi.sitting() }
      : { ok: true });
  } catch (e) {
    console.error('[healthz] database check failed: ' + (e && e.message));
    res.status(503).json({ ok: false });
  }
});

function cspFor(nonce) {
  return [
    "default-src 'self'",
    "base-uri 'self'",
    "object-src 'none'",
    "frame-ancestors 'self'",
    `script-src 'self' 'nonce-${nonce}'`,
    // Font self-host trong public/fonts → không cần ngoại lệ Google Fonts
    `style-src 'self' 'nonce-${nonce}'`,
    "font-src 'self'",
    "img-src 'self' data:",
    /* The exam runner fetches a recording first — that is how it reads the 429
       a spent replay answers with — and then plays the bytes through
       URL.createObjectURL. Under CSP3 'self' does not match blob:, so without
       this line Chromium refused every one of those plays ("Refused to load
       media from 'blob:…'") after the replay had already been counted. */
    "media-src 'self' blob:",
    "connect-src 'self'",
    "form-action 'self'",
  ].join('; ');
}

/* ---------------- Pages, cut once instead of rewritten per request ----------------
 *
 * Every page view used to do the same three things from scratch: read the file
 * off disk, then run two global regular expressions across the whole document
 * to put a nonce on each <script and <style. The file does not change between
 * requests; only the nonce does. So the cutting is done once and the result
 * kept.
 *
 * A document is stored as the list of fragments BETWEEN the injection points,
 * each ending exactly where the attribute has to go. Rendering is then a single
 * join — no scanning, no allocation per match:
 *
 *     ['…<script', '…<style', '…'].join(' nonce="abc"')
 *
 * which is byte-for-byte what the two replaces produced.
 *
 * Freshness is handled by NOT being clever. In production the process is
 * restarted by every deploy, so a cached page can never be stale and the cache
 * is permanent. Outside production the file's mtime is checked per request —
 * a `stat` instead of a full read and two regex passes — because a page you
 * edited must appear on reload, and a caching layer you have to remember to
 * flush during development is a caching layer that will waste an afternoon.
 */
const IMMUTABLE_PAGES = process.env.NODE_ENV === 'production';
const pageCache = new Map();

/** The fragments between nonce injection points, ready to be joined. */
function cutForNonce(html) {
  const out = [];
  const re = /<(?:script|style)\b/g;
  let last = 0, m;
  while ((m = re.exec(html)) !== null) {
    const end = m.index + m[0].length;
    out.push(html.slice(last, end));
    last = end;
  }
  out.push(html.slice(last));
  return out;
}

/** The cut page, from memory when it is safe to trust what is there. */
function loadPage(absFile, done) {
  const hit = pageCache.get(absFile);
  if (hit && IMMUTABLE_PAGES) return done(null, hit.parts);
  if (!hit) {
    return fs.readFile(absFile, 'utf8', (err, html) => {
      if (err) return done(err);
      const parts = cutForNonce(html);
      fs.stat(absFile, (e, st) => {
        pageCache.set(absFile, { parts, mtime: e ? 0 : st.mtimeMs });
        done(null, parts);
      });
    });
  }
  fs.stat(absFile, (err, st) => {
    if (err) return done(null, hit.parts);          // gone missing: serve what we have
    if (st.mtimeMs === hit.mtime) return done(null, hit.parts);
    fs.readFile(absFile, 'utf8', (e, html) => {
      if (e) return done(null, hit.parts);
      const parts = cutForNonce(html);
      pageCache.set(absFile, { parts, mtime: st.mtimeMs });
      done(null, parts);
    });
  });
}

/** Phục vụ 1 file HTML với nonce mới cho mỗi request. */
function serveHtmlWithNonce(relFile) {
  const absFile = path.join(PUB, relFile);
  return (req, res) => {
    // Guard exact-path: bản không dấu '/' (vd /prep/thu-vien) redirect 1 lần
    // sang bản chuẩn có '/' — tránh vòng lặp tự-redirect của non-strict routing.
    if (!req.path.endsWith('/')) {
      const qs = req.originalUrl.slice(req.path.length);
      return res.redirect(301, req.path + '/' + qs);
    }
    loadPage(absFile, (err, parts) => {
      if (err) return res.status(500).send('Internal error');
      const nonce = crypto.randomBytes(16).toString('base64');
      const out = parts.join(` nonce="${nonce}"`);
      /* Anyone holding a page can submit a form from it, so anyone holding a
         page needs a CSRF token — signed in or not. Minted here rather than at
         sign-in, which is what lets csrfGuard cover the sign-in itself. */
      A.ensureCsrfCookie(req, res);
      /* The document CSP carries this request's nonce, so it is set here rather
         than in the global middleware. Everything else a response needs —
         nosniff, referrer policy, permissions policy, framing — is already on
         by then; see server/security.js. */
      res.setHeader('Content-Security-Policy', cspFor(nonce));
      res.setHeader('Cache-Control', 'no-store');
      res.type('html').send(out);
    });
  };
}

/* ---------------- API (đăng ký trước static) ---------------- */
app.use('/api', require('./server/code-api')); // mã thi: /api/code/enter, /api/report/:tin, phát mã
app.use('/api', examApi);        // engine làm bài: /api/attempts/…
app.use('/api', api);            // danh mục công khai + /api/admin/…

/* ---------------- Khu quản trị ----------------
   Guard phía server: chưa đăng nhập thì đá về /admin/dang-nhap/ ngay từ HTTP,
   không để lộ khung trang quản trị rồi mới kiểm ở client. */
function adminPage(file) {
  const serve = serveHtmlWithNonce(file);
  return async (req, res) => {
    if (!await A.currentAdmin(req)) {
      if (!req.path.endsWith('/')) return res.redirect(301, req.path + '/');
      const next = encodeURIComponent(req.originalUrl);
      return res.redirect(302, '/admin/dang-nhap/?next=' + next);
    }
    serve(req, res);
  };
}

app.get('/admin/dang-nhap/', serveHtmlWithNonce('admin/dang-nhap.html'));
app.get('/admin/', adminPage('admin/index.html'));
app.get('/admin/de-thi/', adminPage('admin/tests.html'));
app.get('/admin/format/', adminPage('admin/formats.html'));
app.get('/admin/de-thi/:id/', adminPage('admin/builder.html'));
app.get('/admin/ngan-hang/', adminPage('admin/bank.html'));
app.get('/admin/code/', adminPage('admin/codes.html'));
app.get('/admin/quan-tri/', adminPage('admin/settings.html'));

/* ---------------- Trang công khai ----------------
   Sản phẩm giờ là một trang duy nhất: thí sinh nhập mã thi và vào thẳng bài.
   Không còn đăng ký, đăng nhập học viên, bảng giá hay khu tự học. */
app.get('/', serveHtmlWithNonce('prep/landing/index.html'));
/* Pháp lý: một cửa sổ trên trang chủ. #dieu-khoan mở sẵn cửa sổ đó, nên liên
   kết cũ tới ba trang riêng vẫn tới đúng nội dung. */
for (const p of ['/prep/rieng-tu/', '/prep/dieu-khoan/', '/prep/bao-mat/']) {
  app.get(p, (req, res) => res.redirect(302, '/#dieu-khoan'));
}
/* Shown by the service worker when a navigation cannot reach the network. */
app.get('/prep/offline/', serveHtmlWithNonce('prep/offline.html'));
/* Báo cáo kết quả theo TIN. Trang công khai; quyền xem do /api/report/:tin
   quyết định (đúng thí sinh của mã, hoặc quản trị viên). */
app.get('/prep/ket-qua/', serveHtmlWithNonce('prep/ket-qua/index.html'));

/* Màn làm bài: cần phiên học viên — phiên do /api/code/enter tạo khi nhập mã.
   Chưa có phiên thì về trang chủ để nhập mã. */
function studentPage(file) {
  const serve = serveHtmlWithNonce(file);
  return async (req, res) => {
    if (!await A.currentUser(req)) {
      if (!req.path.endsWith('/')) return res.redirect(301, req.path + '/');
      return res.redirect(302, '/');
    }
    serve(req, res);
  };
}
app.get('/prep/lam-bai/', studentPage('prep/exam/index.html'));

/* ---------------- PWA ----------------
   The worker is served from the root so its scope covers the whole site, and
   with no-cache so a deploy is picked up on the next visit rather than being
   pinned for a day by HTTP caching. */
app.get('/sw.js', (req, res) => {
  res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Service-Worker-Allowed', '/');
  res.sendFile(path.join(PUB, 'sw.js'));
});

app.get('/manifest.webmanifest', (req, res) => {
  res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.sendFile(path.join(PUB, 'manifest.webmanifest'));
});

/* ---------------- Static (CSS/JS/SVG/ảnh) ----------------
   Chặn *.html tĩnh để HTML không bao giờ thoát khỏi vòng chèn nonce. */
app.use((req, res, next) => {
  if (req.path.endsWith('.html')) return res.status(404).send('Not found');
  next();
});
app.use(express.static(PUB, { index: false }));

/* Trang cũ không còn trong sản phẩm: về trang chủ, không 404 — một dấu trang
   cũ không phải lỗi của người dùng. */
app.get('/prep/*', (req, res) => res.redirect(302, '/'));

app.use((req, res) => {
  /* The API answers JSON everywhere else — every route's own refusals, and the
     error handler below — so an unknown /api path must not be the one reply a
     client is handed as text/plain and a Vietnamese sentence to JSON.parse. */
  if (req.path.startsWith('/api/')) return res.status(404).json({ error: 'Not found' });
  res.status(404).type('text').send('404 - không tìm thấy. Về trang chủ: /');
});

/* The end of the chain, and the reason server/async-route.js has somewhere to
   send a rejected handler. Four arguments on purpose: that is how Express tells
   an error handler from ordinary middleware.

   The caller is told nothing beyond "it failed". The reason goes to the log,
   where the operator is — an error message volunteered to an unauthenticated
   request is a free description of the inside of the process. */
app.use((err, req, res, next) => {
  console.error(`[500] ${req.method} ${req.originalUrl}`, (err && err.stack) || err);
  res.locals.why = err && err.message;
  if (res.headersSent) return next(err);
  const wantsJson = req.path.startsWith('/api/') ||
    String(req.headers.accept || '').includes('application/json');
  res.status(500);
  if (wantsJson) res.json({ error: 'Something went wrong. Please try again.' });
  else res.type('text').send('500 - something went wrong');
});

/** Expired sessions, and papers whose writing and speaking still wait for a mark. */
function startBackgroundJobs() {
  /* setInterval does not await, so the sweep has to carry its own catch or a
     failed sweep becomes an unhandled rejection that takes the process down. */
  setInterval(() => {
    A.purgeSessions().catch(e => console.error('[purge] ' + (e && e.message)));
  }, 30 * 60e3).unref();

  /* Look for papers whose writing and speaking are still unmarked, and mark
     them. This is what makes the marking pass survive a restart: the queue is
     memory, every deploy empties it, and without something that comes back and
     asks again, a paper caught mid-pass keeps a null band for ever. Also clears
     the backlog of sittings finished before anyone pasted a key. Does nothing
     at all when there is no key. */
  require('./server/ai-marking-run').startSweeper();
}

(async () => {
  /* Before anything listens: a process that binds the port and then fails every
     request is worse than one that never came up. */
  const dbInfo = await db.connectEngine();
  if (dbInfo.engine !== 'sqlite') {
    console.log(`[db] ${dbInfo.engine}: ${dbInfo.tables} tables, ${dbInfo.idTables} with an id column`);
  }

  /* A criterion with no bands does not throw: it produces a plausible number with
     nothing behind it. Said on the console, not fatal. */
  const rubricProblems = require('./server/rubric').validate();
  if (rubricProblems.length) {
    console.warn('[rubric] ' + rubricProblems.length + ' problem(s) — marking will be unreliable until these are fixed:');
    for (const line of rubricProblems) console.warn('  · ' + line);
  }

  /* Its own catch: an unreachable bucket must not keep everybody from signing in. */
  try {
    await attachBankAudio();
  } catch (e) {
    console.error('[audio] the bank recordings could not be stored this boot: ' + (e && e.message));
    console.error('        Parts E, F, G, H and J may play nothing until this is fixed.');
  }

  await A.ensureSeedAdmin();
  startBackgroundJobs();

  /* A crash exits non-zero so a supervisor restarts it; SIGTERM drains and exits 0. */
  lifecycle.install(app.listen(PORT, async () => {
    errors.note('start', 'Máy chủ khởi động');
    console.log(`Test Prep chạy tại http://localhost:${PORT}`);
    console.log(`  · Thí sinh:  http://localhost:${PORT}/`);
    console.log(`  · Quản trị:  http://localhost:${PORT}/admin/`);
    try { await A.reportAdminAccounts(); } catch (e) { console.error(e && e.message); }
  }));
})().catch(e => {
  console.error('The server could not start: ' + ((e && e.message) || e));
  process.exit(1);
});
