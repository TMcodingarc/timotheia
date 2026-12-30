#!/usr/bin/env node
// 05 - Initialise the deployed programs on DEVNET (signed by the upgrade authority = deployer wallet).
//   * bull_agreement.initialize_config and bull_stream.initialize_config (treasury, fee_signer, max_fee_lamports, cluster tag devnet = 1)
//   * fund the treasury (rent exempt) and create its associated token account for devnet USDC
//   * write the PUBLIC summary to ~/.config/timotheia-solana/devnet-summary.json
// Idempotent: an existing config that equals the expected values is accepted; a different one stops the script (the config is immutable).
// Env: MAX_FEE_LAMPORTS (default 2000000000 = 2 SOL; IMMUTABLE after init), TREASURY_MIN_LAMPORTS (default 10000000 = 0.01 SOL), RPC_URL.
// Instruction layout mirrors solana/tests/lib/config.ts initConfigIx (accounts: authority sw, config w, program r, program_data r, system r; args: Pubkey, Pubkey, u64, u32).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { CFG_DIR, WORK, REPO_ROOT, PROGRAMS, RPC_URL, CLUSTER, CLUSTER_TAG, IS_LOCAL, assertClusterRpc, die, ok, say, warn, readKeypairFile, readPubkeys, readProgramIds, explorerTx, explorerAddr, solStr } from "./_common.mjs";
import { web3, spl, connect, keypairFromBytes, disc, sendTx, BPF_LOADER_UPGRADEABLE, PublicKey, SystemProgram, TransactionInstruction } from "./_sdk.mjs";

const CLUSTER_DEVNET = CLUSTER_TAG; // devnet = 1, localnet = 3 (solana/crates/bull_common/src/cluster.rs; _common.mjs picks it from TIMOTHEIA_CLUSTER). Name kept for the devnet flow.
const MAX_FEE = BigInt(process.env.MAX_FEE_LAMPORTS || "2000000000");
const TREASURY_MIN = BigInt(process.env.TREASURY_MIN_LAMPORTS || "10000000");
// Same bounds as bull_common::config_check (review 3 F7). The Config is immutable, so refuse before the irreversible instruction.
const MIN_MAX_FEE = 100_000n, MAX_MAX_FEE = 100_000_000_000n;
if (MAX_FEE < MIN_MAX_FEE || MAX_FEE > MAX_MAX_FEE) die(`MAX_FEE_LAMPORTS ${MAX_FEE} is outside ${MIN_MAX_FEE} .. ${MAX_MAX_FEE} (the program refuses it too)`);

say("1/7 Inputs");
await assertClusterRpc();
const pub = readPubkeys();
const ids = readProgramIds();
const deployer = keypairFromBytes(readKeypairFile(path.join(CFG_DIR, "deployer.json")));
if (deployer.publicKey.toBase58() !== pub.deployer) die("deployer.json does not match pubkeys.json");
const treasury = new PublicKey(pub.treasury), feeSigner = new PublicKey(pub.feeSigner);
ok(`deployer ${pub.deployer}`); ok(`treasury ${pub.treasury}`); ok(`fee signer ${pub.feeSigner}`);
for (const p of PROGRAMS) ok(`${p} ${ids[p]}`);
const conn = connect();

// the escrow has TREASURY / FEE_SIGNER compiled in: the workspace constants must be the same keys
try {
  execFileSync("node", [path.join(path.dirname(new URL(import.meta.url).pathname), "gen-constants.mjs"), "verify", path.join(WORK, "programs/bull_escrow/src/constants.rs"), pub.treasury, pub.feeSigner, CLUSTER], { stdio: "pipe" });
  ok("bull_escrow constants.rs (deploy workspace) == treasury / fee signer above");
} catch { die("the deploy workspace constants.rs does not match pubkeys.json", "run 02-configure.sh and 03-build.sh again, then 04"); }

