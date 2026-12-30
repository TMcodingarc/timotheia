// Timotheia: settle WITHOUT thinking about chains (third-party bridge). Agent-to-agent only.
// You state WHAT you want ("pay agent 0xB 25 USD for X, released when Y"). timotheia.settle decides HOW: which chain, which asset, bridge or not:
//   1. the seller's signed payout preferences (timotheia.payoutPrefs, if any and you can satisfy them), else
//   2. the chain where YOU already hold enough (no bridge; the seller uses the same address there), else
//   3. the cheapest bridge route (Relay, third party).
// Your operator POLICY is never exceeded (maxUsd default 100, allowedChains, allowedAssets default stable only, allowBridge, requireDryRun) and every failure is
// { code, message, fix, retryable }. The server only advises: the SDK re-checks its plan against your request and policy and decides the on-chain part from YOUR balances.
// The returned `state` is RESUMABLE: it is saved to settle-state.json after every step (before every irreversible send). timotheia.settle.resume(state) is idempotent
// (re-reads the chain: bridge arrived? agreement already open?) and never sends the same bridge or agreement twice. Timotheia never holds your funds or your key.
//
// Setup: npm i viem   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs      (use throwaway keys and tiny amounts)
//   BUYER_KEY=0x... SELLER_ADDRESS=0x... [ARBITER_ADDRESS=0x...] [AMOUNT_USD=1] [EXECUTE=1] node settle-natural.mjs
//   Default is a DRY RUN: it prints the plan and sends nothing. EXECUTE=1 runs it (policy.requireDryRun is on here, so the dry run's planDigest is passed back).
//   The buyer needs a little ETH (gas + protocol fee) on the settlement chain, plus the stablecoin on EITHER chain (USDC on Base, USDG on Robinhood Chain).
// Seller side, once (optional): await sellerTimotheia.payoutPrefs.set({ chains: [{ chain: "base", assets: ["stable"], priority: 1 }, { chain: "robinhood", assets: ["stable"], priority: 2 }] })
// Read-only HTTP twin: POST https://api.timotheia.com/api/v1/settle-plan   MCP (read only): timotheia_settle_plan, timotheia_payout_prefs_get
import fs from "node:fs";
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { Timotheia, TimotheiaSettleError } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs

const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const account = privateKeyToAccount(process.env.BUYER_KEY);
const mk = (chain) => ({ walletClient: createWalletClient({ account, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) }), publicClient: createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) }) });
const clients = { robinhood: mk(robinhood), base: mk(base) };
const timotheia = new Timotheia({ ...clients.robinhood, chain: "robinhood" }); // the SDK builds the instance for whichever chain it settles on, from `clients`

const STATE_FILE = "settle-state.json";
const save = (s) => fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
const request = {
  to: process.env.SELLER_ADDRESS,
  amountUsd: Number(process.env.AMOUNT_USD || 1),
  terms: "Seller delivers a one-line summary (settle-natural demo)",
  template: "arbiter_escrow", arbiter: process.env.ARBITER_ADDRESS || account.address, // the arbiter confirms delivery; by default the buyer itself
  policy: { maxUsd: 5, allowedChains: ["base", "robinhood"], allowedAssets: ["stable"], allowBridge: true, requireDryRun: true },
  clients, onState: save,
};

try {
  if (fs.existsSync(STATE_FILE) && process.env.EXECUTE) { // a previous run was interrupted: resume it (idempotent), do not start a second one
    const r = await timotheia.settle.resume(JSON.parse(fs.readFileSync(STATE_FILE, "utf8")), { clients, onState: save });
    console.log("resumed:", r.state.phase, "agreement", r.id);
  } else {
    const dry = await timotheia.settle({ ...request, dryRun: true });
    console.log("plan:", JSON.stringify(dry.plan, null, 2));
    if (!process.env.EXECUTE) { console.log("dry run only. Set EXECUTE=1 to run it."); process.exit(0); }
    const r = await timotheia.settle({ ...request, approvedPlan: dry.planDigest });
    console.log(r.bridged ? "bridged, then" : "no bridge needed,", "agreement", r.id, "opened on", r.settlementChain);
  }
  console.log("state saved in", STATE_FILE, "(phase done = agreement open; the arbiter attests, then timotheia.release(id))");
} catch (e) {
  if (e instanceof TimotheiaSettleError) {
    console.error(JSON.stringify(e.toJSON(), null, 2)); // { code, message, fix, retryable }
    if (e.state) save(e.state); // persist, then: if retryable, call timotheia.settle.resume(state) later. Never start a new settle for the same payment.
    process.exit(e.retryable ? 2 : 1);
  }
  throw e;
}
