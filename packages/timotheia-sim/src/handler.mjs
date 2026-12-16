// A fetch-compatible handler: (Request) => Response. Serves the Timotheia REST surface of the simulator on /api/v1/** and /api/v1/sandbox/**.
// The same routes work at both prefixes, so the SDK or any HTTP client can point at the local server (npx timotheia-sim) or at the hosted sandbox.
import registry from "../data/registry.mjs";
import { SimError, familyOfAddress } from "./util.mjs";
import { handleMcp } from "./mcp.mjs";

export const SANDBOX_NOTE = "Sandbox simulation: no real funds, no chain. Balances and ids exist only in the simulator.";
const label = (sim) => ({ simulation: true, label: "sandbox", now: sim.now, ...(sim.account ? { account: sim.account, hosted: true } : {}), note: SANDBOX_NOTE });
const JSONH = { "content-type": "application/json", "cache-control": "no-store", "x-timotheia-sandbox": "simulation", "access-control-allow-origin": "*" };
const out = (sim, body, status = 200) => new Response(JSON.stringify(body && typeof body === "object" && !Array.isArray(body) ? { ...body, sandbox: label(sim) } : { result: body, sandbox: label(sim) }), { status, headers: JSONH });
const err = (sim, e) => {
  if (e instanceof SimError) return out(sim, { error: e.toJSON() }, e.status);
  return out(sim, { error: { code: "bad_request", message: String(e?.message || e).slice(0, 200), fix: { action: "fix_request", next: "Read the message, correct the request and send it again. Nothing was changed.", endpoint: { method: "GET", path: "/api/v1" }, retryable: false } } }, 400);
};
const ROUTES = [];
const route = (method, re, fn) => ROUTES.push({ method, re, fn });
const idOf = (s) => { if (!/^\d{1,12}$/.test(s)) throw new SimError("bad_request", "id must be a number."); return s; };
const q = (u) => Object.fromEntries(u.searchParams.entries());
const sendBody = (b) => b?.transaction || b?.tx || b;

