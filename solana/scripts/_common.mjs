// Shared helpers for the .mjs steps. Public data only is ever printed. Secrets are read from files under ~/.config/timotheia-solana/ and never logged.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { b58encode, pubkeyBytes, pubkeyOfKeypairJson } from "./_b58.mjs";

// Cluster switch. Default (TIMOTHEIA_CLUSTER unset or "devnet") = the devnet flow, unchanged. TIMOTHEIA_CLUSTER=localnet = LOCAL REHEARSAL against a local
// solana-test-validator (see 00-local-rehearsal.sh): separate key folder, separate workspace, cluster tag 3, only localhost RPC, never mainnet/devnet.
export const CLUSTER = (process.env.TIMOTHEIA_CLUSTER || process.env.BULL_CLUSTER) || "devnet";
if (!["devnet", "localnet"].includes(CLUSTER)) { console.error(`\nFEHLER / ERROR: TIMOTHEIA_CLUSTER="${CLUSTER}" is not supported (devnet or localnet). This kit never targets mainnet.`); process.exit(1); }
export const IS_LOCAL = CLUSTER === "localnet";
/** u32 tags of bull_common::cluster (solana/crates/bull_common/src/cluster.rs, lib/solquote.ts SOL_CLUSTER_TAG): devnet 1, mainnet-beta 2, localnet 3. */
export const CLUSTER_TAG = IS_LOCAL ? 3 : 1;
const DEVNET_CFG = path.join(os.homedir(), ".config", "timotheia-solana");
export const CFG_DIR = IS_LOCAL
  ? ((process.env.TIMOTHEIA_SOLANA_LOCAL_DIR || process.env.BULL_SOLANA_LOCAL_DIR) || path.join(os.homedir(), ".config", "timotheia-solana-local"))   // TIMOTHEIA_SOLANA_DIR is deliberately ignored in local mode
  : ((process.env.TIMOTHEIA_SOLANA_DIR || process.env.BULL_SOLANA_DIR) || DEVNET_CFG);
export const WORK = IS_LOCAL
  ? ((process.env.TIMOTHEIA_SOLANA_LOCAL_WORK || process.env.BULL_SOLANA_LOCAL_WORK) || path.join(os.homedir(), "timotheia-solana-build-local"))
  : ((process.env.TIMOTHEIA_SOLANA_WORK || process.env.BULL_SOLANA_WORK) || path.join(os.homedir(), "timotheia-solana-build"));
export const RPC_URL = process.env.RPC_URL || (IS_LOCAL ? "http://127.0.0.1:8899" : "https://api.devnet.solana.com");
if (IS_LOCAL && [DEVNET_CFG, path.join(os.homedir(), ".config", "timotheia-solana", "")].includes(path.resolve(CFG_DIR))) {
  console.error(`\nFEHLER / ERROR: local rehearsal must not use ${DEVNET_CFG} (devnet / future mainnet keys live there).`); process.exit(1);
}
export const REPO_SOLANA = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
export const REPO_ROOT = path.resolve(REPO_SOLANA, "..");
export const PROGRAMS = ["bull_escrow", "bull_agreement", "bull_stream"];
/** CAIP-2 reference of devnet = first 32 characters of the devnet genesis hash (lib/solcfg.ts SOL_CAIP2). */
export const DEVNET_GENESIS_PREFIX = "EtWTRABZaYq6iMfeYKouRu166VU2xqa1";

export const say = (m) => console.log(m);
export const ok = (m) => console.log(`  OK   ${m}`);
export const warn = (m) => console.log(`  WARN ${m}`);
export function die(m, hint) {
  console.error(`\nFEHLER / ERROR: ${m}`);
  if (hint) console.error(`  -> ${hint}`);
  process.exit(1);
}
export const explorerTx = (sig) => IS_LOCAL ? `local validator tx ${sig}` : `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
export const explorerAddr = (a) => IS_LOCAL ? `local validator address ${a}` : `https://explorer.solana.com/address/${a}?cluster=devnet`;
export const sha256hex = (buf) => createHash("sha256").update(buf).digest("hex");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Reads a solana-keygen keypair file. Warns if it is group/world readable. Returns bytes (the caller must never print them). */
export function readKeypairFile(file) {
  if (!fs.existsSync(file)) die(`missing key file ${file}`, "run 01-setup-wallets.sh first");
  const mode = fs.statSync(file).mode & 0o777;
  if (mode & 0o077) warn(`${file} has permissions ${mode.toString(8)}; run: chmod 600 "${file}"`);
  const text = fs.readFileSync(file, "utf8");
  try { pubkeyOfKeypairJson(text); } catch (e) { die(`${file}: ${e.message}`); }
  return Uint8Array.from(JSON.parse(text));
}
export const pubkeyOfFile = (file) => b58encode(pubkeyOfKeypairJson(fs.readFileSync(file, "utf8")));

