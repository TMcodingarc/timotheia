#!/usr/bin/env node
// 06 - Initialise the deployed programs on MAINNET (signed by the upgrade authority = the deployer wallet, so this MUST run before step 09 hands the authority over).
//   * checks the three programs, the deployer's authority, the USDC mint (mainnet Circle USDC, classic Token program, 6 decimals, equal to lib/solcfg.ts SOL_USDC)
//   * tops the treasury up to a minimum (rent exempt, so it can receive native fees) and creates its USDC token account
//   * bull_agreement.initialize_config and bull_stream.initialize_config(treasury, fee_signer, max_fee_lamports, cluster_tag = 2)  <- IMMUTABLE
//   * writes mainnet-summary.json (public data only)
// max_fee_lamports is IMMUTABLE per deployment. It is proposed as MAX_FEE_USD (default 250) / SOL price (rounded up to 0.001 SOL) and shown with its USD value; you can set your own with
// MAX_FEE_LAMPORTS=<number>. The typed confirmation contains the number, so you cannot confirm a value you did not read.
// Env: MAX_FEE_USD (default 250), MAX_FEE_LAMPORTS, SOL_USD_PRICE, TREASURY_MIN_LAMPORTS (default 10000000 = 0.01 SOL), PRIORITY_MICROLAMPORTS (default 5000), RPC_URL.
import fs from "node:fs";
import path from "node:path";
import { assertMainnetRpc, dirs, die, ok, say, info, warn, run, readPubkeys, readProgramIds, readKeypairFile, maskUrl, rpcUrlFromEnv, getSolUsd, proposeMaxFee, checkMaxFee, solStr, usdStr,
  CLUSTER_TAG_MAINNET, USDC_MAINNET, PROGRAMS, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, BPF_LOADER_UPGRADEABLE, REPO_ROOT, explorerTx, explorerAddr, typedConfirm, CONFIRM,
  priorityFromEnv, parseProgramData, programDataAddress, configPda, decodeConfig, ataAddress, forbiddenKeys, assertDistinctAndFresh, writeJson, getAccount } from "./_mainnet.mjs";
import { web3, spl, connect, keypairFromBytes, disc, sendTx, PublicKey, SystemProgram, TransactionInstruction } from "./_msdk.mjs";