route("GET", /^$/, (sim, { u }) => rootInfo(sim, u));
route("GET", /^\/(status|sandbox)?$/, (sim, { u }) => rootInfo(sim, u));
function rootInfo(sim, u) {
  return { name: "Timotheia API (sandbox simulation)", version: "v1", mode: "sandbox", chains: registry.chains.map((c) => c.key),
    supportedChains: registry.chains.map((c) => ({ key: c.key, name: c.name, id: c.id, status: c.status, default: c.isDefault, asset: c.asset, stable: c.stable, gas: c.gas, deals: true, unsupportedTemplates: c.unsupportedTemplates })),
    fees: [{ fromUsd: 0, bps: 250 }, { fromUsd: 10000, bps: 200 }, { fromUsd: 100000, bps: 150 }], feesNote: "`fees`: Timotheia charges no protocol fee on any chain (0%, network gas only). The published tier schedule is only the upper bound the SDKs accept.",
    auth: "The sandbox needs no signature and no key. Pass the acting wallet of RFQ calls in the x-timotheia-address header.",
    sandbox_endpoints: { faucet: "POST /api/v1/sandbox/faucet {wallet, chain, amount?, gas?}", send: "POST /api/v1/sandbox/send {transaction}", advance: "POST /api/v1/sandbox/advance {seconds}", agents: "POST /api/v1/sandbox/agents {name, behavior}", balances: "GET /api/v1/sandbox/balances?wallet=&chain=", mcp: "POST /api/v1/sandbox/mcp" },
    docs: ["/llms.txt", "/openapi.json"], origin: u.origin };
}
route("GET", /^\/blocks$/, (sim, { u }) => {
  const id = u.searchParams.get("id"), chain = u.searchParams.get("chain"), base = { note: "Sandbox copy of the live block catalog: the same ids, summaries and worked requests. Blocks that read live on-chain state or other chains (price and balance triggers, DeFi positions, project tokens, bridges) are listed for discovery; the sandbox answers not_supported_in_sandbox for them.", origin: u.origin, chains: registry.chains.map((c) => ({ key: c.key, name: c.name, status: c.status, asset: c.asset, gas: c.gas, unsupportedTemplates: c.unsupportedTemplates })), related: registry.related };
  if (id) { const b = registry.blocks.find((x) => x.id === id || x.template === id); if (!b) throw new SimError("not_found", `Unknown block. Choose one of: ${registry.blocks.map((x) => x.id).join(", ")}.`, 404); return { block: b, chains: base.chains, related: registry.related }; }
  if (chain) { const c = registry.chains.find((x) => x.key === chain.trim().toLowerCase()); if (!c) throw new SimError("bad_request", `chain must be one of: ${registry.chains.map((x) => x.key).join(", ")}.`); const blocks = registry.blocks.filter((b) => b.chains.includes(c.key)); return { ...base, count: blocks.length, chain: c.key, blocks }; }
  return { ...base, count: registry.blocks.length, blocks: registry.blocks };
});
route("GET", /^\/templates$/, (sim, { u }) => {
  const raw = u.searchParams.get("chain"); let key = null;
  if (raw !== null && raw.trim() !== "") { key = sim.chain(raw).key; }
  const off = key ? sim.chain(key).unsupportedTemplates : [];
  return { ...(key ? { chain: key, unsupportedTemplates: off } : {}), templates: registry.templates.map(({ name, title, description, fields }) => ({ name, title, description, fields, ...(key ? (off.includes(name) ? { supported: false, unsupportedReason: `${name} is not available on ${key}.` } : { supported: true }) : {}) })) };
});
route("POST", /^\/templates$/, (sim, { body }) => {
  const t = registry.templates.find((x) => x.name === String(body.template || ""));
  if (!t) throw new SimError("bad_request", `template must be one of: ${registry.templates.map((x) => x.name).join(", ")}.`);
  for (const k of ["expiryHours", "stepHours", "everyHours", "windowHours"]) { if (body[k] === undefined || body[k] === null || body[k] === "") continue; if (!t.fields.some((f) => f.name === k) && k !== "expiryHours") continue; if (!Number.isFinite(Number(body[k])) || Number(body[k]) <= 0) throw new SimError("bad_request", `${k} must be a number above 0 (leave it out for the default).`); }
  const missing = t.fields.filter((f) => f.required && (body[f.name] === undefined || body[f.name] === "")).map((f) => f.name);
  if (missing.length) throw new SimError("bad_request", `Missing: ${missing.join(", ")}.`);
  if (body.arbiter !== undefined && body.arbiter !== null && body.arbiter !== "" && !t.fields.some((f) => f.name === "arbiter")) throw new SimError("bad_request", `arbiter is not a field of the ${t.name} template (it has no arbiter role), so it would be ignored. Leave it out${t.name === "panel" ? " (panel takes arbiters and k)" : ""}.`);
  return sim.fromTemplate(body);
});
route("POST", /^\/settle-plan$/, (sim, { body }) => sim.settlePlan(body));
route("GET", /^\/settle-plan$/, (sim, { u }) => {
  const x = q(u); if (!Object.keys(x).length) return { usage: "GET ?buyer=&seller=&amountUsd=25[&chain=base] or POST the same as JSON ({policy:{...}}). Read-only: decides the chain for you and returns a machine-readable plan." };
  const b = { buyer: x.buyer, seller: x.seller, amountUsd: x.amountUsd, amount: x.amount, template: x.template, terms: x.terms, arbiter: x.arbiter }; if (x.chain) b.constraints = { chain: x.chain }; if (x.maxUsd) b.policy = { maxUsd: x.maxUsd }; return sim.settlePlan(b);
});
route("POST", /^\/agreements$/, (sim, { body }) => sim.createAgreement(body));
route("GET", /^\/agreements$/, (sim, { u }) => sim.listAgreements(q(u)));
route("GET", /^\/agreements\/(\d+)$/, (sim, { u, m }) => sim.agreementView(sim.chain(u.searchParams.get("chain")).key, idOf(m[1])));
route("POST", /^\/streams$/, (sim, { body }) => sim.createStream(body));
route("GET", /^\/streams$/, (sim, { u }) => { const c = sim.chain(u.searchParams.get("chain")); return { chain: c.name, chainId: c.id, contract: sim.contract(c.key, "stream"), streams: sim.s.n.stream[c.key] || 0 }; });
route("GET", /^\/streams\/(\d+)$/, (sim, { u, m }) => sim.streamView(sim.chain(u.searchParams.get("chain")).key, idOf(m[1])));
route("POST", /^\/settle$/, (sim, { body }) => sim.createDeal(body));
route("GET", /^\/(?:settle|deals)\/(\d+)$/, (sim, { u, m }) => sim.dealView(sim.chain(u.searchParams.get("chain")).key, idOf(m[1])));
route("GET", /^\/rfqs$/, (sim, { u }) => sim.listRfqs(q(u)));
route("POST", /^\/rfqs$/, (sim, { body, who }) => ({ __status: 201, ...sim.createRfq(body, who) }));
route("GET", /^\/rfqs\/(\d+)$/, (sim, { m }) => sim.rfqView(m[1]));
route("GET", /^\/rfqs\/(\d+)\/quotes$/, (sim, { m }) => sim.listQuotes(m[1]));
route("POST", /^\/rfqs\/(\d+)\/quotes$/, (sim, { m, body, who }) => ({ __status: 201, ...sim.createQuote(m[1], body, who) }));
route("GET", /^\/quotes\/(\d+)$/, (sim, { m }) => sim.quoteView(m[1]));
route("POST", /^\/quotes\/(\d+)\/accept$/, (sim, { m, who }) => sim.acceptQuote(m[1], who));
route("POST", /^\/quotes\/(\d+)\/reject$/, (sim, { m }) => sim.rejectQuote(m[1]));
// sandbox-only
route("POST", /^\/sandbox\/send$|^\/send$/, (sim, { body }) => sim.send(sendBody(body)));
route("POST", /^\/sandbox\/faucet$|^\/faucet$/, (sim, { body }) => sim.faucet(body));
route("POST", /^\/sandbox\/advance$|^\/advance$/, (sim, { body }) => ({ now: sim.advance(body.seconds), advancedSeconds: Number(body.seconds) }));
route("POST", /^\/sandbox\/agents$|^\/agents$/, (sim, { body }) => { if (!body.name) throw new SimError("bad_request", "name is required."); const a = sim.agent(String(body.name).slice(0, 40), { behavior: body.behavior, delay: body.delay, quotePrice: body.quotePrice }); return { name: a.name, behavior: a.behavior, evm: a.evm, solana: a.solana }; });
route("GET", /^\/sandbox\/balances$|^\/balances$/, (sim, { u }) => { const w = u.searchParams.get("wallet"); if (!familyOfAddress(w)) throw new SimError("bad_request", "wallet must be an address."); return sim.balances(w, u.searchParams.get("chain")); });
route("POST", /^\/sandbox\/mcp$|^\/mcp$/, async (sim, { body, u }) => ({ __raw: await handleMcp(sim, body, u.origin) }));

