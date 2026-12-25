/**
 * The exam coordinator's screen: is the platform ready to run a session, who is
 * sitting right now, what came back. Read-only; served by GET /api/admin/reports
 * and GET /api/admin/reports/live (server/api.js).
 *
 * Every figure is about exam codes (unlock_type='test' with a TIN). The hidden
 * code-<id>@codes.invalid accounts are the candidates; staff never appear here.
 */
'use strict';
const { q, nowISO } = require('./db');
const bands = require('./bands');
const storage = require('./storage');
const aiMarking = require('./ai-marking');
const EXAM_FORMATS = require('./data/exam-formats');
const { LEVEL_TEST, scoresOf } = require('./code-api');
const { dayOf } = require('./error-log');

const EXAM = "c.unlock_type='test' AND c.tin IS NOT NULL";
const levelOf = testId => (testId === LEVEL_TEST[2] ? 2 : 1);
const PAPER_NAME = { 1: 'Level 1 (A1–B1+)', 2: 'Level 2 (B1+–C2)' };
const STORAGE_MS = 5000;

/* ----------------------------- readiness ----------------------------- */

/** One paper: published, every blueprint part filled, every recording attached. */
async function paperCheck(lvl) {
  const testId = LEVEL_TEST[lvl];
  const label = 'Đề ' + PAPER_NAME[lvl];
  const href = '/admin/de-thi/' + testId + '/';
  const t = await q.get('SELECT status FROM tests WHERE id=?', testId);
  if (!t) return { key: 'paper' + lvl, state: 'bad', label, detail: 'Chưa có đề ' + testId + ' trong hệ thống.', href: '/admin/de-thi/', cta: 'Mở danh sách đề' };

  const rows = await q.all(
    `SELECT s.part, COUNT(*) n,
            SUM(CASE WHEN qs.audio_key IS NULL AND qs.question_audio_key IS NULL THEN 1 ELSE 0 END) noaudio,
            SUM(CASE WHEN qs.question_audio_key IS NULL THEN 1 ELSE 0 END) noq
       FROM sections s JOIN section_items si ON si.section_id = s.id JOIN questions qs ON qs.id = si.question_id
      WHERE s.test_id=? GROUP BY s.part`, testId);
  const by = new Map(rows.map(r => [r.part, r]));
  const short = [], silent = [];
  for (const part of EXAM_FORMATS.partsOf('vpet')) {
    const bp = EXAM_FORMATS.sectionOfPart('vpet', part);
    const r = by.get(part);
    const n = r ? Number(r.n) : 0;
    if (n < bp.items) short.push('Phần ' + part + ' có ' + n + '/' + bp.items + ' câu');
    if (!bp.needsAudio || !r) continue;
    /* Part G shares one passage per group, so there the second recording is the
       one every item must have. Part F needs both. */
    const missing = Math.max(Number(bp.sharesAudio ? 0 : r.noaudio), Number(bp.asksAloud ? r.noq : 0)) || 0;
    if (missing) silent.push('Phần ' + part + ' thiếu ' + missing + ' file nghe');
  }
  const problems = [];
  if (t.status !== 'published') problems.push('Đề chưa xuất bản, nên chưa tạo được mã thi cho cấp này.');
  if (short.length) problems.push(short.join(', ') + '.');
  if (silent.length) problems.push(silent.join(', ') + '.');
  const onlyAudio = problems.length === 1 && silent.length;
  return problems.length
    ? { key: 'paper' + lvl, state: 'bad', label, detail: problems.join(' '),
        href: onlyAudio ? '/admin/ngan-hang/' : href, cta: onlyAudio ? 'Bổ sung file nghe' : 'Sửa đề' }
    : { key: 'paper' + lvl, state: 'ok', label, detail: 'Đã xuất bản, đủ các phần và đủ file nghe.', href, cta: 'Xem đề' };
}