await run(async () => {
  const { cfg, work } = dirs();
  say("1/7 Inputs and mainnet check");
  info(`RPC: ${maskUrl(rpcUrlFromEnv())}`);
  await assertMainnetRpc();
  ok("RPC is mainnet-beta");
  const pub = readPubkeys(cfg), ids = readProgramIds();
  const deployer = keypairFromBytes(readKeypairFile(path.join(cfg, "deployer.json")));
  if (deployer.publicKey.toBase58() !== pub.deployer) die("deployer.json does not match pubkeys.json");
  assertDistinctAndFresh({ deployer: pub.deployer, "fee signer": pub.feeSigner, treasury: pub.treasury, ...Object.fromEntries(PROGRAMS.map((p) => [p, ids[p]])) }, forbiddenKeys());
  const treasury = new PublicKey(pub.treasury), feeSigner = new PublicKey(pub.feeSigner);
  for (const [name, k] of [["treasury", pub.treasury], ["fee signer", pub.feeSigner]]) {
    if ([SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, BPF_LOADER_UPGRADEABLE].includes(k)) die(`${name} is a program id`);
  }
  ok(`deployer ${pub.deployer}`); ok(`treasury ${pub.treasury}`); ok(`fee signer ${pub.feeSigner}`);
  for (const p of PROGRAMS) ok(`${p} ${ids[p]}`);
  // The escrow has TREASURY / FEE_SIGNER compiled in: the build workspace must hold exactly these keys and tag 2.
  const { execFileSync } = await import("node:child_process");
  try { execFileSync("node", [path.join(path.dirname(new URL(import.meta.url).pathname), "gen-constants-mainnet.mjs"), "verify", path.join(work, "programs/bull_escrow/src/constants.rs"), pub.treasury, pub.feeSigner, "mainnet-beta"], { stdio: "pipe" }); ok("bull_escrow constants.rs (deploy workspace) == treasury / fee signer / tag 2"); }
  catch { die("the deploy workspace constants.rs does not match pubkeys.json / tag 2", "run 02-configure.sh, 03-build.sh and 05-deploy.sh again"); }
  const conn = connect();
  { const ti = await conn.getAccountInfo(treasury, "confirmed"); if (ti && !ti.owner.equals(SystemProgram.programId)) die(`treasury exists but is owned by ${ti.owner.toBase58()}, not the System program`, "this cannot be fixed after initialize_config"); }

  say("2/7 Programs are on mainnet and the deployer is their upgrade authority");
  for (const p of PROGRAMS) {
    const ai = await getAccount(ids[p]);
    if (!ai || !ai.executable) die(`${p} (${ids[p]}) is not a deployed program`, "run 05-deploy.sh");
    if (ai.owner !== BPF_LOADER_UPGRADEABLE) die(`${p} is not owned by the upgradeable loader`);
    const pd = await getAccount(programDataAddress(ids[p]));
    if (!pd) die(`${p}: ProgramData account missing`);
    const meta = parseProgramData(pd.data);
    if (!meta.authority) die(`${p}: the program is FINAL (no upgrade authority): initialize_config can never be called`);
    if (meta.authority !== pub.deployer) die(`${p}: upgrade authority is ${meta.authority}, not the deployer`, "initialize_config must be signed by the upgrade authority. If it already moved to Squads, the init has to be a Squads transaction (docs/LAUNCH-SOLANA-MAINNET.md, 'init after handover').");
    ok(`${p}: upgradeable, authority = deployer`);
  }

  say("3/7 USDC mint and treasury token account (read-only checks)");
  const solcfg = fs.readFileSync(path.join(REPO_ROOT, "lib/solcfg.ts"), "utf8");
  const m = solcfg.match(/"mainnet-beta":\s*\{\s*mint:\s*"([1-9A-HJ-NP-Za-km-z]{32,44})"/);
  if (!m || m[1] !== USDC_MAINNET) die(`lib/solcfg.ts mainnet USDC mint (${m && m[1]}) differs from the kit's ${USDC_MAINNET}`, "re-verify the mint with Claude before continuing");
  const mintInfo = await conn.getAccountInfo(new PublicKey(USDC_MAINNET), "confirmed");
  if (!mintInfo) die("USDC mint account not found on mainnet");
  if (!mintInfo.owner.equals(spl.TOKEN_PROGRAM_ID)) die(`USDC mint is owned by ${mintInfo.owner.toBase58()}, not the classic Token program`);
  const mint = await spl.getMint(conn, new PublicKey(USDC_MAINNET), "confirmed", spl.TOKEN_PROGRAM_ID);
  if (mint.decimals !== 6) die(`USDC mint has ${mint.decimals} decimals, expected 6`);
  ok(`USDC mint ${USDC_MAINNET}: classic Token program, 6 decimals, supply ${mint.supply}`);
  const offCurve = !PublicKey.isOnCurve(treasury.toBytes());
  const treasuryAta = spl.getAssociatedTokenAddressSync(new PublicKey(USDC_MAINNET), treasury, offCurve, spl.TOKEN_PROGRAM_ID, spl.ASSOCIATED_TOKEN_PROGRAM_ID);
  if (treasuryAta.toBase58() !== ataAddress(pub.treasury, USDC_MAINNET)) die("treasury ATA differs between web3.js and the kit's own derivation: stopping");
  const TREASURY_MIN = BigInt(process.env.TREASURY_MIN_LAMPORTS || "10000000");
  const treasuryBal = BigInt(await conn.getBalance(treasury, "confirmed"));
  const ataInfo = await conn.getAccountInfo(treasuryAta, "confirmed");
  info(`treasury balance ${solStr(treasuryBal)}; USDC token account ${ataInfo ? "exists" : "will be created (paid by the deployer)"}`);

  say("4/7 max_fee_lamports (IMMUTABLE)");
  const price = await getSolUsd();
  let maxFee;
  if (process.env.MAX_FEE_LAMPORTS) {
    if (!/^\d+$/.test(process.env.MAX_FEE_LAMPORTS)) die("MAX_FEE_LAMPORTS must be a whole number");
    maxFee = checkMaxFee(BigInt(process.env.MAX_FEE_LAMPORTS)); info("MAX_FEE_LAMPORTS supplied by you");
  } else {
    const usd = Number(process.env.MAX_FEE_USD || "250");
    if (!Number.isFinite(usd) || usd <= 0) die("MAX_FEE_USD must be a positive number");
    maxFee = checkMaxFee(proposeMaxFee(usd, price.price)); info(`proposal: MAX_FEE_USD ${usd} / SOL ${price.price} (${price.source}), rounded up to 0.001 SOL`);
  }
  console.log(`   max_fee_lamports = ${maxFee}  (${solStr(maxFee)}, about ${usdStr(maxFee, price.price)} at today's price)`);
  console.log("   It caps the native SOL fee of ONE agreement or stream, whatever the fee signer signs. It can never be changed for these program ids.");
  console.log("   The cap is fixed in SOL. If SOL falls a lot, its USD value falls too and a normal USD-priced fee may no longer fit under it; if SOL rises, normal USD fees still fit. Choose it consciously.");

  const configs = {}, txs = {};
  const u64 = (n) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(n); return b; };
  const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n); return b; };
  const todo = [];
  for (const p of ["bull_agreement", "bull_stream"]) {
    const programId = new PublicKey(ids[p]), config = new PublicKey(configPda(ids[p]));
    const existing = await conn.getAccountInfo(config, "confirmed");
    if (existing) {
      if (!existing.owner.equals(programId)) die(`${p}: config PDA is owned by someone else`);
      const c = decodeConfig(existing.data);
      const same = c.treasury === pub.treasury && c.feeSigner === pub.feeSigner && c.clusterTag === CLUSTER_TAG_MAINNET;
      if (!same) die(`${p}: a config already exists with DIFFERENT values (treasury ${c.treasury}, signer ${c.feeSigner}, cluster ${c.clusterTag}). It is immutable.`, "on mainnet this means new program keypairs and a fresh deploy: ask Claude first, do not improvise");
      if (c.maxFeeLamports !== maxFee) warn(`${p}: existing max_fee_lamports is ${c.maxFeeLamports}, not ${maxFee} (kept: immutable)`);
      ok(`${p}: config already initialised with the expected treasury / signer / tag 2`);
      configs[p] = { pda: config.toBase58(), maxFeeLamports: c.maxFeeLamports.toString(), clusterTag: c.clusterTag, txSig: null };
    } else todo.push(p);
  }
  const needSetup = treasuryBal < TREASURY_MIN || !ataInfo;
  if (todo.length || needSetup) {
    say("5/7 Confirmation (IRREVERSIBLE: the config of each program can never be changed)");
    console.log(`   programs to initialise: ${todo.join(", ") || "none"}`);
    console.log(`   treasury  ${pub.treasury}\n   fee signer ${pub.feeSigner}\n   cluster tag ${CLUSTER_TAG_MAINNET} (mainnet-beta)\n   max_fee_lamports ${maxFee} (about ${usdStr(maxFee, price.price)})`);
    if (needSetup) console.log(`   also: ${treasuryBal < TREASURY_MIN ? `send ${solStr(TREASURY_MIN - treasuryBal)} from the deployer to the treasury; ` : ""}${ataInfo ? "" : "create the treasury USDC token account"}`);
    await typedConfirm(CONFIRM.init(maxFee));
  } else say("5/7 Nothing to send (everything already initialised)");

  const prio = priorityFromEnv();
  const setupIxs = [];
  if (treasuryBal < TREASURY_MIN) setupIxs.push(SystemProgram.transfer({ fromPubkey: deployer.publicKey, toPubkey: treasury, lamports: Number(TREASURY_MIN - treasuryBal) }));
  if (!ataInfo) setupIxs.push(spl.createAssociatedTokenAccountIdempotentInstruction(deployer.publicKey, treasuryAta, treasury, new PublicKey(USDC_MAINNET), spl.TOKEN_PROGRAM_ID, spl.ASSOCIATED_TOKEN_PROGRAM_ID));
  if (setupIxs.length) { txs.treasurySetup = await sendTx(conn, setupIxs, [deployer], { label: "treasury setup", priority: prio }); ok(`treasury funded / token account created ${explorerTx(txs.treasurySetup)}`); }
  const acc = await spl.getAccount(conn, treasuryAta, "confirmed", spl.TOKEN_PROGRAM_ID);
  if (!acc.owner.equals(treasury) || !acc.mint.equals(new PublicKey(USDC_MAINNET))) die("treasury token account has the wrong owner or mint");
  if (BigInt(await conn.getBalance(treasury, "confirmed")) < TREASURY_MIN) die("treasury balance still below the minimum");
  ok(`treasury USDC account ${treasuryAta.toBase58()} verified (owner, mint)`);

  say("6/7 initialize_config");
  for (const p of todo) {
    const programId = new PublicKey(ids[p]), config = new PublicKey(configPda(ids[p]));
    const data = Buffer.concat([disc("initialize_config"), treasury.toBuffer(), feeSigner.toBuffer(), u64(maxFee), u32(CLUSTER_TAG_MAINNET)]);
    const ix = new TransactionInstruction({ programId, data, keys: [
      { pubkey: deployer.publicKey, isSigner: true, isWritable: true }, { pubkey: config, isSigner: false, isWritable: true },
      { pubkey: programId, isSigner: false, isWritable: false }, { pubkey: new PublicKey(programDataAddress(ids[p])), isSigner: false, isWritable: false },
      { pubkey: SystemProgram.programId, isSigner: false, isWritable: false } ] });
    const sig = await sendTx(conn, [ix], [deployer], { label: `${p}.initialize_config`, priority: prio });
    const after = await conn.getAccountInfo(config, "confirmed");
    if (!after) die(`${p}: config account missing after initialize_config`);
    const c = decodeConfig(after.data);
    if (!(c.treasury === pub.treasury && c.feeSigner === pub.feeSigner && c.maxFeeLamports === maxFee && c.clusterTag === CLUSTER_TAG_MAINNET)) die(`${p}: stored config differs from what was sent`);
    ok(`${p}: initialised (max fee ${maxFee} lamports, cluster mainnet-beta=${CLUSTER_TAG_MAINNET}) ${explorerTx(sig)}`);
    txs[`${p}.initialize_config`] = sig;
    configs[p] = { pda: config.toBase58(), maxFeeLamports: c.maxFeeLamports.toString(), clusterTag: c.clusterTag, txSig: sig };
  }

  say("7/7 Summary (PUBLIC data only)");
  const soHashes = {};
  try { for (const line of fs.readFileSync(path.join(work, ".bull-built"), "utf8").trim().split("\n")) { const [h, f] = line.trim().split(/\s+/); soHashes[f.replace(/\.so$/, "")] = h; } } catch { warn("no .bull-built file; hashes left out of the summary"); }
  const summary = {
    cluster: "mainnet-beta", writtenAt: new Date().toISOString(),
    programIds: { escrow: ids.bull_escrow, agreement: ids.bull_agreement, stream: ids.bull_stream },
    upgradeAuthority: pub.deployer, treasury: pub.treasury, feeSigner: pub.feeSigner, usdcMainnetMint: USDC_MAINNET, treasuryUsdcAta: treasuryAta.toBase58(),
    maxFeeLamports: Object.values(configs)[0] ? Object.values(configs)[0].maxFeeLamports : maxFee.toString(), clusterTag: CLUSTER_TAG_MAINNET,
    configs, soSha256: soHashes, transactions: txs, links: Object.fromEntries(Object.entries(ids).map(([k, v]) => [k, explorerAddr(v)])),
    status: "mainnet deployed, NOT live on the website until the owner flips it (docs/LAUNCH-SOLANA-MAINNET.md)",
  };
  const out = path.join(cfg, "mainnet-summary.json");
  writeJson(out, summary, 0o600);
  console.log(JSON.stringify(summary, null, 2));
  ok(`saved ${out}`);
  console.log(`\nNext: node ${path.dirname(new URL(import.meta.url).pathname)}/07-export-ids.mjs   (read-only re-check; prints the lib/solcfg.ts block)`);
});
