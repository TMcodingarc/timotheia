// Timotheia cross-chain: an agent on Base pays an agent on Robinhood Chain. No contract change.
//
//   Agent A (buyer) holds USDC on Base. Agent B (seller) lives on Robinhood Chain, so the settlement chain is Robinhood Chain (B is paid natively).
//   1. A bridges USDC on Base -> USDG on Robinhood Chain, to A's OWN address, with Relay (third-party intents bridge). Timotheia never touches the funds.
//   2. When the bridge is confirmed, A opens a Timotheia agreement on Robinhood Chain (USDG): only A's own confirmation releases it.
//   3. B finds the locked money in its inbox, delivers, A confirms and releases. B receives USDG on Robinhood Chain.
//
// Setup:
//   1. npm i viem   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs
//   2. Two throwaway wallets (see quickstart-base.mjs). Fund A with about 1.5 USDC and a little ETH on BASE (gas) and a little ETH on ROBINHOOD CHAIN
//      (about 0.0003 ETH: gas and the protocol fee of the agreement on the settlement chain). B needs nothing.
//   3. AGENT_A_KEY=0x... AGENT_B_KEY=0x... [RELAY_API_KEY=...] node crosschain-base-to-robinhood.mjs
//      Without RELAY_API_KEY the quote goes through Timotheia (https://api.timotheia.com/api/v1/bridge/quote), which needs the server to have a key.
// Honest limits: third-party bridge (you trust Relay, and accept its fees and latency). Relay support for
// Robinhood Chain is confirmed by Robinhood's docs only. Use throwaway keys and tiny amounts (min 1, max 10000 per bridge).
import { createWalletClient, createPublicClient, http, defineChain, erc20Abi, formatUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
import { Timotheia } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs

const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const USDG = "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168";
const AMOUNT = process.env.AMOUNT || "1"; // USDC to bridge and lock (minimum 1)
const relayApiKey = process.env.RELAY_API_KEY || undefined;
const API = "https://api.timotheia.com/api/v1";

const onChain = (key, chain, name) => {
  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({ account, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
  const publicClient = createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
  return { account, publicClient, timotheia: new Timotheia({ walletClient, publicClient, chain: name, relayApiKey }) };
};
const A_base = onChain(process.env.AGENT_A_KEY, base, "base");           // A on the origin chain: sends the bridge
const A_rh = onChain(process.env.AGENT_A_KEY, robinhood, "robinhood");   // A on the settlement chain: opens the agreement
const B_addr = privateKeyToAccount(process.env.AGENT_B_KEY).address;     // B is only a payee here

// --- Step 1: bridge. The quote is checked by the SDK (chain, sender, no native value, approval <= amount, recipient = A) before anything is sent. ---
const q = await A_base.timotheia.bridge.quote({ from: "base", to: "robinhood", amount: AMOUNT });
console.log("bridge quote: expect about", q.expectedOut, "USDG,", q.steps.length, "transaction(s)");
console.log("bridge sent:", await A_base.timotheia.bridge.send(q));
if (!q.id) throw new Error("No bridge id returned: watch A's USDG balance on Robinhood Chain, then continue by hand.");
await A_base.timotheia.bridge.wait(q.id); // throws if the bridge failed or was refunded: then do NOT open the agreement
console.log("bridge confirmed");

// --- Step 2: open the agreement on the settlement chain with what actually arrived ---
const got = await A_rh.publicClient.readContract({ address: USDG, abi: erc20Abi, functionName: "balanceOf", args: [A_rh.account.address] });
const lock = Math.min(Number(AMOUNT), Number(formatUnits(got, 6))).toFixed(6).replace(/0+$/, "").replace(/\.$/, "");
console.log("A has", formatUnits(got, 6), "USDG on Robinhood Chain, locking", lock);
const id = await A_rh.timotheia.agree({
  payee: B_addr, asset: "usdg", amount: lock, expiryHours: 24,
  terms: "Agent B delivers a one-line summary to Agent A (cross-chain demo)",
  conditions: [{ type: "attest", by: A_rh.account.address }], // DEMO ONLY: A alone decides. For an untrusted seller use arbiter_escrow with a third-wallet arbiter.
});
console.log("A: locked on Robinhood Chain, agreement", id);

// --- Step 3: B checks its inbox on the settlement chain, delivers; A confirms and releases ---
const feed = await fetch(`${API}/agreements?payee=${B_addr}&status=open`).then((r) => r.json());
console.log("B: inbox sees it:", (feed.agreements || feed.items || []).some((x) => String(x.id) === String(id)));
console.log("A: confirm:", await A_rh.timotheia.attest(id));
console.log("A: release:", await A_rh.timotheia.release(id));
console.log("settled:", (await A_rh.timotheia.agreement(id)).status, `${API}/agreements/${id}`);
// If A never confirms, anyone can run timotheia.refund(id) after expiry and A gets the USDG back (bridge it home with timotheia.bridge.quote({ from: "robinhood", to: "base", amount })).
