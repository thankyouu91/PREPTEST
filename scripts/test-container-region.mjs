/**
 * The container must not stay in Hong Kong: Cloudflare only takes a hint, and the
 * marking services refuse calls from there. And markers start when papers queue up,
 * more servers when many people sit at once.
 *
 * Run: node scripts/test-container-region.mjs
 */
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../cloudflare/src/index.js', import.meta.url), 'utf8')
  .replace(/^import .*cloudflare:workers.*$/m, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }');
const { App, default: worker } = await import('data:text/javascript,' + encodeURIComponent(src));

let fail = 0;
const ok = (c, name, detail) => { if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + name + (c ? '' : '  → ' + detail)); };

/** Boots with a container that lands in each of `places` in turn. */
async function boot(places, running) {
  let at = running ? 0 : -1, starts = 0;
  const kv = new Map();
  const container = {
    running: !!running, images: { app: 'img' },
    start() { this.running = true; starts++; at = Math.min(at + 1, places.length - 1); },
    async destroy() { this.running = false; },
    async setInactivityTimeout() {},
    getTcpPort: () => ({ fetch: async () => Response.json({ ok: true, country: places[at] }) })
  };
  const ctx = { container, id: { name: 'app-ne' }, blockConcurrencyWhile: f => f(), storage: { get: async k => kv.get(k), put: async (k, v) => kv.set(k, v) } };
  const first = new App(ctx, {});
  if (running) {                       // same image and settings as the one running
    container.running = false; places.unshift(places[0]); at = -1;
    await first.start({}, 'x'); starts = 0;
    kv.set('sig', await sigOf());
  }
  const log = console.log; console.log = () => {};
  await first.boot().finally(() => { console.log = log; });
  return { starts, country: places[at], running: container.running };
}
async function sigOf() {
  const text = 'img' + 'standard-1' + JSON.stringify({});
  return Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))).toString('hex');
}

let r = await boot(['JP']);
ok(r.starts === 1, 'In Tokyo at once: one start', JSON.stringify(r));
r = await boot(['HK', 'HK', 'JP']);
ok(r.starts === 3 && r.country === 'JP' && r.running, 'Hong Kong twice: started again until it is elsewhere', JSON.stringify(r));
r = await boot(['HK']);
ok(r.starts === 5 && r.running, 'Always Hong Kong: gives up and still serves the exam', JSON.stringify(r));
r = await boot([undefined]);
ok(r.starts === 1, 'Country unknown (local development): left alone', JSON.stringify(r));
r = await boot(['HK'], true);
ok(r.starts === 0 && r.running, 'One already running is never moved under a candidate', JSON.stringify(r));

/** Which markers one run of the cron keeps going with this many papers waiting. */
async function markers(papers) {
  const asked = [];
  const env = { APP: { getByName: name => ({ async status() { asked.push(name); return { papers }; }, setServers() {} }) } };
  await worker.scheduled({}, env);
  return asked.filter(n => n !== 'app-ne').length;
}
const sizes = [];
for (const n of [0, 15, 16, 125, 126, 500, 5000]) sizes.push(await markers(n));
ok(sizes.join() === '0,0,1,1,2,4,4', 'Markers: none for a class, four for five hundred, never more', sizes.join());

/** The servers in use after one run of the cron, and who answers what. */
let list;
const crowd = (sitting, down) => ({ APP: { getByName: name => ({
  async status() { if (name === down) throw new Error('did not start'); return { sitting }; },
  setServers(l) { list = l; }, servers: async () => list, fetch: async () => name
}) } });
const use = [];
for (const n of [0, 149, 150, 300, 650, 9000]) { await worker.scheduled({}, crowd(n)); use.push(list.length); }
ok(use.join() === '1,1,2,3,4,4', 'Servers: one for a class, four for six hundred and fifty, never more', use.join());
await worker.scheduled({}, crowd(650, 'app-ne-2'));
ok(list.join() === '0,1,3', 'One that does not start gets no visitors', list.join());
const env = crowd(650), jobs = [];
await worker.scheduled({}, env);
const ask = (path, cookie) => worker.fetch(new Request('https://x' + path, { headers: cookie ? { cookie } : {} }), env, { waitUntil: p => jobs.push(p) });
await ask('/'); await Promise.all(jobs);
const got = await Promise.all(Array.from({ length: 200 }, (_, i) => ask('/api/attempts/current', 'a=1; prep_user=tok' + i)));
const again = await Promise.all(Array.from({ length: 200 }, (_, i) => ask('/api/attempts/1/answers', 'prep_user=tok' + i + '; b=2')));
ok(new Set(got).size === 4 && got.join() === again.join(), 'Candidates are spread over all four, and each keeps theirs', JSON.stringify([...new Set(got)]));
const staff = await Promise.all(['/admin/', '/api/admin/codes', '/admin'].map(p => ask(p, 'prep_user=tok1; prep_admin=x')));
ok(staff.every(n => n === 'app-ne'), 'Administrators always reach the first server', staff.join());

let started;
const m = new App({
  id: { name: 'marker-0' }, blockConcurrencyWhile: f => f(), storage: { get: async () => null, put: async () => {} },
  container: {
    images: { app: 'img' }, async setInactivityTimeout(ms) { this.idle = ms; },
    start(o) { this.running = true; started = o; },
    getTcpPort: () => ({ fetch: async () => Response.json({ ok: true, country: 'JP' }) })
  }
}, { DATABASE_URL: 'x', PG_POOL_MAX: '40' });
const quiet = console.log; console.log = () => {};
await m.status().finally(() => { console.log = quiet; });
ok(started.entrypoint.join(' ') === 'node server/marker.js' && started.env.PG_POOL_MAX === '20' && started.env.DATABASE_URL === 'x'
  && m.ctx.container.idle === 5 * 60e3, 'A marker runs only the marking, with its own pool, and stops by itself', JSON.stringify(started));

process.exit(fail ? 1 : 0);
