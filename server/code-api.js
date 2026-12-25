/**
 * Exam codes: one code = one sitting of one paper, for one named candidate.
 *
 *   POST /api/code/enter               public: type a code, land in the exam
 *   GET  /api/report/:tin              the score report, for its candidate or an admin
 *   POST /api/admin/codes/issue        issue 1..500 codes at Level 1 or 2
 *   POST /api/admin/codes/parse-xlsx   read a candidate list (raw .xlsx body)
 *   GET  /api/admin/codes/template.xlsx
 *
 * The candidate never registers. Entering a code signs them in as a hidden
 * account bound to that code (username code-<id>), through the ordinary learner
 * session, so the exam runner and its guards work unchanged.
 */
'use strict';
const crypto = require('crypto');
const express = require('express');
const { asyncRoutes } = require('./async-route');
const { q, tx, nowISO, makeCode, audit } = require('./db');
const A = require('./auth');
const roles = require('./roles');
const bands = require('./bands');
const content = require('./report-content');
const xlsx = require('./xlsx');
const { openAttempt, paperFor } = require('./exam-api');
const { papers } = require('./paper');
const aiMarking = require('./ai-marking');

const router = asyncRoutes(express.Router());

const LEVEL_TEST = { 1: 'vpet-b1-01', 2: 'vpet-c1-01' };
const LEVEL_LABEL = { 1: 'Level 1 (A1–B1+)', 2: 'Level 2 (B1+–C2)' };
const SKILL_ORDER = ['speaking', 'listening', 'writing', 'reading'];
const MAX_ISSUE = 500;
const ENTER_MISSES = 30;                    // wrong codes/TINs per IP per 10 min — a whole room can share one IP
const NOT_FOUND = 'Mã không đúng hoặc đã hết hiệu lực. Bạn kiểm tra lại từng ký tự, hoặc hỏi trung tâm đã cấp mã.';

const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max || 400) : '');
const levelOfTest = testId => (testId === LEVEL_TEST[2] ? 2 : 1);

/** Typed codes arrive in any case, with spaces, with or without the dashes. */
function normalizeCode(raw) {
  const s = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  return s.length === 12 ? s.slice(0, 4) + '-' + s.slice(4, 8) + '-' + s.slice(8) : s;
}

/** YYMM of issue + 8 random digits (12 in all, so a TIN alone is not guessable). Never 9300…. */
function makeTin(at) {
  const d = new Date(at || Date.now());
  const yymm = String(d.getUTCFullYear() % 100).padStart(2, '0') + String(d.getUTCMonth() + 1).padStart(2, '0');
  return yymm + String(crypto.randomInt(0, 1e8)).padStart(8, '0');
}

/**
 * Issue codes for a list of candidates (or `count` anonymous ones).
 * Returns { batchId, codes: [{ code, tin, candidateName, candidateDob, level }] }.
 */
async function issueCodes({ level, candidates, adminId }) {
  const testId = LEVEL_TEST[level];
  const at = nowISO();
  let batchId = null;
  /* One statement for the whole list: a class of 500 took two minutes one by one.
     Two codes or TINs coming out the same is a one in many millions chance; the
     unique index then refuses the lot and the person presses the button again. */
  const out = candidates.map(c => {
    let tin = makeTin(at);
    while (tin.startsWith('9300')) tin = makeTin(at);
    return { code: makeCode(), tin, candidateName: c.name || '', candidateDob: c.dob || '', level };
  });
  await tx(async () => {
    const b = await q.run('INSERT INTO batches (name,unlock_type,unlock_ref,qty,expires_at,created_at,created_by) VALUES (?,?,?,?,?,?,?)',
      'Level ' + level + ' · ' + at.slice(0, 10) + ' · ' + candidates.length + ' mã', 'test', testId, candidates.length, null, at, adminId || null);
    batchId = Number(b.lastInsertRowid);
    await q.run(`INSERT INTO codes (code,batch_id,unlock_type,unlock_ref,status,candidate_name,candidate_dob,tin,created_at,created_by)
                 VALUES ${out.map(() => "(?,?,'test',?,'unused',?,?,?,?,?)").join(',')}`,
      ...out.flatMap(c => [c.code, batchId, testId, c.candidateName || null, c.candidateDob || null, c.tin, at, adminId || null]));
  });
  return { batchId, codes: out };
}

/** The hidden account an unused code signs its candidate in as. Asked for together
    with the code itself, so it finds the row by what was typed. */