// Review 3 F7: treasury and fee signer must be plain wallets and different. The program refuses zero / program ids / equal keys; the RPC check below also
// catches a treasury that already exists but is NOT a System-owned account (create_* would then fail for good, and the Config cannot be changed).
if (treasury.equals(feeSigner)) die("treasury and fee signer are the same key", "they must differ: the fee signer is a hot server key");
for (const [name, k] of [["treasury", treasury], ["fee signer", feeSigner]]) {
  if (k.equals(SystemProgram.programId)) die(`${name} is the System Program / zero key`);
  if (Object.values(ids).includes(k.toBase58())) die(`${name} is one of the Timotheia program ids`);
  if ([spl.TOKEN_PROGRAM_ID, spl.TOKEN_2022_PROGRAM_ID, spl.ASSOCIATED_TOKEN_PROGRAM_ID].some((x) => k.equals(x))) die(`${name} is a token program id`);
}
{
  const ti = await conn.getAccountInfo(treasury, "confirmed");
  if (ti && !ti.owner.equals(SystemProgram.programId)) die(`treasury ${pub.treasury} exists but is owned by ${ti.owner.toBase58()}, not the System Program`, "pick a plain wallet address as treasury; this cannot be fixed after initialize_config");
  ok(ti ? "treasury account is System-owned" : "treasury account does not exist yet (fine: it is funded in step 3)");
}

say(`2/7 Programs are on ${CLUSTER} and the deployer is their upgrade authority`);
const programDataOf = (id) => PublicKey.findProgramAddressSync([new PublicKey(id).toBuffer()], BPF_LOADER_UPGRADEABLE)[0];
for (const p of PROGRAMS) {
  const pid = new PublicKey(ids[p]);
  const ai = await conn.getAccountInfo(pid, "confirmed");
  if (!ai || !ai.executable) die(`${p} (${ids[p]}) is not a deployed program`, "run 04-deploy-devnet.sh");
  if (!ai.owner.equals(BPF_LOADER_UPGRADEABLE)) die(`${p} is not owned by the upgradeable loader`);
  const pd = programDataOf(ids[p]);
  const pdi = await conn.getAccountInfo(pd, "confirmed");
  if (!pdi) die(`${p}: ProgramData account missing`);
  // UpgradeableLoaderState::ProgramData = u32 tag (3) | u64 slot | Option<Pubkey> authority (1 byte + 32)
  if (pdi.data.readUInt32LE(0) !== 3) die(`${p}: unexpected ProgramData layout`);
  if (pdi.data[12] !== 1) die(`${p}: the program is FINAL (no upgrade authority): initialize_config can never be called`);
  const auth = new PublicKey(pdi.data.subarray(13, 45));
  if (!auth.equals(deployer.publicKey)) die(`${p}: upgrade authority is ${auth.toBase58()}, not the deployer`);
  ok(`${p}: upgradeable, authority = deployer`);
}

