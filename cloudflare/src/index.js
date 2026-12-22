import { DurableObject } from "cloudflare:workers";

const PORT = 3000; // must match ENV PORT in the Dockerfile
const INSTANCE = "standard-1"; // 1/2 vCPU, 4 GiB
// OpenAI and Claude refuse calls from here, so nothing would be marked.
const REFUSED = "HK";
const TRIES = 5; // each miss costs one more start
const IDLE_MS = 60 * 60 * 1000; // cron pings every 5 min, so this never elapses

// Tokyo, about 80 ms a query from the database in Singapore. Asking for Southeast
// Asia ("apac-se") is nearer and gave Hong Kong eight times out of eight. The hint
// counts only when an object is first created, hence a new name for a new place.
const app = (env) => env.APP.getByName("app-ne", { locationHint: "apac-ne" });

// Every string var/secret of the Worker becomes a container env var.
const containerEnv = (env) =>
  Object.fromEntries(Object.entries(env).filter(([, v]) => typeof v === "string"));

const sha256 = async (text) =>
  [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text)))]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");

export class App extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    // A deploy restarts this object without its timeout; set it again.
    if (ctx.container.running) {
      void ctx.blockConcurrencyWhile(() => ctx.container.setInactivityTimeout(IDLE_MS));
    }
  }

  async fetch(request) {
    if (this.up && !this.ctx.container.running) this.ready = this.up = undefined; // crashed → boot again
    this.ready ??= this.boot().catch((e) => {
      this.ready = undefined;
      throw e;
    });
    await this.ready;

    const url = new URL(request.url);
    url.protocol = "http:";
    const fwd = new Request(url, request);
    // Express trusts 1 proxy hop: overwrite (never append) so clients can't spoof req.ip.
    fwd.headers.set("x-forwarded-for", request.headers.get("cf-connecting-ip") || "");
    fwd.headers.set("x-forwarded-proto", "https");
    return this.ctx.container.getTcpPort(PORT).fetch(fwd);
  }

  // shortcut: stops the Hong Kong container; delete once app-ne has booted in production.
  async retire() {
    if (this.ctx.container.running) await this.ctx.container.destroy();
  }

  async boot() {
    const c = this.ctx.container;
    const env = containerEnv(this.env);
    // A running container keeps its startup image, size and env across deploys
    // and `wrangler secret put`; restart it when any of them changed.
    const sig = await sha256(c.images.app + INSTANCE + JSON.stringify(env));
    if (c.running && (await this.ctx.storage.get("sig")) !== sig) await c.destroy();
    // The location hint places this object, not its container, and a new start may
    // land elsewhere. Only a container started here is moved: one already running
    // may have candidates in the middle of a paper.
    for (let left = c.running ? 1 : TRIES; left; left--) {
      if (!c.running) {
        await this.env.APP.getByName("app-sg").retire(); // never two sweepers marking the same paper
        await this.start(env, sig);
      }
      await c.setInactivityTimeout(IDLE_MS);
      const country = await this.healthy();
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
    });
    await this.ctx.storage.put("sig", sig);
  }

  /** Waits until the app answers; returns the country it runs in. */
  async healthy() {
    const port = this.ctx.container.getTcpPort(PORT);
    let lastError;
    for (let i = 0; i < 300; i++) {
      try {
        const res = await port.fetch("http://container/healthz", { signal: AbortSignal.timeout(1000) });
        const body = await res.json();
        if (res.ok) return body.country;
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
  fetch(request, env) {
    return app(env).fetch(request);
  },
  scheduled(_event, env, ctx) {
    ctx.waitUntil(app(env).fetch("https://testprep.cdimexedu.site/healthz"));
  },
};