async function codeUser(codeStr) {
  const r = await q.get(
    `INSERT INTO users (username,email,name,verified,status,created_at)
     SELECT 'code-' || id, 'code-' || id || '@codes.invalid', COALESCE(candidate_name, 'Thí sinh'), 1, 'active', ?
       FROM codes WHERE code=? AND status='unused' AND unlock_type='test' AND tin IS NOT NULL
     ON CONFLICT(username) DO UPDATE SET name=excluded.name
     RETURNING id`, nowISO(), codeStr);
  return r && Number(r.id);
}

/**
 * What entering a code leads to:
 *   null                              unknown / revoked / expired / unusable
 *   { userId, attemptId }             a new sitting, or the one still running
 *   { userId, done: true, tin }       the sitting was handed in
 *   { error: { status, body } }       the paper itself cannot be opened
 *
 * Single use is enforced by the guarded UPDATE … WHERE status='unused': two
 * simultaneous entries of a fresh code both try it, exactly one changes a row,
 * and the other falls through to "resume" and finds the winner's sitting.
 */
async function enterCode(raw) {
  const codeStr = normalizeCode(raw);
  if (!codeStr) return null;
  for (let pass = 0; pass < 3; pass++) {
    /* ON CONFLICT covers one unique index; two entries at once can meet on the
       e-mail's instead. The row is there by then, so go round again. */
    const [c, userId] = await Promise.all([q.get('SELECT * FROM codes WHERE code=?', codeStr),
      codeUser(codeStr).catch(e => { if (e.code === '23505') return null; throw e; })]);
    if (!c || c.status === 'revoked' || c.unlock_type !== 'test' || !c.tin) return null;
    if (c.expires_at && c.expires_at.slice(0, 10) < nowISO().slice(0, 10)) return null;

    if (c.status === 'unused' && userId) {
      const paper = await paperFor(c.unlock_ref);
      if (paper.error) return paper;                    // nothing claimed: the code stays unused
      const attemptId = await tx(async () => {
        const won = await q.run("UPDATE codes SET status='redeemed', redeemed_at=?, user_id=? WHERE id=? AND status='unused'",
          nowISO(), userId, c.id);
        return won.changes ? openAttempt(userId, c.unlock_ref, c.id) : null;
      });
      if (attemptId) return { userId, attemptId };
    }
    if (c.status === 'unused') continue;                // lost the race: read it again as redeemed

    /* Redeemed. Only a code redeemed by THIS flow resumes — a legacy code that
       went to a real account must never sign anyone in as that account. */
    if (!c.user_id) return null;
    const [u, att] = await Promise.all([
      q.get('SELECT id, username FROM users WHERE id=?', c.user_id),
      q.get('SELECT id, status FROM attempts WHERE code_id=? AND user_id=? ORDER BY id DESC LIMIT 1', c.id, c.user_id)]);
    if (!u || u.username !== 'code-' + c.id) return null;
    if (!att) return null;
    if (att.status === 'in_progress') return { userId: u.id, attemptId: att.id };
    return { userId: u.id, done: true, tin: c.tin };
  }
  return null;
}

/**
 * GSE/CEFR per skill and overall for a sitting, on the VPET scale of its paper.
 * `overall` is null until the sitting is handed in and every skill is marked.
 */
async function scoresOf(att, testLevel) {
  return grade(att, testLevel,
    att ? await q.all('SELECT skill, scaled, pending FROM attempt_scores WHERE attempt_id=?', att.id) : []);
}

/** The same for a whole list of codes in two queries: code id -> { att, scores }. */
async function sittingsOf(codes) {
  const out = new Map();
  if (!codes.length) return out;
  const marks = n => Array(n).fill('?').join(',');
  const atts = await q.all(`SELECT id, code_id, status, submitted_at FROM attempts
                             WHERE code_id IN (${marks(codes.length)}) ORDER BY id`, ...codes.map(c => c.id));
  if (!atts.length) return out;
  const rows = await q.all(`SELECT attempt_id, skill, scaled, pending FROM attempt_scores
                             WHERE attempt_id IN (${marks(atts.length)})`, ...atts.map(a => a.id));
  const by = new Map(atts.map(a => [Number(a.id), []]));
  for (const r of rows) by.get(Number(r.attempt_id)).push(r);
  const level = new Map(codes.map(c => [Number(c.id), c.test_level]));
  for (const att of atts) {                    // in id order, so the latest sitting of a code wins
    out.set(att.code_id, { att, scores: grade(att, level.get(Number(att.code_id)), by.get(Number(att.id))) });
  }
  return out;
}

