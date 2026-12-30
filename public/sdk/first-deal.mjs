// No funds yet? Run the sandbox first (simulation, no keys): examples/quickstart/sandbox.mjs.
// Plays one full agreement on mainnet: create -> attest -> auto-release. Moves real funds: 0.05 of the chain's stablecoin (locked, then released to PAYEE) plus the protocol fee (min $0.05) and gas.
// Usage (needs: npm i viem):
//   PRIVATE_KEY=0x... CHAIN=base node first-deal.mjs
// CHAIN is one of the live EVM deal chains: base | robinhood | arc | elysium (default robinhood; live list: GET https://api.timotheia.com/api/v1 supportedChains). Solana: use examples/quickstart-solana.mjs (same methods, a Solana wallet).
// Optional: PAYEE (default: a Timotheia test wallet), RPC_URL, TIMOTHEIA_URL. The same code runs on every chain: the stablecoin, gas coin and chain id come from the live list.
// Use a dedicated wallet with a little of the stablecoin and of the gas coin. No keys are ever sent anywhere: the key signs inside this process.
// Every failure is printed as { ok:false, step, error: { code, message, fix: { action, next, endpoint, retryable } } } and exits 1: an agent reads error.fix.next and acts on it.
import { pathToFileURL } from "node:url";

const DEFAULT_URL = "https://api.timotheia.com";
const DEFAULT_PAYEE = "0x0C8b90A78510ACB7ed84F181609c0cAC4251A613";
const GET_INFO = { method: "GET", path: "/api/v1" };

export class FirstDealError extends Error { constructor(step, code, message, fix) { super(message); this.step = step; this.code = code; this.fix = fix; } }

/** Any thrown value as { code, message, fix: { action, next, endpoint?, retryable } }: Timotheia API errors and FirstDealError carry their own fix; SDK errors are matched by what they say. */
export function describeError(e) {
  const code = String(e?.code || e?.error?.code || "failed"), message = String(e?.shortMessage || e?.message || e);
  const f = e?.fix ?? e?.error?.fix;
  if (f && typeof f === "object" && typeof f.next === "string") return { code, message, fix: { action: f.action || "fix_request", next: f.next, ...(f.endpoint ? { endpoint: f.endpoint } : {}), retryable: !!f.retryable } };
  if (typeof f === "string") return { code, message, fix: { action: "follow_fix", next: f, retryable: !!(e?.retryable ?? e?.error?.retryable) } };
  if (/need at least|insufficient|exceeds the balance|not enough/i.test(message)) return { code: "insufficient_funds", message, fix: { action: "fund_wallet", next: "Send the amount named in the message (stablecoin and gas coin of this chain) to the wallet that runs this script, then run it again. Nothing is created until the funds are there.", retryable: false } };
  if (/rate|429|timeout|fetch failed|ECONN|network|no receipt/i.test(message)) return { code: "retry_later", message, fix: { action: "retry_later", next: "Check the chain for the transaction hash in the message (if any) before you run again; otherwise wait a minute and retry. GET /api/v1/status shows the health of the API and of each chain.", endpoint: { method: "GET", path: "/api/v1/status" }, retryable: true } };
  return { code, message, fix: { action: "read_message", next: "Read the message and correct the input. Live chains and their stablecoin: GET /api/v1. Check your wallet history before running again: a step may already have gone through.", endpoint: GET_INFO, retryable: false } };
}

async function defaultMakeTimotheia(info, key, env) {
  const { createWalletClient, createPublicClient, http, defineChain } = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const { Timotheia } = await import("./timotheia.mjs");
  const rpc = env.RPC_URL; // optional: pass your own RPC for reliability
  const chain = defineChain({ id: info.id, name: info.name, nativeCurrency: { name: info.gas, symbol: info.gas, decimals: 18 }, rpcUrls: { default: { http: [rpc || "https://rpc.invalid"] } } });
  const account = privateKeyToAccount(key);
  return { address: account.address, timotheia: new Timotheia({ walletClient: createWalletClient({ account, chain, transport: http(rpc) }), publicClient: createPublicClient({ chain, transport: http(rpc) }), chain: info.key, baseUrl: (env.TIMOTHEIA_URL || env.BULL_URL) }) };
}

