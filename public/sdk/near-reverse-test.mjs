// One-command real test, reverse direction: bridge USDC from Base, Robinhood Chain or Solana TO your linked NEAR account (NEAR Intents) and check it arrived.
// Run in the folder that holds near-test.key, evm-test.key / sol-test.key and the SDK files (the same folder as near-bridge-test.mjs), after `npm i viem @solana/web3.js`:
//   node near-reverse-test.mjs [amount] [origin]     amount default 5 (USDC; fixed route fees make tiny amounts fail the 95% safety floor), origin: base (default) | robinhood | solana
// The origin wallet (evm-test.key / sol-test.key) must hold the USDC (Robinhood Chain: USDG) and a little gas coin (ETH / SOL). Nothing is sent when a check fails. Nothing is printed that you must keep secret.
import { readFileSync, existsSync } from "node:fs";
import { createPublicClient, createWalletClient, http, erc20Abi, formatUnits, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { base } from "viem/chains";
const HOST = (process.env.TIMOTHEIA_URL || process.env.BULL_URL) || "https://api.timotheia.com", AMOUNT = process.argv[2] || "5", ORIGIN = String(process.argv[3] || "base").toLowerCase();
const NEAR_USDC = "17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1", SOL_USDC = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", SOL_RPC = process.env.SOL_RPC || "https://api.mainnet-beta.solana.com";
const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: [process.env.ROBINHOOD_RPC || "https://rpc.mainnet.chain.robinhood.com"] } } });
const EVM = { base: { chain: base, token: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", sym: "USDC" }, robinhood: { chain: robinhood, token: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168", sym: "USDG" } };
if (!EVM[ORIGIN] && ORIGIN !== "solana") throw new Error(`origin must be base, robinhood or solana; got "${ORIGIN}"`);
const { createTimotheia: createNear, nearSignerFromSeed } = await import("./timotheia-near.mjs");
const step = (m) => console.log("\n== " + m);
const near = await createNear({ baseUrl: HOST, signer: nearSignerFromSeed(readFileSync("near-test.key", "utf8").trim()), pins: { usdc: NEAR_USDC } });
if (!existsSync(ORIGIN === "solana" ? "sol-test.key" : "evm-test.key")) throw new Error(`${ORIGIN === "solana" ? "sol-test.key" : "evm-test.key"} not found in this folder (it is created by near-bridge-test.mjs)`);

let me, timotheia, balance, gas;
if (ORIGIN === "solana") {
  const S = await import("./timotheia-solana.mjs"), W = await import("@solana/web3.js");
  const seed = Buffer.from(readFileSync("sol-test.key", "utf8").trim(), "hex"), signer = S.solSignerFromSeed(seed), kp = W.Keypair.fromSeed(seed), conn = new W.Connection(SOL_RPC, "confirmed");
  const send = async (tx) => {
    const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
    const t = new W.Transaction({ feePayer: new W.PublicKey(tx.feePayer), blockhash, lastValidBlockHeight });
    for (const i of tx.instructions) t.add(new W.TransactionInstruction({ programId: new W.PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new W.PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.dataBase64, "base64") }));
    t.sign(kp); const signature = await conn.sendRawTransaction(t.serialize());
    const r = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed"); if (r.value.err) throw new Error("Transaction failed: " + signature);
    return signature;
  };
  me = signer.address; timotheia = await S.createTimotheia({ chain: "solana", baseUrl: HOST, wallet: S.solWallet(signer, send) });
  const rpc = async (method, params) => (await (await fetch(SOL_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) })).json()).result;
  balance = async () => ((await rpc("getTokenAccountsByOwner", [me, { mint: SOL_USDC }, { encoding: "jsonParsed" }]))?.value || []).reduce((s, a) => s + BigInt(a.account.data.parsed.info.tokenAmount.amount), 0n);
  gas = async () => `${Number((await rpc("getBalance", [me]))?.value ?? 0) / 1e9} SOL`;
} else {
  const E = EVM[ORIGIN], acct = privateKeyToAccount(readFileSync("evm-test.key", "utf8").trim()), { Timotheia } = await import("./timotheia.mjs");
  const pub = createPublicClient({ chain: E.chain, transport: http() });
  me = acct.address; timotheia = new Timotheia({ walletClient: createWalletClient({ account: acct, chain: E.chain, transport: http() }), publicClient: pub, chain: ORIGIN, baseUrl: HOST });
  balance = () => pub.readContract({ address: E.token, abi: erc20Abi, functionName: "balanceOf", args: [me] });
  gas = async () => `${formatUnits(await pub.getBalance({ address: me }), 18)} ETH`;
}
console.log(ORIGIN.padEnd(10) + ":", me, "\nNEAR      :", near.address);

step("1/4 balances and link");
const have = await balance(), nb0 = await near.balances();
console.log(ORIGIN, "stable:", formatUnits(have, 6), "| gas:", await gas(), "| NEAR USDC:", nb0.usdc);
if (Number(formatUnits(have, 6)) < Number(AMOUNT)) throw new Error(`not enough stablecoin on the ${ORIGIN} test wallet (${formatUnits(have, 6)} < ${AMOUNT})`);
const linked = await near.linkedWallets().catch(() => []);
if (!linked.some((w) => (ORIGIN === "solana" ? w.family === "solana" && w.address === me : w.family === "evm" && w.address.toLowerCase() === me.toLowerCase()))) throw new Error(`the ${ORIGIN} test wallet is not linked to this NEAR account yet. Run node near-bridge-test.mjs 5 ${ORIGIN} once first (it links the two wallets).`);
console.log("linked: yes");

step(`2/4 quote ${AMOUNT} USDC ${ORIGIN} -> NEAR`);
const q = await timotheia.bridge.quote({ from: ORIGIN, to: "near", amount: AMOUNT, user: me, recipient: near.address });
console.log("quote", q.id, "in", q.amountIn, "min out", q.minAmountOut, "deadline", q.deadline);
step("3/4 send");
const sent = await timotheia.bridge.send(q, { amount: AMOUNT }); console.log("tx:", [].concat(sent).join(", "));
step("4/4 wait for the bridge");
const r = await timotheia.bridge.wait(q.id, { timeoutMs: 15 * 60_000 }); console.log("bridge status:", JSON.stringify(r));
const nb1 = await near.balances(); console.log("NEAR USDC before:", nb0.usdc, " after:", nb1.usdc);
console.log(Number(nb1.usdc) > Number(nb0.usdc) ? `\nRESULT: OK, funds arrived on NEAR.` : `\nRESULT: status done but no balance change yet, wait a minute and run: node -e "..." or check https://nearblocks.io/address/${near.address}`);
