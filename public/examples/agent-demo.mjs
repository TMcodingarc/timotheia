// Timotheia agent demo: a buyer agent and a seller agent complete one real, small OTC deal through the Timotheia RFQ API.
// Docs: https://timotheia.com/llms.txt
//
//   node agent-demo.mjs new-wallets     -> prints two fresh throwaway wallets
//   BUYER_KEY=0x.. SELLER_KEY=0x.. TOKEN=0x.. TOKENS=100 PRICE_ETH=0.002 node agent-demo.mjs
//
// BUYER wallet needs ETH on Robinhood Chain (price + a little gas). SELLER wallet needs the TOKENS (and a little ETH for gas if the token has no permit).
// Test without buying a token: TOKEN=<WETH address> WRAP=1 TOKENS=0.0005 PRICE_ETH=0.0005 (the seller wraps its own ETH).
// Use fresh wallets.
import { createHash } from "node:crypto";
import { createPublicClient, createWalletClient, defineChain, erc20Abi, formatEther, formatUnits, http, parseAbi, parseEventLogs, parseUnits } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

if (process.argv[2] === "new-wallets") {
  for (const who of ["BUYER", "SELLER"]) {
    const k = generatePrivateKey();
    console.log(`${who}_KEY=${k}\n${who} address: ${privateKeyToAccount(k).address}\n`);
  }
  process.exit(0);
}

const BASE = (process.env.TIMOTHEIA_URL || process.env.BULL_URL) || "https://api.timotheia.com";
// Defaults run a small WETH test: the seller wraps its own ETH, so no token purchase is needed.
const TOKEN = process.env.TOKEN || "0x0Bd7D308f8E1639FAb988df18A8011f41EAcAD73";
const TOKENS = process.env.TOKENS || "0.0005";
const PRICE_ETH = process.env.PRICE_ETH || "0.0005";
const SIZE_USD = Number(process.env.SIZE_USD || 5);
if (!process.env.TOKEN) process.env.WRAP = process.env.WRAP || "1";

async function askKey(name) {
  if (process.env[name]) return process.env[name];
  const rl = (await import("node:readline/promises")).createInterface({ input: process.stdin, output: process.stdout });
  const a = (await rl.question(`Paste the ${name} (the 0x... line from your note), then press Enter: `)).trim();
  rl.close();
  const k = a.replace(/^[A-Z_]*=/, "").trim();
  if (!/^0x[0-9a-fA-F]{64}$/.test(k)) { console.error("That does not look like a private key (0x and 64 characters)."); process.exit(1); }
  return k;
}
const BUYER_KEY = await askKey("BUYER_KEY");
const SELLER_KEY = await askKey("SELLER_KEY");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(...a);
const buyer = privateKeyToAccount(BUYER_KEY);
const seller = privateKeyToAccount(SELLER_KEY);

async function api(acct, method, path, body) {
  const raw = body ? JSON.stringify(body) : "";
  const ts = Date.now().toString();
  const msg = `Bull API\n${method} ${path}\n${ts}\n` + createHash("sha256").update(raw).digest("hex");
  const res = await fetch(BASE + path, {
    method,
    body: raw || undefined,
    headers: { "content-type": "application/json", "x-timotheia-address": acct.address, "x-timotheia-timestamp": ts, "x-timotheia-signature": await acct.signMessage({ message: msg }) },
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, json };
}
const must = (r, what) => {
  if (!r.ok) throw new Error(`${what} failed (${r.status}): ${r.json?.error?.message || JSON.stringify(r.json)}`);
  return r.json;
};

const info = await (await fetch(BASE + "/api/v1")).json();
const chain = defineChain({ id: info.chain.id, name: info.chain.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const pub = createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
const wallet = (acct) => createWalletClient({ account: acct, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
const send = async (acct, tx) => {
  const hash = await wallet(acct).sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value || "0") });
  const rc = await pub.waitForTransactionReceipt({ hash });
  if (rc.status !== "success") throw new Error("Transaction failed: " + hash);
  return rc;
};

// ---- checks ----
const dec = Number(await pub.readContract({ address: TOKEN, abi: erc20Abi, functionName: "decimals" }));
const symbol = await pub.readContract({ address: TOKEN, abi: erc20Abi, functionName: "symbol" }).catch(() => "TOKEN");
const need = parseUnits(TOKENS, dec);
let have = await pub.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [seller.address] });
// WRAP=1 with TOKEN=WETH: the seller wraps its own ETH into WETH first, so no token purchase is needed for a test.
if (have < need && process.env.WRAP === "1" && !process.env.RESUME) {
  log(`Seller wraps ${formatUnits(need - have, dec)} ETH into ${symbol}...`);
  const h = await wallet(seller).writeContract({ address: TOKEN, abi: parseAbi(["function deposit() payable"]), functionName: "deposit", value: need - have });
  await pub.waitForTransactionReceipt({ hash: h });
  have = await pub.readContract({ address: TOKEN, abi: erc20Abi, functionName: "balanceOf", args: [seller.address] });
}
const ethBal = await pub.getBalance({ address: buyer.address });
log(`Buyer  ${buyer.address}  ${formatEther(ethBal)} ETH`);
log(`Seller ${seller.address}  ${formatUnits(have, dec)} ${symbol}`);
if (have < need && !process.env.RESUME) throw new Error(`Seller holds less than ${TOKENS} ${symbol}.`);
if (ethBal < parseUnits(PRICE_ETH, 18) && !process.env.RESUME) throw new Error("Buyer holds less ETH than the price.");

