#!/usr/bin/env node
// 09 - Hand the UPGRADE AUTHORITY of the three programs from the deployer (a key file on your Mac) to YOUR Squads v4 multisig VAULT. Run it AFTER 06 (init) and 08 (smoke test).
// It does NOT burn anything: the multisig can still upgrade (with its threshold and optional timelock). Making the programs immutable is a separate, final step (10-burn-authority.mjs).
// Required env:  SQUADS_MULTISIG=<multisig account address as shown in the Squads app>   SQUADS_VAULT=<the vault address shown in the Squads app (vault index 0)>
// Rails: both addresses must be valid; the multisig account must exist on mainnet and be owned by the Squads v4 program; the vault must equal the PDA derived from the multisig
// (otherwise a second typed phrase is needed); the new authority must not be one of our own keys or a program; the smoke test must have PASSED; every program is verified after its transfer
// and the run stops at the first mismatch. Gate: typed confirmation containing the full vault address. No environment variable skips it.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertMainnetRpc, dirs, die, run, say, ok, info, warn, maskUrl, rpcUrlFromEnv, readPubkeys, readProgramIds, typedConfirm, CONFIRM, getAccount, inspectProgram, validateNewAuthority,
  latestSmokePass, parseSquadsMultisig, SQUADS_V4_PROGRAM, SYSTEM_PROGRAM, PROGRAMS, configPda, writeJson, explorerAddr, isValidPubkey } from "./_mainnet.mjs";

