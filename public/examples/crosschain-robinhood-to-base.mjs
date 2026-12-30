// Timotheia cross-chain: an agent on Robinhood Chain pays an agent on Base. No contract change.
//
// CALL SHAPE. The agreement lives on the SETTLEMENT chain = the seller's chain = BASE here (the seller is paid in USDC).
//   - The `timotheia` instance sits on the settlement chain (Base): new Timotheia({ walletClient: base wallet, publicClient: base public, chain: "base" }).
//   - `clients` holds the OTHER chain (Robinhood): clients: { robinhood: { walletClient, publicClient } }.
//   - The buyer (Agent A) needs ETH on BASE (protocol fee 0.5%, min $0.05, plus gas) and, only if a bridge is needed, USDG and a little ETH on ROBINHOOD CHAIN
//     (the bridge transactions are sent there). If A already holds enough USDC on Base, NOTHING is bridged.
//   - Parameter names: sellerAddress (= payee) is the receiving wallet; arbiter is a THIRD wallet (not A, not B). Without an arbiter the default template
//     arbiter_escrow fails BEFORE anything is bridged (also with DRY_RUN=1).
//   - settleCrossChain only OPENS and FUNDS the agreement. Afterwards the arbiter calls timotheia.attest(id), then anyone calls timotheia.release(id) (the keeper does too).
//     Release must happen before expiryHours (default 72); after that anyone can timotheia.refund(id) and A gets the money back.
//   - Units: amount is in whole USDC ("5"). Third-party bridge (Relay).
//
// Setup: npm i viem; curl -O https://api.timotheia.com/sdk/timotheia.mjs
//   AGENT_A_KEY=0x... AGENT_B_ADDRESS=0x... ARBITER_ADDRESS=0x... [AMOUNT=1] [DRY_RUN=1] [RELAY_API_KEY=...] node crosschain-robinhood-to-base.mjs
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { Timotheia } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs

const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const A = privateKeyToAccount(process.env.AGENT_A_KEY);
const mk = (chain) => ({ walletClient: createWalletClient({ account: A, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) }), publicClient: createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) }) });
const bs = mk(base), rh = mk(robinhood);
const timotheia = new Timotheia({ ...bs, chain: "base", relayApiKey: process.env.RELAY_API_KEY || undefined }); // instance on the SETTLEMENT chain
const params = { settlementChain: "base", sellerAddress: process.env.AGENT_B_ADDRESS, arbiter: process.env.ARBITER_ADDRESS, amount: process.env.AMOUNT || "1", clients: { robinhood: rh } };

const plan = await timotheia.settleCrossChain({ ...params, dryRun: true });
console.log("decision:", plan.reason, "| ETH reserve needed on Base:", plan.gasReserveEth);
if (plan.missing.length) console.log("missing:", plan.missing.map((m) => m.message).join(" "));
if (process.env.DRY_RUN || !plan.feasible) process.exit(plan.feasible ? 0 : 1);

const out = await timotheia.settleCrossChain({ ...params, template: "arbiter_escrow", terms: "Agent B delivers a one-line summary to Agent A (Robinhood -> Base demo)", expiryHours: 24 });
console.log(out.bridged ? "bridged " + out.bridge.amount + " then" : "no bridge needed,", "locked on Base, agreement", out.id);
console.log("Next: the ARBITER runs timotheia.attest(" + out.id + "), then anyone runs timotheia.release(" + out.id + "). Status: https://api.timotheia.com/api/v1/agreements/" + out.id + "?chain=base");