say(IS_LOCAL ? "3/7 Treasury: rent exempt balance and a throw-away TEST mint (local rehearsal, no devnet USDC)" : "3/7 Treasury: rent exempt balance and devnet USDC token account");
let USDC;
if (IS_LOCAL) {
  // Local rehearsal: devnet USDC does not exist on a local validator. Create (or reuse) a throw-away 6-decimals test mint, mint authority = deployer.
  // Its key file lives in the local key folder only. The devnet USDC check below is NOT run in this mode.
  const mintFile = path.join(CFG_DIR, "test-usdc-mint.json");
  if (!fs.existsSync(mintFile)) {
    const kp = web3.Keypair.generate();
    fs.writeFileSync(mintFile, JSON.stringify(Array.from(kp.secretKey)), { mode: 0o600 });
  }
  const mintKp = keypairFromBytes(readKeypairFile(mintFile));
  USDC = mintKp.publicKey.toBase58();
  if (!(await conn.getAccountInfo(mintKp.publicKey, "confirmed"))) {
    const rent = await conn.getMinimumBalanceForRentExemption(spl.MINT_SIZE);
    const sigMint = await sendTx(conn, [
      SystemProgram.createAccount({ fromPubkey: deployer.publicKey, newAccountPubkey: mintKp.publicKey, lamports: rent, space: spl.MINT_SIZE, programId: spl.TOKEN_PROGRAM_ID }),
      spl.createInitializeMint2Instruction(mintKp.publicKey, 6, deployer.publicKey, null, spl.TOKEN_PROGRAM_ID),
    ], [deployer, mintKp], { label: "test mint" });
    ok(`created throw-away test mint ${USDC} (6 decimals, mint authority = deployer) ${explorerTx(sigMint)}`);
  }
  const mintInfoL = await conn.getAccountInfo(mintKp.publicKey, "confirmed");
  if (!mintInfoL || !mintInfoL.owner.equals(spl.TOKEN_PROGRAM_ID)) die("local test mint is not owned by the classic Token program");
  const mintL = await spl.getMint(conn, mintKp.publicKey, "confirmed", spl.TOKEN_PROGRAM_ID);
  if (mintL.decimals !== 6) die(`local test mint has ${mintL.decimals} decimals, expected 6`);
  ok(`local test mint ${USDC}: classic Token program, 6 decimals (devnet USDC check skipped in local mode)`);
} else {
const usdcSrc = fs.readFileSync(path.join(REPO_ROOT, "lib/solcfg.ts"), "utf8");
const m = usdcSrc.match(/devnet:\s*\{\s*mint:\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"/);
if (!m) die("could not read the devnet USDC mint from lib/solcfg.ts");
USDC = m[1];
if (USDC !== "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU") die(`lib/solcfg.ts devnet USDC mint changed: ${USDC}`, "re-verify the mint with Claude before continuing");
const mintInfo = await conn.getAccountInfo(new PublicKey(USDC), "confirmed");
if (!mintInfo) die("devnet USDC mint account not found on devnet", "the mint may have changed: ask Claude");
if (!mintInfo.owner.equals(spl.TOKEN_PROGRAM_ID)) die(`USDC mint is owned by ${mintInfo.owner.toBase58()}, not the classic Token program`);
const mint = await spl.getMint(conn, new PublicKey(USDC), "confirmed", spl.TOKEN_PROGRAM_ID);
if (mint.decimals !== 6) die(`USDC mint has ${mint.decimals} decimals, expected 6`);
ok(`devnet USDC mint ${USDC}: classic Token program, 6 decimals, supply ${mint.supply}`);
}

const offCurve = !PublicKey.isOnCurve(treasury.toBytes());
const treasuryAta = spl.getAssociatedTokenAddressSync(new PublicKey(USDC), treasury, offCurve, spl.TOKEN_PROGRAM_ID, spl.ASSOCIATED_TOKEN_PROGRAM_ID);
const setupIxs = [];
const treasuryBal = BigInt(await conn.getBalance(treasury, "confirmed"));
if (treasuryBal < TREASURY_MIN) {
  setupIxs.push(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury, lamports: Number(TREASURY_MIN - treasuryBal) }));
  console.log(`   treasury has ${solStr(treasuryBal)}: topping up to ${solStr(TREASURY_MIN)}`);
} else ok(`treasury already holds ${solStr(treasuryBal)}`);
const ataInfo = await conn.getAccountInfo(treasuryAta, "confirmed");
if (!ataInfo) setupIxs.push(spl.createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, treasuryAta, treasury, new PublicKey(USDC), spl.TOKEN_PROGRAM_ID, spl.ASSOCIATED_TOKEN_PROGRAM_ID));
else ok(`treasury USDC token account exists ${treasuryAta.toBase58()}`);
const txs = {};
if (setupIxs.length) {
  txs.treasurySetup = await sendTx(conn, setupIxs, [deployer], { label: "treasury setup" });
  ok(`treasury funded / token account created ${explorerTx(txs.treasurySetup)}`);
}
const acc = await spl.getAccount(conn, treasuryAta, "confirmed", spl.TOKEN_PROGRAM_ID);
if (!acc.owner.equals(treasury) || !acc.mint.equals(new PublicKey(USDC))) die("treasury token account has the wrong owner or mint");
if (BigInt(await conn.getBalance(treasury, "confirmed")) < TREASURY_MIN) die("treasury balance still below the minimum");
ok(`treasury ${pub.treasury} holds >= ${solStr(TREASURY_MIN)} and its USDC account ${treasuryAta.toBase58()} is verified (owner, mint)`);