/** Public keys written by 01-setup-wallets.sh: { deployer, feeSigner, treasury }. */
export function readPubkeys() {
  const f = path.join(CFG_DIR, "pubkeys.json");
  if (!fs.existsSync(f)) die(`missing ${f}`, "run 01-setup-wallets.sh first");
  const j = JSON.parse(fs.readFileSync(f, "utf8"));
  for (const k of ["deployer", "feeSigner", "treasury"]) if (!pubkeyBytes(j[k])) die(`${f}: "${k}" is not a valid public key`);
  return j;
}
/** Program ids = public keys of the program keypairs in ~/.config/timotheia-solana/program-keypairs (created by 03-build.sh). */
export function readProgramIds() {
  const out = {};
  for (const p of PROGRAMS) {
    const f = path.join(CFG_DIR, "program-keypairs", `${p}-keypair.json`);
    if (!fs.existsSync(f)) die(`missing ${f}`, "run 03-build.sh first");
    out[p] = pubkeyOfFile(f);
  }
  return out;
}

/** Refuses to continue unless the RPC is DEVNET (genesis hash check). Never lets a devnet script touch mainnet by mistake. Uses plain fetch, no dependency. */
export async function assertDevnetRpc(url = RPC_URL) {
  let j;
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }) });
    j = await r.json();
  } catch (e) { die(`cannot reach RPC ${url}: ${e.message}`, "check your internet connection; try again in a minute"); }
  if (!j.result || !String(j.result).startsWith(DEVNET_GENESIS_PREFIX)) die(`RPC ${url} is NOT devnet (genesis ${j.result}). Aborting.`, "do not set RPC_URL to a mainnet endpoint");
  ok(`RPC ${url} is devnet (genesis hash matches)`);
}

/** First 32 characters of the genesis hashes (CAIP-2 references, lib/solcfg.ts SOL_CAIP2) of the public clusters a LOCAL run must never talk to. Testnet from memory (extra belt and braces). */
export const PUBLIC_GENESIS_PREFIXES = { "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", devnet: DEVNET_GENESIS_PREFIX, testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" };
export const isLocalhostUrl = (url) => {
  try { const h = new URL(url).hostname; return h === "127.0.0.1" || h === "localhost" || h === "[::1]" || h === "::1"; } catch { return false; }
};
/**
 * LOCAL mode check (replaces assertDevnetRpc when TIMOTHEIA_CLUSTER=localnet): the RPC must be on localhost AND its genesis hash must NOT be mainnet, devnet or testnet.
 * Refuses on any doubt (unreadable genesis, public prefix match, non-localhost host).
 */
export async function assertLocalRpc(url = RPC_URL) {
  if (!isLocalhostUrl(url)) die(`RPC ${url} is not localhost. The local rehearsal only talks to 127.0.0.1 / localhost. Aborting.`, "unset RPC_URL");
  let j;
  try {
    const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getGenesisHash" }) });
    j = await r.json();
  } catch (e) { die(`cannot reach local RPC ${url}: ${e.message}`, "start the validator: solana/scripts/00-local-rehearsal.sh start"); }
  const g = String(j && j.result || "");
  if (!g) die(`local RPC ${url} gave no genesis hash. Aborting.`);
  for (const [name, prefix] of Object.entries(PUBLIC_GENESIS_PREFIXES)) if (g.startsWith(prefix)) die(`RPC ${url} has the genesis hash of ${name}. Local mode REFUSES to run against a public cluster. Aborting.`, "something forwards localhost to a public cluster (SSH tunnel / proxy)? Stop it.");
  ok(`RPC ${url} is localhost and its genesis hash is not mainnet/devnet/testnet (local validator)`);
}
/** Devnet flow: assertDevnetRpc (unchanged). Local flow: assertLocalRpc. */
export const assertClusterRpc = (url = RPC_URL) => (IS_LOCAL ? assertLocalRpc(url) : assertDevnetRpc(url));

/** JSON-RPC without dependencies (used by the helpers that must run before npm install). */
export async function rpc(method, params = []) {
  const r = await fetch(RPC_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
  const j = await r.json();
  if (j.error) throw new Error(`${method}: ${j.error.message}`);
  return j.result;
}
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const solStr = (lamports) => `${(Number(lamports) / 1e9).toFixed(4)} SOL`;
