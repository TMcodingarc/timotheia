// Shared helpers of the MAINNET deploy kit (solana/scripts/mainnet/*). Node core only (no npm packages), so steps 01 to 05 and 07 work before `npm install`.
// This file deliberately does NOT import ../_common.mjs: the devnet kit keeps its own guards (it refuses mainnet) and is not touched.
// Rules enforced here:
//   * every script checks the RPC genesis hash is MAINNET-BETA and refuses anything else (assertMainnetRpc),
//   * secrets are read only from key files (chmod 600 is REQUIRED, not just advised), never printed, never logged, scrubbed from error text,
//   * every irreversible step goes through typedConfirm(): a human must type an exact phrase into a real terminal; there is no environment variable or flag that skips it.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { createHash, randomBytes } from "node:crypto";
import { createRequire } from "node:module";
import { b58encode, pubkeyBytes, pubkeyOfKeypairJson, publicFromSeed } from "../_b58.mjs";

const require = createRequire(import.meta.url);
export { b58encode, pubkeyBytes, pubkeyOfKeypairJson };

// ---------------------------------------------------------------------------------------------------------------------------------
// constants (each one is pinned by tests/solana-mainnet-kit.cjs against lib/solcfg.ts, lib/solquote.ts or the Rust source)
// ---------------------------------------------------------------------------------------------------------------------------------
/** First 32 characters of the genesis hashes = CAIP-2 references (lib/solcfg.ts SOL_CAIP2). Testnet from memory (belt and braces only). */
export const GENESIS_PREFIX = { "mainnet-beta": "5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", devnet: "EtWTRABZaYq6iMfeYKouRu166VU2xqa1", testnet: "4uhcVJyU9pJkvQyS88uRDiswHXSCkY3z" };
/** bull_common::cluster::CLUSTER_MAINNET and lib/solquote.ts SOL_CLUSTER_TAG["mainnet-beta"]. */
export const CLUSTER_TAG_MAINNET = 2;
/** Circle USDC on mainnet-beta (lib/solcfg.ts SOL_USDC), 6 decimals, classic Token program. */
export const USDC_MAINNET = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v";
export const BPF_LOADER_UPGRADEABLE = "BPFLoaderUpgradeab1e11111111111111111111111";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const ATA_PROGRAM = "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL";
export const SYSTEM_PROGRAM = "11111111111111111111111111111111";
/** Squads v4 multisig program (docs.squads.so). Used to check that the address the owner supplies really is a Squads multisig. From memory: unverified from the sandbox. */
export const SQUADS_V4_PROGRAM = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
export const PROGRAMS = ["bull_escrow", "bull_agreement", "bull_stream"];
/** bull_common::config_check bounds (review 3 F7). The Config is immutable. */
export const MIN_MAX_FEE = 100_000n, MAX_MAX_FEE = 100_000_000_000n;
/** Refuse absurd compute prices: a typo must not turn into a large priority fee. */
export const MAX_PRIORITY_MICROLAMPORTS = 500_000;
export const EXPLORER = "https://explorer.solana.com";
export const explorerTx = (sig) => `${EXPLORER}/tx/${sig}`;
export const explorerAddr = (a) => `${EXPLORER}/address/${a}`;

export const HOME = os.homedir();
export const DEVNET_CFG_DIR = path.join(HOME, ".config", "timotheia-solana");
export const LOCAL_CFG_DIR = path.join(HOME, ".config", "timotheia-solana-local");
export const DEVNET_WORK = path.join(HOME, "timotheia-solana-build");
export const LOCAL_WORK = path.join(HOME, "timotheia-solana-build-local");
export const KIT_DIR = path.dirname(new URL(import.meta.url).pathname);
export const REPO_SOLANA = path.resolve(KIT_DIR, "..", "..");
export const REPO_ROOT = path.resolve(REPO_SOLANA, "..");