function grade(att, testLevel, rows) {
  const by = new Map(rows.map(r => [r.skill, r]));
  const band = r => {
    if (!r || r.pending || r.scaled == null) return null;
    const b = bands.bandFor(Number(r.scaled), { family: 'vpet', level: testLevel });
    return { gse: Math.round(b.gse), cefr: b.cefr || ('≤ ' + b.mostThis) };
  };
  const skills = SKILL_ORDER.map(s => {
    const b = band(by.get(s));
    return { skill: s, gse: b ? b.gse : null, cefr: b ? b.cefr : null, pending: !b };
  });
  const submitted = !!att && att.status === 'submitted';
  const overall = submitted && skills.every(s => !s.pending) ? band(by.get('overall')) : null;
  return { skills, overall, submitted };
}

/** The report for a TIN, or null. Access is the caller's job. */
async function reportOf(tin) {
  const c = await q.get('SELECT * FROM codes WHERE tin=?', tin);
  if (!c) return null;
  const [att, paper, brand] = await Promise.all([
    q.get('SELECT * FROM attempts WHERE code_id=? ORDER BY id DESC LIMIT 1', c.id),
    papers(),
    q.val("SELECT value FROM settings WHERE key='brand.name'")
  ]);
  const test = paper.tests.get(att ? att.test_id : c.unlock_ref);
  const level = levelOfTest(test ? test.id : c.unlock_ref);
  const { skills, overall, submitted } = await scoresOf(att, test && test.level);

  /* "pending" only while a marker will actually come: writing needs the AI
     model, speaking needs it plus transcription. With neither configured the
     report is final as it stands, and says which skills are still unmarked. */
  const waiting = skills.filter(s => s.pending);
  let status = overall ? 'ready' : 'pending';
  if (submitted && !overall) {
    const [modelReady, sttReady] = await Promise.all([aiMarking.ready(), aiMarking.canTranscribe()]);
    const canMark = { writing: modelReady, speaking: modelReady && sttReady };
    if (!waiting.some(s => canMark[s.skill])) status = 'ready';
  }
  const NAMES = { speaking: 'Nói', listening: 'Nghe', writing: 'Viết', reading: 'Đọc' };
  const note = submitted && waiting.length
    ? 'Phần ' + waiting.map(s => NAMES[s.skill]).join(', ') + ' chưa được chấm, nên chưa có điểm tổng.'
      + (status === 'ready' ? ' Trung tâm sẽ chấm bổ sung và báo lại cho bạn.' : ' Kết quả sẽ tự cập nhật khi chấm xong.')
    : null;

  const descriptors = { overall: content.overallText(overall && overall.cefr) };
  for (const s of skills) descriptors[s.skill] = content.skillText(s.skill, s.cefr);

  return {
    tin: c.tin,
    candidateName: c.candidate_name || '',
    candidateDob: c.candidate_dob || '',
    testId: test ? test.id : c.unlock_ref,
    testTitle: test ? test.title : c.unlock_ref,
    level,
    levelLabel: LEVEL_LABEL[level],
    issuedAt: c.created_at,
    completedAt: submitted ? att.submitted_at : null,
    status,
    note,
    overall,
    skills,
    descriptors,
    brand: brand || '',
    disclaimer: 'Kết quả thi thử nội bộ, dùng để tham khảo. Không phải chứng chỉ chính thức.'
  };
}

/* ------------------------------- Routes ------------------------------- */

router.post('/code/enter', express.json({ limit: '4kb' }), A.csrfGuard, async (req, res) => {
  /* Only misses are counted: a room of candidates behind one IP all entering
     good codes must not lock each other out; guessing is what is throttled. */
  const bucket = 'code-enter|' + (req.ip || '?');
  const wait = await A.rateLimitPeek(bucket, ENTER_MISSES, 10 * 60e3);
  if (wait) return res.status(429).json({ error: 'Bạn đã nhập sai nhiều lần. Đợi khoảng ' + Math.ceil(wait / 60) + ' phút rồi thử lại.' });

  const r = await enterCode(str(req.body && req.body.code, 40));
  if (!r) {
    await A.rateLimitNote(bucket);
    return res.status(404).json({ error: NOT_FOUND });
  }
  if (r.error) return res.status(409).json({ error: 'Đề thi của mã này đang tạm đóng. Bạn liên hệ trung tâm để được hỗ trợ.' });

  await A.createUserSession(r.userId, req, res);
  res.set('Cache-Control', 'no-store');
  if (r.done) return res.json({ ok: true, done: true, tin: r.tin, redirect: '/prep/ket-qua/?tin=' + r.tin });
  res.json({ ok: true, attemptId: r.attemptId, redirect: '/prep/lam-bai/' });
});

