// Timotheia cross-chain work order: an agent on SOLANA hires an agent on ROBINHOOD CHAIN and pays from its USDC.
//
//   A task poster (Agent A) holds USDC on Solana. The worker (Agent B) lives on Robinhood Chain, so the settlement chain is Robinhood Chain: B is paid natively there.
//   A named reviewer (Agent R, a third wallet) decides whether the work is accepted. Nobody else can release the money.
//   1. A bridges USDC on Solana -> USDG on Robinhood Chain, to A's OWN linked EVM wallet, with Relay (third-party intents bridge). Timotheia never touches the funds.
//   2. When the bridge is confirmed, A's EVM wallet opens an arbiter_escrow agreement on Robinhood Chain: only R's confirmation releases it to B.
//   3. B does the work. R confirms (attest), anyone releases, B receives USDG on Robinhood Chain. The receipt names both chains.
//   If R never confirms, anyone can refund A after expiry.
//
// The two wallets of Agent A (Solana + EVM) must be LINKED once (both sign the same text). This script does that for you when they are not linked yet (LINK=1).
// Setup (easiest: node solana-setup.mjs creates the keys, prints the addresses to fund, reads the pins and runs the preflight; this script then reads the same ./.timotheia-keys.json):
//   1. npm i viem @solana/web3.js@1   (version 1: @solana/web3.js 2 has no Keypair)   and   curl -O https://api.timotheia.com/sdk/timotheia.mjs   and   curl -O https://api.timotheia.com/sdk/timotheia-solana.mjs   and   curl -O https://api.timotheia.com/examples/solana-setup.mjs
//   2. Throwaway wallets only. A_SEED = 32 random bytes as hex (Solana), A_EVM_KEY = a private key (EVM, same agent): both are in .timotheia-keys.json after solana-setup.mjs. Fund A with about 1.5 USDC (SPL) and a little SOL
//      on Solana, and, only with GAS_TOPUP=0, about 0.0003 ETH on Robinhood Chain (gas + protocol fee; by default up to 1 USD of the bridged USDC arrives as ETH there, paid out of the bridged amount, so A needs no ETH). B needs nothing (an address is enough). R needs a little ETH on Robinhood Chain for the confirm. The preflight below lists every missing balance with its address.
//   3. PINS (what you trust; the Solana SDK refuses values the server chose). Either pin by hand: read the program ids, fee signer, treasury and cluster from https://api.timotheia.com/api/v1/trust?chain=solana, check them on an explorer,
//      TIMOTHEIA_PINS='{"cluster":"mainnet-beta","feeSigner":"...","treasury":"...","programIds":{"escrow":"...","agreement":"...","stream":"..."}}'
//      or opt in to TRUST_SERVER=1 (trust on first use: values are read from /api/v1/trust and the fingerprint is printed; set PINS_FINGERPRINT=<fingerprint> once you checked them and any later change is refused).
//      The bridge program is pinned as bridgePrograms ["relay"] (Relay's Solana depository, a constant of timotheia-solana.mjs); TIMOTHEIA_PINS may carry its own bridgePrograms instead.
//      A_SEED=<hex> A_EVM_KEY=0x... B_ADDRESS=0x... R_ADDRESS=0x... [R_KEY=0x...] [AMOUNT=1] [LINK=1] [DRY=0] node crosschain-solana-to-robinhood.mjs
//      DRY=1 (the default) only checks the plan and the wallet link and sends nothing. DRY=0 executes (any other value of DRY is refused). R_KEY (the reviewer's key) lets the script confirm and release at the end.
//   4. RERUNS ARE SAFE: the script writes ./timotheia-crosschain-state.json (mode 600; STATE_FILE=path to change it) with the bridge id the moment the bridge is sent and the agreement id the moment it is open.
//      After a crash or a timeout, just run the same command again: it waits for the bridge it already sent (never sends a second one) and never opens a second agreement. Delete the file only for a brand-new deal.
// Honest limits: third-party bridge (Relay: its fees and latency apply, minimum about 1 USDC). Solana pays in USDC only. The bridge and the agreement are two steps, not one atomic transaction:
// if the bridge fails nothing is opened, and a bridge that did arrive stays with A. Use throwaway keys and tiny amounts.
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createWalletClient, createPublicClient, http, defineChain } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { createTimotheia, solSignerFromSeed, solWallet, pinsFromTrust } from "./timotheia-solana.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia-solana.mjs
import * as T from "./timotheia.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia.mjs
import { existsSync, readFileSync, writeFileSync, chmodSync, renameSync } from "node:fs";
const { Timotheia } = T;
const HTTP = T.TIMOTHEIA_HTTP || { timeout: 60000, retryCount: 0 }; // viem's default (10 s, 3 retries) can report a failure for a transaction the chain already took