/** Key folder of the mainnet kit. Own folder, never the devnet or local one. TIMOTHEIA_SOLANA_MAINNET_DIR may move it, but not onto another cluster's folder. */
export function resolveDirs(env = process.env) {
  const cfg = path.resolve((env.TIMOTHEIA_SOLANA_MAINNET_DIR || env.BULL_SOLANA_MAINNET_DIR) || path.join(HOME, ".config", "timotheia-solana-mainnet"));
  const work = path.resolve((env.TIMOTHEIA_SOLANA_MAINNET_WORK || env.BULL_SOLANA_MAINNET_WORK) || path.join(HOME, "timotheia-solana-build-mainnet"));
  for (const bad of [DEVNET_CFG_DIR, LOCAL_CFG_DIR]) if (cfg === bad) die(`mainnet key folder must not be ${bad} (that is another cluster's key folder)`);
  for (const bad of [DEVNET_WORK, LOCAL_WORK, HOME, "/", REPO_ROOT, REPO_SOLANA]) if (work === path.resolve(bad)) die(`unsafe mainnet workspace ${work}`);
  if (work.startsWith(REPO_ROOT + path.sep)) die(`the mainnet workspace must be outside the git checkout (${work})`);
  return { cfg, work, keys: path.join(cfg, "program-keypairs") };
}
export const dirs = () => resolveDirs();

