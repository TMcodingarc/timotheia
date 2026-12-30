#!/usr/bin/env bash
# 03 - Build (MAINNET). Creates (once) the three NEW program keypairs (ids that exist on no other cluster), makes declare_id! match them IN THE WORKSPACE, runs `anchor build`
# WITHOUT the testing feature, checks .so sizes, scans bull_escrow.so for the PUBLIC test keys and records sha256 + tool versions + git commit.
# The program keypairs ARE the program ids: back up the folder. They are needed only for the FIRST deploy (05).
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_lib.sh"

need anchor "install anchor-cli 1.0.0 (https://www.anchor-lang.com/docs/installation)"; need cargo; need shasum; require_node
umask 077

say "0/6 Tool versions (recorded next to the hashes)"
VERS="anchor $(anchor --version 2>&1 | head -1) | solana $(solana --version 2>&1 | head -1) | cargo $(cargo --version 2>&1 | head -1)"
info "$VERS"
command -v cargo-build-sbf >/dev/null 2>&1 || die "cargo-build-sbf not found" "it ships with the Solana CLI; check PATH (export PATH=\"\$HOME/.local/share/solana/install/active_release/bin:\$PATH\")"

say "1/6 Workspace is configured for MAINNET and unchanged?"
[ -f "$WORK/.bull-configured" ] || die "workspace not configured" "run $MSCRIPT_DIR/02-configure.sh first"
[ "$(cat "$WORK/.bull-cluster" 2>/dev/null || true)" = "mainnet-beta" ] || die "the workspace was not configured by the mainnet kit" "run $MSCRIPT_DIR/02-configure.sh"
CONSTANTS="$WORK/programs/bull_escrow/src/constants.rs"
[ "$(shasum -a 256 "$CONSTANTS" | awk '{print $1}')" = "$(cat "$WORK/.bull-configured")" ] || die "constants.rs changed after 02-configure.sh" "run 02-configure.sh again"
TREASURY="$(mtool get treasury)"; FEE_SIGNER="$(mtool get feeSigner)"
node "$MSCRIPT_DIR/gen-constants-mainnet.mjs" verify "$CONSTANTS" "$TREASURY" "$FEE_SIGNER" mainnet-beta >/dev/null && ok "constants.rs holds the real treasury / fee signer / CLUSTER_MAINNET (tag 2)"

say "2/6 Program keypairs (created once in $KEYS_DIR, chmod 600; NEW keys, never the devnet ones)"
secure_dir "$CFG_DIR"; secure_dir "$KEYS_DIR"
for p in "${PROGRAMS[@]}"; do
  r="$(mtool gen-key "$KEYS_DIR/$p-keypair.json")"; ok "$p-keypair.json ${r%% *}"
  secure_file "$KEYS_DIR/$p-keypair.json"
done
mtool program-ids >/dev/null && ok "three distinct program ids, none used on devnet / local / tests"
mkdir -p "$WORK/target/deploy"
for p in "${PROGRAMS[@]}"; do cp "$KEYS_DIR/$p-keypair.json" "$WORK/target/deploy/$p-keypair.json"; chmod 600 "$WORK/target/deploy/$p-keypair.json"; done
ok "keypairs copied to the workspace target/deploy"

say "3/6 declare_id! and Anchor.toml in the workspace = the real program ids"
node "$SCRIPTS_DIR/sync-ids.mjs" "$WORK" "$KEYS_DIR" >/dev/null
while read -r p id; do
  grep -q "declare_id!(\"$id\");" "$WORK/programs/$p/src/lib.rs" || die "$p: declare_id! does not match the keypair"
done < <(mtool program-ids)
ok "declare_id! == keypair public key for all three"