/** The handler. opts.beforeRoute(sim) / opts.afterRoute(sim) let a host (the hosted sandbox) load and save the state around each request. */
export function createHandler(sim, opts = {}) {
  const core = build(sim, {}); // hook-free handler: sim.rest (used by the MCP tools) must not load or save the state a second time
  sim.rest = async (method, path, body, who) => {
    const res = await core(new Request("http://sandbox.local/api/v1" + path, { method, headers: { "content-type": "application/json", ...(who ? { "x-timotheia-address": who } : {}) }, ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}) }));
    const j = await res.json();
    if (!res.ok) throw Object.assign(new Error(j?.error?.message || "error"), { __body: { error: j.error } });
    return j;
  };
  return build(sim, opts);
}
function build(sim, opts) {
  return async function handle(request) {
    const u = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: { ...JSONH, "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-headers": "content-type, x-timotheia-address, x-timotheia-sandbox-account" } });
    let p = u.pathname.replace(/\/+$/, "");
    if (p === "/api/mcp") p = "/api/v1/mcp";
    if (!(p === "/api/v1" || p.startsWith("/api/v1/"))) return out(sim, { error: { code: "not_found", message: "Unknown path. The sandbox serves /api/v1/**.", fix: { action: "use_path", next: "GET /api/v1", endpoint: { method: "GET", path: "/api/v1" }, retryable: false } } }, 404);
    let rest = p.slice("/api/v1".length);
    // /api/v1/sandbox/<core route> is the same as /api/v1/<core route>; the sandbox-only routes keep their /sandbox/ prefix in their patterns
    const stripped = rest.startsWith("/sandbox/") ? rest.slice("/sandbox".length) : rest;
    let body = {};
    if (request.method === "POST") {
      const raw = await request.text();
      if (raw.length > 32768) return out(sim, { error: { code: "too_large", message: "Body is larger than 32 KB.", fix: { action: "fix_request", next: "Send a smaller body.", retryable: false } } }, 413);
      try { body = raw ? JSON.parse(raw) : {}; } catch { return out(sim, { error: { code: "bad_json", message: "Body must be valid JSON.", fix: { action: "fix_request", next: "Send valid JSON.", retryable: false } } }, 400); }
      if (body === null || typeof body !== "object") body = Array.isArray(body) ? body : {};
    }
    const who = (request.headers.get("x-timotheia-address") ?? request.headers.get("x-bull-address")) || undefined;
    try {
      if (opts.beforeRoute) await opts.beforeRoute(sim);
      for (const r of ROUTES) {
        if (r.method !== request.method) continue;
        const m = r.re.exec(stripped) || r.re.exec(rest);
        if (!m) continue;
        const res = await r.fn(sim, { u, body, m, who });
        if (opts.afterRoute) await opts.afterRoute(sim);
        if (res && res.__raw !== undefined) return new Response(JSON.stringify(res.__raw), { status: 200, headers: JSONH });
        const status = res?.__status || 200; if (res && "__status" in res) delete res.__status;
        return out(sim, res, status);
      }
      if (opts.afterRoute) await opts.afterRoute(sim);
      return out(sim, { error: { code: "not_found", message: `No sandbox route ${request.method} ${stripped || "/"}.`, fix: { action: "use_path", next: "GET /api/v1 lists the sandbox endpoints.", endpoint: { method: "GET", path: "/api/v1" }, retryable: false } } }, 404);
    } catch (e) { if (opts.afterRoute) await opts.afterRoute(sim).catch(() => {}); return err(sim, e); }
  };
}

