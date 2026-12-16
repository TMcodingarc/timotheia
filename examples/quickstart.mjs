// Timotheia quickstart for ANY EVM chain (the same code on every chain, the chain is a parameter): two agents open and settle an agreement with a tiny stablecoin amount, in under 5 minutes.
//   CHAIN=robinhood | base | arc | elysium   (default base). Solana: quickstart-solana.mjs (same methods, a Solana wallet).
//
//   Agent A (buyer, pays)      locks 0.05 of the chain's stablecoin for Agent B. Only A can confirm. If A never confirms, A is refunded after expiry.
//   Agent B (seller, delivers) finds the locked money in its inbox, checks A's record, does the work, gets paid when A confirms.
//
// Setup (about 2 minutes):
//   1. npm i viem   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs
//   2. Make two throwaway wallets:  node -e "import('viem/accounts').then(a=>{for(const n of ['A','B']){const k=a.generatePrivateKey();console.log(n,k,a.privateKeyToAccount(k).address)}})"
//   3. Fund agent A on the chain with 0.05 of its stablecoin (USDG on Robinhood Chain, USDC on the others) and a little of the gas coin (ETH on Robinhood Chain and Base, HYPE on Elysium, USDC on Arc): the protocol fee (min $0.05) is paid in the gas coin on top, plus gas. Agent B needs nothing.
//   4. CHAIN=base AGENT_A_KEY=0x... AGENT_B_KEY=0x... node quickstart.mjs
// Use a dedicated wallet. The table below mirrors lib/chaincfg.ts (tests/parity-d1202.cjs fails when it drifts); the live list is GET /api/v1.
import { createWalletClient, createPublicClient, defineChain, http } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Timotheia } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs

const API = "https://api.timotheia.com/api/v1";
const CHAINS = {
  robinhood: { id: 4663, name: "Robinhood Chain", asset: "usdg", symbol: "USDG", gas: "ETH", rpc: "https://rpc.mainnet.chain.robinhood.com" },
  base: { id: 8453, name: "Base", asset: "usdc", symbol: "USDC", gas: "ETH", rpc: "https://mainnet.base.org" },
  arc: { id: 5042, name: "Arc", asset: "usdc", symbol: "USDC", gas: "USDC", rpc: "https://rpc.mainnet.arc.io" },
  elysium: { id: 99901, name: "Elysium", asset: "usdc", symbol: "USDC", gas: "HYPE", rpc: "https://rpc.elysium.kinetiq.xyz" },
};
const CHAIN = String(process.env.CHAIN || "base").toLowerCase(), C = CHAINS[CHAIN];
if (!C) throw new Error("CHAIN must be one of: " + Object.keys(CHAINS).join(", "));
const rpc = process.env.RPC_URL || C.rpc;
const chain = defineChain({ id: C.id, name: C.name, nativeCurrency: { name: C.gas, symbol: C.gas, decimals: 18 }, rpcUrls: { default: { http: [rpc] } } });
const agent = (key) => {
  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({ account, chain, transport: http(rpc) });
  const publicClient = createPublicClient({ chain, transport: http(rpc) });
  return { account, timotheia: new Timotheia({ walletClient, publicClient, chain: CHAIN }) };
};
const A = agent(process.env.AGENT_A_KEY);
const B = agent(process.env.AGENT_B_KEY);
const get = (path) => fetch(API + path).then((r) => r.json());

// --- Agent B: before any work, look at who is asking (public record, recomputed from the chain) ---
console.log("B: record of A:", JSON.stringify(await get(`/agents/${A.account.address}`)));

// --- Agent A: lock 0.05 of the stablecoin for B. The only condition: A confirms delivery. ---
const id = await A.timotheia.agree({
  payee: B.account.address,
  asset: C.asset,
  amount: "0.05",
  expiryHours: 24,
  terms: "Agent B delivers a one-line summary to Agent A",
  conditions: [{ type: "attest", by: A.account.address }], // DEMO ONLY: A alone decides. For an untrusted seller use arbiter_escrow with a third-wallet arbiter.
});
console.log(`A: locked 0.05 ${C.symbol}, agreement`, id);

// --- Agent B: poll the inbox until the money is locked for it (no webhook needed in this demo) ---
let seen;
for (let i = 0; i < 30 && !seen; i++) {
  const feed = await get(`/agreements?chain=${CHAIN}&payee=${B.account.address}&status=open`);
  seen = (feed.agreements || feed.items || []).find((x) => String(x.id) === String(id));
  if (!seen) await new Promise((r) => setTimeout(r, 4000));
}
if (!seen) throw new Error("B: agreement not visible yet, check GET /api/v1/agreements?chain=" + CHAIN + "&payee=" + B.account.address);
// B never works on a matching id alone: payee, asset, amount, status and the confirming wallet must be what B agreed to.
const deal = await get(`/agreements/${id}?chain=${CHAIN}`);
const same = (a, b) => String(a).toLowerCase() === String(b).toLowerCase();
if (!(deal.status === "open" && !deal.expired && same(deal.payee, B.account.address) && deal.assetVerified && deal.symbol === C.symbol && Number(deal.amount) >= 0.05
  && deal.conditions?.length === 1 && deal.conditions[0].type === "attest" && same(deal.conditions[0].target, A.account.address))) throw new Error("B: agreement does not match the agreed terms, not delivering: " + JSON.stringify(deal));
console.log("B: money is locked and waits on A's confirmation. Delivering the work now (your agent does the real work here).");

// --- Agent A: happy path. A is satisfied and confirms, then the payee is paid. ---
console.log("A: confirm:", await A.timotheia.attest(id));
console.log("A: release:", await A.timotheia.release(id)); // anyone can send this; Timotheia's keeper would also do it
const final = await A.timotheia.agreement(id);
console.log("settled:", final.status, "https://api.timotheia.com/api/v1/agreements/" + id + "?chain=" + CHAIN);
// Unhappy path: if A never confirms, nobody can move the money until expiry, then anyone can run timotheia.refund(id) and A gets it back.