/** Can the audio store actually hand back a recording the papers use? */
async function storageCheck() {
  const base = { key: 'storage', label: 'Kho lưu file nghe', href: null, cta: null };
  let driver;
  try { driver = storage.driverName(); } catch (e) {
    return { ...base, state: 'bad', detail: 'Cấu hình AUDIO_STORAGE trên máy chủ chưa đủ: ' + e.message };
  }
  const key = await q.val(
    `SELECT qs.audio_key FROM sections s JOIN section_items si ON si.section_id = s.id JOIN questions qs ON qs.id = si.question_id
      WHERE s.test_id IN (?,?) AND qs.audio_key IS NOT NULL LIMIT 1`, LEVEL_TEST[1], LEVEL_TEST[2]);
  if (!key) return { ...base, state: 'bad', detail: 'Đang dùng "' + driver + '" nhưng đề chưa có file nghe nào để thử.' };
  let timer;
  try {
    /* shortcut: one recording proves the store answers, not that every object exists; presence per item is checked from the DB above. */
    const file = await Promise.race([storage.get(key),
      new Promise((_, no) => { timer = setTimeout(() => no(new Error('quá ' + STORAGE_MS / 1000 + ' giây không trả lời')), STORAGE_MS); })]);
    if (!file || !file.body || !file.body.length) throw new Error('file trả về rỗng');
    return { ...base, state: 'ok', detail: 'Đọc thử một file nghe qua "' + driver + '": được.' };
  } catch (e) {
    return { ...base, state: 'bad', detail: 'Không đọc được file nghe qua "' + driver + '" (' + e.message + '). Thí sinh sẽ không nghe được phần Nghe.' };
  } finally { clearTimeout(timer); }
}

async function readiness() {
  const [s, model, store, paper1, paper2] = await Promise.all(
    [aiMarking.settings(), aiMarking.ready(), storageCheck(), paperCheck(1), paperCheck(2)]);
  const stt = model && await aiMarking.canTranscribe();
  const keyProblem = s.hasKey && !s.keyOpens ? 'Khoá đã lưu nhưng máy chủ không mở được (khoá mã hoá đã đổi). Nhập lại khoá.' : 'Chưa nhập khoá AI chấm bài.';
  const items = [
    model
      ? { key: 'writing', state: 'ok', label: 'Chấm Viết bằng AI', detail: 'Đã có khoá, mô hình ' + s.model + '.' + (s.lastError ? ' Lần thử gần nhất báo lỗi: ' + s.lastError : ''), href: '/admin/quan-tri/', cta: 'Xem cài đặt' }
      : { key: 'writing', state: 'warn', label: 'Chấm Viết bằng AI', detail: keyProblem + ' Bài vẫn làm được, nhưng phần Viết sẽ ghi "chờ chấm" và chưa có điểm tổng.', href: '/admin/quan-tri/', cta: 'Nhập khoá AI' },
    stt
      ? { key: 'speaking', state: 'ok', label: 'Chuyển giọng nói thành chữ (Nói)', detail: 'Đã cấu hình, mô hình ' + s.sttModel + '.', href: '/admin/quan-tri/', cta: 'Xem cài đặt' }
      : { key: 'speaking', state: 'warn', label: 'Chuyển giọng nói thành chữ (Nói)', detail: (model ? 'Chưa có khoá chuyển giọng nói.' : 'Cần khoá AI chấm bài và khoá chuyển giọng nói.') + ' Bài nói vẫn được ghi âm và lưu lại, nhưng phần Nói sẽ ghi "chờ chấm".', href: '/admin/quan-tri/', cta: 'Nhập khoá' },
    store, paper1, paper2
  ];
  return { ready: !items.some(i => i.state === 'bad'), items };
}

/* ------------------------------ figures ------------------------------ */

/** {1: n, 2: n} from rows of { ref: test id, n }. */
function perLevel(rows) {
  const o = { 1: 0, 2: 0 };
  for (const r of rows) o[levelOf(r.ref)] += Number(r.n) || 0;
  return o;
}

