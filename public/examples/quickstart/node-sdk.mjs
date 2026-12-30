// Timotheia quickstart 1 of 4: plain Node + the Timotheia SDK. Real flow, no funds moved: discover blocks -> plan -> open a delivery-vs-payment (seller consent, then the signed createDeal quote).
// The chain is a parameter: CHAIN=base | robinhood | arc | elysium | solana (read the live list: GET /api/v1 supportedChains). Same steps, same output on every chain.
//
//   1. curl -O https://api.timotheia.com/sdk/timotheia.mjs   (Solana also: curl -O https://api.timotheia.com/sdk/timotheia-solana.mjs)   and   npm i viem   (Solana: npm i @solana/web3.js is NOT needed for this dry run)
//   2. Two throwaway wallets (buyer pays, seller delivers). Keys come from the environment, never from this file:
//        EVM:     BUYER_KEY=0x<64 hex>  SELLER_KEY=0x<64 hex>
//        Solana:  BUYER_SEED=<64 hex>  SELLER_SEED=<64 hex>  TIMOTHEIA_PINS='{"cluster":"mainnet-beta","feeSigner":"...","treasury":"...","programIds":{"escrow":"...","agreement":"...","stream":"..."}}'  (values from GET /api/v1/trust?chain=solana, checked by you)
//   3. CHAIN=base SELL_TOKEN=<token the seller delivers> SELL_AMOUNT=100 PAY_AMOUNT=5 node node-sdk.mjs
//      Optional: TIMOTHEIA_URL (default https://api.timotheia.com), RPC_URL, EXECUTE=1 (also sends the buyer's createDeal; without it nothing is sent and nobody needs funds).
// Every failure is printed as { ok:false, step, error: { code, message, fix: { action, next, endpoint, retryable } } } and exits 1: an agent follows error.fix.next.
import { pathToFileURL } from "node:url";

const DEFAULT_URL = "https://api.timotheia.com";
const SETTLE = { method: "POST", path: "/api/v1/settle" };

/** Error with the machine-actionable shape every Timotheia API refusal has: { code, message, fix: { action, next, endpoint?, retryable } }. */
export class QuickstartError extends Error {
  constructor(step, code, message, fix) { super(message); this.step = step; this.code = code; this.fix = fix; }
}
/** Normalises anything thrown (a QuickstartError, a Timotheia API error body, an SDK error with .fix as text, a plain Error) into { code, message, fix: { action, next, endpoint?, retryable } }. */
export function describeError(e) {
  const code = String(e?.code || e?.error?.code || "failed"), message = String(e?.message || e?.error?.message || e);
  const f = e?.fix ?? e?.error?.fix;
  if (f && typeof f === "object" && typeof f.next === "string") return { code, message, fix: { action: f.action || "fix_request", next: f.next, ...(f.endpoint ? { endpoint: f.endpoint } : {}), retryable: !!f.retryable } };
  if (typeof f === "string") return { code, message, fix: { action: "follow_fix", next: f, retryable: !!(e?.retryable ?? e?.error?.retryable) } };
  return { code, message, fix: { action: "read_message", next: "Read the message, correct the input and run again. Live chains and fields: GET /api/v1. Nothing was sent unless EXECUTE=1.", endpoint: { method: "GET", path: "/api/v1" }, retryable: false } };
}

