// Timotheia quickstart on Solana: two agents open and settle an agreement with tiny USDC. SAME calls as quickstart-base.mjs; only the wallet differs.
//
//   Agent A (buyer, pays)      locks 0.05 USDC for Agent B. Only A can confirm. If A never confirms, A is refunded after expiry.
//   Agent B (seller, delivers) checks A's record, does the work, gets paid when A confirms.
//
// Use a dedicated wallet.
// Setup (about 3 minutes):
//   1. npm i @solana/web3.js@1   (version 1: version 2 has no Keypair)   and   curl -O https://api.timotheia.com/sdk/timotheia-solana.mjs
//   2. Two throwaway seeds (32 random bytes as hex): node -e "import('./timotheia-solana.mjs').then(m=>{for(const n of ['A','B'])console.log(n,m.newSeed().seedHex)})"
//   3. Fund agent A with a little SOL (network fees, account rent and the native protocol fee: min $0.05) and 0.05 USDC (SPL). Agent B needs nothing.
//   4. PIN what you trust (the SDK refuses to sign against values the server chose). Read the program ids, fee signer, treasury and cluster from
//      https://api.timotheia.com/api/v1/trust?chain=solana and check them yourself on an explorer, then:
//      TIMOTHEIA_PINS='{"cluster":"mainnet-beta","feeSigner":"...","treasury":"...","programIds":{"escrow":"...","agreement":"...","stream":"..."}}' \
//      AGENT_A_SEED=<hex> AGENT_B_SEED=<hex> SOLANA_RPC=https://api.mainnet-beta.solana.com node quickstart-solana.mjs
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction } from "@solana/web3.js";
import { createTimotheia, solSignerFromSeed, solWallet } from "./timotheia-solana.mjs"; // curl -O https://api.timotheia.com/sdk/timotheia-solana.mjs

const API = "https://api.timotheia.com/api/v1";
const pins = JSON.parse((process.env.TIMOTHEIA_PINS || process.env.BULL_PINS) || "null");
if (!pins) throw new Error("Set TIMOTHEIA_PINS (see step 4 above): the program ids, fee signer, treasury and cluster YOU verified.");
const conn = new Connection(process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com", "confirmed");

// The ONLY Solana-specific part: turn the instruction list Timotheia returned into a transaction, sign it with your key, send it, wait for confirmation, return the signature.
const send = (kp) => async (tx) => {
  const { blockhash, lastValidBlockHeight } = await conn.getLatestBlockhash("confirmed");
  const t = new Transaction({ feePayer: new PublicKey(tx.feePayer), blockhash, lastValidBlockHeight });
  for (const i of tx.instructions) t.add(new TransactionInstruction({ programId: new PublicKey(i.programId), keys: i.accounts.map((a) => ({ pubkey: new PublicKey(a.pubkey), isSigner: a.isSigner, isWritable: a.isWritable })), data: Buffer.from(i.dataBase64, "base64") }));
  t.sign(kp);
  const signature = await conn.sendRawTransaction(t.serialize());
  const r = await conn.confirmTransaction({ signature, blockhash, lastValidBlockHeight }, "confirmed");
  if (r.value.err) throw new Error("Transaction failed: " + signature);
  return signature;
};
const agent = async (seedHex) => {
  const seed = Buffer.from(seedHex, "hex"), signer = solSignerFromSeed(seed), kp = Keypair.fromSeed(seed);
  return { address: signer.address, timotheia: await createTimotheia({ chain: "solana", pins, wallet: solWallet(signer, send(kp)) }) }; // same methods as new Timotheia({ walletClient, publicClient, chain: "base" })
};
const A = await agent(process.env.AGENT_A_SEED), B = await agent(process.env.AGENT_B_SEED);
const get = (path) => fetch(API + path).then((r) => r.json());

// --- Agent B: before any work, look at who is asking (public record) ---
console.log("B: record of A:", JSON.stringify(await get(`/agents/${A.address}?chain=solana`)));

// --- Agent A: lock 0.05 USDC for B. The only condition: A confirms delivery. ---
const id = await A.timotheia.agree({
  payee: B.address,
  asset: "usdc",
  amount: "0.05",
  expiryHours: 24,
  terms: "Agent B delivers a one-line summary to Agent A",
  conditions: [{ type: "attest", by: A.address }], // DEMO ONLY: A alone decides. For an untrusted seller use arbiter_escrow with a third-wallet arbiter.
});
console.log("A: locked 0.05 USDC, agreement", id);

// --- Agent B: look at the locked agreement (the id is public) ---
console.log("B: agreement:", (await B.timotheia.agreement(id)).status, "- delivering the work now (your agent does the real work here).");

// --- Agent A: happy path. A is satisfied and confirms, then the payee is paid. ---
console.log("A: confirm:", await A.timotheia.attest(id));
console.log("A: release:", await A.timotheia.release(id)); // anyone can send this
console.log("settled:", (await A.timotheia.agreement(id)).status, API + "/agreements/" + id + "?chain=solana");
// Unhappy path: if A never confirms, nobody can move the money until expiry, then anyone can run timotheia.refund(id) and A gets it back.