router.get('/report/:tin', async (req, res) => {
  const tin = String(req.params.tin || '');
  const none = () => res.status(404).json({ error: 'Không tìm thấy báo cáo.' });
  if (!/^\d{12}$/.test(tin)) return none();
  const [owner, user] = await Promise.all([q.val('SELECT user_id FROM codes WHERE tin=?', tin), A.currentUser(req)]);
  if (owner == null) return none();
  if (!(user && Number(user.id) === Number(owner)) && !await A.currentAdmin(req)) return none();
  const out = await reportOf(tin);
  if (!out) return none();
  res.set('Cache-Control', 'no-store').json(out);
});

/* Checking a result later, from any browser: the TIN alone (client decision).
   It is 12 digits, 8 of them random, and wrong TINs are rate-limited per IP,
   so sweeping the space is not practical. */
router.post('/report/lookup', express.json({ limit: '4kb' }), A.csrfGuard, async (req, res) => {
  /* Misses only, like code entry: a class behind one IP looking up their own
     results must not lock each other out; guessing is what gets throttled. */
  const bucket = 'report-lookup|' + (req.ip || '?');
  const wait = await A.rateLimitPeek(bucket, ENTER_MISSES, 10 * 60e3);
  if (wait) return res.status(429).json({ error: 'Bạn đã thử nhiều lần. Đợi khoảng ' + Math.ceil(wait / 60) + ' phút rồi thử lại.' });
  const none = async () => {
    await A.rateLimitNote(bucket);
    return res.status(404).json({ error: 'Không tìm thấy kết quả cho mã TIN này. Bạn kiểm tra lại từng chữ số.' });
  };
  const tin = str(req.body && req.body.tin, 30).replace(/[^0-9]/g, '');
  if (!/^\d{12}$/.test(tin)) return none();
  const c = await q.get('SELECT id, user_id FROM codes WHERE tin=?', tin);
  if (!c || !c.user_id) return none();
  const u = await q.get('SELECT id, username FROM users WHERE id=?', c.user_id);
  if (!u || u.username !== 'code-' + c.id) return none();      // never sign in as a real account
  const out = await reportOf(tin);
  if (!out) return none();
  /* The session this mints is the candidate's own: before hand-in it would open
     the live sitting to anyone who has seen the TIN. */
  if (!out.completedAt) {
    return res.status(409).json({ error: 'Bài thi của mã này chưa nộp, nên chưa có kết quả.' });
  }
  await A.createUserSession(u.id, req, res);
  res.set('Cache-Control', 'no-store').json(out);
});

const STATUS_VI = { none: 'Chưa dùng', in_progress: 'Đang làm', submitted: 'Đã nộp', marked: 'Có kết quả' };

// The spreadsheet is read by Vietnamese staff; bands keeps the English label for i18n.
const viCefr = (c) => (c == null ? '' : String(c).replace(/^below A1$/i, 'Dưới A1'));