async function kpi(from) {
  const today = nowISO().slice(0, 10);
  const sat = `FROM attempts a JOIN codes c ON c.id = a.code_id WHERE ${EXAM}`;
  const [issued, unused, live, submitted, marked] = (await Promise.all([
    q.all(`SELECT c.unlock_ref ref, COUNT(*) n FROM codes c WHERE ${EXAM} AND c.created_at >= ? GROUP BY c.unlock_ref`, from),
    q.all(`SELECT c.unlock_ref ref, COUNT(*) n FROM codes c WHERE ${EXAM} AND c.status='unused'
                                        AND (c.expires_at IS NULL OR c.expires_at >= ?) GROUP BY c.unlock_ref`, today),
    q.all(`SELECT a.test_id ref, COUNT(*) n ${sat} AND a.status='in_progress' GROUP BY a.test_id`),
    q.all(`SELECT a.test_id ref, COUNT(*) n ${sat} AND a.status='submitted' AND a.submitted_at >= ? GROUP BY a.test_id`, from),
    q.all(
    `SELECT a.test_id ref, COUNT(*) n ${sat} AND a.status='submitted' AND a.submitted_at >= ?
        AND EXISTS (SELECT 1 FROM attempt_scores s WHERE s.attempt_id = a.id AND s.skill='overall' AND s.pending=0 AND s.scaled IS NOT NULL)
      GROUP BY a.test_id`, from)
  ])).map(perLevel);
  const out = {};
  for (const l of [1, 2]) {
    out[l] = { issued: issued[l], unused: unused[l], live: live[l], submitted: submitted[l], marked: marked[l], waiting: submitted[l] - marked[l] };
  }
  out.all = Object.fromEntries(Object.keys(out[1]).map(k => [k, out[1][k] + out[2][k]]));
  return out;
}

/** The CEFR bins a level's paper can report, lowest first ("≤ B1+" is Level 2's floor). */
function binsOf(lvl) {
  const [lo, hi] = bands.VPET_LEVELS[lvl].gse;
  const bins = [];
  for (let g = lo; g <= hi; g++) { const c = bands.cefrOfGse(g); if (!bins.includes(c)) bins.push(c); }
  if (lvl === 2) bins[0] = '≤ ' + bins[0];
  return bins;
}

/** Full results handed in during the period, counted per CEFR band, per level. */
async function distribution(from) {
  const rows = await q.all(
    `SELECT a.test_id, t.level, s.scaled FROM attempts a
       JOIN codes c ON c.id = a.code_id JOIN tests t ON t.id = a.test_id
       JOIN attempt_scores s ON s.attempt_id = a.id AND s.skill='overall'
      WHERE ${EXAM} AND a.status='submitted' AND a.submitted_at >= ? AND s.pending=0 AND s.scaled IS NOT NULL`, from);
  const out = {};
  for (const l of [1, 2]) out[l] = binsOf(l).map(cefr => ({ cefr, n: 0 }));
  for (const r of rows) {
    // Same band call as code-api scoresOf(), so the bars agree with the reports.
    const b = bands.bandFor(Number(r.scaled), { family: 'vpet', level: r.level });
    const label = b.cefr || ('≤ ' + b.mostThis);
    const bin = out[levelOf(r.test_id)].find(x => x.cefr === label);
    if (bin) bin.n++;
  }
  return out;
}

/** Latest hand-ins, newest first. */
async function recent(limit) {
  const rows = await q.all(
    `SELECT a.id, a.status, a.submitted_at, a.test_id, t.level test_level, c.code, c.tin, c.candidate_name
       FROM attempts a JOIN codes c ON c.id = a.code_id JOIN tests t ON t.id = a.test_id
      WHERE ${EXAM} AND a.status='submitted' ORDER BY a.submitted_at DESC, a.id DESC LIMIT ?`, limit);
  return Promise.all(rows.map(async r => {
    const sc = await scoresOf(r, r.test_level);
    return {
      attemptId: r.id, name: r.candidate_name || '', code: r.code, tin: r.tin, level: levelOf(r.test_id),
      submittedAt: r.submitted_at, overall: sc.overall,
      waiting: sc.skills.filter(s => s.pending).map(s => s.skill)
    };
  }));
}

