#!/usr/bin/env node
// Prints the SOL needed to deploy the given .so files as upgradeable programs. Uses the RPC (getMinimumBalanceForRentExemption), no dependency.
//   estimate-rent.mjs file1.so file2.so ...   -> prints a table and, on the LAST line, the required lamports (number only)
// Model (from the solana CLI source, cli/src/program.rs: max_len defaults to the program length, rent from UpgradeableLoaderState::size_of_programdata):
//   ProgramData account  = 45 + len bytes (metadata 45)      -> kept forever (rent exempt)
//   Program account      = 36 bytes                          -> kept forever
//   Buffer account       = 37 + len bytes (metadata 37)      -> temporary, refunded when the deploy finishes
//   Peak need while deploying one program = buffer + programdata + program; the programs are deployed one after the other.
// Plus a safety margin for transaction fees (default 0.2 SOL). UNVERIFIED against a real deploy: the first real run shows the true number.
import fs from "node:fs";
import { rpc, die, solStr } from "./_common.mjs";

const files = process.argv.slice(2);
if (!files.length) die("usage: estimate-rent.mjs <program.so> ...");
const rent = async (n) => BigInt(await rpc("getMinimumBalanceForRentExemption", [n]));
let kept = 0n, peakExtra = 0n;
const rows = [];
for (const f of files) {
  if (!fs.existsSync(f)) die(`missing ${f}`);
  const len = fs.statSync(f).size;
  const pd = await rent(45 + len), prog = await rent(36), buf = await rent(37 + len);
  kept += pd + prog;
  if (buf > peakExtra) peakExtra = buf;
  rows.push(`  ${f.split("/").pop().padEnd(22)} ${String(len).padStart(8)} bytes  programdata ${solStr(pd)}  program ${solStr(prog)}  buffer(temp) ${solStr(buf)}`);
}
const margin = BigInt(process.env.FEE_MARGIN_LAMPORTS || 200_000_000);
const need = kept + peakExtra + margin;
console.log(rows.join("\n"));
console.log(`  stays locked as rent (all programs):   ${solStr(kept)}`);
console.log(`  temporary extra while deploying:       ${solStr(peakExtra)}`);
console.log(`  fee margin:                            ${solStr(margin)}`);
console.log(`  REQUIRED in the deployer wallet:       ${solStr(need)}`);
console.log(need.toString());