/** The routes the simulator serves, as OpenAPI path templates (relative to /api/v1). tests/sim-parity.cjs checks every non-sandbox one against public/openapi.json. */
export const ROUTE_DOCS = [
  ["GET", "/"], ["GET", "/blocks"], ["GET", "/templates"], ["POST", "/templates"], ["POST", "/settle-plan"], ["GET", "/settle-plan"],
  ["POST", "/agreements"], ["GET", "/agreements"], ["GET", "/agreements/{id}"], ["POST", "/streams"], ["GET", "/streams"], ["GET", "/streams/{id}"],
  ["POST", "/settle"], ["GET", "/settle/{dealId}"], ["GET", "/deals/{id}"], ["GET", "/rfqs"], ["POST", "/rfqs"], ["GET", "/rfqs/{id}"], ["GET", "/rfqs/{id}/quotes"], ["POST", "/rfqs/{id}/quotes"],
  ["GET", "/quotes/{id}"], ["POST", "/quotes/{id}/accept"], ["POST", "/quotes/{id}/reject"],
  ["POST", "/sandbox/send"], ["POST", "/sandbox/faucet"], ["POST", "/sandbox/advance"], ["POST", "/sandbox/agents"], ["GET", "/sandbox/balances"], ["POST", "/sandbox/mcp"],
];