/** Candidates in a sitting now, with the part they are on and its time left. */
async function live() {
  const rows = await q.all(
    `SELECT a.id, a.started_at, a.test_id, c.code, c.tin, c.candidate_name
       FROM attempts a JOIN codes c ON c.id = a.code_id
      WHERE ${EXAM} AND a.status='in_progress' ORDER BY a.started_at, a.id LIMIT 300`);
  if (!rows.length) return [];
  const parts = await q.all(
    `SELECT ap.attempt_id, ap.started_at, ap.ends_at, ap.closed_at, s.name, s.part
       FROM attempt_parts ap JOIN sections s ON s.id = ap.section_id
      WHERE ap.attempt_id IN (${rows.map(() => '?').join(',')}) ORDER BY ap.attempt_id, s.sort, s.id`,
    ...rows.map(r => r.id));
  const now = Date.now();
  return rows.map(r => {
    const mine = parts.filter(p => Number(p.attempt_id) === Number(r.id));
    const done = p => !!p.closed_at || (!!p.ends_at && new Date(p.ends_at).getTime() <= now);
    const cur = mine.find(p => p.started_at && !done(p));
    return {
      attemptId: r.id, name: r.candidate_name || '', code: r.code, tin: r.tin, level: levelOf(r.test_id),
      startedAt: r.started_at,
      partsDone: mine.filter(done).length, partsTotal: mine.length,
      current: cur ? {
        part: cur.part, name: cur.name,
        secondsLeft: cur.ends_at ? Math.max(0, Math.round((new Date(cur.ends_at).getTime() - now) / 1000)) : null
      } : null
    };
  });
}

/* Marks are promised within ten minutes of handing in. */
const LATE_MIN = 10;

/** The last seven days in Vietnam, newest first: who sat, how fast the marks came, what broke. */
async function daily() {
  const days = Array.from({ length: 7 }, (_, i) => dayOf(Date.now() - i * 864e5));
  const from = new Date(Date.parse(days[6]) - 7 * 3600e3).toISOString();
  const [sat, errors] = await Promise.all([
    q.all(`SELECT a.started_at, a.submitted_at, s.at, s.pending FROM attempts a JOIN codes c ON c.id = a.code_id
             LEFT JOIN attempt_scores s ON s.attempt_id = a.id AND s.skill='overall'
            WHERE ${EXAM} AND (a.started_at >= ? OR a.submitted_at >= ?)`, from, from),
    q.all('SELECT day, source, message, n, last_at FROM error_log WHERE day >= ? ORDER BY day DESC, n DESC LIMIT 300', days[6])
  ]);
  const on = (iso, day) => !!iso && dayOf(Date.parse(iso)) === day;
  return days.map(day => {
    const handed = sat.filter(a => on(a.submitted_at, day));
    /* Minutes from handing in to the last mark; a paper still waiting counts up to now. */
    const took = handed.map(a => (Date.parse(a.pending === 0 ? a.at : nowISO()) - Date.parse(a.submitted_at)) / 60e3);
    const list = errors.filter(e => e.day === day).map(e => ({ source: e.source, message: e.message, n: e.n, lastAt: e.last_at }));
    return {
      day, started: sat.filter(a => on(a.started_at, day)).length, submitted: handed.length,
      marked: handed.filter(a => a.pending === 0).length,
      slowestMin: Math.ceil(Math.max(0, ...took)), late: took.filter(m => m > LATE_MIN).length,
      errors: list.filter(e => e.source !== 'start').reduce((n, e) => n + e.n, 0), list
    };
  });
}

/** Everything the dashboard draws, for a window of `days`. */
async function dashboard(days) {
  const from = new Date(Date.now() - days * 86400000).toISOString();
  const [ready, figures, sitting, latest, spread, perDay] = await Promise.all(
    [readiness(), kpi(from), live(), recent(12), distribution(from), daily()]);
  return { period: { days, from }, readiness: ready, kpi: figures, live: sitting, recent: latest, distribution: spread, daily: perDay };
}

module.exports = { dashboard, daily, live, readiness, kpi, distribution, recent, binsOf };
