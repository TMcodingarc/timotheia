// Shared core for the JS connections (Vercel AI SDK, ElizaOS, OpenAI / Anthropic tool calling). ONE code path for every chain: the chain is a parameter.
// EVM chains (robinhood = default, base, arc, elysium) use the Timotheia SDK class from timotheia.mjs with your viem key; Solana uses createTimotheia from timotheia-solana.mjs with a signer and a sendTransaction function you supply.
// Needs: npm i viem (EVM only), and the SDK file(s) next to this one or on TIMOTHEIA_SDK_PATH / TIMOTHEIA_SOLANA_SDK_PATH. `node get-sdk.mjs` downloads and checks them.
// The SDK checks every transaction the server returns before sending it. Nothing here holds or sees the funds of Timotheia: the contract does.
// Parity: the table below mirrors lib/chaincfg.ts and lib/chainreg.ts; tests/integrations.cjs fails when it drifts. The live list is GET /api/v1 (tool timotheia_chains).

export const API = "https://api.timotheia.com/api/v1";
export const DEFAULT_CHAIN = "robinhood";

/** Pinned per-chain facts (the same values the SDK pins). `rpc` is only a default for reads and sending: set TIMOTHEIA_RPC_<CHAIN> (e.g. TIMOTHEIA_RPC_BASE) to use your own endpoint. */
// gen:sdk-chains
// generated from lib/chaincfg.ts and lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
export const CHAINS = {
  robinhood: { family: "evm", id: 4663, name: "Robinhood Chain", asset: "usdg", stable: "USDG", gas: "ETH", rpc: "https://rpc.mainnet.chain.robinhood.com", explorer: "https://robinhoodchain.blockscout.com" },
  base: { family: "evm", id: 8453, name: "Base", asset: "usdc", stable: "USDC", gas: "ETH", rpc: "https://mainnet.base.org", explorer: "https://basescan.org" },
  hyperevm: { family: "evm", id: 999, name: "HyperEVM", asset: "usdc", stable: "USDC", gas: "HYPE", rpc: "https://rpc.hyperliquid.xyz/evm", explorer: "https://hyperevmscan.io" },
  arc: { family: "evm", id: 5042, name: "Arc", asset: "usdc", stable: "USDC", gas: "USDC", rpc: "https://rpc.mainnet.arc.io", explorer: "https://explorer.arc.io" },
  ink: { family: "evm", id: 57073, name: "Ink", asset: "usdc", stable: "USDC", gas: "ETH", rpc: "https://rpc-gel.inkonchain.com", explorer: "https://explorer.inkonchain.com" },
  elysium: { family: "evm", id: 99901, name: "Elysium", asset: "usdc", stable: "USDC", gas: "HYPE", rpc: "https://rpc.elysium.kinetiq.xyz", explorer: "https://elysium.kinetiq.xyz/explorer" },
  solana: { family: "solana", id: null, name: "Solana", asset: "usdc", stable: "USDC", gas: "SOL", rpc: null, explorer: null },
};
// /gen:sdk-chains
export const CHAIN_KEYS = Object.keys(CHAINS);
/** Blocks (templates) a chain cannot run (same as UNSUPPORTED_TEMPLATES in lib/chainreg.ts). The server answers 422 template_not_supported; the tool says it before any call. */
// gen:sdk-unsupported
// generated from lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
export const UNSUPPORTED = { robinhood: [], base: [], hyperevm: ["token_price_trigger"], arc: ["token_price_trigger"], ink: ["token_price_trigger"], elysium: ["token_price_trigger"], solana: ["after_deal", "price_trigger", "token_price_trigger"] };
// /gen:sdk-unsupported
export const BLOCKS = ["arbiter_escrow", "two_of_three", "panel", "optimistic", "confirmed_with_cooling", "milestones", "scheduled_payment", "recurring_payment", "split_payment", "after_deal", "balance_trigger", "price_trigger", "token_price_trigger", "performance_bond"];
// gen:sdk-aliases
// generated from lib/chainreg.ts by scripts/gen-sdk-chains.mjs: do not edit by hand.
const ALIASES = { sol: "solana", "4663": "robinhood", "robinhood-chain": "robinhood", "8453": "base", "999": "hyperevm", hyperliquid: "hyperevm", "hyper-evm": "hyperevm", "5042": "arc", "57073": "ink", "ink-chain": "ink", inkonchain: "ink", "99901": "elysium" };
// /gen:sdk-aliases