async function api(fetchImpl, base, method, path, body) {
  const r = await fetchImpl(base + path, { method, ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = j?.error || {}; throw Object.assign(new Error(e.message || `Timotheia API ${r.status}`), { code: e.code || "http_" + r.status, fix: e.fix, retryable: e.retryable }); }
  return j;
}

/** The only wallet-specific part: one agent (the SDK instance for this chain) from a key in the environment. */
export async function makeAgent(info, who, env, createTimotheiaImpl) {
  const solana = info.key === "solana";
  const secret = solana ? env[who + "_SEED"] : env[who + "_KEY"];
  if (!secret) throw new QuickstartError("setup", "missing_env", `${who}_${solana ? "SEED" : "KEY"} is not set.`, { action: "set_env", next: `Set ${who}_${solana ? "SEED" : "KEY"} in the environment of this process (a throwaway wallet; never paste it into a file or a chat).`, retryable: false });
  if (solana) {
    const sol = await import((env.TIMOTHEIA_SOLANA_SDK || env.BULL_SOLANA_SDK) || "./timotheia-solana.mjs");
    if (!(env.TIMOTHEIA_PINS || env.BULL_PINS)) throw new QuickstartError("setup", "missing_env", "TIMOTHEIA_PINS is not set.", { action: "set_env", next: "Set TIMOTHEIA_PINS to the program ids, fee signer, treasury and cluster YOU verified from GET /api/v1/trust?chain=solana.", endpoint: { method: "GET", path: "/api/v1/trust?chain=solana" }, retryable: false });
    const signer = sol.solSignerFromSeed(Buffer.from(secret, "hex"));
    const dry = async () => { throw new Error("dry run: this quickstart does not send Solana transactions (use EXECUTE=1 with a funded wallet and the sending helper in quickstart-solana.mjs)"); };
    return { address: signer.address, timotheia: await sol.createTimotheia({ chain: "solana", pins: JSON.parse((env.TIMOTHEIA_PINS || env.BULL_PINS)), wallet: sol.solWallet(signer, dry), baseUrl: (env.TIMOTHEIA_URL || env.BULL_URL) }) };
  }
  const { createWalletClient, createPublicClient, defineChain, http } = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const { Timotheia } = await import((env.TIMOTHEIA_SDK || env.BULL_SDK) || "./timotheia.mjs");
  const rpc = env.RPC_URL; // optional: the SDK reads chain id and contracts from its own table; pass your own RPC for reliability
  const chain = defineChain({ id: info.id, name: info.name, nativeCurrency: { name: info.gas, symbol: info.gas, decimals: 18 }, rpcUrls: { default: { http: [rpc || "https://rpc.invalid"] } } });
  const account = privateKeyToAccount(secret);
  const create = createTimotheiaImpl || ((o) => new Timotheia(o));
  return { address: account.address, timotheia: create({ walletClient: createWalletClient({ account, chain, transport: http(rpc, { timeout: 60000, retryCount: 0 }) }), publicClient: createPublicClient({ chain, transport: http(rpc, { timeout: 60000, retryCount: 0 }) }), chain: info.key, baseUrl: (env.TIMOTHEIA_URL || env.BULL_URL) }) };
}

/** The flow. Everything injectable (fetch, agent factory) so tests run offline against a mocked API. Returns the steps; throws QuickstartError / API errors with .step set. */
export async function run({ env = process.env, fetchImpl = globalThis.fetch, agent = makeAgent, log = () => {} } = {}) {
  const base = ((env.TIMOTHEIA_URL || env.BULL_URL) || DEFAULT_URL).replace(/\/$/, "");
  const chainKey = String(env.CHAIN || "base").toLowerCase();
  const out = { chain: chainKey, steps: {} };
  const step = async (name, fn) => { try { const r = await fn(); out.steps[name] = r; log(name, r); return r; } catch (e) { e.step = e.step || name; throw e; } };

  // 1. discover: the chains, then the blocks this chain runs
  const info = await step("discover", async () => {
    const root = await api(fetchImpl, base, "GET", "/api/v1");
    const keys = (root.supportedChains || []).filter((c) => c.deals !== false && c.status === "live").map((c) => c.key);
    const c = (root.supportedChains || []).find((x) => x.key === chainKey);
    if (!c || !keys.includes(chainKey)) throw new QuickstartError("discover", "chain_not_supported", `${chainKey} is not a live deal chain.`, { action: "use_chain", next: `Set CHAIN to one of: ${keys.join(", ")}.`, endpoint: { method: "GET", path: "/api/v1" }, retryable: false });
    return c;
  });
  const buyer = await agent(info, "BUYER", env), seller = await agent(info, "SELLER", env);
  await step("blocks", async () => {
    const t = await buyer.timotheia.templates(); // the SDK adds ?chain=<key>
    const list = (t.templates || []).filter((x) => x.supported !== false).map((x) => x.name);
    if (!list.includes("delivery_vs_payment")) throw new QuickstartError("blocks", "block_not_supported", `delivery_vs_payment is not available on ${chainKey}.`, { action: "use_block", next: `Pick a block from this list: ${list.join(", ")}.`, endpoint: { method: "GET", path: `/api/v1/templates?chain=${chainKey}` }, retryable: false });
    return { count: list.length, names: list };
  });

  // 2. plan: what Timotheia would do for this payment (read-only, sends nothing)
  const sellToken = env.SELL_TOKEN, sellAmount = env.SELL_AMOUNT || "100", payAmount = env.PAY_AMOUNT || "5";
  if (!sellToken) throw new QuickstartError("setup", "missing_env", "SELL_TOKEN is not set.", { action: "set_env", next: "Set SELL_TOKEN to the token (contract address or mint) the seller delivers on this chain.", retryable: false });
  await step("plan", () => api(fetchImpl, base, "POST", "/api/v1/settle-plan", { buyer: buyer.address, seller: seller.address, amountUsd: Number(payAmount), constraints: { chain: chainKey }, withTransactions: false }));

  // 3. open the delivery-vs-payment: the seller signs the exact terms, the buyer gets the signed fee quote and the createDeal transaction
  const terms = { sellToken, sellAmount, payAsset: info.asset, payAmount };
  const consent = await step("consent", () => seller.timotheia.consent({ buyer: buyer.address, ...terms }));
  const quote = await step("open", async () => {
    const q = await buyer.timotheia.quote({ seller: seller.address, ...terms, ...consent });
    if (env.EXECUTE === "1") return { executed: true, result: await buyer.timotheia.open({ seller: seller.address, ...terms, ...consent }) };
    return { executed: false, note: "Nothing was sent. Set EXECUTE=1 (funded buyer wallet) to send the createDeal transaction.", quote: q };
  });
  out.next = quote.executed ? `GET /api/v1/settle/<dealId>?chain=${chainKey} shows the approve and fund steps for both sides.` : "Set EXECUTE=1 to open the deal, or hand quote.quote to your wallet.";
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] || "").href) {
  run({ log: (n, r) => console.log(`${n}:`, JSON.stringify(r).slice(0, 300)) })
    .then((o) => console.log(JSON.stringify({ ok: true, chain: o.chain, next: o.next })))
    .catch((e) => { console.error(JSON.stringify({ ok: false, step: e.step, error: describeError(e) }, null, 2)); process.exit(1); });
}