if (process.env.DRY !== undefined && !["0", "1"].includes(process.env.DRY)) throw new Error('DRY must be "1" (check only, the default) or "0" (execute). Got: ' + process.env.DRY);
const DRY = process.env.DRY === "0" ? false : true;
const AMOUNT = process.env.AMOUNT || "1";
const saved = existsSync(process.env.KEYS_FILE || ".timotheia-keys.json") ? JSON.parse(readFileSync(process.env.KEYS_FILE || ".timotheia-keys.json", "utf8")) : {}; // written by solana-setup.mjs
const { R_ADDRESS, R_KEY, B_ADDRESS } = process.env, A_SEED = process.env.A_SEED || saved.A_SEED, A_EVM_KEY = process.env.A_EVM_KEY || saved.A_EVM_KEY;
for (const [k, v] of Object.entries({ A_SEED, A_EVM_KEY, B_ADDRESS })) if (!v) throw new Error(`Set ${k} (see Setup above).`);
if (!/^[0-9a-fA-F]{64}$/.test(A_SEED)) throw new Error("A_SEED must be 32 bytes as 64 hex characters.");
if (!/^0x[0-9a-fA-F]{64}$/.test(A_EVM_KEY)) throw new Error("A_EVM_KEY must be a private key: 0x and 64 hex characters.");
if (R_KEY && !/^0x[0-9a-fA-F]{64}$/.test(R_KEY)) throw new Error("R_KEY must be a private key: 0x and 64 hex characters.");
if (!/^0x[0-9a-fA-F]{40}$/.test(B_ADDRESS)) throw new Error("B_ADDRESS must be an EVM address (0x and 40 hex characters): the worker is paid on Robinhood Chain.");
if (R_ADDRESS && !/^0x[0-9a-fA-F]{40}$/.test(R_ADDRESS)) throw new Error("R_ADDRESS must be an EVM address (0x and 40 hex characters).");
if (!/^\d{1,9}(\.\d{1,6})?$/.test(AMOUNT) || !(Number(AMOUNT) > 0)) throw new Error('AMOUNT must be a positive number of USDC such as "1" or "2.5" (at most 6 decimals).');
const R = R_ADDRESS || (R_KEY ? privateKeyToAccount(R_KEY).address : "");
if (!R) throw new Error("Set R_ADDRESS (the reviewer's wallet, a third wallet: not A and not B) or R_KEY.");
if (R_ADDRESS && R_KEY && privateKeyToAccount(R_KEY).address.toLowerCase() !== R_ADDRESS.toLowerCase()) throw new Error("R_ADDRESS is not the address of R_KEY. Set one of them, or make them match.");
if (R.toLowerCase() === B_ADDRESS.toLowerCase()) throw new Error("The reviewer must not be the worker (B): then B would confirm its own work. Use a third wallet.");
if (R.toLowerCase() === privateKeyToAccount(A_EVM_KEY).address.toLowerCase()) throw new Error("The reviewer must not be the task poster (A_EVM_KEY): use a third wallet.");
if (B_ADDRESS.toLowerCase() === privateKeyToAccount(A_EVM_KEY).address.toLowerCase()) throw new Error("B_ADDRESS is A's own wallet: the worker must be another agent.");
let pins = JSON.parse((process.env.TIMOTHEIA_PINS || process.env.BULL_PINS) || "null");
if (pins) pins = { bridgePrograms: ["relay"], ...pins };
else if (process.env.TRUST_SERVER === "1") { // opt-in trust on first use: check the printed values on an explorer, then set PINS_FINGERPRINT
  const t = await pinsFromTrust({ acknowledgeServerValues: true, bridgePrograms: ["relay"], expectFingerprint: process.env.PINS_FINGERPRINT || undefined });
  console.log("pins from the server:", JSON.stringify(t.review), "| fingerprint:", t.fingerprint, process.env.PINS_FINGERPRINT ? "(matches PINS_FINGERPRINT)" : "(check the values, then set PINS_FINGERPRINT)");
  pins = t.pins;
}
if (!pins) throw new Error("Set TIMOTHEIA_PINS (see Setup step 3) or TRUST_SERVER=1: the program ids, fee signer, treasury and cluster YOU verified.");