/** Resolves a chain value ("base", "Solana", "sol", "8453", empty = default) to a key of CHAINS, or throws a message that lists the valid values. */
export function resolveChain(v) {
  const s = String(v ?? "").trim().toLowerCase() || (process.env.TIMOTHEIA_CHAIN || process.env.BULL_CHAIN)?.trim().toLowerCase() || DEFAULT_CHAIN;
  const k = CHAINS[s] ? s : ALIASES[s];
  if (!k) throw new Error(`chain must be one of: ${CHAIN_KEYS.join(", ")} (default ${DEFAULT_CHAIN}). Got "${v}".`);
  return k;
}
const isEvmAddr = (a) => /^0x[0-9a-fA-F]{40}$/.test(String(a || ""));
const isSolAddr = (a) => /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(String(a || ""));
/** Wallet format check for the chain's family: fails early with a plain message instead of a server error. */
export function checkWallet(chain, wallet, what = "wallet") {
  const ok = CHAINS[chain].family === "solana" ? isSolAddr(wallet) : isEvmAddr(wallet);
  if (!ok) throw new Error(`${what} must be ${CHAINS[chain].family === "solana" ? "a Solana address (base58)" : "a 0x address (40 hex characters)"} on ${CHAINS[chain].name}.`);
}
export function checkBlock(chain, block) {
  if (!BLOCKS.includes(block)) throw new Error("block must be one of: " + BLOCKS.join(", "));
  if (UNSUPPORTED[chain].includes(block)) throw new Error(`${block} is not supported on ${CHAINS[chain].name} (it runs on: ${CHAIN_KEYS.filter((c) => !UNSUPPORTED[c].includes(block)).join(", ")}).`);
}

const sdkSpec = (envName, file) => process.env[envName] || file;

/** Creates a Timotheia client for one agent wallet on ONE chain.
 *  EVM chains: { chain, privateKey = TIMOTHEIA_AGENT_KEY, rpc = TIMOTHEIA_RPC_<CHAIN> } (a throwaway wallet with a little stablecoin and gas coin on that chain).
 *  Solana: { chain: "solana", signer: { address, sign(bytes) }, sendTransaction(tx), pins } exactly as timotheia-solana.mjs documents (your code signs and sends; the SDK holds no RPC or secret). */
export async function makeTimotheia(o = {}) {
  const chain = resolveChain(o.chain), c = CHAINS[chain];
  if (c.family === "solana") {
    if (!o.signer || typeof o.sendTransaction !== "function" || !o.pins) throw new Error("Solana needs { signer: { address, sign }, sendTransaction, pins } (see /sdk/timotheia-solana.mjs: solWallet and pins). Your code signs and sends; Timotheia never holds a key.");
    const mod = await import(o.sdkModule || sdkSpec("TIMOTHEIA_SOLANA_SDK_PATH", "./timotheia-solana.mjs"));
    return mod.createTimotheia({ chain: "solana", wallet: mod.solWallet(o.signer, o.sendTransaction), pins: o.pins, ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}) });
  }
  const privateKey = o.privateKey ?? (process.env.TIMOTHEIA_AGENT_KEY || process.env.BULL_AGENT_KEY);
  if (!privateKey) throw new Error(`Set TIMOTHEIA_AGENT_KEY (a throwaway wallet key with a little ${c.stable} and ${c.gas} on ${c.name}).`);
  const rpc = o.rpc ?? (process.env["TIMOTHEIA_RPC_" + chain.toUpperCase()] || process.env["BULL_RPC_" + chain.toUpperCase()]) ?? (chain === "base" ? process.env.BASE_RPC : undefined) ?? c.rpc;
  const { createWalletClient, createPublicClient, http, defineChain } = await import("viem");
  const { privateKeyToAccount } = await import("viem/accounts");
  const vchain = defineChain({ id: c.id, name: c.name, nativeCurrency: { name: c.gas, symbol: c.gas, decimals: 18 }, rpcUrls: { default: { http: [rpc] } }, ...(c.explorer ? { blockExplorers: { default: { name: c.name, url: c.explorer } } } : {}) });
  const account = privateKeyToAccount(privateKey);
  const walletClient = createWalletClient({ account, chain: vchain, transport: http(rpc) });
  const publicClient = createPublicClient({ chain: vchain, transport: http(rpc) });
  const { Timotheia } = await import(o.sdkModule || sdkSpec("TIMOTHEIA_SDK_PATH", "./timotheia.mjs"));
  return new Timotheia({ walletClient, publicClient, chain, ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}) });
}