await run(async () => {
  const { cfg } = dirs();
  say("1/6 Inputs and mainnet check");
  info(`RPC: ${maskUrl(rpcUrlFromEnv())}`);
  await assertMainnetRpc(); ok("RPC is mainnet-beta");
  const multisig = process.env.SQUADS_MULTISIG || "", vault = process.env.SQUADS_VAULT || "";
  const vaultIndex = process.env.SQUADS_VAULT_INDEX ? Number(process.env.SQUADS_VAULT_INDEX) : 0;
  if (!Number.isInteger(vaultIndex) || vaultIndex < 0 || vaultIndex > 255) die("SQUADS_VAULT_INDEX must be 0 .. 255");
  if (!isValidPubkey(multisig) || !isValidPubkey(vault)) die("SQUADS_MULTISIG and SQUADS_VAULT are required (public addresses from the Squads app)", "run:  SQUADS_MULTISIG=<address> SQUADS_VAULT=<address> node 09-authority-squads.mjs   (see docs/LAUNCH-SOLANA-MAINNET.md, Squads steps)");
  const pub = readPubkeys(cfg), ids = readProgramIds();
  const progIds = { escrow: ids.bull_escrow, agreement: ids.bull_agreement, stream: ids.bull_stream };
  const { derived, derivationMatches } = validateNewAuthority({ newAuthority: vault, multisig, vaultIndex, pub, ids });
  ok("the new authority is none of our own keys or programs");

  say("2/6 Is it really a Squads v4 multisig?");
  const ms = await getAccount(multisig);
  if (!ms) die(`SQUADS_MULTISIG ${multisig} does not exist on mainnet`, "check the address in the Squads app (network: Solana mainnet)");
  if (ms.owner !== SQUADS_V4_PROGRAM) die(`SQUADS_MULTISIG is owned by ${ms.owner}, not by the Squads v4 program ${SQUADS_V4_PROGRAM}`, "you may have copied the vault or another account instead of the MULTISIG address, or used Squads v3");
  ok("the multisig account exists and is owned by the Squads v4 program");
  const parsed = parseSquadsMultisig(ms.data);
  if (parsed) {
    info(`members ${parsed.members}, threshold ${parsed.threshold}, time lock ${parsed.timeLock} s (layout read from memory: CHECK these three numbers in the Squads app yourself)`);
    if (parsed.threshold < 2) warn("threshold below 2: one key can upgrade the programs alone");
    if (parsed.timeLock === 0) warn("no time lock: an approved upgrade executes immediately (docs/LAUNCH-SOLANA-MAINNET.md explains the trade-off)");
    if (parsed.configAuthority !== SYSTEM_PROGRAM) warn(`this multisig has a CONFIG AUTHORITY (${parsed.configAuthority}): that key can change members, threshold and time lock alone. Prefer an autonomous multisig.`);
  } else warn("could not read threshold / time lock from the multisig account (layout not verified): check them in the Squads app before you confirm");
  const va = await getAccount(vault);
  if (va && va.owner !== SYSTEM_PROGRAM) die(`SQUADS_VAULT is owned by ${va.owner}, not the System program`, "the vault of a Squads multisig is a System-owned PDA");
  if (derivationMatches) ok(`SQUADS_VAULT equals the vault PDA derived from the multisig (index ${vaultIndex})`);
  else {
    warn(`SQUADS_VAULT ${vault} is NOT the vault PDA this kit derives from the multisig (${derived}, index ${vaultIndex}). Either the address is wrong, or the kit's derivation (written from memory) is.`);
    console.log("   Open the Squads app, find the vault address of THIS multisig (Home / Settings / vault index 0) and compare it character by character with SQUADS_VAULT.");
    await typedConfirm(CONFIRM.authorityDerivationOverride);
  }

  say("3/6 Preconditions: initialised, smoke test passed, current authority");
  for (const p of ["bull_agreement", "bull_stream"]) { if (!(await getAccount(configPda(ids[p])))) die(`${p} has no config yet`, "run 06-init.mjs before the handover (initialize_config needs the deployer as authority)"); }
  ok("agreement and stream configs exist");
  const smoke = latestSmokePass(cfg, progIds);
  if (!smoke) die("no PASSED mainnet smoke test for these program ids", "run 08-smoke.mjs first: you hand the programs over only after they were proven to work");
  ok(`smoke test PASSED (${smoke})`);
  const todo = [];
  for (const p of PROGRAMS) {
    const r = await inspectProgram(ids[p]);
    if (r.authority === vault) { ok(`${p}: already under the vault`); continue; }
    if (r.authority !== pub.deployer) die(`${p}: upgrade authority is ${r.authority || "NONE (final)"}, not the deployer: nothing to hand over`);
    todo.push(p);
  }

  say("4/6 Confirmation (hard to undo: only the multisig can take the programs back)");
  if (!todo.length) { ok("all three programs are already under the vault. Nothing to do."); return; }
  console.log(`   programs        ${todo.join(", ")}\n   from            ${pub.deployer}  (deployer key file)\n   to              ${vault}  (Squads vault, index ${vaultIndex})\n   multisig        ${multisig}`);
  console.log("   If this address is wrong or the multisig members lose their keys, nobody can ever upgrade or fix these programs again.");
  await typedConfirm(CONFIRM.authority(vault));

  say("5/6 solana program set-upgrade-authority (one program at a time, verified after each)");
  const rpcUrl = rpcUrlFromEnv(), kp = path.join(cfg, "deployer.json");
  for (const p of todo) {
    console.log(`\n -- ${p} (${ids[p]})`);
    const r = spawnSync("solana", ["program", "set-upgrade-authority", ids[p], "--new-upgrade-authority", vault, "--skip-new-upgrade-authority-signer-check", "--upgrade-authority", kp, "--keypair", kp, "--url", rpcUrl], { stdio: "inherit" });
    if (r.error || r.status !== 0) die(`solana program set-upgrade-authority failed for ${p}`, "nothing else was changed; read the message above, check `solana program show` and rerun (already transferred programs are skipped)");
    const after = await inspectProgram(ids[p]);
    if (after.authority !== vault) die(`${p}: after the transfer the authority is ${after.authority || "NONE"}, expected ${vault}`, "STOP. Send this output to Claude. The remaining programs were not touched.");
    ok(`${p}: upgrade authority is now the Squads vault`);
  }

  say("6/6 Record and next steps");
  writeJson(path.join(cfg, "mainnet-authority.json"), { writtenAt: new Date().toISOString(), multisig, vault, vaultIndex, programs: progIds, note: "public data" }, 0o600);
  for (const p of PROGRAMS) console.log(`   ${p.padEnd(16)} ${explorerAddr(ids[p])}`);
  console.log(`
Next (docs/LAUNCH-SOLANA-MAINNET.md, Squads steps):
  * In the Squads app, add the three programs (Programs tab) so the multisig sees them, and make a harmless first proposal (e.g. send 0.001 SOL from the vault to a member) to prove approving and executing works.
  * Run  node ${path.dirname(new URL(import.meta.url).pathname)}/07-export-ids.mjs  again: it must say the upgrade authority is the vault.
  * The deployer key is no longer an authority. Sweep its leftover SOL to your wallet when you like and keep the backup.`);
});