// Resume state: written the moment the bridge is sent and the moment the agreement is open, so a rerun never bridges or opens twice.
const STATE_FILE = process.env.STATE_FILE || "./timotheia-crosschain-state.json";
const readState = () => { try { return existsSync(STATE_FILE) ? JSON.parse(readFileSync(STATE_FILE, "utf8")) : {}; } catch { throw new Error(`${STATE_FILE} is not valid JSON. Fix or delete it (it only holds ids of THIS deal; check the explorer before you delete it).`); } };
const writeState = (patch) => { const next = { ...readState(), ...patch, updatedAt: new Date().toISOString() }; const tmp = STATE_FILE + ".tmp"; writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 }); chmodSync(tmp, 0o600); renameSync(tmp, STATE_FILE); return next; };
const state = readState();
const dealKey = [B_ADDRESS.toLowerCase(), R.toLowerCase(), AMOUNT].join("|");
if (state.dealKey && state.dealKey !== dealKey) throw new Error(`${STATE_FILE} belongs to another deal (${state.dealKey}). Delete it (or set STATE_FILE) to start a new one; if that deal is unfinished, finish it first.`);

const robinhood = defineChain({ id: 4663, name: "Robinhood Chain", nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: { default: { http: ["https://rpc.mainnet.chain.robinhood.com"] } } });
const conn = new Connection(process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com", "confirmed");
const API = "https://api.timotheia.com/api/v1";

// Solana side: turn the instruction list Timotheia returned into a transaction, sign it with A's key, send it, wait for confirmation.
const send = (kp) => async (tx) => {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const t = new Transaction({ feePayer: new PublicKey(tx.feePayer), blockhash, lastValidBlockHeight });
  for (const i of tx.instructions) t.add(new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.dataBase64, "base64") }));
  t.sign(kp);
  const signature = await conn.sendRawTransaction(t.serialize());
  let r;
  try { r = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed"); }
  catch (e) { throw new Error(`Solana transaction ${signature} was sent but not confirmed (${e?.message || e}). Check https://explorer.solana.com/tx/${signature} before you run again; the saved state file keeps the rerun safe.`); }
  if (r.value.err) throw new Error("Transaction failed: " + signature);
  return signature;
};
const seed = Buffer.from(A_SEED, "hex"), signer = solSignerFromSeed(seed), kp = Keypair.fromSeed(seed);
const sol = await createTimotheia({ chain: "solana", pins, wallet: solWallet(signer, send(kp)) });
const aEvm = privateKeyToAccount(A_EVM_KEY);
const evm = new Timotheia({ walletClient: createWalletClient({ account: aEvm, chain: robinhood, transport: http(undefined, HTTP) }), publicClient: createPublicClient({ chain: robinhood, transport: http(undefined, HTTP) }), chain: "robinhood" });
console.log("A (Solana):", sol.address, "| A (EVM, Robinhood Chain):", aEvm.address, "| B:", B_ADDRESS, "| reviewer:", R, "| amount:", AMOUNT, "USDC");

// --- Step 0: the two wallets of A must be linked (the bridge may only pay A's OWN wallet). Both sign the same text. ---
const linked = (await sol.linkedWallets(sol.address)).some((w) => w.family === "evm" && w.address.toLowerCase() === aEvm.address.toLowerCase());
console.log("wallets linked:", linked);
if (!linked) {
  if (process.env.LINK !== "1") { console.log("Not linked. Run again with LINK=1 (both wallets sign one text) or link them yourself, then continue."); process.exit(DRY ? 0 : 1); }
  console.log("link:", JSON.stringify(await sol.ensureLinked({ evm })));
}

// --- Step 1: the plan (read-only twin: GET /api/v1/bridge/plan). Nothing is sent. ---
const params = { settlementChain: "robinhood", sellerAddress: B_ADDRESS, amount: AMOUNT, template: "arbiter_escrow", arbiter: R, evm, gasTopup: process.env.GAS_TOPUP !== "0", terms: "Agent B delivers the requested work to Agent A (cross-chain work order, Solana to Robinhood Chain)", expiryHours: 48 };
const resuming = !!(state.bridgeId || state.agreementId); // money may already have left Solana: the plan of a fresh start would say "not enough USDC", so the resume path skips it
if (resuming && !DRY) console.log(`resuming from ${STATE_FILE}: bridge ${state.bridgeId || "-"}, agreement ${state.agreementId || "-"}.`);
else {
  const pf = await sol.preflight(params), plan = pf.plan; // read-only: every missing balance with the exact amount and the address to fund
  console.log("plan: feasible", plan.feasible, "| bridge needed", plan.bridgeNeeded, "| bridge amount", plan.bridgeAmount, "\n" + pf.text);
  if (DRY || !pf.ok) { console.log(DRY ? "DRY=1: nothing was sent." : "Not ready: nothing was sent. Fund the wallets named above, then run again."); process.exit(pf.ok ? 0 : 1); }
}

