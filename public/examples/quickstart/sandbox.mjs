// Timotheia quickstart 0: your FIRST deal with zero funds. A full agreement end to end (create, confirm, release) in the Timotheia sandbox: a simulation, no real funds, no chain, no keys.
// The same Timotheia REST routes answer in the sandbox, so what you learn here is the real flow; sandbox-only helpers (faucet, send, advance) stand in for your wallet and the clock.
//
//   node sandbox.mjs                                   # hosted sandbox: https://api.timotheia.com/api/v1/sandbox
//   CHAIN=solana node sandbox.mjs                      # any chain key from GET /api/v1 supportedChains (default base): same steps, same output shape
//   TIMOTHEIA_URL=http://127.0.0.1:8787 node sandbox.mjs    # any server that serves the Timotheia sandbox routes (default: the hosted sandbox above)
//
// Needs node 18+ and nothing else: no wallet, no key, no package. Addresses are random strings made here; nothing is ever signed.
// Every failure is printed as { ok:false, step, error: { code, message, fix: { action, next, endpoint, retryable } } } and exits 1: an agent follows error.fix.next.
import { randomBytes } from "node:crypto";
import { pathToFileURL } from "node:url";

const DEFAULT_URL = "https://api.timotheia.com";
const B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";

export class SandboxStepError extends Error { constructor(step, code, message, fix) { super(message); this.step = step; this.code = code; this.fix = fix; } }
/** Normalises anything thrown into { code, message, fix: { action, next, endpoint?, retryable } }. */
export function describeError(e) {
  const code = String(e?.code || e?.error?.code || "failed"), message = String(e?.message || e?.error?.message || e);
  const f = e?.fix ?? e?.error?.fix;
  if (f && typeof f === "object" && typeof f.next === "string") return { code, message, fix: { action: f.action || "fix_request", next: f.next, ...(f.endpoint ? { endpoint: f.endpoint } : {}), retryable: !!f.retryable } };
  if (typeof f === "string") return { code, message, fix: { action: "follow_fix", next: f, retryable: !!(e?.retryable ?? e?.error?.retryable) } };
  if (/fetch failed|ECONN|timeout|network/i.test(message)) return { code: "retry_later", message, fix: { action: "retry_later", next: "Check TIMOTHEIA_URL (default https://api.timotheia.com) and run again. Nothing outside the simulation was touched.", retryable: true } };
  return { code, message, fix: { action: "read_message", next: "Read the message and correct the input. Live chains and fields: GET /api/v1/sandbox. Nothing outside the simulation was touched.", endpoint: { method: "GET", path: "/api/v1/sandbox" }, retryable: false } };
}
const base58 = (buf) => { let n = BigInt("0x" + Buffer.from(buf).toString("hex")), s = ""; while (n > 0n) { s = B58[Number(n % 58n)] + s; n /= 58n; } return s; };
const address = (family) => { const b = randomBytes(32); return family === "solana" ? base58(b) : "0x" + b.subarray(0, 20).toString("hex"); };

/** The flow, with fetch injectable (tests/sim-sandbox.cjs runs it against the simulator). Returns { ok, chain, account, agreement, payee, steps }. */
export async function run({ env = process.env, fetchImpl = globalThis.fetch, log = () => {} } = {}) {
  const root = ((env.TIMOTHEIA_URL || env.BULL_URL) || DEFAULT_URL).replace(/\/$/, ""), api = root + "/api/v1/sandbox", chainKey = String(env.CHAIN || "base").toLowerCase();
  const account = env.ACCOUNT || "sbx_" + randomBytes(9).toString("hex"), steps = {};
  const call = async (step, method, path, body) => {
    let r, j; try { r = await fetchImpl(api + path, { method, headers: { "content-type": "application/json", "x-timotheia-sandbox-account": account }, ...(method === "POST" ? { body: JSON.stringify(body || {}) } : {}) }); j = await r.json().catch(() => ({})); }
    catch (e) { e.step = step; throw e; }
    if (!r.ok) { const er = j?.error || {}; throw new SandboxStepError(step, er.code || "http_" + r.status, er.message || `Timotheia sandbox answered ${r.status}.`, er.fix); }
    if (j?.sandbox?.label !== "sandbox") throw new SandboxStepError(step, "not_a_sandbox", "The answer is not labelled sandbox: this URL is not the Timotheia sandbox.", { action: "set_env", next: "Point TIMOTHEIA_URL at https://api.timotheia.com.", retryable: false });
    steps[step] = j; log(step, j); return j;
  };
  const send = async (step, tx) => call(step, "POST", "/send", { transaction: tx });

  const info = await call("chains", "GET", "");
  const chain = (info.supportedChains || []).find((c) => c.key === chainKey);
  if (!chain) throw new SandboxStepError("chains", "chain_not_supported", `${chainKey} is not a chain of the sandbox.`, { action: "use_chain", next: `Set CHAIN to one of: ${(info.supportedChains || []).map((c) => c.key).join(", ")}.`, endpoint: { method: "GET", path: "/api/v1/sandbox" }, retryable: false });
  const fam = chain.key === "solana" ? "solana" : "evm", payer = address(fam), payee = address(fam), arbiter = address(fam);

  await call("faucet", "POST", "/faucet", { wallet: payer, chain: chain.key });
  const amount = "25", asset = chain.asset; // the stablecoin of this chain
  const q = await call("create", "POST", "/templates", { template: "arbiter_escrow", chain: chain.key, payer, payee, arbiter, asset, amount, terms: "Deliver the report" });
  let created; for (const s of q.steps) created = await send("send_" + s.name, s.transaction);
  const id = String(created.events.find((e) => e.name === "AgreementCreated").args.id);

  let a = await call("status", "GET", `/agreements/${id}?chain=${chain.key}`);
  if (a.ready) throw new SandboxStepError("status", "unexpected_state", "The agreement was ready before the arbiter confirmed.", { action: "report", next: "Report this: POST /api/v1/feedback.", retryable: false });
  const act = a.conditions[0].actions.find((x) => x.name === "attest");
  await send("attest", act); // the arbiter confirms delivery (in the sandbox you send it as the arbiter wallet)
  a = await call("ready", "GET", `/agreements/${id}?chain=${chain.key}`);
  await send("release", a.releaseTransaction);
  const done = await call("released", "GET", `/agreements/${id}?chain=${chain.key}`);
  const bal = (w) => call("balance_" + w.slice(0, 6), "GET", `/balances?wallet=${encodeURIComponent(w)}&chain=${chain.key}`);
  const pb = await bal(payee), rb = await bal(payer);
  return { ok: true, sandbox: true, chain: chain.key, account, agreement: id, status: done.status, amount, asset, payee: { address: payee, balance: pb.stable }, payer: { address: payer, balance: rb.stable }, steps, next: "That was the real flow with simulated funds. For the clock (windows, milestones, vesting) POST /api/v1/sandbox/advance {seconds}; for seeded counterparties POST /api/v1/sandbox/agents; Real funds: sdk/first-deal.mjs." };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  run({ log: (n, r) => console.log(`${n}:`, JSON.stringify(r).slice(0, 160)) })
    .then((o) => { const { steps, ...rest } = o; console.log(JSON.stringify(rest)); }) // the last line of stdout is the result
    .catch((e) => { console.error(JSON.stringify({ ok: false, step: e.step, error: describeError(e) }, null, 2)); process.exit(1); });
}
