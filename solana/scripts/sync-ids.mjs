#!/usr/bin/env node
// Makes the declare_id! of the three programs (and Anchor.toml [programs.localnet] / [programs.devnet]) equal to the real program keypairs,
// in the DEPLOY WORKSPACE copy only (never in the repo checkout). Reads only PUBLIC keys from the keypair files.
//   sync-ids.mjs <workspace> <keypairDir>
// Why not `anchor keys sync`: its only documented flag is `-p`; which Anchor.toml cluster section it edits was not verified. This is deterministic and re-checked.
import fs from "node:fs";
import path from "node:path";
import { die, PROGRAMS, pubkeyOfFile } from "./_common.mjs";

const [ws, kdir] = process.argv.slice(2);
if (!ws || !kdir) die("usage: sync-ids.mjs <workspace> <keypairDir>");
const ids = {};
for (const p of PROGRAMS) ids[p] = pubkeyOfFile(path.join(kdir, `${p}-keypair.json`));
if (new Set(Object.values(ids)).size !== 3) die("the three program keypairs are not distinct");

for (const p of PROGRAMS) {
  const f = path.join(ws, "programs", p, "src", "lib.rs");
  const s = fs.readFileSync(f, "utf8");
  const m = s.match(/declare_id!\("([1-9A-HJ-NP-Za-km-z]{32,44})"\);/g);
  if (!m || m.length !== 1) die(`${f}: expected exactly one declare_id!("...") line`);
  fs.writeFileSync(f, s.replace(/declare_id!\("[1-9A-HJ-NP-Za-km-z]{32,44}"\);/, `declare_id!("${ids[p]}");`));
  if (!fs.readFileSync(f, "utf8").includes(`declare_id!("${ids[p]}");`)) die(`${f}: write failed`);
}
const tomlFile = path.join(ws, "Anchor.toml");
let toml = fs.readFileSync(tomlFile, "utf8");
for (const section of ["programs.localnet", "programs.devnet"]) {
  const re = new RegExp(`(\\[${section.replace(".", "\\.")}\\][^\\[]*)`);
  const m = toml.match(re);
  if (!m) die(`Anchor.toml has no [${section}] section`);
  let body = m[1];
  for (const p of PROGRAMS) {
    const lineRe = new RegExp(`^${p} = "[^"]*"`, "m");
    if (!lineRe.test(body)) die(`Anchor.toml [${section}] has no ${p} line`);
    body = body.replace(lineRe, `${p} = "${ids[p]}"`);
  }
  toml = toml.replace(m[1], body);
}
fs.writeFileSync(tomlFile, toml);
for (const p of PROGRAMS) console.log(`${p} = ${ids[p]}`);
