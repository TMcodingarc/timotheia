// One-command real test: link a NEAR account to a fresh test wallet on the destination chain, bridge USDC NEAR -> that chain (NEAR Intents) and check it arrived.
// Run in the folder that holds near-test.key and the files (curl -sO timotheia-near.mjs timotheia.mjs timotheia-solana.mjs near-bridge-test.mjs from /sdk/), after `npm i viem`:
//   node near-bridge-test.mjs [amount] [destination]      amount default 1 (USDC), destination: base (default) | robinhood | solana
//   examples:  node near-bridge-test.mjs 1 base    node near-bridge-test.mjs 1 robinhood    node near-bridge-test.mjs 1 solana
// Secrets stay in files in this folder (near-test.key, evm-test.key for base/robinhood, sol-test.key for solana). Nothing is printed that you must keep secret.
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { randomBytes } from "node:crypto";
import { createPublicClient, createWalletClient, http, erc20Abi, formatUnits, defineChain } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
const HOST = (process.env.TIMOTHEIA_URL || process.env.BULL_URL) || "https://api.timotheia.com", AMOUNT = process.argv[2] || "1", DEST = String(process.argv[3] || "base").toLowerCase();
const NEAR_USDC = "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1", SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOL_RPC = process.env.SOL_RPC || "https://api.mainnet-beta.solana.com";
const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC || "https://rpc.mainnet.chain.robinhood.com"] } } });
const EVM = { base: { chain: base, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", sym: "USDC", scan: "https://basescan.org/address/" }, robinhood: { chain: robinhood, token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", sym: "USDG", scan: "https://robinhoodchain.blockscout.com/address/" } };
if (!EVM[DEST] && DEST !== "solana") throw new Error(`destination must be base, robinhood or solana (NEAR Intents carries no other chain's stablecoin); got "${DEST}"`);
const { createTimotheia: createNear, nearSignerFromSeed } = await import("./timotheia-near.mjs");
const step = (m) => console.log("\n== " + m);
const keyFile = (f, make) => { if (!existsSync(f)) writeFileSync(f, make(), { mode: 0o600 }); return readFileSync(f, "utf8").trim(); };
const near = await createNear({ baseUrl: HOST, signer: nearSignerFromSeed(readFileSync("near-test.key", "utf8").trim()), pins: { usdc: NEAR_USDC } });

// destination side: address, link signer (signs the SAME text as the NEAR key), balance reader
let dest;
if (DEST === "solana") {
  const S = await import("./timotheia-solana.mjs"), signer = S.solSignerFromSeed(Buffer.from(keyFile("sol-test.key", () => randomBytes(32).toString("hex")), "hex"));
  const rpc = async (method, params) => { const r = await (await fetch(SOL_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json(); if (r.error) throw new Error("Solana RPC: " + JSON.stringify(r.error)); return r.result; };
  dest = { name: "Solana", sym: "USDC", address: signer.address, scan: "https://solscan.io/account/", family: "solana",
    sign: async (text) => ({ address: signer.address, signature: S.signText(signer, text) }),
    balance: async () => { const r = await rpc("getTokenAccountsByOwner", [signer.address, { mint: SOL_USDC }, { encoding: "jsonParsed" }]); return (r.value || []).reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n); } };
} else {
  const E = EVM[DEST], acct = privateKeyToAccount(keyFile("evm-test.key", generatePrivateKey)), { Timotheia } = await import("./timotheia.mjs");
  const pub = createPublicClient({ chain: E.chain, transport: http() });
  const evm = new Timotheia({ walletClient: createWalletClient({ account: acct, chain: E.chain, transport: http() }), publicClient: pub, chain: DEST, baseUrl: HOST });
  dest = { name: E.chain.name, sym: E.sym, address: acct.address, scan: E.scan, family: "evm", sign: (text) => evm.signLink(text),
    balance: () => pub.readContract({ address: E.token, abi: erc20Abi, functionName: "balanceOf", args: [acct.address] }) };
}
console.log("NEAR  :", near.address, "\n" + dest.name.padEnd(6) + ":", dest.address);

step("1/4 NEAR balance"); const b = await near.balances(); console.log(b.usdc, "USDC,", (Number(BigInt(b.nearYocto) / 10n ** 21n) / 1000).toString(), "NEAR");
if (Number(b.usdc) < Number(AMOUNT)) throw new Error("not enough USDC on the NEAR account");
step("2/4 link the two wallets (both sign the same text)");
const have = await near.linkedWallets().catch(() => []);
if (have.some((w) => w.family === dest.family && (dest.family === "evm" ? w.address.toLowerCase() === dest.address.toLowerCase() : w.address === dest.address))) console.log("already linked");
else {
  const lt = near.linkText({ other: dest.address }), a = near.signLink(lt.text), c = await dest.sign(lt.text);
  // A wallet that already belongs to an agent needs the same text signed by EVERY other wallet of that agent (approvals). Our test wallets sign here if they are in the group.
  const approvals = [], inGroup = (addr, fam) => have.some((w) => w.family === fam && (fam === "evm" ? w.address.toLowerCase() === addr.toLowerCase() : w.address === addr));
  { if (existsSync("evm-test.key") && dest.family !== "evm") { const ev = privateKeyToAccount(readFileSync("evm-test.key", "utf8").trim()); if (inGroup(ev.address, "evm")) approvals.push({ address: ev.address.toLowerCase(), signature: await ev.signMessage({ message: lt.text }) }); } }
  if (existsSync("sol-test.key") && dest.family !== "solana") { const S2 = await import("./timotheia-solana.mjs"), sg = S2.solSignerFromSeed(Buffer.from(readFileSync("sol-test.key", "utf8").trim(), "hex")); if (inGroup(sg.address, "solana")) approvals.push({ address: sg.address, signature: S2.signText(sg, lt.text) }); }
  console.log(JSON.stringify(await near.link({ a: { address: a.address, signature: a.signature, publicKey: a.publicKey }, b: c, nonce: lt.nonce, issuedAt: lt.issuedAt, ...(approvals.length ? { approvals } : {}) })));
}
step(`3/4 quote and send ${AMOUNT} USDC NEAR -> ${dest.name}`);
const before = BigInt(await dest.balance());
let q; try { q = await near.bridge.quote({ to: DEST, amount: AMOUNT, recipient: dest.address }); } catch (e) {
  if (e?.code === "step_mismatch") { // nothing was sent; show the numbers the safety check saw
    const r = await fetch(HOST + "/api/v1/bridge/quote", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ fromChain: "near", toChain: DEST, amount: AMOUNT, user: near.address, recipient: dest.address }) }).then((x) => x.json()).catch(() => null);
    console.log("SAFETY STOP, nothing sent. Server answer:", JSON.stringify(r)?.slice(0, 900), "\nfloor = 95% of the amount sent; the numbers above are in, out, minAmountOut.");
  } throw e; }
console.log("quote", q.id, "in", q.amountIn, "min out", q.minAmountOut, "deadline", q.deadline);
const hashes = await near.bridge.send(q); console.log("NEAR tx:", hashes.join(", "), " https://nearblocks.io/txns/" + hashes[0]);
step("4/4 wait for the bridge");
const r = await near.bridge.wait(q.id, { timeoutMs: 15 * 60_000 }); console.log("bridge status:", JSON.stringify(r));
const after = BigInt(await dest.balance()); console.log(`${dest.name} ${dest.sym} before:`, formatUnits(before, 6), " after:", formatUnits(after, 6));
console.log(after > before ? `\nRESULT: OK, funds arrived on ${dest.name}.` : `\nRESULT: status done but no balance change yet, wait a minute and check ${dest.scan}${dest.address}`);
