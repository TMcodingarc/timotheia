#!/usr/bin/env node
// Small utility used by the bash steps of the MAINNET kit. Prints PUBLIC data only. Never prints, logs or returns secret bytes.
//   mtool.mjs assert-rpc                         exit 0 only if RPC_URL is https and its genesis hash is mainnet-beta
//   mtool.mjs gen-key <file>                     creates a keypair file (mode 600, never overwrites), prints created|kept and the public key
//   mtool.mjs pubkey <file>                      public key of a keypair file
//   mtool.mjs write-pubkeys <treasuryPubkey>     validates deployer / fee signer / owner-supplied treasury (distinct, not devnet or test keys, treasury System-owned or absent on chain), writes pubkeys.json
//   mtool.mjs get <field>                        one field of pubkeys.json (deployer | feeSigner | treasury)
//   mtool.mjs program-ids                        "<name> <pubkey>" for the three program keypairs; refuses ids already used on devnet/local
//   mtool.mjs verify-program <id> <so> <authority|any>   on-chain program: executable, upgradeable, authority as expected, bytes identical to the local build
//   mtool.mjs program-state <id> <so>            prints "absent" | "same <authority|NONE>" | "differs <authority|NONE>" for a program id on mainnet
//   mtool.mjs confirm <phrase>                   typed confirmation in a real terminal (exit 0 only on an exact match)
//   mtool.mjs mask-url                           prints RPC_URL without path or key
import path from "node:path";
import fs from "node:fs";
import { assertMainnetRpc, assertDistinctAndFresh, die, run, ok, info, warn, dirs, generateKeypairFile, pubkeyOfFile, readPubkeys, writeJson, getAccount, rpcUrlFromEnv, maskUrl,
  isValidPubkey, inspectProgram, typedConfirm, PROGRAMS, SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, BPF_LOADER_UPGRADEABLE, SQUADS_V4_PROGRAM, forbiddenKeys } from "./_mainnet.mjs";

await run(async () => {
  const [cmd, ...a] = process.argv.slice(2);
  const { cfg, keys } = dirs();
  if (cmd === "assert-rpc") {
    await assertMainnetRpc();
    ok(`RPC ${maskUrl(rpcUrlFromEnv())} is https and its genesis hash is MAINNET-BETA`);
  } else if (cmd === "mask-url") {
    console.log(maskUrl(rpcUrlFromEnv()));
  } else if (cmd === "gen-key") {
    if (!a[0]) die("usage: mtool.mjs gen-key <file>");
    const r = generateKeypairFile(a[0]);
    console.log(`${r.created ? "created" : "kept"} ${r.pubkey}`);
  } else if (cmd === "pubkey") {
    if (!a[0]) die("usage: mtool.mjs pubkey <file>");
    console.log(pubkeyOfFile(a[0]));
  } else if (cmd === "write-pubkeys") {
    const treasury = a[0];
    if (!isValidPubkey(treasury || "")) die("the treasury must be a valid public key (YOUR wallet or multisig address, supplied by you; no key is generated for it)", "usage: TREASURY_PUBKEY=<address> 01-setup-wallets.sh");
    const deployer = pubkeyOfFile(path.join(cfg, "deployer.json")), feeSigner = pubkeyOfFile(path.join(cfg, "fee-signer.json"));
    assertDistinctAndFresh({ deployer, "fee signer": feeSigner, treasury });
    await assertMainnetRpc();
    const acc = await getAccount(treasury);
    if (acc && acc.owner !== SYSTEM_PROGRAM) die(`treasury ${treasury} exists on mainnet but is owned by ${acc.owner}, not the System program`, "use a plain wallet or a Squads VAULT address (System-owned); a token account / program account would break every native fee and cannot be fixed after initialize_config");
    if (acc && acc.executable) die("treasury is an executable account");
    for (const [name, k] of [["treasury", treasury]]) if ([SYSTEM_PROGRAM, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ATA_PROGRAM, BPF_LOADER_UPGRADEABLE, SQUADS_V4_PROGRAM].includes(k)) die(`${name} is a program id`);
    ok(acc ? "treasury exists on mainnet and is System-owned" : "treasury account does not exist yet (fine: step 06 funds it)");
    writeJson(path.join(cfg, "pubkeys.json"), { cluster: "mainnet-beta", deployer, feeSigner, treasury });
    console.log(path.join(cfg, "pubkeys.json"));
  } else if (cmd === "get") {
    const j = readPubkeys(cfg);
    if (!(a[0] in j)) die(`no field ${a[0]}`);
    console.log(j[a[0]]);
  } else if (cmd === "program-ids") {
    const forbidden = forbiddenKeys();
    const seen = new Set();
    for (const p of PROGRAMS) {
      const f = path.join(keys, `${p}-keypair.json`);
      if (!fs.existsSync(f)) die(`missing ${f}`);
      const id = pubkeyOfFile(f);
      if (forbidden.has(id)) die(`${p} program id ${id} is a ${forbidden.get(id)}: mainnet needs NEW program keypairs`);
      if (seen.has(id)) die("two program keypairs are identical");
      seen.add(id);
      console.log(`${p} ${id}`);
    }
  } else if (cmd === "verify-program") {
    const [id, so, auth] = a;
    if (!isValidPubkey(id || "") || !so || !auth) die("usage: mtool.mjs verify-program <programId> <file.so> <authorityPubkey|any>");
    await assertMainnetRpc();
    const r = await inspectProgram(id, so);
    info(`${id}: authority ${r.authority || "NONE (final / immutable)"}, program data ${r.dataLen} bytes, last deployed slot ${r.slot}`);
    if (auth !== "any") {
      if (!r.authority) die(`${id} is FINAL (no upgrade authority)`);
      if (r.authority !== auth) die(`${id}: upgrade authority is ${r.authority}, expected ${auth}`);
    }
    if (!r.bytes.ok) die(`${id}: ${r.bytes.reason}`, "do not continue; send the output to Claude");
    ok(`${id}: on chain, upgrade authority as expected, bytes identical to the local build (sha256 ${r.localSha256})`);
  } else if (cmd === "program-state") {
    const [id, so] = a;
    if (!isValidPubkey(id || "") || !so) die("usage: mtool.mjs program-state <programId> <file.so>");
    await assertMainnetRpc();
    const acc = await getAccount(id);
    if (!acc) { console.log("absent"); return; }
    const r = await inspectProgram(id, so);
    console.log(`${r.bytes.ok ? "same" : "differs"} ${r.authority || "NONE"}`);
  } else if (cmd === "confirm") {
    if (!a[0]) die("usage: mtool.mjs confirm <phrase>");
    await typedConfirm(a[0]);
    ok("confirmed by typing");
  } else die("unknown command. See the header of mtool.mjs");
});
