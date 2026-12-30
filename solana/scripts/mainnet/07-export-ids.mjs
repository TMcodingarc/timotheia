#!/usr/bin/env node
// 07 - READ-ONLY re-check of the mainnet deployment and the block Claude pastes into lib/solcfg.ts (the SOL mainnet block). Sends nothing, needs no npm packages. Safe to run any time
// (after 05, 06, 08 and 09 to see how the state changed). Nothing here edits the repo and nothing enables Solana: the site stays OFF until the owner says go (docs/LAUNCH-SOLANA-MAINNET.md).
import fs from "node:fs";
import path from "node:path";
import { assertMainnetRpc, dirs, die, ok, info, warn, say, run, readPubkeys, readProgramIds, maskUrl, rpcUrlFromEnv, inspectProgram, getAccount, decodeConfig, configPda, ataAddress,
  CLUSTER_TAG_MAINNET, USDC_MAINNET, PROGRAMS, TOKEN_PROGRAM, explorerAddr } from "./_mainnet.mjs";

await run(async () => {
  const { cfg, work } = dirs();
  say("Re-check on mainnet-beta");
  info(`RPC: ${maskUrl(rpcUrlFromEnv())}`);
  await assertMainnetRpc(); ok("RPC is mainnet-beta");
  const pub = readPubkeys(cfg), ids = readProgramIds();
  const summaryFile = path.join(cfg, "mainnet-summary.json");
  if (!fs.existsSync(summaryFile)) die("no mainnet-summary.json", "run 06-init.mjs first");
  const s = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
  if (s.cluster !== "mainnet-beta") die("mainnet-summary.json is not a mainnet-beta summary");
  const same = s.programIds.escrow === ids.bull_escrow && s.programIds.agreement === ids.bull_agreement && s.programIds.stream === ids.bull_stream && s.treasury === pub.treasury && s.feeSigner === pub.feeSigner;
  if (!same) die("mainnet-summary.json differs from the key files", "run 06-init.mjs again");

  const authorities = {};
  for (const p of PROGRAMS) {
    const so = path.join(work, "target", "deploy", `${p}.so`);
    const r = await inspectProgram(ids[p], fs.existsSync(so) ? so : null);
    authorities[p] = r.authority;
    if (r.bytes) { if (!r.bytes.ok) die(`${p}: ${r.bytes.reason}`, "do not go live; send this output to Claude"); ok(`${p} executable; bytes identical to the local build (sha256 ${r.localSha256.slice(0, 16)}...)`); }
    else { ok(`${p} executable`); warn(`${p}: local .so not found in the workspace, byte comparison skipped`); }
  }
  const uniq = new Set(Object.values(authorities));
  if (uniq.size !== 1) warn(`the three programs have DIFFERENT upgrade authorities: ${JSON.stringify(authorities)}`);
  const auth = Object.values(authorities)[0];
  const who = auth === null ? "NONE: FINAL / IMMUTABLE (cannot be upgraded or fixed, ever)" : auth === pub.deployer ? "the DEPLOYER key (laptop key; hand it over to Squads, step 09)" : `${auth} (not the deployer: should be your Squads vault)`;
  ok(`upgrade authority: ${who}`);

  for (const p of ["bull_agreement", "bull_stream"]) {
    const a = await getAccount(configPda(ids[p]));
    if (!a) die(`${p} config ${configPda(ids[p])} missing`, "run 06-init.mjs");
    const c = decodeConfig(a.data);
    if (a.owner !== ids[p]) die(`${p} config is not owned by the program`);
    if (c.treasury !== pub.treasury || c.feeSigner !== pub.feeSigner || c.clusterTag !== CLUSTER_TAG_MAINNET) die(`${p} config differs from the expected treasury / signer / tag 2`);
    ok(`${p} config: treasury, fee signer, cluster tag 2, max fee ${c.maxFeeLamports} lamports`);
  }
  const ata = ataAddress(pub.treasury, USDC_MAINNET);
  const ataAcc = await getAccount(ata);
  if (!ataAcc || ataAcc.owner !== TOKEN_PROGRAM) die(`treasury USDC token account ${ata} missing`, "run 06-init.mjs");
  ok(`treasury USDC token account ${ata} exists`);

  const maxFee = s.maxFeeLamports;
  console.log(`
=========================== COPY EVERYTHING BELOW AND SEND IT TO CLAUDE (public values only) ===========================
cluster: mainnet-beta   (NOT live on the website)
upgrade authority: ${who}

lib/solcfg.ts: the \`SOL\` block (Claude pastes it ONLY at the go-live flip, after the owner's explicit OK; this switches the Solana routes on):

export const SOL: SolCfg = {
  cluster: "mainnet-beta",
  programIds: { escrow: "${ids.bull_escrow}", agreement: "${ids.bull_agreement}", stream: "${ids.bull_stream}" },
  treasury: "${pub.treasury}",
  feeSigner: "${pub.feeSigner}",
  maxFeeLamports: "${maxFee}",
};

other values:
  usdc mainnet mint (already in solcfg): ${USDC_MAINNET}
  treasury USDC token account: ${ata}
  cluster tag: 2 (mainnet-beta)

JSON:
${JSON.stringify({ cluster: "mainnet-beta", programIds: s.programIds, treasury: pub.treasury, feeSigner: pub.feeSigner, upgradeAuthority: auth, usdcMint: USDC_MAINNET, treasuryUsdcAta: ata, maxFeeLamports: maxFee, clusterTag: 2 }, null, 2)}

Explorer:
  escrow    ${explorerAddr(ids.bull_escrow)}
  agreement ${explorerAddr(ids.bull_agreement)}
  stream    ${explorerAddr(ids.bull_stream)}
=========================================================================================================================
`);
});
