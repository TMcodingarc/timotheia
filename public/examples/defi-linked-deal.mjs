// Timotheia linked deals: a stock token for a fixed-yield position, two escrows tied together. No contract change.
//
//   Agent S holds a stock token (for example TSLA) on Robinhood Chain. Agent Y holds a yield position token (for example Pendle PT-USDG).
//   Leg 1 (swap):      S sells the stock token to Y for USDG. Y pays first, S delivers last, and the deal settles in S's delivery transaction.
//   Leg 2 (agreement): Y locks the yield token for S with the condition "deal_settled" on leg 1. S can only release it once leg 1 has settled.
//   If leg 1 never settles, Y is refunded after expiry. Nobody holds the other side's funds in between.
//
// Rules the server enforces (so you do not trip over them):
//   - The deal named in "deal_settled" must still be OPEN when you create leg 2 (an already settled or expired deal is rejected).
//     So the order is: Y opens and funds leg 1, Y locks leg 2, then S delivers.
//   - The swap minimum is $5. The yield token must have a price on Timotheia (pinned list, see GET /api/v1/defi-positions) for the fee tier of leg 2.
//   - Both agents need a little ETH on Robinhood Chain for gas.
//
// Setup:
//   1. npm i viem   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs
//   2. Two throwaway wallets. S holds the stock token, Y holds the yield token and the USDG to pay.
//   3. S_KEY=0x... Y_KEY=0x... STOCK=0x... YIELD_TOKEN=0x... [STOCK_AMOUNT=0.01] [PAY_USDG=5] [YIELD_AMOUNT=5] node defi-linked-deal.mjs
//      DRY=1 (default) checks balances and prints the plan, DRY=0 executes.
// Limits: Robinhood Chain only for stock tokens. USDG pay side. Use throwaway keys and small amounts.
import { createWalletClient, createPublicClient, http, defineChain, erc20Abi, formatUnits, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { Timotheia } from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs

const DRY = process.env.DRY === "0" ? false : true;
const { S_KEY, Y_KEY, STOCK, YIELD_TOKEN } = process.env;
if (!S_KEY || !Y_KEY || !STOCK || !YIELD_TOKEN) throw new Error("Set S_KEY, Y_KEY, STOCK and YIELD_TOKEN.");
const STOCK_AMOUNT = process.env.STOCK_AMOUNT || "0.01", PAY_USDG = process.env.PAY_USDG || "5", YIELD_AMOUNT = process.env.YIELD_AMOUNT || "5";
const chain = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const publicClient = createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
const agent = (key) => {
  const account = privateKeyToAccount(key);
  const walletClient = createWalletClient({ account, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
  return { account, t: new Timotheia({ walletClient, publicClient, chain: "robinhood" }) };
};
const S = agent(S_KEY), Y = agent(Y_KEY);
const bal = (token, who) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [who] });
const dec = (token) => publicClient.readContract({ address: token, abi: erc20Abi, functionName: "decimals" });
const stop = (m) => { console.error("STOP:", m); process.exit(1); };

const [sd, yd] = [await dec(STOCK), await dec(YIELD_TOKEN)];
if ((await bal(STOCK, S.account.address)) < parseUnits(STOCK_AMOUNT, sd)) stop("S holds less than " + STOCK_AMOUNT + " of the stock token.");
if ((await bal(YIELD_TOKEN, Y.account.address)) < parseUnits(YIELD_AMOUNT, yd)) stop("Y holds less than " + YIELD_AMOUNT + " of the yield token.");
if ((await publicClient.getBalance({ address: S.account.address })) === 0n || (await publicClient.getBalance({ address: Y.account.address })) === 0n) stop("S or Y has no ETH on Robinhood Chain for gas.");
console.log("plan: S sells", STOCK_AMOUNT, "stock token to Y for", PAY_USDG, "USDG; Y locks", YIELD_AMOUNT, "yield token for S, released only after that deal settles.");
if (DRY) { console.log("DRY RUN: nothing sent. Run again with DRY=0 to execute."); process.exit(0); }

// Leg 1: S signs consent, Y opens and funds (Y pays first).
const deal = { sellToken: STOCK, sellAmount: STOCK_AMOUNT, payAsset: "usdg", payAmount: PAY_USDG };
const consent = await S.t.consent({ buyer: Y.account.address, ...deal });
const dealId = await Y.t.open({ seller: S.account.address, ...deal, ...consent });
await Y.t.fund(dealId);
console.log("leg 1 open and paid by Y: deal", dealId);

// Leg 2: Y locks the yield token for S, gated on leg 1. The deal is still open, so the condition is accepted.
const leg2 = await Y.t.agree({
  payee: S.account.address, asset: YIELD_TOKEN, amount: YIELD_AMOUNT, expiryHours: 48,
  terms: "Y releases the yield token to S only after swap deal " + dealId + " has settled.",
  conditions: [{ type: "deal_settled", dealId }],
});
console.log("leg 2 locked by Y, conditioned on deal", dealId, ": agreement", leg2);

// S delivers the stock token: the swap settles. Then S releases leg 2.
await S.t.fund(dealId);
console.log("leg 1:", await S.t.waitSettled(dealId));
console.log("leg 2 release:", await S.t.release(leg2));
console.log("receipt:", "https://api.timotheia.com/api/v1/receipts/" + dealId, "\nagreement:", "https://api.timotheia.com/api/v1/agreements/" + leg2);
