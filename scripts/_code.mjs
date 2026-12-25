/**
 * Getting a candidate into the exam the way the product does it now: an
 * administrator issues a code, the candidate enters it on the home page.
 *
 *   const { code, tin } = await issueCode(BASE, { level: 1, name: 'Test' });
 *   await enterCode(ctx, BASE, code);        // ctx: a Playwright BrowserContext
 *
 * The admin side uses plain fetch with its own cookie jar, so it never shares a
 * session with the candidate's browser.
 */
import { createRequire } from 'node:module';
import { randomInt } from 'node:crypto';
import { postWithCsrf } from './_csrf.mjs';

const require = createRequire(import.meta.url);

const ADMIN_USER = process.env.ADMIN_USERNAME || 'admin';

/** Sign in as the administrator; returns a `req(method, path, body)` bound to that session. */
export async function adminSession(base) {
  const pw = process.env.ADMIN_PASSWORD || '';
  if (!pw) throw new Error('ADMIN_PASSWORD is not set; the code helper signs in as the administrator.');
  const jar = new Map();
  const req = async (method, path, body) => {
    const headers = { Cookie: [...jar].map(([k, v]) => k + '=' + v).join('; ') };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') headers['X-CSRF-Token'] = jar.get('prep_csrf') || '';
    const r = await fetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const c of r.headers.getSetCookie()) {
      const [kv] = c.split(';'); const i = kv.indexOf('=');
      jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
    const text = await r.text();
    let data = null; try { data = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, data };
  };
  await req('GET', '/');
  const r = await req('POST', '/api/admin/login', { username: ADMIN_USER, password: pw });
  if (r.status !== 200) throw new Error('admin sign-in failed: ' + r.status + ' ' + JSON.stringify(r.data));
  return req;
}

/** Issue one code at a level; returns `{ code, tin, ... }`. */
export async function issueCode(base, { level = 1, name = 'Thí sinh kiểm thử', dob = '' } = {}) {
  const req = await adminSession(base);
  const r = await req('POST', '/api/admin/codes/issue', { level, candidates: [{ name, dob }] });
  if (r.status !== 201) throw new Error('issuing a code failed: ' + r.status + ' ' + JSON.stringify(r.data));
  return r.data.codes[0];
}

/** Enter a code in a browser context (signs the candidate in); returns the JSON reply. */
export async function enterCode(ctx, base, code) {
  const r = await postWithCsrf(ctx, base, '/api/code/enter', { code });
  if (r.status() !== 200) throw new Error('entering the code failed: ' + r.status() + ' ' + await r.text());
  return r.json();
}

/**
 * Open `testId` for `client` (its `req(method, path, body)` keeps the cookies)
 * through a fresh exam code. Issuing only opens the two VPET papers, so a suite
 * with a fixture paper writes the code row itself. Every sitting is its own
 * hidden candidate, as in production.
 */
export async function sit(client, testId) {
  const { q } = require('../server/db.js');
  const { code, tin } = await codeFor(testId);
  const r = await client.req('POST', '/api/code/enter', { code });
  if (r.status !== 200) return { status: r.status, data: r.data, code, tin };
  const cur = await client.req('GET', '/api/attempts/current');
  const attempt = cur.data.attempt;
  return { status: 200, data: { attempt }, code, tin,
    userId: Number(await q.val('SELECT user_id FROM attempts WHERE id = ?', attempt.id)) };
}

/** An unused code for any paper, written straight into the test database. */
export async function codeFor(testId) {
  const { q, makeCode, nowISO } = require('../server/db.js');
  const code = makeCode(), tin = '99' + String(randomInt(0, 1e10)).padStart(10, '0');
  await q.run("INSERT INTO codes (code, unlock_type, unlock_ref, status, tin, created_at) VALUES (?, 'test', ?, 'unused', ?, ?)",
    code, testId, tin, nowISO());
  return { code, tin };
}

/** Enter one part of a sitting. The parts run in order, so the ones before it are closed first. */
export async function openPart(client, attempt, part) {
  for (const p of attempt.parts.slice(0, attempt.parts.findIndex(x => x.sectionId === part.sectionId))) {
    await client.req('POST', `/api/attempts/${attempt.id}/parts/${p.sectionId}/close`);
  }
  return client.req('POST', `/api/attempts/${attempt.id}/parts/${part.sectionId}/start`);
}
