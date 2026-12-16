// The hosted sandbox: the same simulator, one account per `x-timotheia-sandbox-account` (or ?account=), its state kept in a key-value store.
// No real funds, no chain. A host passes its store: kv = { get(key), set(key, value, ttlSeconds), claim(key, value, ttlSeconds) -> boolean, del(key) }.
import { createSim } from "./index.mjs";
import { createHandler } from "./handler.mjs";
import { sha } from "./util.mjs";

const ACCOUNT = /^[A-Za-z0-9_-]{8,64}$/;
const j = (body, status = 200, extra = {}) => new Response(JSON.stringify({ ...body, sandbox: { simulation: true, label: "sandbox", hosted: true, ...(body.sandbox || {}) } }), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-timotheia-sandbox": "simulation", "access-control-allow-origin": "*", ...extra } });
const err = (status, code, message, fix) => j({ error: { code, message, fix: { retryable: false, ...fix } } }, status);

/** @param {{ kv: any, limited?: (req: Request) => Promise<boolean>|boolean, ttlSeconds?: number, maxBytes?: number, now?: () => number }} o */
export function createHostedSandbox({ kv, limited = async () => false, ttlSeconds = 7 * 86400, maxBytes = 600_000, now = () => Math.floor(Date.now() / 1000) } = {}) {
  const stateKey = (a) => `bullfamily:sandbox:${a}`, lockKey = (a) => `bullfamily:sandbox:lock:${a}`;
  const accountOf = (req) => {
    const u = new URL(req.url), a = (req.headers.get("x-timotheia-sandbox-account") ?? req.headers.get("x-bull-sandbox-account")) || u.searchParams.get("account");
    if (a) return ACCOUNT.test(a) ? a : null;
    const ip = (req.headers.get("x-forwarded-for") || "x").split(",")[0].trim();
    return "ip-" + sha("sandbox-ip|" + ip).slice(0, 16); // no account given: one shared sandbox per caller address
  };
  return async function handleSandbox(req) {
    if (req.method === "OPTIONS") return createHandler(createSim({ agents: false }))(req);
    const account = accountOf(req);
    if (!account) return err(400, "bad_account", "The sandbox account must be 8 to 64 letters, digits, - or _ (header x-timotheia-sandbox-account or ?account=).", { action: "fix_request", next: "Pick an id like sbx_" + sha(String(now())).slice(0, 12) + " and send it in the x-timotheia-sandbox-account header." });
    if (await limited(req)) return err(429, "rate_limited", "Too many sandbox requests. Wait a bit.", { action: "retry_later", retryable: true, next: "Wait a minute and send the request again." });
    // one request at a time per account (read, change, write)
    let locked = false;
    for (let i = 0; i < 25 && !locked; i++) { locked = await kv.claim(lockKey(account), "1", 10); if (!locked) await new Promise((r) => setTimeout(r, 40)); }
    if (!locked) return err(503, "unavailable", "The sandbox store is busy or unavailable. Try again.", { action: "retry_later", retryable: true, next: "Send the request again in a moment." });
    try {
      const path = new URL(req.url).pathname.replace(/\/+$/, "");
      if (req.method === "POST" && /\/sandbox\/reset$/.test(path)) { await kv.del(stateKey(account)); return j({ reset: true, account, next: "A fresh sandbox account starts at the next call: POST /api/v1/sandbox/faucet." }, 200, { "x-timotheia-sandbox-account": account }); }
      const raw = await kv.get(stateKey(account));
      let state = null; try { state = raw ? JSON.parse(raw) : null; } catch { state = null; }
      const sim = state ? createSim({ state }) : createSim({ seed: "acct-" + account, startTime: now() });
      sim.account = account;
      const handle = createHandler(sim, {
        afterRoute: async (s) => {
          for (const [k, o] of Object.entries(s.s.ops)) if (o.done || o.expires < s.s.now - 86400) delete s.s.ops[k];
          const text = JSON.stringify(s.snapshot());
          if (text.length > maxBytes) { s.full = true; return; } // not saved: the request is rolled back
          await kv.set(stateKey(account), text, ttlSeconds);
        },
      });
      const res = await handle(req);
      if (sim.full) return err(413, "sandbox_full", "This sandbox account holds too much state.", { action: "reset", next: "POST /api/v1/sandbox/reset to start a fresh account (the current one is deleted)." });
      const h = new Headers(res.headers); h.set("x-timotheia-sandbox-account", account);
      return new Response(await res.arrayBuffer(), { status: res.status, headers: h });
    } finally { await kv.del(lockKey(account)); }
  };
}
