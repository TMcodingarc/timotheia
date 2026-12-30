// Loads @solana/web3.js and @solana/spl-token through require() (CommonJS entry points; the repo's tests use the same packages).
// Needs `cd solana && npm install` once. Also holds the send-with-retry helper used by 05 and 06.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import { die, RPC_URL, sleep, explorerTx } from "./_common.mjs";

const require = createRequire(import.meta.url);
let web3, spl;
try {
  web3 = require("@solana/web3.js");
  spl = require("@solana/spl-token");
} catch (e) { die(`npm packages not installed (${e.code || e.message})`, "run:  cd solana && npm install   (then repeat this step)"); }
export { web3, spl };
export const { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram } = web3;

export const BPF_LOADER_UPGRADEABLE = new PublicKey("BPFLoaderUpgradeab1e11111111111111111111111");
export const connect = (commitment = "confirmed") => new Connection(RPC_URL, commitment);
export const keypairFromBytes = (bytes) => Keypair.fromSecretKey(Uint8Array.from(bytes));
/** Anchor instruction discriminator: sha256("global:<name>")[0..8] (same as lib/solclient.ts anchorDiscriminator). */
export const disc = (name) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

/**
 * Builds, signs (signers[0] pays), simulates via preflight, sends and confirms. Retries on an expired blockhash (up to `tries`).
 * Returns the signature. On a failed transaction throws an Error whose message contains the last log lines (public data only).
 */
export async function sendTx(conn, ixs, signers, { tries = 4, label = "transaction" } = {}) {
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const bh = await conn.getLatestBlockhash("confirmed");
      const tx = new Transaction();
      tx.add(...ixs);
      tx.feePayer = signers[0].publicKey;
      tx.recentBlockhash = bh.blockhash;
      const uniq = [...new Map(signers.map((s) => [s.publicKey.toBase58(), s])).values()];
      tx.sign(...uniq);
      const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
      const res = await conn.confirmTransaction({ signature: sig, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw new Error(`${label} failed on chain: ${JSON.stringify(res.value.err)} (${explorerTx(sig)})`);
      return sig;
    } catch (e) {
      lastErr = e;
      const msg = String(e && e.message || e);
      const retryable = /block ?height exceeded|blockhash not found|expired|429|Too Many Requests|fetch failed|timed out|ECONN|socket/i.test(msg);
      if (!retryable || attempt === tries) break;
      console.log(`  ... ${label}: ${msg.split("\n")[0].slice(0, 120)} (retry ${attempt}/${tries - 1} in ${attempt * 3}s)`);
      await sleep(attempt * 3000);
    }
  }
  const logs = lastErr && lastErr.logs ? "\n    " + lastErr.logs.slice(-10).join("\n    ") : "";
  throw new Error(`${label}: ${String(lastErr && lastErr.message || lastErr).split("\n")[0]}${logs}`);
}
