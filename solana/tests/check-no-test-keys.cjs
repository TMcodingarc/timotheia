// Release gate for bull_escrow: fails (exit 1) if the compiled program contains the PUBLIC test fee signer or test treasury key bytes.
// Usage (from solana/): node tests/check-no-test-keys.cjs target/deploy/bull_escrow.so
// BEST EFFORT and UNVERIFIED: it only works if the compiler keeps the 32 key bytes contiguous in the binary. Calibrate it once: build WITH `--features testing`
// and run this script on that .so, it must report FOUND (exit 1). Only then does a clean result on the release build mean something. The primary guard is the
// cfg gate itself (tests/00-keys-and-layout.ts) plus `cargo tree -e features` showing no `testing` feature in the release build.
const fs = require("fs");
const { keys } = require("./gen-test-keys.cjs");
const file = process.argv[2];
if (!file) { console.error("usage: node tests/check-no-test-keys.cjs <program.so>"); process.exit(2); }
const so = fs.readFileSync(file);
let bad = 0;
for (const name of ["FEE_SIGNER", "TREASURY"]) {
  const found = so.includes(Buffer.from(keys[name]));
  console.log(`${name}: ${found ? "FOUND (test key is inside this binary)" : "not found"}`);
  if (found) bad++;
}
process.exit(bad ? 1 : 0);
