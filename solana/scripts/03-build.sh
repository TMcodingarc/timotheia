#!/usr/bin/env bash
# 03 - Build (DEVNET). Creates (once) and backs up the three program keypairs, makes declare_id! match them IN THE WORKSPACE, runs `anchor build`
# WITHOUT the testing feature, checks .so sizes and scans bull_escrow.so for the PUBLIC test keys. Idempotent: the program ids never change once created.
# Optional:  ./03-build.sh --calibrate   also builds bull_escrow WITH the testing feature into a separate folder to prove the key scanner really detects test keys.
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

CALIBRATE=0; [ "${1:-}" = "--calibrate" ] && CALIBRATE=1
need anchor "install anchor-cli 1.0.0 (https://www.anchor-lang.com/docs/installation)"; need solana-keygen; need cargo; need shasum; require_node
umask 077

say "0/6 Tool versions (for the report)"
info "anchor:  $(anchor --version 2>&1 | head -1)"
info "solana:  $(solana --version 2>&1 | head -1)"
info "cargo:   $(cargo --version 2>&1 | head -1)"
command -v cargo-build-sbf >/dev/null 2>&1 || die "cargo-build-sbf not found" "it ships with the Solana CLI; check PATH (export PATH=\"\$HOME/.local/share/solana/install/active_release/bin:\$PATH\")"

say "1/6 Workspace is configured?"
[ -f "$WORK/.bull-configured" ] || die "workspace not configured" "run ./02-configure.sh first"
CONSTANTS="$WORK/programs/bull_escrow/src/constants.rs"
[ "$(shasum -a 256 "$CONSTANTS" | awk '{print $1}')" = "$(cat "$WORK/.bull-configured")" ] || die "constants.rs changed after 02-configure.sh" "run ./02-configure.sh again"
TREASURY="$(keytool get treasury)"; FEE_SIGNER="$(keytool get feeSigner)"
node "$SCRIPT_DIR/gen-constants.mjs" verify "$CONSTANTS" "$TREASURY" "$FEE_SIGNER" "$CLUSTER" >/dev/null && ok "constants.rs holds the real treasury / fee signer / $CLUSTER tag"

say "2/6 Program keypairs (created once, backed up in $KEYS_DIR, chmod 600)"
secure_dir "$CFG_DIR"; secure_dir "$KEYS_DIR"
for p in "${PROGRAMS[@]}"; do
  f="$KEYS_DIR/$p-keypair.json"
  if [ -s "$f" ]; then ok "kept existing $p-keypair.json"; else
    solana-keygen new --no-bip39-passphrase --silent --outfile "$f" >/dev/null; ok "created $p-keypair.json"
  fi
  secure_file "$f"
done
mkdir -p "$WORK/target/deploy"
for p in "${PROGRAMS[@]}"; do cp "$KEYS_DIR/$p-keypair.json" "$WORK/target/deploy/$p-keypair.json"; chmod 600 "$WORK/target/deploy/$p-keypair.json"; done
ok "keypairs copied to the workspace target/deploy (real deploy uses these, not the placeholder ids)"

say "3/6 declare_id! and Anchor.toml in the workspace = the real program ids"
node "$SCRIPT_DIR/sync-ids.mjs" "$WORK" "$KEYS_DIR"
for p in "${PROGRAMS[@]}"; do
  id="$(solana-keygen pubkey "$KEYS_DIR/$p-keypair.json")"
  grep -q "declare_id!(\"$id\");" "$WORK/programs/$p/src/lib.rs" || die "$p: declare_id! does not match the keypair"
done
ok "declare_id! == keypair pubkey for all three (checked with solana-keygen pubkey)"
info "anchor keys list (cross-check by Anchor itself):"
(cd "$WORK" && anchor keys list 2>&1 | sed 's/^/     /') || warn "anchor keys list failed (informational only)"

say "4/6 anchor build (no testing feature; first build takes several minutes)"
rm -f "$WORK/target/deploy/"*.so
# Review 3 F7: with a committed solana/Cargo.lock the build must use exactly it (--locked fails instead of silently updating a dependency).
# Without one the build is NOT reproducible: warn loudly and print how to commit the lockfile (section "Lockfiles" in solana/README.md).
BUILD_ARGS=()
if [ -f "$REPO_SOLANA/Cargo.lock" ]; then
  cmp -s "$REPO_SOLANA/Cargo.lock" "$WORK/Cargo.lock" || die "workspace Cargo.lock differs from the committed solana/Cargo.lock" "run ./02-configure.sh again (it copies the committed lockfile into the workspace)"
  ok "committed Cargo.lock in use (cargo-build-sbf of this Solana version has no --locked flag: the build is checked afterwards that the lockfile did not change)"