/** One agent, several chains: `tools.forChain("base")` creates (once) and returns the client of that chain. Build the per-chain options with `perChain`, e.g. { solana: { signer, sendTransaction, pins } }.
 *  Pass a ready client with `clients: { base: myClient }` to skip creation (tests, custom wallets). */
export function makeToolset({ chain, perChain = {}, clients = {}, ...common } = {}) {
  const def = resolveChain(chain), cache = new Map(Object.entries(clients).map(([k, v]) => [resolveChain(k), Promise.resolve(v)]));
  return {
    defaultChain: def,
    forChain(ch) { const k = resolveChain(ch || def); if (!cache.has(k)) cache.set(k, makeTimotheia({ ...common, ...(perChain[k] || {}), chain: k }).catch((e) => { cache.delete(k); throw e; })); return cache.get(k); },
  };
}
// A bare Timotheia client is accepted everywhere a toolset is: it serves only its own chain.
const clientFor = async (ctx, ch) => {
  if (typeof ctx?.forChain === "function") return { chain: resolveChain(ch || ctx.defaultChain), client: await ctx.forChain(ch) };
  const own = resolveChain(ctx?.chainName || DEFAULT_CHAIN), want = resolveChain(ch || own);
  if (want !== own) throw new Error(`this Timotheia client is on ${own}; use makeToolset() to serve several chains.`);
  return { chain: own, client: ctx };
};

/** timotheia_settle: lock funds for another agent under agreed conditions on `chain`. Returns the agreement id. */
export async function timotheiaSettle(ctx, { chain, block = "arbiter_escrow", payee, amount, asset, terms, arbiter, ...rest } = {}) {
  const { chain: ch, client } = await clientFor(ctx, chain);
  checkBlock(ch, block); checkWallet(ch, payee, "payee");
  if (arbiter) checkWallet(ch, arbiter, "arbiter");
  if (!/^\d+(\.\d+)?$/.test(String(amount ?? "")) || Number(amount) <= 0) throw new Error('amount must be a positive plain decimal string in whole units, e.g. "5".');
  const id = await client.deal(block, { payee, amount: String(amount), asset: asset || CHAINS[ch].asset, terms, arbiter, ...rest });
  return { chain: ch, agreementId: id, status: `${API}/agreements/${Array.isArray(id) ? id[0] : id}?chain=${ch}`, next: "The named arbiter/payer runs timotheia_confirm; the payee is paid when every condition is true." };
}

/** timotheia_confirm: act on an agreement with this wallet. action: confirm (attest or vote), object (veto window), release, refund. */
export async function timotheiaConfirm(ctx, { chain, agreementId, action = "confirm" } = {}) {
  const { chain: ch, client } = await clientFor(ctx, chain);
  if (agreementId === undefined || agreementId === null || agreementId === "") throw new Error("agreementId is required.");
  if (action === "confirm") return { chain: ch, txs: await client.attest(agreementId) };
  if (action === "object") return { chain: ch, txs: await client.object(agreementId) };
  if (action === "release") return { chain: ch, tx: await client.release(agreementId) };
  if (action === "refund") return { chain: ch, tx: await client.refund(agreementId) };
  throw new Error("action must be confirm, object, release or refund");
}

const getJson = async (url, f = globalThis.fetch) => { const r = await f(url, { redirect: "error", signal: AbortSignal.timeout(30000) }); const j = await r.json().catch(() => ({ error: `HTTP ${r.status}` })); return j; };
/** Status of an agreement, read from the chain by the server: the chain is a parameter, like everywhere else. */
export const timotheiaStatus = async ({ agreementId, chain } = {}, f) => getJson(`${API}/agreements/${encodeURIComponent(agreementId)}?chain=${resolveChain(chain)}`, f);
/** Call BEFORE you fund or serve an unknown agent. Reputation is per agent, across chains (linked wallets merge). */
export const timotheiaCheckAgent = async ({ wallet } = {}, f) => getJson(`${API}/agents/${encodeURIComponent(wallet)}`, f);
/** The chains the server lists right now (status, stablecoin, gas, blocks a chain cannot run). */
export const timotheiaChains = async (_a, f) => { const j = await getJson(API, f); return { supportedChains: (j.supportedChains || []).map(({ key, name, status, isDefault, asset, gas, unsupportedTemplates }) => ({ key, name, status, isDefault, asset, gas, unsupportedTemplates })), error: j.error }; };

