#!/usr/bin/env node
// 10 - BURN the upgrade authority: `solana program set-upgrade-authority <id> --final`. IRREVERSIBLE. The three programs become immutable FOREVER.
// This script only works while the DEPLOYER key still holds the authority. If the authority is in your Squads vault, making a program final is a Squads proposal instead
// (docs/LAUNCH-SOLANA-MAINNET.md, "Burn the authority"): the same irreversibility applies.
// What "final" means for Timotheia, spelled out (read it, the script prints it again):
//   * no bug fix, no security patch, no upgrade of any of the three programs, ever (a fix means NEW program ids, a new Config and a migration of every user);
//   * bull_escrow has the treasury, the fee signer and the cluster tag COMPILED IN: a leaked or lost fee-signer key can then never be replaced for that program id;
//   * the Config accounts of agreement and stream are already immutable; nothing could be re-initialised;
//   * accounts cannot be migrated to a new layout; a program that is final cannot be extended;
//   * a burned authority removes the only way to fix a program: the only safety net.
// Rails: all three programs must be initialised and smoke-tested, and held by the deployer; two different typed phrases with a 60 second wait in between (Ctrl-C aborts);
// each program is verified (authority = NONE) after its transfer. No environment variable skips any of it.
import path from "node:path";
import { spawnSync } from "node:child_process";
import { assertMainnetRpc, dirs, die, run, say, ok, info, warn, maskUrl, rpcUrlFromEnv, readPubkeys, readProgramIds, typedConfirm, CONFIRM, getAccount, inspectProgram, latestSmokePass, PROGRAMS, configPda, writeJson, sleep } from "./_mainnet.mjs";

await run(async () => {
  const { cfg } = dirs();
  say("1/5 Inputs and mainnet check");
  info(`RPC: ${maskUrl(rpcUrlFromEnv())}`);
  await assertMainnetRpc(); ok("RPC is mainnet-beta");
  const pub = readPubkeys(cfg), ids = readProgramIds();
  const progIds = { escrow: ids.bull_escrow, agreement: ids.bull_agreement, stream: ids.bull_stream };

  say("2/5 Preconditions");
  for (const p of ["bull_agreement", "bull_stream"]) if (!(await getAccount(configPda(ids[p])))) die(`${p} has no config yet`, "run 06-init.mjs FIRST: after the authority is burned initialize_config can never be called");
  ok("agreement and stream configs exist");
  const smoke = latestSmokePass(cfg, progIds);
  if (!smoke) die("no PASSED mainnet smoke test for these program ids", "run 08-smoke.mjs first");
  ok(`smoke test PASSED (${smoke})`);
  const todo = [];
  for (const p of PROGRAMS) {
    const r = await inspectProgram(ids[p]);
    if (r.authority === null) { ok(`${p}: already final`); continue; }
    if (r.authority !== pub.deployer) die(`${p}: the upgrade authority is ${r.authority}, not the deployer`, "this script cannot sign for a Squads vault. Make the program final with a Squads proposal (docs/LAUNCH-SOLANA-MAINNET.md).");
    todo.push(p);
  }
  if (!todo.length) { ok("all three programs are already final. Nothing to do."); return; }

  say("3/5 READ THIS: what burning the authority means");
  console.log(`
   After this step the programs ${todo.join(", ")} can NEVER be changed again. By anyone. Not by you, not by Claude, not by Squads.
     - A bug or an exploit found later cannot be fixed in place. The only remedy is new program ids, a new deployment and moving every user.
     - bull_escrow has the treasury and the fee signer compiled in. If the fee-signer key leaks or is lost, that program id can never rotate it.
     - The code has NOT been externally audited. The authority is the only safety net you have.
   The alternative, keeping the authority in the Squads multisig (with a timelock), keeps a fix possible and is what this kit recommends until an audit and a track record exist.
   There is no undo.`);
  await typedConfirm(CONFIRM.burn1);
  console.log("\n   Waiting 60 seconds. Press Ctrl-C now if you are not 100% sure.");
  for (let i = 60; i > 0; i -= 10) { process.stdout.write(`   ${i}s `); await sleep(10_000); }
  console.log("");
  await typedConfirm(CONFIRM.burn2);

  say("4/5 solana program set-upgrade-authority --final (one program at a time, verified after each)");
  const rpcUrl = rpcUrlFromEnv(), kp = path.join(cfg, "deployer.json");
  for (const p of todo) {
    console.log(`\n -- ${p} (${ids[p]})`);
    const r = spawnSync("solana", ["program", "set-upgrade-authority", ids[p], "--final", "--upgrade-authority", kp, "--keypair", kp, "--url", rpcUrl], { stdio: "inherit" });
    if (r.error || r.status !== 0) die(`solana program set-upgrade-authority --final failed for ${p}`, "read the message above; programs already made final stay final");
    const after = await inspectProgram(ids[p]);
    if (after.authority !== null) die(`${p}: still has an upgrade authority (${after.authority})`, "STOP. Send this output to Claude.");
    ok(`${p}: FINAL (upgrade authority removed)`);
  }

  say("5/5 Record");
  writeJson(path.join(cfg, "mainnet-final.json"), { writtenAt: new Date().toISOString(), programs: progIds, note: "upgrade authority burned, programs immutable" }, 0o600);
  warn("the programs are immutable now. Update docs and wording only with the owner's OK.");
});
