// @solana/web3.js + @solana/spl-token for the mainnet steps that send transactions (06, 08). Needs `cd solana && npm install` once.
// Own sender with preflight (a failing transaction is caught BEFORE it costs a fee), a priority-fee ceiling, and mainnet explorer links.
import { createRequire } from "node:module";
import { createHash } from "node:crypto";
import path from "node:path";
import { REPO_SOLANA, die, scrub, sleep, explorerTx, MAX_PRIORITY_MICROLAMPORTS, rpcUrlFromEnv } from "./_mainnet.mjs";

const require = createRequire(path.join(REPO_SOLANA, "package.json"));
let web3, spl;
try { web3 = require("@solana/web3.js"); spl = require("@solana/spl-token"); } catch (e) { die(`npm packages not installed (${e.code || "load error"})`, `run:  cd "${REPO_SOLANA}" && npm install   (then repeat this step)`); }
export { web3, spl };
export const { Connection, Keypair, PublicKey, SystemProgram, Transaction, TransactionInstruction, ComputeBudgetProgram } = web3;
export const connect = (commitment = "confirmed") => new Connection(rpcUrlFromEnv(), commitment);
export const keypairFromBytes = (bytes) => Keypair.fromSecretKey(Uint8Array.from(bytes));
/** Anchor instruction discriminator: sha256("global:<name>")[0..8] (same as lib/solclient.ts anchorDiscriminator). */
export const disc = (name) => createHash("sha256").update(`global:${name}`).digest().subarray(0, 8);

/**
 * Builds, signs (signers[0] pays), PREFLIGHTS (simulation), sends and confirms. Adds a compute unit price when priority > 0 (ceiling MAX_PRIORITY_MICROLAMPORTS).
 * Retries ONLY on an expired blockhash / transport error, never on a program error. Returns the signature. Errors carry the last log lines (public data only).
 */
export async function sendTx(conn, ixs, signers, { tries = 4, label = "transaction", priority = 0, units } = {}) {
  if (!Number.isInteger(priority) || priority < 0 || priority > MAX_PRIORITY_MICROLAMPORTS) die(`priority ${priority} outside 0 .. ${MAX_PRIORITY_MICROLAMPORTS}`);
  const pre = [];
  if (units) pre.push(ComputeBudgetProgram.setComputeUnitLimit({ units }));
  if (priority > 0) pre.push(ComputeBudgetProgram.setComputeUnitPrice({ microLamports: priority }));
  let lastErr;
  for (let attempt = 1; attempt <= tries; attempt++) {
    try {
      const bh = await conn.getLatestBlockhash("confirmed");
      const tx = new Transaction();
      tx.add(...pre, ...ixs);
      tx.feePayer = signers[0].publicKey;
      tx.recentBlockhash = bh.blockhash;
      const uniq = [...new Map(signers.map((s) => [s.publicKey.toBase58(), s])).values()];
      tx.sign(...uniq);
      const sig = await conn.sendRawTransaction(tx.serialize(), { skipPreflight: false, preflightCommitment: "confirmed", maxRetries: 5 });
      const res = await conn.confirmTransaction({ signature: sig, blockhash: bh.blockhash, lastValidBlockHeight: bh.lastValidBlockHeight }, "confirmed");
      if (res.value.err) throw Object.assign(new Error(`${label} failed on chain: ${JSON.stringify(res.value.err)} (${explorerTx(sig)})`), { final: true });
      return sig;
    } catch (e) {
      lastErr = e;
      const msg = String(e && e.message || e);
      const retryable = !e.final && /block ?height exceeded|blockhash not found|expired|429|Too Many Requests|fetch failed|timed out|ECONN|socket/i.test(msg);
      if (!retryable || attempt === tries) break;
      console.log(`  ... ${label}: ${scrub(msg.split("\n")[0]).slice(0, 120)} (retry ${attempt}/${tries - 1} in ${attempt * 3}s)`);
      await sleep(attempt * 3000);
    }
  }
  const logs = lastErr && lastErr.logs ? "\n    " + lastErr.logs.slice(-10).join("\n    ") : "";
  die(`${label}: ${scrub(String(lastErr && lastErr.message || lastErr).split("\n")[0])}${scrub(logs)}`);
}