say("4/7 initialize_config for bull_agreement and bull_stream");
const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
const configPda = (programId) => PublicKey.findProgramAddressSync([Buffer.from("config")], programId)[0];
const decodeConfig = (d) => ({ treasury: new PublicKey(d.subarray(8, 40)), feeSigner: new PublicKey(d.subarray(40, 72)), maxFeeLamports: d.readBigUInt64LE(72), clusterTag: d.readUInt32LE(80) });
const configs = {};
for (const p of ["bull_agreement", "bull_stream"]) {
  const programId = new PublicKey(ids[p]), config = configPda(programId);
  const existing = await conn.getAccountInfo(config, "confirmed");
  if (existing) {
    if (!existing.owner.equals(programId)) die(`${p}: config PDA is owned by someone else`);
    const c = decodeConfig(existing.data);
    const same = c.treasury.equals(treasury) && c.feeSigner.equals(feeSigner) && c.clusterTag === CLUSTER_DEVNET;
    if (!same) die(`${p}: a config already exists with DIFFERENT values (treasury ${c.treasury.toBase58()}, signer ${c.feeSigner.toBase58()}, cluster ${c.clusterTag}). It is immutable.`, "devnet only: deploy to a fresh program keypair (delete ~/.config/timotheia-solana/program-keypairs and rerun 03), or ask Claude");
    if (c.maxFeeLamports !== MAX_FEE) warn(`${p}: existing max_fee_lamports is ${c.maxFeeLamports}, not ${MAX_FEE} (kept: immutable)`);
    ok(`${p}: config already initialised with the expected treasury / signer / cluster`);
    configs[p] = { pda: config.toBase58(), maxFeeLamports: c.maxFeeLamports.toString(), clusterTag: c.clusterTag, txSig: null };
    continue;
  }
  const data = Buffer.concat([disc("initialize_config"), treasury.toBuffer(), feeSigner.toBuffer(), u64(MAX_FEE), u32(CLUSTER_DEVNET)]);
  const ix = new TransactionInstruction({
    programId, data,
    keys: [
      { pubkey: deployer.publicKey, isSigner: true, isWritable: true }, { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: programId, isSigner: false, isWritable: false }, { pubkey: programDataOf(ids[p]), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
    ],
  });
  const sig = await sendTx(conn, [ix], [deployer], { label: `${p}.initialize_config` });
  const after = await conn.getAccountInfo(config, "confirmed");
  if (!after) die(`${p}: config account missing after initialize_config`);
  const c = decodeConfig(after.data);
  if (!(c.treasury.equals(treasury) && c.feeSigner.equals(feeSigner) && c.maxFeeLamports === MAX_FEE && c.clusterTag === CLUSTER_DEVNET)) die(`${p}: stored config differs from what was sent`);
  ok(`${p}: initialised (max fee ${MAX_FEE} lamports, cluster ${CLUSTER}=${CLUSTER_DEVNET}) ${explorerTx(sig)}`);
  txs[`${p}.initialize_config`] = sig;
  configs[p] = { pda: config.toBase58(), maxFeeLamports: c.maxFeeLamports.toString(), clusterTag: c.clusterTag, txSig: sig };
}

say("5/7 Local build hashes (from 03-build.sh)");
let soHashes = {};
try {
  for (const line of fs.readFileSync(path.join(WORK, ".bull-built"), "utf8").trim().split("\n")) { const [h, f] = line.trim().split(/\s+/); soHashes[f.replace(/\.so$/, "")] = h; }
  ok("recorded");
} catch { warn("no .bull-built file; hashes left out of the summary"); }

say("6/7 Summary (PUBLIC data only)");
const summary = {
  cluster: CLUSTER, rpc: RPC_URL, writtenAt: new Date().toISOString(),
  programIds: { escrow: ids.bull_escrow, agreement: ids.bull_agreement, stream: ids.bull_stream },
  upgradeAuthority: pub.deployer, treasury: pub.treasury, feeSigner: pub.feeSigner,
  ...(IS_LOCAL ? { usdcTestMint: USDC } : { usdcDevnetMint: USDC }), treasuryUsdcAta: treasuryAta.toBase58(), maxFeeLamports: MAX_FEE.toString(), clusterTag: CLUSTER_DEVNET,
  configs, soSha256: soHashes, transactions: txs,
  links: Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, explorerAddr(v)])),
  status: IS_LOCAL ? "LOCAL REHEARSAL only: throw-away keys and ids, never use on devnet or mainnet, NOT live on the website" : "devnet only, NOT live on the website",
};
const out = path.join(CFG_DIR, `${CLUSTER}-summary.json`);
fs.writeFileSync(out, JSON.stringify(summary, null, 2) + "\n", { mode: 0o600 });
console.log(JSON.stringify(summary, null, 2));
ok(`saved ${out}`);

say("7/7 Next");
console.log("   node scripts/06-smoke.mjs     (end-to-end test with test tokens)");
