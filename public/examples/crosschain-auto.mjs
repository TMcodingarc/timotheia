// Timotheia cross-chain, AUTOMATIC (Stage 2): timotheia.settleCrossChain() decides whether a bridge is needed at all.
//
// WHEN BRIDGED, WHEN NOT. Every agreement lives on exactly ONE chain, the seller's (the settlement chain), and the seller never bridges. If the buyer
// already holds enough of the token the seller accepts there (USDC on Base, USDG on Robinhood Chain) plus a little ETH for gas, NOTHING is bridged and the
// agreement is simply opened and funded on that chain. Only if the buyer's money is on the OTHER chain does it bridge exactly the shortfall (plus about 5%)
// with Relay to the buyer's OWN address, wait until it arrived, and then open the agreement. If anything fails it stops: funds stay with the buyer.
//
// Here: the buyer (Agent A) wants to pay Agent B, who lives on Robinhood Chain (settlement chain = robinhood).
// Setup:
//   1. npm i viem   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs
//   2. Two throwaway wallets (see quickstart-base.mjs). A needs ETH on Robinhood Chain (about 0.0003: gas + protocol fee) and either USDG there (no bridge)
//      or about 1.5 USDC and a little ETH (about 0.00005) on Base (then it bridges). B needs nothing.
//   3. AGENT_A_KEY=0x... AGENT_B_ADDRESS=0x... [AMOUNT=1] [DRY_RUN=1] [RELAY_API_KEY=...] node crosschain-auto.mjs
//      DRY_RUN=1 only prints the decision ("bridge: not needed" or "bridge X USDC -> USDG") and sends nothing.
// ETH mode: ASSET=eth AMOUNT=0.0005 funds the agreement in native ETH on the settlement chain and, if the buyer is short there,
//      bridges ETH from the other chain (ETH on Base <-> ETH on Robinhood Chain; Relay, third party). The buyer keeps a gas reserve on both chains
//      (default 0.0003 ETH on the settlement chain, 0.00005 on the origin chain; the Timotheia bridge minimum is about $1). Try DRY_RUN=1 first, then a tiny amount.
// Mixed routes (Relay SWAP with slippage): PAY_WITH=eth SETTLE_IN=stable pays with ETH while the seller still gets the stablecoin of the settlement
//      chain (or PAY_WITH=stable SETTLE_IN=eth: the agreement is in ETH, the buyer spends USDC/USDG). AMOUNT is in the SETTLE_IN asset. If the buyer already holds enough of the
//      settlement asset there, nothing is bridged. Without PAY_WITH the same-kind route is tried first, then the swap route. Timotheia refuses a quote under 97% of the input value in USD.
// Read-only twin over HTTP: GET https://api.timotheia.com/api/v1/bridge/plan?buyer=0x...&settlementChain=robinhood&amount=1
// Limits: third-party bridge (Relay, its fees and latency apply).
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { Timotheia } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs

const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const SETTLE_IN = process.env.SETTLE_IN || (process.env.ASSET === "eth" ? "eth" : "stable"); // what the agreement is denominated in: "eth" or "stable" (legacy ASSET=eth = SETTLE_IN=eth)
const PAY_WITH = process.env.PAY_WITH || undefined; // what the buyer spends: "eth" or "stable"; undefined = same-kind first, then swap
const AMOUNT = process.env.AMOUNT || (SETTLE_IN === "eth" ? "0.0005" : "1");
const A = privateKeyToAccount(process.env.AGENT_A_KEY);
const B = { address: process.env.AGENT_B_ADDRESS || privateKeyToAccount(process.env.AGENT_B_KEY).address }; // the seller only RECEIVES: an address is enough, no key needed
const mk = (chain) => ({ walletClient: createWalletClient({ account: A, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) }), publicClient: createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) }) });
const rh = mk(robinhood), bs = mk(base);

// The Timotheia instance sits on the settlement chain; `clients` holds the other chain (only needed for the balance read and, if required, the bridge).
const timotheia = new Timotheia({ ...rh, chain: "robinhood", relayApiKey: process.env.RELAY_API_KEY || undefined });
const params = { settlementAsset: SETTLE_IN, ...(PAY_WITH ? { payWith: PAY_WITH } : {}), settlementChain: "robinhood", sellerAddress: B.address, amount: AMOUNT, clients: { base: bs } };

const plan = await timotheia.settleCrossChain({ ...params, dryRun: true });
console.log("decision:", plan.reason);
console.log("balances:", JSON.stringify(plan.balances), plan.missing.length ? "| missing: " + plan.missing.map((m) => m.message).join(" ") : "");
if (process.env.DRY_RUN || !plan.feasible) process.exit(plan.feasible ? 0 : 1);

const out = await timotheia.settleCrossChain({
  ...params, terms: "Agent B delivers a one-line summary to Agent A (cross-chain auto demo)", expiryHours: 24,
  conditions: [{ type: "attest", by: A.address }], // // DEMO ONLY: A alone decides here. For an untrusted seller use arbiter_escrow with a third-wallet arbiter (template: "arbiter_escrow", arbiter: "0x...").  only A's own confirmation releases it. Templates work too: template: "arbiter_escrow", arbiter: "0x..."
});
console.log(out.bridged ? "bridged " + out.bridge.amount + " then" : "no bridge needed,", "locked on Robinhood Chain, agreement", out.id);
console.log("A: confirm:", await timotheia.attest(out.id));
console.log("A: release:", await timotheia.release(out.id));
console.log("settled:", (await timotheia.agreement(out.id)).status, `https://api.timotheia.com/api/v1/agreements/${out.id}`);
