#!/usr/bin/env node
// 07 - Prints the PUBLIC values Claude needs for lib/solcfg.ts (program ids, treasury, fee signer) after re-checking them on devnet.
// Nothing here edits the repo and nothing enables Solana: Claude pastes the block, and the site keeps Solana OFF until the owner agrees.
// Uses node core + fetch only (no npm packages needed).
import fs from "node:fs";
import path from "node:path";
import { CFG_DIR, CLUSTER, IS_LOCAL, PROGRAMS, assertClusterRpc, die, ok, rpc, say, readPubkeys, readProgramIds } from "./_common.mjs";

say(`Re-check on ${CLUSTER}`);
await assertClusterRpc();
const pub = readPubkeys(), ids = readProgramIds();
const summaryFile = path.join(CFG_DIR, `${CLUSTER}-summary.json`);
if (!fs.existsSync(summaryFile)) die(`no ${CLUSTER}-summary.json`, "run 05-init.mjs first");
const s = JSON.parse(fs.readFileSync(summaryFile, "utf8"));
const same = s.programIds.escrow === ids.bull_escrow && s.programIds.agreement === ids.bull_agreement && s.programIds.stream === ids.bull_stream && s.treasury === pub.treasury && s.feeSigner === pub.feeSigner;
if (!same) die(`${CLUSTER}-summary.json differs from the key files`, "run 05-init.mjs again");
for (const p of PROGRAMS) {
  const r = await rpc("getAccountInfo", [ids[p], { encoding: "base64", commitment: "confirmed" }]);
  if (!r.value || !r.value.executable) die(`${p} ${ids[p]} is not an executable program on ${CLUSTER}`);
  ok(`${p} executable on ${CLUSTER}`);
}
for (const [name, pda] of Object.entries(s.configs)) {
  const r = await rpc("getAccountInfo", [pda.pda, { encoding: "base64", commitment: "confirmed" }]);
  if (!r.value) die(`${name} config ${pda.pda} missing`);
  ok(`${name} config exists`);
}

if (IS_LOCAL) {
  console.log(`
=========================== LOCAL REHEARSAL RESULT (throw-away values, public only) ===========================
cluster: localnet (tag 3). These ids and keys exist ONLY on your local validator. Do NOT put them into lib/solcfg.ts, do NOT use them on devnet or mainnet.
  escrow    ${ids.bull_escrow}
  agreement ${ids.bull_agreement}
  stream    ${ids.bull_stream}
  treasury  ${pub.treasury}
  feeSigner ${pub.feeSigner}
  local test mint ${s.usdcTestMint}
Rehearsal complete: the kit ran end to end on this machine. Next: the real devnet run (steps 01 to 07 without TIMOTHEIA_CLUSTER).
===============================================================================================================
`);
  process.exit(0);
}

console.log(`
=========================== COPY EVERYTHING BELOW AND SEND IT TO CLAUDE (public values only) ===========================
cluster: devnet   (NOT live on the website)

lib/solcfg.ts values:
  programIds: { escrow: "${ids.bull_escrow}", agreement: "${ids.bull_agreement}", stream: "${ids.bull_stream}" },
  treasury: "${pub.treasury}",
  feeSigner: "${pub.feeSigner}",
  usdc devnet mint (already in solcfg): ${s.usdcDevnetMint}
  treasury USDC token account: ${s.treasuryUsdcAta}
  upgrade authority: ${pub.deployer}
  max_fee_lamports (immutable): ${s.maxFeeLamports}

JSON:
${JSON.stringify({ cluster: "devnet", programIds: s.programIds, treasury: pub.treasury, feeSigner: pub.feeSigner, upgradeAuthority: pub.deployer, usdcMint: s.usdcDevnetMint, treasuryUsdcAta: s.treasuryUsdcAta, maxFeeLamports: s.maxFeeLamports }, null, 2)}

Explorer:
  escrow    https://explorer.solana.com/address/${ids.bull_escrow}?cluster=devnet
  agreement https://explorer.solana.com/address/${ids.bull_agreement}?cluster=devnet
  stream    https://explorer.solana.com/address/${ids.bull_stream}?cluster=devnet
=========================================================================================================================
`);