say "4/6 anchor build (no testing feature; first build takes several minutes)"
rm -f "$WORK/target/deploy/"*.so
BUILD_ARGS=()
if [ -f "$REPO_SOLANA/Cargo.lock" ]; then
  cmp -s "$REPO_SOLANA/Cargo.lock" "$WORK/Cargo.lock" || die "workspace Cargo.lock differs from the committed solana/Cargo.lock" "run 02-configure.sh again"
  ok "committed Cargo.lock in use (cargo-build-sbf of this Solana version has no --locked flag: the build is checked afterwards that the lockfile did not change)"
else
  warn "NO committed solana/Cargo.lock: this build is not reproducible."
  confirm_typed "BUILD WITHOUT COMMITTED LOCKFILE"
fi
(cd "$WORK" && anchor build --no-idl ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"})
if [ -f "$REPO_SOLANA/Cargo.lock" ]; then cmp -s "$REPO_SOLANA/Cargo.lock" "$WORK/Cargo.lock" || die "the build changed Cargo.lock (a dependency moved): this binary is not reproducible" "do not deploy; send the output to Claude"; ok "Cargo.lock unchanged by the build"; fi
for p in "${PROGRAMS[@]}"; do [ -s "$WORK/target/deploy/$p.so" ] || die "$p.so was not produced" "scroll up for the first compiler error and send it to Claude"; done
ok "three .so files built"

say "5/6 Sizes and hashes"
LIMIT=$((10 * 1024 * 1024))
for p in "${PROGRAMS[@]}"; do
  so="$WORK/target/deploy/$p.so"; size="$(wc -c < "$so" | tr -d ' ')"
  printf '   %-16s %9s bytes  sha256 %s\n' "$p" "$size" "$(shasum -a 256 "$so" | awk '{print $1}')"
  [ "$size" -lt "$LIMIT" ] || die "$p.so is larger than 10 MiB"
  [ "$size" -gt 10000 ] || die "$p.so is suspiciously small ($size bytes)"
done

say "6/6 Key scan of bull_escrow.so (the PUBLIC test keys must not be inside)"
(cd "$WORK" && node tests/check-no-test-keys.cjs target/deploy/bull_escrow.so) || die "PUBLIC TEST KEYS are inside the release binary" "do not deploy. Send this output to Claude."
node --input-type=module -e '
import fs from "node:fs";
import { pubkeyBytes } from "'"$SCRIPTS_DIR"'/_b58.mjs";
const so = fs.readFileSync(process.argv[1]);
for (const [name, v] of [["TREASURY", process.argv[2]], ["FEE_SIGNER", process.argv[3]]]) {
  const hit = so.includes(pubkeyBytes(v));
  console.log(`  ${hit ? "OK  " : "WARN"} real ${name} bytes ${hit ? "found" : "NOT found"} in bull_escrow.so`);
}' "$WORK/target/deploy/bull_escrow.so" "$TREASURY" "$FEE_SIGNER"
info "(WARN 'NOT found' is not fatal: best effort scan. Step 05 compares the on-chain program with this file byte for byte.)"

( cd "$WORK/target/deploy" && shasum -a 256 bull_escrow.so bull_agreement.so bull_stream.so ) > "$WORK/.bull-built"
{ printf 'git_commit=%s\ntools=%s\nbuilt_at=%s\n' "$(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)" "$VERS" "$(date -u +%Y-%m-%dT%H:%M:%SZ)"; cat "$WORK/.bull-built"; } > "$CFG_DIR/mainnet-build-info.txt"
chmod 600 "$CFG_DIR/mainnet-build-info.txt"
printf '\nDONE. Program ids (PUBLIC; keypairs stay in %s):\n' "$KEYS_DIR"
mtool program-ids | while read -r p id; do printf '   %-16s %s\n' "$p" "$id"; done
cat <<TXT

Build record saved: $CFG_DIR/mainnet-build-info.txt (git commit, tool versions, sha256 of the three .so files). Publish the hashes with the launch.
Optional but advised before real money: a second independent rebuild on another machine from the same commit and a comparison of the three sha256 values.
BACK UP $CFG_DIR now (encrypted).
Next: node $MSCRIPT_DIR/04-estimate.mjs
TXT