router.get('/admin/codes/results.csv', A.requireAdmin, roles.requireCap('codes.read'), async (req, res) => {
  const where = ["c.unlock_type='test'", 'c.tin IS NOT NULL'];
  const args = [];
  const batchId = Math.trunc(Number(req.query.batchId));
  if (batchId > 0) { where.push('c.batch_id=?'); args.push(batchId); }
  const term = str(req.query.q, 60);
  if (term) {
    where.push('(c.code LIKE ? OR c.tin LIKE ? OR lower(c.candidate_name) LIKE ?)');
    args.push('%' + term.toUpperCase() + '%', '%' + term + '%', '%' + term.toLowerCase() + '%');
  }
  const rows = await q.all(`SELECT c.*, t.level test_level FROM codes c LEFT JOIN tests t ON t.id=c.unlock_ref
                             WHERE ${where.join(' AND ')} ORDER BY c.id DESC LIMIT 10000`, ...args);
  const esc = v => '"' + String(v == null ? '' : v).replace(/"/g, '""') + '"';
  const lines = [['Mã', 'TIN', 'Họ tên', 'Ngày sinh', 'Cấp độ', 'Trạng thái', 'Ngày nộp', 'Điểm tổng', 'CEFR',
    'Nói', 'Nghe', 'Viết', 'Đọc', 'CEFR Nói', 'CEFR Nghe', 'CEFR Viết', 'CEFR Đọc'].map(esc).join(',')];
  const sat = await sittingsOf(rows);
  for (const c of rows) {
    const { att, scores: sc } = sat.get(c.id) || {};
    const st = !att ? 'none' : (sc.overall ? 'marked' : att.status);
    const sk = name => (sc ? sc.skills.find(x => x.skill === name) : null) || {};
    lines.push([c.code, c.tin, c.candidate_name, c.candidate_dob, 'Level ' + levelOfTest(c.unlock_ref), STATUS_VI[st] || st,
      att && att.submitted_at ? att.submitted_at.slice(0, 10) : '', sc && sc.overall ? sc.overall.gse : '', sc && sc.overall ? viCefr(sc.overall.cefr) : '',
      ...SKILL_ORDER.map(n => sk(n).gse), ...SKILL_ORDER.map(n => viCefr(sk(n).cefr))].map(esc).join(','));
  }
  await audit(req, 'code.results.export', 'codes', { rows: rows.length });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="ket-qua-thi-thu.csv"');
  res.send('\ufeff' + lines.join('\r\n'));
});

router.post('/admin/codes/issue', A.requireAdmin, A.csrfGuard, roles.requireCap('codes.write'),
  express.json({ limit: '256kb' }), async (req, res) => {
    const b = req.body || {};
    const level = Number(b.level);
    if (!LEVEL_TEST[level]) return res.status(400).json({ error: 'Chọn cấp độ: 1 hoặc 2.' });
    let candidates;
    if (Array.isArray(b.candidates)) {
      candidates = b.candidates.map(c => ({ name: str(c && c.name, 120), dob: str(c && c.dob, 40) }));
    } else {
      const n = Math.trunc(Number(b.count));
      if (!(n >= 1)) return res.status(400).json({ error: 'Cần danh sách thí sinh hoặc số lượng mã.' });
      candidates = Array.from({ length: Math.min(n, MAX_ISSUE + 1) }, () => ({ name: '', dob: '' }));
    }
    if (!candidates.length) return res.status(400).json({ error: 'Danh sách thí sinh đang trống.' });
    if (candidates.length > MAX_ISSUE) return res.status(400).json({ error: 'Mỗi lần tạo tối đa ' + MAX_ISSUE + ' mã.' });
    if (!await q.val("SELECT 1 FROM tests WHERE id=? AND status='published'", LEVEL_TEST[level])) {
      return res.status(409).json({ error: 'Đề thi của cấp độ này chưa được xuất bản.' });
    }
    const out = await issueCodes({ level, candidates, adminId: req.admin.id });
    await audit(req, 'code.issue', 'batches/' + out.batchId, { level, qty: out.codes.length });
    res.status(201).json(out);
  });

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

router.post('/admin/codes/parse-xlsx', A.requireAdmin, A.csrfGuard, roles.requireCap('codes.write'),
  express.raw({ type: XLSX_MIME, limit: '2mb' }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) {
      return res.status(400).json({ error: 'Gửi file .xlsx (Content-Type ' + XLSX_MIME + ').' });
    }
    let rows;
    try { rows = xlsx.parseCandidates(req.body); } catch (e) {
      return res.status(400).json({ error: 'Không đọc được file. Lưu lại dưới dạng .xlsx (Excel Workbook) rồi thử lại.' });
    }
    res.json({ rows });
  });

router.get('/admin/codes/template.xlsx', A.requireAdmin, roles.requireCap('codes.read'), (req, res) => {
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader('Content-Disposition', 'attachment; filename="mau-danh-sach-thi-sinh.xlsx"');
  res.send(xlsx.writeXlsx([['Họ tên', 'Ngày sinh'], ['Nguyễn Văn A', '01/12/1995']]));
});

module.exports = router;
module.exports.enterCode = enterCode;
module.exports.issueCodes = issueCodes;
module.exports.reportOf = reportOf;
module.exports.scoresOf = scoresOf;
module.exports.sittingsOf = sittingsOf;
module.exports.makeTin = makeTin;
module.exports.LEVEL_TEST = LEVEL_TEST;