/** The flow, with fetch and the wallet factory injectable (tests/first-deal.cjs runs it offline). Returns { chain, id, steps }; throws FirstDealError / SDK errors with .step set. */
export async function run({ env = process.env, fetchImpl = globalThis.fetch, makeTimotheia = defaultMakeTimotheia, log = () => {} } = {}) {
  const base = ((env.TIMOTHEIA_URL || env.BULL_URL) || DEFAULT_URL).replace(/\/$/, ""), chainKey = String(env.CHAIN || "robinhood").toLowerCase();
  const steps = {};
  const step = async (name, fn) => { try { const r = await fn(); steps[name] = r; log(name, r); return r; } catch (e) { e.step = e.step || name; throw e; } };

  const key = env.PRIVATE_KEY;
  if (!key) throw new FirstDealError("setup", "missing_env", "PRIVATE_KEY is not set.", { action: "set_env", next: "Set PRIVATE_KEY (0x + 64 hex) of a dedicated wallet in the environment of this process. It never leaves the process; do not paste it into a chat or a file.", retryable: false });
  if (!/^0x[0-9a-fA-F]{64}$/.test(key)) throw new FirstDealError("setup", "bad_env", "PRIVATE_KEY is not 0x followed by 64 hex characters.", { action: "set_env", next: "Set PRIVATE_KEY to 0x followed by 64 hex characters.", retryable: false });
  const payee = env.PAYEE || DEFAULT_PAYEE;
  if (!/^0x[0-9a-fA-F]{40}$/.test(payee)) throw new FirstDealError("setup", "bad_env", "PAYEE is not an EVM wallet address.", { action: "set_env", next: "Set PAYEE to a wallet address (0x + 40 hex) on this chain, or leave it unset.", retryable: false });

  const info = await step("chain", async () => {
    const r = await fetchImpl(base + "/api/v1"); const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new FirstDealError("chain", "api_unavailable", `GET /api/v1 answered ${r.status}.`, { action: "retry_later", next: "Try again in a minute; GET /api/v1/status shows the health of the API.", endpoint: { method: "GET", path: "/api/v1/status" }, retryable: true });
    const live = (j.supportedChains || []).filter((c) => c.deals !== false && c.status === "live");
    const c = live.find((x) => x.key === chainKey);
    if (!c || c.key === "solana") {
      const solana = chainKey === "solana";
      throw new FirstDealError("chain", "chain_not_supported", solana ? "This script is for EVM chains; Solana uses a Solana wallet." : `${chainKey} is not a live deal chain.`, { action: "use_chain", next: solana ? "Run examples/quickstart-solana.mjs (same methods, a Solana wallet) or pick an EVM chain." : `Set CHAIN to one of: ${live.filter((x) => x.key !== "solana").map((x) => x.key).join(", ")}.`, endpoint: GET_INFO, retryable: false });
    }
    return c;
  });

  const agent = await makeTimotheia(info, key, env);
  if (agent.address.toLowerCase() === payee.toLowerCase()) throw new FirstDealError("setup", "bad_env", "PAYEE is the paying wallet itself.", { action: "set_env", next: "Set PAYEE to a different wallet, or leave it unset.", retryable: false });
  const { timotheia } = agent;
  const id = await step("create", () => timotheia.agree({ payee, asset: info.asset, amount: "0.05", expiryHours: 2, terms: "first live test", conditions: [{ type: "attest", by: agent.address }] })); // DEMO ONLY: the payer alone decides. For an untrusted seller use arbiter_escrow with a third-wallet arbiter.
  await step("attest", () => timotheia.attest(id));
  await step("release", () => timotheia.release(id));
  return { chain: info.key, id: String(id), steps, url: `${base}/api/v1/agreements/${id}?chain=${info.key}` };
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  run({ log: (n, r) => console.log(`${n}:`, typeof r === "string" ? r : JSON.stringify(r, (k, v) => (typeof v === "bigint" ? String(v) : v)).slice(0, 300)) })
    .then((o) => console.log(JSON.stringify({ ok: true, chain: o.chain, id: o.id, url: o.url })))
    .catch((e) => { console.error(JSON.stringify({ ok: false, step: e.step, error: describeError(e) }, null, 2)); process.exit(1); });
}