const chainProp = { type: "string", enum: CHAIN_KEYS, description: `Which chain (default ${DEFAULT_CHAIN}). The same call, the same blocks on every chain; the pay asset is that chain's stablecoin (USDG on robinhood, USDC elsewhere).` };
/** Tool schemas (JSON Schema) shared by every connection. */
export const SCHEMAS = {
  timotheia_settle: {
    description: "Use when you must pay another agent you do not trust and the payment should depend on conditions. Locks the chain's stablecoin in a non-custodial Timotheia agreement and returns its id. block: arbiter_escrow (a third agent confirms), two_of_three, panel (k of n vote), optimistic (paid automatically unless the payer objects in time), confirmed_with_cooling (arbiter confirms, then a veto window), milestones, scheduled_payment, recurring_payment, split_payment, performance_bond, after_deal, balance_trigger, price_trigger. Same call on every chain. Not for tiny pay-per-call payments.",
    parameters: { type: "object", properties: {
      chain: chainProp,
      block: { type: "string", enum: BLOCKS, description: "Which Timotheia block (condition set) to use. Default arbiter_escrow." },
      payee: { type: "string", description: "Wallet of the agent that gets paid (a 0x address on EVM chains, a base58 address on Solana)." },
      amount: { type: "string", description: 'Amount of the chain stablecoin in whole units, e.g. "5".' },
      arbiter: { type: "string", description: "Third-party wallet that confirms (arbiter_escrow, two_of_three, milestones, confirmed_with_cooling, performance_bond)." },
      terms: { type: "string", description: "The deal in plain words; its hash is stored onchain." },
      windowHours: { type: "number", description: "optimistic / confirmed_with_cooling: objection or veto window in hours." },
      milestones: { type: "number", description: "milestones: number of steps, 2 to 8." },
      expiryHours: { type: "number", description: "Hours until the payer can be refunded if conditions are not met. Default 72." },
      ref: { type: "string", description: "Optional: partner code of the project that sent you." },
    }, required: ["payee", "amount"] },
  },
  timotheia_confirm: {
    description: "Use as the arbiter, payer or voter of a Timotheia agreement: confirm (attest or vote), object (during a veto window), release (pay the payee once all conditions are true), or refund (after expiry).",
    parameters: { type: "object", properties: { chain: chainProp, agreementId: { type: "string" }, action: { type: "string", enum: ["confirm", "object", "release", "refund"] } }, required: ["agreementId"] },
  },
  timotheia_status: {
    description: "Use to check an agreement before you serve, pay or wait: status, each condition met true/false, next transactions. Read from the chain.",
    parameters: { type: "object", properties: { chain: chainProp, agreementId: { type: "string" } }, required: ["agreementId"] },
  },
  timotheia_check_agent: {
    description: "Use BEFORE you fund or serve an unknown agent: its record on Timotheia (deals completed, refunded, open, completion rate, volume), recomputed from the chain. One record per agent across chains.",
    parameters: { type: "object", properties: { wallet: { type: "string" } }, required: ["wallet"] },
  },
  timotheia_chains: {
    description: "Lists the chains Timotheia settles on right now, with status, stablecoin, gas coin and the blocks a chain cannot run. Call it once to pick the chain.",
    parameters: { type: "object", properties: {} },
  },
};

/** Runs a tool by name. `ctx` is a toolset (makeToolset) or one Timotheia client. */
export async function runTool(ctx, name, args = {}) {
  switch (name) {
    case "timotheia_settle": return timotheiaSettle(ctx, args);
    case "timotheia_confirm": return timotheiaConfirm(ctx, args);
    case "timotheia_status": return timotheiaStatus(args);
    case "timotheia_check_agent": return timotheiaCheckAgent(args);
    case "timotheia_chains": return timotheiaChains(args);
    default: throw new Error("unknown tool " + name);
  }
}
export { timotheiaChains as bullChains };
export { timotheiaCheckAgent as bullCheckAgent };
export { timotheiaConfirm as bullConfirm };
export { timotheiaSettle as bullSettle };
export { timotheiaStatus as bullStatus };
export { makeTimotheia as makeBull };
