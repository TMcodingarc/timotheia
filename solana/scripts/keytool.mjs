#!/usr/bin/env node
// Small key utility used by the bash steps. Prints PUBLIC data only. Never prints, logs or returns secret bytes.
//   keytool.mjs pubkey <keyfile>            -> base58 public key of a solana-keygen keypair file
//   keytool.mjs check-fee-signer <keyfile>  -> validates the file is in a format lib/solquote.ts seedFromSecret() accepts (JSON array of 64 numbers, halves match), prints the public key
//   keytool.mjs validate-pubkey <string>    -> exit 0 if base58 of 32 bytes (not the all-zero key), else exit 1
//   keytool.mjs write-pubkeys <deployerFile> <feeSignerFile> <treasuryFileOrPubkey> -> writes $CFG_DIR/pubkeys.json (public data, chmod 644 is fine; we use 600 anyway)
//   keytool.mjs get <field>                 -> prints one field of pubkeys.json
import fs from "node:fs";
import path from "node:path";
import { CFG_DIR, CLUSTER, die, pubkeyOfFile } from "./_common.mjs";
import { pubkeyBytes } from "./_b58.mjs";

const [cmd, ...a] = process.argv.slice(2);
const isZero = (b) => b.every((x) => x === 0);
try {
  if (cmd === "pubkey" || cmd === "check-fee-signer") {
    if (!a[0]) die("usage: keytool.mjs " + cmd + " <keyfile>");
    console.log(pubkeyOfFile(a[0]));
  } else if (cmd === "validate-pubkey") {
    const b = pubkeyBytes(a[0] || "");
    process.exit(b && !isZero(b) ? 0 : 1);
  } else if (cmd === "write-pubkeys") {
    const [d, f, t] = a;
    const deployer = pubkeyOfFile(d), feeSigner = pubkeyOfFile(f);
    const treasury = fs.existsSync(t) ? pubkeyOfFile(t) : t;
    const tb = pubkeyBytes(treasury);
    if (!tb || isZero(tb)) die("treasury is not a valid public key");
    if (new Set([deployer, feeSigner, treasury]).size !== 3) die("deployer, fee signer and treasury must be three DIFFERENT keys");
    const out = path.join(CFG_DIR, "pubkeys.json");
    fs.writeFileSync(out, JSON.stringify({ cluster: CLUSTER, deployer, feeSigner, treasury }, null, 2) + "\n", { mode: 0o600 });
    fs.chmodSync(out, 0o600);
    console.log(out);
  } else if (cmd === "get") {
    const j = JSON.parse(fs.readFileSync(path.join(CFG_DIR, "pubkeys.json"), "utf8"));
    if (!(a[0] in j)) die(`no field ${a[0]}`);
    console.log(j[a[0]]);
  } else die("unknown command. See the header of keytool.mjs");
} catch (e) { die(e.message); }