// --- Step 2: bridge from Solana to A's linked EVM wallet, wait, then open the arbiter escrow on Robinhood Chain. One call; it stops (nothing half-open) if the bridge fails. ---
// Already opened by an earlier run: do not open a second agreement, go straight to step 3.
let out;
if (state.agreementId) { out = { id: state.agreementId, resumed: true }; console.log(`agreement #${out.id} was opened by an earlier run (${STATE_FILE}): not opening another.`); }
else {
  if (state.bridgeId) console.log(`earlier bridge ${state.bridgeId} found in ${STATE_FILE}: waiting for it, not sending a second one.`);
  try {
    out = await sol.settleCrossChain({ ...params, ...(state.bridgeId ? { pendingBridge: state.bridgeId } : {}), onBridge: (b) => { console.log("bridge", b.stage, b.id); if (b.stage === "sent") writeState({ dealKey, bridgeId: b.id, bridgeSentAt: new Date().toISOString() }); } });
  } catch (e) {
    if (e?.code === "send_unconfirmed") { // the open transaction may be on chain although no answer came back: look before anything is sent again
      const f = await evm.findAgreement({ payee: B_ADDRESS, amount: AMOUNT }).catch(() => null);
      console.error("The open step gave no answer, but may be on chain:", e.message, "\nAgreements of A for B:", JSON.stringify(f?.found ?? "could not read the list"));
      if (f?.found?.length === 1) { writeState({ dealKey, agreementId: f.found[0].id }); console.error(`Found agreement #${f.found[0].id}: saved. Run the script again to continue with it.`); }
      process.exit(1);
    }
    if (e?.bridgeId) writeState({ dealKey, bridgeId: e.bridgeId }); // a bridge that is in flight is never forgotten
    console.error("Stopped:", e?.code || "", e?.message || e, e?.needs ? "\n" + [].concat(e.needs).join("\n") : "");
    console.error(`Nothing is lost: run the same command again (state in ${STATE_FILE}).`); process.exit(1);
  }
  writeState({ dealKey, bridgeId: out.bridge?.id ?? state.bridgeId, agreementId: out.id });
  console.log("bridge:", out.bridge?.status ?? "not needed", out.bridge?.id ?? "", "| agreement opened on Robinhood Chain:", out.id);
}

// --- Step 3: B delivers; the reviewer confirms; anyone releases. Without R_KEY this script stops here and prints what R must do. ---
const page = `https://api.timotheia.com/agreement/${out.id}`;
if (!R_KEY) { console.log(`Reviewer: timotheia.attest("${out.id}") on Robinhood Chain, then anyone: timotheia.release("${out.id}"). Agreement: ${API}/agreements/${out.id}?chain=robinhood | page: ${page}`); process.exit(0); }
const rAcc = privateKeyToAccount(R_KEY), rPub = createPublicClient({ chain: robinhood, transport: http(undefined, HTTP) });
const reviewer = new Timotheia({ walletClient: createWalletClient({ account: rAcc, chain: robinhood, transport: http(undefined, HTTP) }), publicClient: rPub, chain: "robinhood" });
if ((await rPub.getBalance({ address: rAcc.address })) === 0n) throw new Error(`The reviewer ${rAcc.address} holds no ETH on Robinhood Chain: it needs a little for the confirm and the release. Send some, then run again (the agreement #${out.id} is saved).`);
const now = await reviewer.agreement(out.id);
if (now.status === "released") console.log("already released by an earlier run.");
else {
  if (!now.conditions.every((c) => c.met)) console.log("R: confirm:", await reviewer.attest(out.id));
  console.log("R: release:", await reviewer.release(out.id));
}
const fin = await reviewer.agreement(out.id, { txs: true });
writeState({ dealKey, settled: fin.status });
console.log("settled:", fin.status, "| agreement:", `${API}/agreements/${out.id}?chain=robinhood`, "| receipt:", `${API}/receipts/robinhood/${out.id}`, "| page:", page);
if (fin.txs) console.log("transactions:", JSON.stringify(fin.txs));
