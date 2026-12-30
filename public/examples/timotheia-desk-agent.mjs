// Timotheia desk agent: a market-maker bot that answers open RFQs with real quotes for tokens its wallet holds,
// and finishes the seller side of every deal it wins (deposit, gasless when the token supports it).
// Run it with a wallet that holds tokens you are willing to sell. Quotes are real and binding once a buyer accepts.
//
//   npm i viem
//   TIMOTHEIA_AGENT_KEY=0x... node timotheia-desk-agent.mjs              -> DRY RUN: prints what it would quote, sends nothing
//   TIMOTHEIA_AGENT_KEY=0x... LIVE=1 node timotheia-desk-agent.mjs       -> sends quotes and deposits for real
//
// Settings (environment): SPREAD_BPS=300 (price above market, in basis points), MAX_USD=100 (largest quote), POLL_SEC=30.
// Prices come from DexScreener (token) and Coinbase (ETH). Use a dedicated wallet.
import { createHash } from "node:crypto";
import { createPublicClient, createWalletClient, defineChain, erc20Abi, formatUnits, http, parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const BASE = ((process.env.TIMOTHEIA_URL || process.env.BULL_URL) || "https://api.timotheia.com").replace(/\/$/, "");
const LIVE = process.env.LIVE === "1";
const SPREAD = Number(process.env.SPREAD_BPS || 300) / 10000;
const MAX_USD = Number(process.env.MAX_USD || 100);
const POLL = Number(process.env.POLL_SEC || 30) * 1000;
const KEY = (process.env.TIMOTHEIA_AGENT_KEY || process.env.BULL_AGENT_KEY) || "";
if (!/^0x[0-9a-fA-F]{64}$/.test(KEY)) { console.error("Set TIMOTHEIA_AGENT_KEY=0x... (64 hex characters)."); process.exit(1); }
const me = privateKeyToAccount(KEY);
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(method, path, body) {
  const raw = body ? JSON.stringify(body) : "";
  const ts = Date.now().toString();
  const msg = `Bull API\n${method} ${path.split("?")[0]}\n${ts}\n` + createHash("sha256").update(raw).digest("hex");
  const res = await fetch(BASE + path, { method, body: raw || undefined, headers: { "content-type": "application/json", "x-timotheia-address": me.address, "x-timotheia-timestamp": ts, "x-timotheia-signature": await me.signMessage({ message: msg }) } });
  return { ok: res.ok, status: res.status, json: await res.json().catch(() => ({})) };
}

const info = await (await fetch(BASE + "/api/v1")).json();
const chain = defineChain({ id: info.chain.id, name: info.chain.name, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [(process.env.TIMOTHEIA_RPC || process.env.BULL_RPC) || "https://rpc.mainnet.chain.robinhood.com"] } } });
const pub = createPublicClient({ chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
const wal = createWalletClient({ account: me, chain, transport: http(undefined, { timeout: 60000, retryCount: 0 }) });
const send = async (tx) => { const h = await wal.sendTransaction({ to: tx.to, data: tx.data, value: BigInt(tx.value || "0") }); await pub.waitForTransactionReceipt({ hash: h }); return h; };

async function ethUsd() { const j = await (await fetch("https://api.coinbase.com/v2/prices/ETH-USD/spot")).json(); return Number(j.data.amount); }
async function tokenUsd(addr) {
  const j = await (await fetch("https://api.dexscreener.com/latest/dex/tokens/" + addr)).json();
  const pairs = (j.pairs || []).filter((p) => p.priceUsd).sort((a, b) => (b.liquidity?.usd || 0) - (a.liquidity?.usd || 0));
  return pairs[0] ? Number(pairs[0].priceUsd) : 0;
}

const quoted = new Map(); // rfqId -> quoteId
const finished = new Set();

async function quoteNewRfqs() {
  const r = await (await fetch(BASE + "/api/v1/rfqs")).json();
  const eth = await ethUsd();
  for (const rfq of r.rfqs || []) {
    if (quoted.has(rfq.id) || !rfq.token?.address) continue;
    const token = rfq.token.address;
    let dec, bal;
    try {
      dec = Number(await pub.readContract({ address: token, abi: erc20Abi, functionName: "decimals" }));
      bal = await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [me.address] });
    } catch { continue; }
    if (bal === 0n) continue;
    const px = await tokenUsd(token);
    if (!px) { log(`skip ${rfq.token.symbol}: no market price`); continue; }
    const usd = Math.min(rfq.sizeUsd, MAX_USD, Number(formatUnits(bal, dec)) * px);
    const tokens = Math.floor((usd / px) * 1e6) / 1e6;
    const ethPrice = ((tokens * px * (1 + SPREAD)) / eth).toFixed(8);
    if (rfq.maxPrice && Number(ethPrice) > Number(rfq.maxPrice)) { log(`skip ${rfq.token.symbol}: above the buyer's limit ${rfq.maxPrice} ETH`); continue; }
    if (tokens <= 0) continue;
    log(`${LIVE ? "QUOTE" : "DRY RUN"} ${rfq.token.symbol}: ${tokens} for ${ethPrice} ETH (~$${(tokens * px).toFixed(2)} + ${SPREAD * 100}% spread) on RFQ ${rfq.id}`);
    if (!LIVE) { quoted.set(rfq.id, "dry"); continue; }
    const q = await api("POST", `/api/v1/rfqs/${rfq.id}/quotes`, { tokens: String(tokens), price: ethPrice });
    if (q.ok) quoted.set(rfq.id, q.json.id); else log("  quote failed:", q.json?.error?.message || q.status);
  }
}

async function finishDeals() {
  for (const [, qid] of quoted) {
    if (qid === "dry" || finished.has(qid)) continue;
    const s = await api("GET", `/api/v1/quotes/${qid}`);
    if (!s.ok) continue;
    const st = s.json.status;
    if (["released", "refunded", "rejected", "expired"].includes(st)) { finished.add(qid); log(`quote ${qid}: ${st}`); continue; }
    if (st !== "funded") continue; // waiting for the buyer
    const p = await api("GET", `/api/v1/quotes/${qid}/permit`);
    if (!p.ok) continue;
    log(`buyer paid on quote ${qid}. Depositing tokens...`);
    if (p.json.permit) {
      const m = p.json.permit.message;
      const sig = await me.signTypedData({ domain: p.json.permit.domain, types: p.json.permit.types, primaryType: p.json.permit.primaryType, message: { owner: m.owner, spender: m.spender, value: BigInt(m.value), nonce: BigInt(m.nonce), deadline: BigInt(m.deadline) } });
      let v = parseInt(sig.slice(130, 132), 16); if (v < 27) v += 27;
      const d = await api("POST", `/api/v1/quotes/${qid}/deposit`, { permitDeadline: m.deadline, v, r: "0x" + sig.slice(2, 66), s: "0x" + sig.slice(66, 130) });
      log(d.ok ? `  deposited (gasless): ${d.json.txHash}` : "  deposit failed: " + (d.json?.error?.message || d.status));
    } else {
      for (const step of p.json.direct) await send(step);
      log("  deposited (direct)");
    }
  }
}

log(`Timotheia desk agent ${me.address} ${LIVE ? "LIVE" : "DRY RUN (set LIVE=1 to send)"} on ${info.chain.name}`);
for (;;) {
  try { await quoteNewRfqs(); if (LIVE) await finishDeals(); } catch (e) { log("error:", String(e.message || e).slice(0, 200)); }
  await sleep(POLL);
}
