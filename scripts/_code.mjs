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
import { postWithCsrf } from './_csrf.mjs';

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
 * The demo learner, signed in through the API. Only for suites whose subject is
 * a fixture paper that no exam code can open (codes open the two VPET papers):
 * the learner sign-in page is gone, the session it set is not.
 */
export async function signInStudent(ctx, base, username, password) {
  const r = await postWithCsrf(ctx, base, '/api/auth/login', { username, password });
  if (r.status() !== 200) throw new Error('student sign-in failed: ' + r.status() + ' ' + await r.text());
}