// ---------------------------------------------------------------------------------------------------------------------------------
// errors and output
// ---------------------------------------------------------------------------------------------------------------------------------
export class KitError extends Error { constructor(msg, hint) { super(msg); this.name = "KitError"; this.hint = hint; } }
export function die(msg, hint) { throw new KitError(msg, hint); }
/** Removes anything that looks like key material from a text before it is printed (64-byte arrays, long base58 strings). Public keys (32 to 44 chars) stay. */
export function scrub(text) {
  return String(text)
    .replace(/https?:\/\/[^\s"'<>)]+/g, (u) => (u.startsWith(EXPLORER) ? u : maskUrl(u)))   // provider URLs carry API keys; explorer links are public
    .replace(/\[\s*(?:\d{1,3}\s*,\s*){15,}\d{1,3}\s*\]/g, "[redacted byte array]")
    .replace(/[1-9A-HJ-NP-Za-km-z]{60,}/g, "[redacted long string]");
}
/** Runs a script body: KitError -> clean message and exit 1; anything else -> scrubbed first line and exit 1. */
export async function run(fn) {
  try { await fn(); } catch (e) {
    if (e instanceof KitError) { console.error(`\nFEHLER / ERROR: ${scrub(e.message)}`); if (e.hint) console.error(`  -> ${scrub(e.hint)}`); process.exit(1); }
    console.error(`\nFEHLER / ERROR (unexpected): ${scrub(String(e && e.message || e).split("\n")[0]).slice(0, 300)}`);
    process.exit(1);
  }
}
export const say = (m) => console.log(`\n== ${m} ==`);
export const info = (m) => console.log(`   ${m}`);
export const ok = (m) => console.log(`  OK   ${m}`);
export const warn = (m) => console.log(`  WARN ${m}`);
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const sha256hex = (buf) => createHash("sha256").update(buf).digest("hex");

// ---------------------------------------------------------------------------------------------------------------------------------
// RPC: URL masking, the MAINNET genesis guard, JSON-RPC
// ---------------------------------------------------------------------------------------------------------------------------------
export const DEFAULT_RPC = "https://api.mainnet-beta.solana.com";
/** Provider URLs often carry an API key in the path or query: print scheme + host only. */
export function maskUrl(url) {
  try { const u = new URL(url); return `${u.protocol}//${u.host}${(u.pathname !== "/" || u.search) ? "/..." : ""}`; } catch { return "(invalid url)"; }
}
export const rpcUrlFromEnv = (env = process.env) => env.RPC_URL || DEFAULT_RPC;

async function rawRpc(url, method, params, fetchImpl, tries = 3) {
  let last;
  for (let i = 1; i <= tries; i++) {
    try {
      const r = await fetchImpl(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(30_000) });
      if (r.status === 429 || r.status >= 500) throw new Error(`HTTP ${r.status}`);
      const j = await r.json();
      if (j.error) throw new KitError(`${method}: ${scrub(String(j.error.message || "rpc error")).slice(0, 200)}`);
      return j.result;
    } catch (e) {
      if (e instanceof KitError) throw e;
      last = e;
      if (i < tries) await sleep(1500 * i);
    }
  }
  throw new KitError(`cannot reach RPC ${maskUrl(url)} (${scrub(String(last && last.message || last)).slice(0, 120)})`, "check the internet connection or use another RPC provider (RPC_URL=https://...)");
}

/**
 * THE mainnet guard. Refuses (throws KitError) unless the RPC is https AND its genesis hash is mainnet-beta.
 * Devnet, testnet, a localhost validator, an unreadable answer or any other genesis: refused. Returns the genesis hash.
 */
export async function assertMainnetRpc(url = rpcUrlFromEnv(), fetchImpl = globalThis.fetch) {
  let u;
  try { u = new URL(url); } catch { die("RPC_URL is not a valid URL"); }
  if (u.protocol !== "https:") die(`RPC ${maskUrl(url)} is not https`, "a mainnet RPC must be https (use your provider's https URL)");
  if (["localhost", "127.0.0.1", "[::1]", "::1"].includes(u.hostname)) die("RPC is localhost: the mainnet kit never runs against a local validator", "use the local rehearsal of the devnet kit for that");
  const g = await rawRpc(url, "getGenesisHash", [], fetchImpl, 2);
  if (typeof g !== "string" || !g) die(`RPC ${maskUrl(url)} gave no genesis hash. Aborting.`);
  for (const [name, prefix] of Object.entries(GENESIS_PREFIX)) {
    if (name !== "mainnet-beta" && g.startsWith(prefix)) die(`RPC ${maskUrl(url)} is ${name}, NOT mainnet-beta. Aborting.`, "set RPC_URL to a mainnet-beta endpoint");
  }
  if (!g.startsWith(GENESIS_PREFIX["mainnet-beta"])) die(`RPC ${maskUrl(url)} is NOT mainnet-beta (genesis ${g.slice(0, 12)}...). Aborting.`, "set RPC_URL to a mainnet-beta endpoint");
  return g;
}
export const rpc = (method, params = [], url = rpcUrlFromEnv(), fetchImpl = globalThis.fetch) => rawRpc(url, method, params, fetchImpl);
/** getAccountInfo as { lamports, owner, executable, data: Buffer } or null. */
export async function getAccount(addr, { url = rpcUrlFromEnv(), fetchImpl = globalThis.fetch, commitment = "confirmed" } = {}) {
  const r = await rawRpc(url, "getAccountInfo", [addr, { encoding: "base64", commitment }], fetchImpl);
  if (!r || !r.value) return null;
  return { lamports: BigInt(r.value.lamports), owner: r.value.owner, executable: !!r.value.executable, data: Buffer.from(r.value.data[0], "base64") };
}
export const getBalance = async (addr, o = {}) => BigInt((await rawRpc(o.url || rpcUrlFromEnv(), "getBalance", [addr, { commitment: "confirmed" }], o.fetchImpl || globalThis.fetch)).value);
export const rentExempt = async (bytes, o = {}) => BigInt(await rawRpc(o.url || rpcUrlFromEnv(), "getMinimumBalanceForRentExemption", [bytes], o.fetchImpl || globalThis.fetch));

// ---------------------------------------------------------------------------------------------------------------------------------
// money
// ---------------------------------------------------------------------------------------------------------------------------------
export const LAMPORTS_PER_SOL = 1_000_000_000n;
export const solStr = (l) => `${(Number(l) / 1e9).toFixed(4)} SOL`;
export const usdStr = (l, price) => `$${((Number(l) / 1e9) * price).toFixed(2)}`;
/**
 * SOL/USD for the cost display. SOL_USD_PRICE (owner supplied) wins; otherwise Coinbase spot (public, no key; response shape from memory, unverified).
 * Sanity range 5 to 5000. Throws (no guess) when neither works: a USD total must never be invented.
 */
export async function getSolUsd({ env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const parse = (x) => { const n = Number(x); return Number.isFinite(n) && n >= 5 && n <= 5000 ? n : null; };
  if (env.SOL_USD_PRICE) {
    const n = parse(env.SOL_USD_PRICE);
    if (!n) die("SOL_USD_PRICE must be a number between 5 and 5000");
    return { price: n, source: "SOL_USD_PRICE (supplied by you)" };
  }
  try {
    const r = await fetchImpl("https://api.coinbase.com/v2/prices/SOL-USD/spot", { signal: AbortSignal.timeout(15_000) });
    const j = await r.json();
    const n = parse(j && j.data && j.data.amount);
    if (n) return { price: n, source: "Coinbase spot SOL-USD, just now" };
  } catch { /* fall through */ }
  die("could not get a SOL/USD price", "rerun with your own number, for example:  SOL_USD_PRICE=150 <script>   (look it up on coinmarketcap.com)");
}

// ---------------------------------------------------------------------------------------------------------------------------------
// typed confirmation (the gate in front of every irreversible step)
// ---------------------------------------------------------------------------------------------------------------------------------
/**
 * The human must type `expected` exactly (surrounding whitespace ignored, case sensitive) into a real terminal.
 * Refuses when stdin is not a TTY (pipe, cron, another program, a script feeding "yes"). There is NO environment variable and NO flag that skips it.
 * One attempt only: a wrong answer aborts (nothing has been changed at that point).
 */
export async function typedConfirm(expected, { input = process.stdin, out = process.stdout } = {}) {
  if (!input || !input.isTTY) die("no interactive terminal: this step needs a person typing a confirmation", "run it directly in Terminal on your Mac, not through a pipe, cron job or another program");
  out.write(`\nTo continue, type EXACTLY the following line and press Enter. Anything else aborts and changes nothing.\n\n    ${expected}\n\n> `);
  const rl = readline.createInterface({ input, terminal: false });
  const line = await new Promise((resolve) => { rl.once("line", resolve); rl.once("close", () => resolve(null)); });
  rl.close();
  if (line === null || String(line).trim() !== expected) die("the confirmation text did not match. Aborted, nothing was changed.");
  return true;
}
export const CONFIRM = {
  deploy: "DEPLOY BULL TO SOLANA MAINNET",
  init: (maxFeeLamports) => `INITIALIZE IMMUTABLE CONFIG max_fee_lamports=${maxFeeLamports}`,
  smoke: (usdcBase, solLamports) => `SPEND UP TO ${Number(usdcBase) / 1e6} USDC AND ${Number(solLamports) / 1e9} SOL ON MAINNET`,
  authority: (newAuthority) => `TRANSFER UPGRADE AUTHORITY TO ${newAuthority}`,
  authorityDerivationOverride: "I CHECKED THE VAULT ADDRESS IN THE SQUADS APP MYSELF",
  burn1: "MAKE BULL PROGRAMS IMMUTABLE",
  burn2: "NO FIXES, NO UPGRADES, NO UNDO",
};

// ---------------------------------------------------------------------------------------------------------------------------------
// key files (secrets: read, never printed)
// ---------------------------------------------------------------------------------------------------------------------------------
/** Creates a solana-keygen compatible keypair file (JSON array of 64 numbers) with node:crypto. NEVER overwrites (flag wx), mode 600. Returns { created, pubkey }. */
export function generateKeypairFile(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  if (fs.existsSync(file)) return { created: false, pubkey: b58encode(pubkeyOfKeypairJson(fs.readFileSync(file, "utf8"))) };
  const seed = randomBytes(32);
  const pub = publicFromSeed(seed);
  fs.writeFileSync(file, JSON.stringify([...seed, ...pub]), { flag: "wx", mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return { created: true, pubkey: b58encode(pub) };
}
/** Secret bytes of a key file. On mainnet a group/world readable key file is FATAL (devnet only warns). Never print the result. */
export function readKeypairFile(file) {
  if (!fs.existsSync(file)) die(`missing key file ${file}`, "run 01-setup-wallets.sh first");
  const mode = fs.statSync(file).mode & 0o777;
  if (mode & 0o077) die(`${file} is readable by other users (mode ${mode.toString(8)})`, `run: chmod 600 "${file}"`);
  const text = fs.readFileSync(file, "utf8");
  try { pubkeyOfKeypairJson(text); } catch (e) { die(`${file}: ${e.message}`); }
  return Uint8Array.from(JSON.parse(text));
}
export const pubkeyOfFile = (file) => { try { return b58encode(pubkeyOfKeypairJson(fs.readFileSync(file, "utf8"))); } catch (e) { die(`${file}: ${scrub(e.message)}`); } };
export const isValidPubkey = (s) => { const b = typeof s === "string" ? pubkeyBytes(s) : null; return !!b && !b.every((x) => x === 0); };

/** Public keys from 01-setup-wallets.sh: { cluster: "mainnet-beta", deployer, feeSigner, treasury }. */
export function readPubkeys(cfg = dirs().cfg) {
  const f = path.join(cfg, "pubkeys.json");
  if (!fs.existsSync(f)) die(`missing ${f}`, "run 01-setup-wallets.sh first");
  let j; try { j = JSON.parse(fs.readFileSync(f, "utf8")); } catch { die(`${f} is not valid JSON`); }
  if (j.cluster !== "mainnet-beta") die(`${f} is not a mainnet-beta pubkeys file (cluster=${j.cluster})`, "this kit never reads devnet or local key folders");
  for (const k of ["deployer", "feeSigner", "treasury"]) if (!isValidPubkey(j[k])) die(`${f}: "${k}" is not a valid public key`);
  return j;
}
export function readProgramIds(keys = dirs().keys) {
  const out = {};
  for (const p of PROGRAMS) out[p] = pubkeyOfFile(path.join(keys, `${p}-keypair.json`));
  return out;
}

/**
 * Every public key that must NEVER be used on mainnet: the PUBLIC test keys, the devnet deployment (lib/solcfg.ts SOL_DEVNET_DEPLOYMENT), and whatever the devnet / local key
 * folders hold (public halves only). Returns Map(pubkey -> why).
 */
export function forbiddenKeys({ repoRoot = REPO_ROOT, devnetDir = DEVNET_CFG_DIR, localDir = LOCAL_CFG_DIR } = {}) {
  const m = new Map();
  try {
    const keys = require(path.join(repoRoot, "solana", "tests", "gen-test-keys.cjs")).keys;
    for (const [n, k] of Object.entries(keys)) m.set(b58encode(Buffer.from(k)), `public test key ${n}`);
  } catch { /* the gen-constants step refuses test keys independently */ }
  try {
    const src = fs.readFileSync(path.join(repoRoot, "lib", "solcfg.ts"), "utf8");
    const block = (src.match(/SOL_DEVNET_DEPLOYMENT[\s\S]*?\n\};/) || [""])[0];
    for (const x of block.match(/"[1-9A-HJ-NP-Za-km-z]{32,44}"/g) || []) m.set(x.slice(1, -1), "devnet deployment value (lib/solcfg.ts)");
  } catch { /* ignore */ }
  for (const [dir, label] of [[devnetDir, "devnet"], [localDir, "local rehearsal"]]) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, "pubkeys.json"), "utf8"));
      for (const k of ["deployer", "feeSigner", "treasury"]) if (typeof j[k] === "string") m.set(j[k], `${label} ${k}`);
    } catch { /* folder absent: fine */ }
    try {
      for (const f of fs.readdirSync(path.join(dir, "program-keypairs"))) {
        if (!f.endsWith("-keypair.json")) continue;
        m.set(b58encode(pubkeyOfKeypairJson(fs.readFileSync(path.join(dir, "program-keypairs", f), "utf8"))), `${label} program id ${f.replace("-keypair.json", "")}`);
      }
    } catch { /* ignore */ }
  }
  return m;
}
/** Throws if any of the given { name: pubkey } is forbidden, or if two of them are equal. */
export function assertDistinctAndFresh(named, forbidden = forbiddenKeys()) {
  const seen = new Map();
  for (const [name, k] of Object.entries(named)) {
    if (!isValidPubkey(k)) die(`${name} is not a valid public key`);
    if (forbidden.has(k)) die(`${name} ${k} is a ${forbidden.get(k)}: nothing from devnet or the tests may be reused on mainnet`);
    if (seen.has(k)) die(`${name} and ${seen.get(k)} are the same key`, "every role needs its own key");
    seen.set(k, name);
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// PDA / curve (same algorithm as lib/solclient.ts; pinned against it in the test)
// ---------------------------------------------------------------------------------------------------------------------------------
const P = (1n << 255n) - 19n;
const modpow = (b, e, m) => { let r = 1n; b %= m; while (e > 0n) { if (e & 1n) r = (r * b) % m; b = (b * b) % m; e >>= 1n; } return r; };
const inv = (a) => modpow(((a % P) + P) % P, P - 2n, P);
const D = ((P - 121665n) * inv(121666n)) % P;
export function isOnCurve(b32) {
  if (b32.length !== 32) return false;
  let y = 0n;
  for (let i = 31; i >= 0; i--) y = (y << 8n) | BigInt(i === 31 ? b32[i] & 0x7f : b32[i]);
  y %= P;
  const y2 = (y * y) % P, u = (y2 + P - 1n) % P, v = (D * y2 + 1n) % P;
  if (v === 0n) return u === 0n;
  const x2 = (u * inv(v)) % P;
  if (x2 === 0n) return true;
  return modpow(x2, (P - 1n) / 2n, P) === 1n;
}
export function findProgramAddress(seeds, programIdB58) {
  const pid = pubkeyBytes(programIdB58);
  if (!pid) die("bad program id for PDA derivation");
  const ss = seeds.map((s) => (typeof s === "string" ? Buffer.from(s, "utf8") : Buffer.from(s)));
  for (let bump = 255; bump >= 0; bump--) {
    const h = createHash("sha256").update(Buffer.concat([...ss, Buffer.from([bump]), pid, Buffer.from("ProgramDerivedAddress")])).digest();
    if (!isOnCurve(h)) return { address: b58encode(h), bump };
  }
  die("no valid bump");
}
/** Squads v4 vault PDA: seeds ["multisig", multisig, "vault", [vaultIndex]] under the Squads v4 program (from memory of the Squads source; the kit double-checks against what you read in the Squads app). */
export const squadsVault = (multisigB58, index = 0) => findProgramAddress(["multisig", pubkeyBytes(multisigB58), "vault", Buffer.from([index])], SQUADS_V4_PROGRAM).address;
export const programDataAddress = (programIdB58) => findProgramAddress([pubkeyBytes(programIdB58)], BPF_LOADER_UPGRADEABLE).address;
export const ataAddress = (ownerB58, mintB58, tokenProgram = TOKEN_PROGRAM) => findProgramAddress([pubkeyBytes(ownerB58), pubkeyBytes(tokenProgram), pubkeyBytes(mintB58)], ATA_PROGRAM).address;

// ---------------------------------------------------------------------------------------------------------------------------------
// on-chain program inspection (pure parsers + RPC wrappers)
// ---------------------------------------------------------------------------------------------------------------------------------
/** UpgradeableLoaderState::ProgramData = u32 tag (3) | u64 slot | Option<Pubkey> (1 byte + 32) | program bytes... Returns { slot, authority|null, headerLen: 45 }. */
export function parseProgramData(buf) {
  if (buf.length < 45) die("ProgramData account is too short");
  if (buf.readUInt32LE(0) !== 3) die("unexpected ProgramData layout (tag is not 3)");
  const hasAuth = buf[12];
  if (hasAuth !== 0 && hasAuth !== 1) die("unexpected ProgramData layout (authority option byte)");
  return { slot: buf.readBigUInt64LE(4), authority: hasAuth === 1 ? b58encode(buf.subarray(13, 45)) : null, headerLen: 45 };
}
/** UpgradeableLoaderState::Program = u32 tag (2) | programdata address (32). */
export function parseProgramAccount(buf) {
  if (buf.length < 36 || buf.readUInt32LE(0) !== 2) die("unexpected Program account layout");
  return { programData: b58encode(buf.subarray(4, 36)) };
}
/** The deployed bytes must equal the local .so; anything after it (the loader reserves max_len) must be zero. Returns { ok, reason }. */
export function compareDeployedBytes(programDataBuf, localSo) {
  const { headerLen } = parseProgramData(programDataBuf);
  const body = programDataBuf.subarray(headerLen);
  if (body.length < localSo.length) return { ok: false, reason: `on-chain program is shorter (${body.length}) than the local build (${localSo.length})` };
  if (!body.subarray(0, localSo.length).equals(localSo)) return { ok: false, reason: "on-chain bytes differ from the local build" };
  for (let i = localSo.length; i < body.length; i++) if (body[i] !== 0) return { ok: false, reason: "non-zero bytes after the end of the local build" };
  return { ok: true, reason: "identical" };
}
/** Everything about one deployed program: executable, owner, ProgramData address, authority, and whether the bytes match `localSoPath` (when given). */
export async function inspectProgram(programId, localSoPath, o = {}) {
  const acc = await getAccount(programId, o);
  if (!acc || !acc.executable) die(`${programId} is not an executable program on mainnet-beta`);
  if (acc.owner !== BPF_LOADER_UPGRADEABLE) die(`${programId} is not owned by the upgradeable loader`);
  const { programData } = parseProgramAccount(acc.data);
  if (programData !== programDataAddress(programId)) die(`${programId}: Program account points to an unexpected ProgramData address`);
  const pd = await getAccount(programData, o);
  if (!pd) die(`${programId}: ProgramData account missing`);
  const meta = parseProgramData(pd.data);
  const out = { programId, programData, authority: meta.authority, slot: meta.slot, dataLen: pd.data.length - meta.headerLen };
  if (localSoPath) { const so = fs.readFileSync(localSoPath); out.localSha256 = sha256hex(so); out.localLen = so.length; out.bytes = compareDeployedBytes(pd.data, so); }
  return out;
}
/** Config account of bull_agreement / bull_stream: disc(8) treasury(32) fee_signer(32) max_fee u64 cluster_tag u32 bump (85 bytes, solana/tests/lib/decode.ts SIZES.config). */
export function decodeConfig(d) {
  if (d.length < 85) die("config account is shorter than 85 bytes");
  return { treasury: b58encode(d.subarray(8, 40)), feeSigner: b58encode(d.subarray(40, 72)), maxFeeLamports: d.readBigUInt64LE(72), clusterTag: d.readUInt32LE(80) };
}
export const configPda = (programId) => findProgramAddress(["config"], programId).address;

// ---------------------------------------------------------------------------------------------------------------------------------
// the cost model (pure: tested with a mock rent function)
// ---------------------------------------------------------------------------------------------------------------------------------
export const FEE_PER_SIGNATURE = 5000n;
/**
 * Everything the deployer wallet must hold, split into LOCKED (rent that stays for good), REFUNDED (comes back to the deployer), SPENT (fees and non-refundable rent).
 * `rent(bytes)` is getMinimumBalanceForRentExemption. Sizes of the `.so` files in bytes. Estimates, labelled as such: the first real run decides.
 */
export async function buildEstimate({ soSizes, rent, treasuryLamports = 0n, treasuryAtaExists = false, priorityMicrolamports = 0, smoke, treasuryMin = 10_000_000n }) {
  if (priorityMicrolamports < 0 || priorityMicrolamports > MAX_PRIORITY_MICROLAMPORTS) die(`priority fee ${priorityMicrolamports} micro-lamports/CU is outside 0 .. ${MAX_PRIORITY_MICROLAMPORTS}`);
  const prio = BigInt(Math.ceil((priorityMicrolamports * 200_000) / 1e6)); // 200k CU assumed per write transaction
  const perTx = FEE_PER_SIGNATURE + prio;
  let locked = 0n, peakBuffer = 0n, deployFees = 0n;
  const rows = [];
  for (const [name, len] of Object.entries(soSizes)) {
    const pd = await rent(45 + len), prog = await rent(36), buf = await rent(37 + len);
    const txs = BigInt(Math.ceil(len / 900) + 12);       // write chunks (about 900 to 1000 payload bytes each) + create/deploy/close transactions
    const fees = txs * perTx * 2n;                        // x2: retries / resent chunks
    locked += pd + prog; if (buf > peakBuffer) peakBuffer = buf; deployFees += fees;
    rows.push({ name, len, programData: pd, program: prog, buffer: buf, writeTxs: txs, fees });
  }
  const configRent = await rent(85);
  const initLocked = configRent * 2n, initFees = 4n * perTx;
  const ataRent = treasuryAtaExists ? 0n : await rent(165);
  const treasuryTopUp = treasuryLamports >= treasuryMin ? 0n : treasuryMin - treasuryLamports;
  const s = smoke || { fundA: 0n, fundB: 0n, netCap: 0n };
  const smokeGross = s.fundA + s.fundB;
  const margin = 50_000_000n;
  const locks = locked + initLocked + ataRent;                  // stays on chain (rent) for good
  const spent = deployFees + initFees;                          // fees
  const refunded = peakBuffer + (smokeGross - s.netCap);        // temporary buffer + what the smoke wallets hand back
  const smokeSpent = s.netCap;
  const total = locked + peakBuffer + deployFees + initLocked + initFees + ataRent + treasuryTopUp + smokeGross + margin;
  return { rows, locked, initLocked, ataRent, treasuryTopUp, deployFees, initFees, peakBuffer, smokeGross, smokeNetCap: smokeSpent, margin, locks, spent, refunded, total };
}
/** Round up to 0.1 SOL for the "send this much" line. */
export const roundUp01 = (lamports) => ((lamports + 99_999_999n) / 100_000_000n) * 100_000_000n;

// ---------------------------------------------------------------------------------------------------------------------------------
// misc
// ---------------------------------------------------------------------------------------------------------------------------------
export function readSmokeCaps() { return require("./smoke-caps.cjs"); }
export function priorityFromEnv(env = process.env) {
  const raw = env.PRIORITY_MICROLAMPORTS;
  if (raw === undefined || raw === "") return 5000;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0 || n > MAX_PRIORITY_MICROLAMPORTS) die(`PRIORITY_MICROLAMPORTS must be an integer 0 .. ${MAX_PRIORITY_MICROLAMPORTS}`);
  return n;
}
/** max_fee_lamports proposal: USD cap / SOL price (rounded up to 0.001 SOL steps), bounded by the program's own limits. */
export function proposeMaxFee(usdCap, solUsd) {
  const lamports = BigInt(Math.ceil((usdCap / solUsd) * 1000)) * 1_000_000n; // 0.001 SOL steps
  return lamports;
}
export function checkMaxFee(n) {
  if (typeof n !== "bigint") die("max fee must be a bigint");
  if (n < MIN_MAX_FEE || n > MAX_MAX_FEE) die(`max_fee_lamports ${n} is outside ${MIN_MAX_FEE} .. ${MAX_MAX_FEE} (the program refuses it too)`);
  return n;
}
/** The Squads inputs must be sane before anything is sent: new authority must not be one of our own keys, a program id, or a system/token program. */
export function validateNewAuthority({ newAuthority, multisig, vaultIndex = 0, pub, ids }) {
  if (!isValidPubkey(newAuthority)) die("SQUADS_VAULT is not a valid public key");
  if (!isValidPubkey(multisig)) die("SQUADS_MULTISIG is not a valid public key");
  const own = new Map([[pub.deployer, "the deployer key (the whole point is to leave it)"], [pub.feeSigner, "the fee signer"], [pub.treasury, "the treasury"], ...Object.values(ids).map((v) => [v, "a Timotheia program id"]),
    [SYSTEM_PROGRAM, "the System program"], [TOKEN_PROGRAM, "the Token program"], [TOKEN_2022_PROGRAM, "Token-2022"], [ATA_PROGRAM, "the ATA program"], [BPF_LOADER_UPGRADEABLE, "the upgradeable loader"], [SQUADS_V4_PROGRAM, "the Squads program itself"]]);
  if (own.has(newAuthority)) die(`the new authority is ${own.get(newAuthority)}`);
  if (newAuthority === multisig) die("SQUADS_VAULT equals SQUADS_MULTISIG: the upgrade authority must be the VAULT address (the PDA), not the multisig account");
  const derived = squadsVault(multisig, vaultIndex);
  return { derived, derivationMatches: derived === newAuthority };
}
export function readFlagFile(file) { return fs.existsSync(file) ? fs.readFileSync(file, "utf8").trim() : null; }
export function writeJson(file, obj, mode = 0o600) { fs.writeFileSync(file, JSON.stringify(obj, (k, v) => (typeof v === "bigint" ? v.toString() : v), 2) + "\n", { mode }); try { fs.chmodSync(file, mode); } catch { /* ignore */ } }

// ---------------------------------------------------------------------------------------------------------------------------------
// handover helpers (09 / 10)
// ---------------------------------------------------------------------------------------------------------------------------------
/** The newest mainnet-smoke-*.json with result PASS whose program ids equal `ids` ({escrow, agreement, stream}); null when there is none. */
export function latestSmokePass(cfg, ids) {
  let best = null;
  for (const f of fs.existsSync(cfg) ? fs.readdirSync(cfg) : []) {
    if (!/^mainnet-smoke-.*\.json$/.test(f)) continue;
    try {
      const j = JSON.parse(fs.readFileSync(path.join(cfg, f), "utf8"));
      if (j.result === "PASS" && j.cluster === "mainnet-beta" && j.programIds && j.programIds.escrow === ids.escrow && j.programIds.agreement === ids.agreement && j.programIds.stream === ids.stream && (!best || f > best)) best = f;
    } catch { /* ignore unreadable files */ }
  }
  return best;
}
/**
 * Squads v4 Multisig account (from memory of the Squads source, UNVERIFIED): disc(8) create_key(32) config_authority(32) threshold u16 time_lock u32 transaction_index u64
 * stale_transaction_index u64 rent_collector Option<Pubkey> bump u8 members Vec<{key 32, permissions 1}>. Returns null unless the total length is exactly consistent with that layout
 * (a wrong guess must produce "could not read", never wrong numbers).
 */
export function parseSquadsMultisig(buf) {
  try {
    let o = 8 + 32 + 32;
    const threshold = buf.readUInt16LE(o); o += 2;
    const timeLock = buf.readUInt32LE(o); o += 4 + 8 + 8;
    const rc = buf[o]; if (rc !== 0 && rc !== 1) return null;
    o += 1 + (rc ? 32 : 0) + 1;
    const n = buf.readUInt32LE(o); o += 4;
    if (n < 1 || n > 65535 || threshold < 1 || threshold > n) return null;
    // the account may be allocated for more members than are used: the remainder must be zero
    if (buf.length < o + 33 * n) return null;
    for (let i = o + 33 * n; i < buf.length; i++) if (buf[i] !== 0) return null;
    return { threshold, timeLock, members: n, configAuthority: b58encode(buf.subarray(40, 72)) };
  } catch { return null; }
}
