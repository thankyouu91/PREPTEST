import { DurableObject } from "cloudflare:workers";

const PORT = 3000; // must match ENV PORT in the Dockerfile
const INSTANCE = "standard-1"; // 1/2 vCPU, 4 GiB
// OpenAI and Claude refuse calls from here, so nothing would be marked.
const REFUSED = "HK";
const TRIES = 5; // each miss costs one more start
const IDLE_MS = 60 * 60 * 1000; // cron pings every minute, so this never elapses
const HELPER_IDLE_MS = 5 * 60 * 1000; // no longer pinged once it is not needed

// More copies of the exam server, one for every so many people inside a paper.
// They share the database and nothing else, so any of them can answer anybody.
// The first is always up and answers the administrators, whose edits it holds.
const PER_SERVER = 150;
const MAX_SERVERS = 4;
const HELPER_ENV = { MARK_CONCURRENCY: "5", PG_POOL_MAX: "20" };
const LIST_MS = 30 * 1000;

// Containers that only mark (server/marker.js), started while papers queue up.
const ALONE = 15; // papers the exam server gets through by itself in time
const PER_MARKER = 125;
// shortcut: four use up what Claude's first tier allows (1,000 calls a minute);
// raise it when the account is on a higher one.
const MAX_MARKERS = 4;
const MARKER_ENV = { MARK_CONCURRENCY: "40", PG_POOL_MAX: "20" };

// Tokyo, about 80 ms a query from the database in Singapore. Asking for Southeast
// Asia ("apac-se") is nearer and gave Hong Kong eight times out of eight. The hint
// counts only when an object is first created, hence a new name for a new place.
const app = (env, i = 0) => env.APP.getByName(i ? "app-ne-" + i : "app-ne", { locationHint: "apac-ne" });

const marker = (env, i) => env.APP.getByName("marker-" + i, { locationHint: "apac-ne" });

// Every string var/secret of the Worker becomes a container env var.
const containerEnv = (env) =>
  Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string"));

const sha256 = async (text) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

/** The servers that were up at the last count, asked for twice a minute. */
let list = [0];
let listUntil = 0;
function servers(env, ctx) {
  if (Date.now() > listUntil) {
    listUntil = Date.now() + LIST_MS;
    ctx.waitUntil(app(env).servers().then((l) => (list = l), () => (list = [0])));
  }
  return list;
}

export class App extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.marks = ctx.id.name.startsWith("marker-");
    this.helps = ctx.id.name.startsWith("app-ne-");
    this.idleMs = this.marks || this.helps ? HELPER_IDLE_MS : IDLE_MS;
    this.list = [0];
    // A deploy restarts this object without its timeout; set it again.
    if (ctx.container.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(this.idleMs));
    }
  }

  /** Starts the container if it is not up. */
  ensure() {
    if (this.up && !this.ctx.container.running) this.ready = this.up = undefined; // crashed → boot again
    this.ready ??= this.boot().catch((e) => {
      this.ready = undefined;
      throw e;
    });
    return this.ready;
  }

  /** What the container says about itself; starts it if need be. */
  async status() {
    await this.ensure();
    return this.healthy();
  }

  servers() {
    return this.list;
  }

  setServers(l) {
    this.list = l;
  }

  async fetch(request) {
    await this.ensure();
    const url = new URL(request.url);
    url.protocol = "http:";
    const fwd = new Request(url, request);
    // Express trusts 1 proxy hop: overwrite (never append) so clients can't spoof req.ip.
    fwd.headers.set("x-forwarded-for", request.headers.get("cf-connecting-ip") || "");
    fwd.headers.set("x-forwarded-proto", "https");
    return this.ctx.container.getTcpPort(PORT).fetch(fwd);
  }

  async boot() {
    const c = this.ctx.container;
    const env = { ...containerEnv(this.env), ...(this.marks && MARKER_ENV), ...(this.helps && HELPER_ENV) };
    // A running container keeps its startup image, size and env across deploys
    // and `wrangler secret put`; restart it when any of them changed.
    const sig = await sha256(c.images.app + INSTANCE + JSON.stringify(env));
    if (c.running && (await this.ctx.storage.get("sig")) !== sig) await c.destroy();
    // The location hint places this object, not its container, and a new start may
    // land elsewhere. Only a container started here is moved: one already running
    // may have candidates in the middle of a paper.
    for (let left = c.running ? 1 : TRIES; left; left--) {
      if (!c.running) await this.start(env, sig);
      await c.setInactivityTimeout(this.idleMs);
      const { country } = await this.healthy();
      console.log(`container is in ${country}`);
      if (country !== REFUSED || left === 1) break;
      await c.destroy();
    }
    this.up = true;
  }

  async start(env, sig) {
    const c = this.ctx.container;
    c.start({
      image: c.images.app,
      instance: INSTANCE,
      enableInternet: true, // Supabase, Anthropic, VNPay/MoMo, Chromium download
      env,
      ...(this.marks && { entrypoint: ["node", "server/marker.js"] }),
    });
    await this.ctx.storage.put("sig", sig);
  }

  /** Waits until the app answers; returns its answer: { country, papers }. */
  async healthy() {
    const port = this.ctx.container.getTcpPort(PORT);
    let lastError;
    for (let i = 0; i < 300; i++) {
      try {
        const res = await port.fetch("http://container/healthz", { signal: AbortSignal.timeout(1000) });
        const body = await res.json();
        if (res.ok) return body;
        lastError = new Error(`health ${res.status}`);
      } catch (e) {
        lastError = e;
      }
      await scheduler.wait(500);
    }
    throw new Error(`container not ready on port ${PORT}`, { cause: lastError });
  }
}

export default {
  fetch(request, env, ctx) {
    const up = servers(env, ctx);
    const { pathname } = new URL(request.url);
    if (up.length === 1 || /^\/(api\/)?admin(\/|$)/.test(pathname)) return app(env).fetch(request);
    // The same candidate keeps the same server: it remembers who they are.
    const who = /(?:^|;\s*)prep_user=([^;]+)/.exec(request.headers.get("cookie") || "");
    const n = who ? [...who[1]].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 0) : Math.floor(Math.random() * up.length);
    return app(env, up[n % up.length]).fetch(request);
  },
  async scheduled(_event, env) {
    const { papers = 0, sitting = 0 } = await app(env).status();
    const count = (n) => Array.from({ length: n }, (_, i) => i);
    const helpers = count(Math.min(MAX_SERVERS - 1, Math.floor(sitting / PER_SERVER))).map((i) => i + 1);
    const markers = papers > ALONE ? count(Math.min(MAX_MARKERS, Math.ceil(papers / PER_MARKER))) : [];
    const [started] = await Promise.all([
      Promise.allSettled(helpers.map((i) => app(env, i).status())),
      Promise.all(markers.map((i) => marker(env, i).status())),
    ]);
    await app(env).setServers([0, ...helpers.filter((_, i) => started[i].status === "fulfilled")]);
  },
};