let quote, dealId;
if (process.env.RESUME) {
  // RESUME=<quoteId>:<dealId> continues an unfinished deal at the seller deposit
  const [qid, did] = process.env.RESUME.split(":");
  quote = { id: qid }; dealId = did;
  log(`Resuming quote ${qid}, deal ${did}`);
} else {
// ---- 1. buyer posts the RFQ ----
const rfq = must(await api(buyer, "POST", "/api/v1/rfqs", { token: TOKEN, symbol, sizeUsd: SIZE_USD, windowMin: 60 }), "Create RFQ");
log(`1. Buyer posted RFQ ${rfq.id} ($${SIZE_USD})`);

// ---- 2. seller sends a sealed quote ----
quote = must(await api(seller, "POST", `/api/v1/rfqs/${rfq.id}/quotes`, { tokens: TOKENS, price: PRICE_ETH }), "Send quote");
log(`2. Seller sent sealed quote ${quote.id}: ${TOKENS} ${symbol} for ${PRICE_ETH} ETH`);

// ---- 3. buyer reads quotes, accepts, opens the escrow deal ----
const quotes = must(await api(buyer, "GET", `/api/v1/rfqs/${rfq.id}/quotes`), "Read quotes").quotes;
log(`3. Buyer sees ${quotes.length} quote(s). Accepting ${quote.id}`);
const acc = must(await api(buyer, "POST", `/api/v1/quotes/${quote.id}/accept`, {}), "Accept");
log(`   Fee quote: ${acc.deal.feeQuote.feeBps / 100}%. Opening the escrow deal...`);
const rc1 = await send(buyer, acc.transaction);
const ev = parseEventLogs({ abi: parseAbi(["event DealCreated(uint256 indexed id,address indexed buyer,address indexed seller,uint16 feeBps)"]), logs: rc1.logs })[0];
dealId = ev.args.id.toString();
log(`   Deal ${dealId} created: ${chain.blockExplorers?.default?.url || "https://robinhoodchain.blockscout.com"}/tx/${rc1.transactionHash}`);

// ---- 4. buyer pays into escrow ----
const deal = must(await api(buyer, "POST", `/api/v1/quotes/${quote.id}/deal`, { dealId }), "Attach deal");
for (const step of deal.steps) { log(`4. Buyer: ${step.name}`); await send(buyer, step); }
}

// ---- 5. seller deposits tokens; the swap settles in the same transaction ----
let dep;
for (let i = 0; i < 20; i++) {
  const r = await api(seller, "GET", `/api/v1/quotes/${quote.id}/permit`);
  if (r.ok) { dep = r.json; break; }
  await sleep(3000);
}
if (!dep) throw new Error("Deposit did not open in time.");
if (dep.permit) {
  const m = dep.permit.message;
  const sig = await seller.signTypedData({ domain: dep.permit.domain, types: dep.permit.types, primaryType: dep.permit.primaryType, message: { owner: m.owner, spender: m.spender, value: BigInt(m.value), nonce: BigInt(m.nonce), deadline: BigInt(m.deadline) } });
  const r = "0x" + sig.slice(2, 66), s = "0x" + sig.slice(66, 130);
  let v = parseInt(sig.slice(130, 132), 16); if (v < 27) v += 27;
  const out = must(await api(seller, "POST", `/api/v1/quotes/${quote.id}/deposit`, { permitDeadline: m.deadline, v, r, s }), "Deposit");
  log(`5. Seller deposited (gasless): ${out.txHash}`);
} else {
  log("5. Token has no permit. Seller deposits directly (needs a little ETH for gas).");
  for (const step of dep.direct) await send(seller, step);
}

// ---- 6. confirm settlement on-chain ----
for (let i = 0; i < 30; i++) {
  const d = await (await fetch(`${BASE}/api/v1/deals/${dealId}`)).json();
  if (d.status === "settled") { log(`6. SETTLED. Deal ${dealId} is complete.`); process.exit(0); }
  await sleep(3000);
}
log("Deal did not show as settled yet. Check GET /api/v1/deals/" + dealId);
