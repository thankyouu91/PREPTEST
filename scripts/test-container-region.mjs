/**
 * The container must not stay in Hong Kong: Cloudflare only takes a hint, and the
 * marking services refuse calls from there.
 *
 * Run: node scripts/test-container-region.mjs
 */
import fs from 'node:fs';

const src = fs.readFileSync(new URL('../cloudflare/src/index.js', import.meta.url), 'utf8')
  .replace(/^import .*cloudflare:workers.*$/m, 'class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }');
const { App } = await import('data:text/javascript,' + encodeURIComponent(src));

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
  const ctx = { container, blockConcurrencyWhile: f => f(), storage: { get: async k => kv.get(k), put: async (k, v) => kv.set(k, v) } };
  const env = { APP: { getByName: () => ({ async retire() {} }) } };
  const first = new App(ctx, env);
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

process.exit(fail ? 1 : 0);