else
  warn "NO committed solana/Cargo.lock: dependency versions float, this .so cannot be rebuilt by an auditor. Commit the lockfile first (README.md, Lockfiles)."
fi
[ -f "$REPO_SOLANA/package-lock.json" ] || warn "NO committed solana/package-lock.json (test and script dependencies float). See README.md, Lockfiles."
(cd "$WORK" && anchor build --no-idl ${BUILD_ARGS[@]+"${BUILD_ARGS[@]}"})
if [ -f "$REPO_SOLANA/Cargo.lock" ]; then cmp -s "$REPO_SOLANA/Cargo.lock" "$WORK/Cargo.lock" || die "the build changed Cargo.lock (a dependency moved): this binary is not reproducible" "do not deploy; send the output to Claude"; ok "Cargo.lock unchanged by the build"; fi
if [ ! -f "$REPO_SOLANA/Cargo.lock" ] && [ -f "$WORK/Cargo.lock" ]; then
  printf '\n   To commit the lockfile cargo just generated (run once, then commit):\n     cp "%s/Cargo.lock" "%s/Cargo.lock" && cd "%s" && git add solana/Cargo.lock && git commit -m "solana: commit Cargo.lock"\n\n' "$WORK" "$REPO_SOLANA" "$REPO_ROOT"
fi
for p in "${PROGRAMS[@]}"; do [ -s "$WORK/target/deploy/$p.so" ] || die "$p.so was not produced" "scroll up for the first compiler error and send it to Claude"; done
ok "three .so files built"

say "5/6 Sizes and hashes"
LIMIT=$((10 * 1024 * 1024))   # ProgramData max account size is 10 MiB (UNVERIFIED number from memory; deploy would fail earlier anyway)
for p in "${PROGRAMS[@]}"; do
  so="$WORK/target/deploy/$p.so"
  size="$(wc -c < "$so" | tr -d ' ')"
  printf '   %-16s %9s bytes  sha256 %s\n' "$p" "$size" "$(shasum -a 256 "$so" | awk '{print $1}')"
  [ "$size" -lt "$LIMIT" ] || die "$p.so is larger than 10 MiB"
  [ "$size" -gt 10000 ] || die "$p.so is suspiciously small ($size bytes)"
done

say "6/6 Key scan of bull_escrow.so"
(cd "$WORK" && node tests/check-no-test-keys.cjs target/deploy/bull_escrow.so) || die "PUBLIC TEST KEYS are inside the release binary" "do not deploy. Send this output to Claude."
node --input-type=module -e '
import fs from "node:fs";
import { pubkeyBytes } from "'"$SCRIPT_DIR"'/_b58.mjs";
const so = fs.readFileSync(process.argv[1]);
for (const [name, v] of [["TREASURY", process.argv[2]], ["FEE_SIGNER", process.argv[3]]]) {
  const hit = so.includes(pubkeyBytes(v));
  console.log(`  ${hit ? "OK  " : "WARN"} real ${name} bytes ${hit ? "found" : "NOT found"} in bull_escrow.so`);
}' "$WORK/target/deploy/bull_escrow.so" "$TREASURY" "$FEE_SIGNER"
info "(WARN 'NOT found' is not fatal: the scan is best effort, the compiler may split the bytes. The deploy step compares the on-chain program with this file.)"

if [ "$CALIBRATE" = 1 ]; then
  say "Calibration: build WITH testing into a separate folder, the scanner must say FOUND"
  (cd "$WORK/programs/bull_escrow" && cargo build-sbf --features testing --sbf-out-dir "$WORK/target/calibrate")
  if (cd "$WORK" && node tests/check-no-test-keys.cjs target/calibrate/bull_escrow.so); then die "scanner did NOT detect the test keys in the testing build: it cannot be trusted" "tell Claude"; else ok "scanner detects test keys in a testing build, so the clean result above means something"; fi
  rm -rf "$WORK/target/calibrate"
fi

( cd "$WORK/target/deploy" && shasum -a 256 bull_escrow.so bull_agreement.so bull_stream.so ) > "$WORK/.bull-built"
printf '\nDONE. Program ids (PUBLIC, keypairs stay in %s):\n' "$KEYS_DIR"
for p in "${PROGRAMS[@]}"; do printf '   %-16s %s\n' "$p" "$(solana-keygen pubkey "$KEYS_DIR/$p-keypair.json")"; done
printf '\nBack up %s (encrypted). The deployer wallet is the upgrade authority; the program keypairs are needed only for the FIRST deploy.\nNext: ./04-deploy-devnet.sh\n' "$CFG_DIR"
