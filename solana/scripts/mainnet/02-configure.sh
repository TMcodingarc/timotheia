#!/usr/bin/env bash
# 02 - Configure (MAINNET). Copies solana/ to a throw-away workspace (~/timotheia-solana-build-mainnet), writes the real TREASURY / FEE_SIGNER and CLUSTER_TAG = 2 (mainnet-beta)
# into the generated block of bull_escrow constants.rs THERE (the git checkout is never modified), and refuses to continue if the `testing` feature is on anywhere.
# Idempotent: re-running refreshes the workspace from the repo and regenerates the block (target/ build cache is kept).
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_lib.sh"

need cargo "install Rust: https://rustup.rs"; need rsync; need shasum; require_node

say "1/5 Public keys from step 01 and mainnet check"
[ -f "$CFG_DIR/pubkeys.json" ] || die "no $CFG_DIR/pubkeys.json" "run $MSCRIPT_DIR/01-setup-wallets.sh first"
assert_mainnet
TREASURY="$(mtool get treasury)"; FEE_SIGNER="$(mtool get feeSigner)"
info "TREASURY   $TREASURY   (yours)"
info "FEE_SIGNER $FEE_SIGNER"
[ "$TREASURY" != "$FEE_SIGNER" ] || die "treasury and fee signer are identical"
[ -z "$(git -C "$REPO_ROOT" status --porcelain -- solana 2>/dev/null || true)" ] || warn "the git checkout has uncommitted changes under solana/: the build would not be reproducible from a commit. Commit or stash them first."
info "git commit being built: $(git -C "$REPO_ROOT" rev-parse HEAD 2>/dev/null || echo unknown)"

say "2/5 Deploy workspace $WORK (copy of $REPO_SOLANA)"
mkdir -p "$WORK"
# Same rules as the devnet kit (review 3 F7): committed Cargo.lock / package-lock.json are protected from --delete and copied from the repo when present.
rsync -a --delete --filter 'P Cargo.lock' --filter 'P package-lock.json' --exclude node_modules --exclude target --exclude .anchor --exclude test-ledger --exclude '.bull-*' "$REPO_SOLANA/" "$WORK/"
rm -f "$WORK"/.bull-configured "$WORK"/.bull-built
ok "workspace refreshed"
CONSTANTS="$WORK/programs/bull_escrow/src/constants.rs"
[ -f "$CONSTANTS" ] || die "missing $CONSTANTS"

say "3/5 Write the generated block (cluster tag 2 = bull_common::cluster::CLUSTER_MAINNET)"
node "$MSCRIPT_DIR/gen-constants-mainnet.mjs" write "$CONSTANTS" "$TREASURY" "$FEE_SIGNER" mainnet-beta
node "$MSCRIPT_DIR/gen-constants-mainnet.mjs" verify "$CONSTANTS" "$TREASURY" "$FEE_SIGNER" mainnet-beta >/dev/null && ok "re-read and verified"
grep -q "CLUSTER_TAG: u32 = bull_common::cluster::CLUSTER_MAINNET;" "$CONSTANTS" || die "CLUSTER_TAG in the workspace is not CLUSTER_MAINNET"
if grep -q "TREASURY   = " "$REPO_SOLANA/programs/bull_escrow/src/constants.rs"; then
  die "the repo checkout's constants.rs contains generated keys" "run: git -C \"$REPO_ROOT\" checkout -- solana/programs/bull_escrow/src/constants.rs"
fi
ok "repo checkout still has the zero placeholders (nothing to commit)"

say "4/5 Refuse if the 'testing' feature is enabled anywhere"
for v in RUSTFLAGS CARGO_ENCODED_RUSTFLAGS CARGO_BUILD_RUSTFLAGS CARGO_BUILD_TARGET_DIR_FEATURES; do
  if [ -n "${!v:-}" ] && printf '%s' "${!v}" | grep -q 'testing'; then die "$v mentions 'testing'" "unset $v and run again"; fi
done
for p in "${PROGRAMS[@]}"; do
  toml="$WORK/programs/$p/Cargo.toml"
  grep -Eq '^default *= *\[\]' "$toml" || die "$p: default features are not empty" "inspect $toml"
  if grep -E 'features *= *\[[^]]*"testing"' "$toml" >/dev/null; then die "$p: a dependency requests feature testing" "$toml"; fi
done
ok "no default or dependency feature 'testing' in the three Cargo.toml"
(cd "$WORK" && for p in "${PROGRAMS[@]}"; do
  tree="$(cargo tree -e features -p "$p" 2>&1)" || { printf '%s\n' "$tree" | tail -15; die "cargo tree failed for $p" "fix the error above (network? Rust installed?)"; }
  hits="$(printf '%s\n' "$tree" | grep -E '(^|[^A-Za-z0-9_-])timotheia_[a-z_]+ feature "testing"' || true)"
  if [ -n "$hits" ]; then printf '%s\n' "$hits" | head -5; die "feature 'testing' is ENABLED for $p" "remove it (never use --features testing for a deploy build)"; fi
  ok "cargo tree -e features -p $p: no 'testing'"
done)
hits="$(grep -RIn --include=Anchor.toml --include=config.toml -E 'features *=.*testing|--features[ =]testing' "$WORK" --exclude-dir=target --exclude-dir=node_modules 2>/dev/null | grep -v '#' || true)"
[ -z "$hits" ] || { printf '%s\n' "$hits"; die "a build config enables the testing feature"; }
ok "no config file enables it"

say "5/5 Lockfile gate (reproducible build)"
if [ -f "$REPO_SOLANA/Cargo.lock" ]; then ok "committed solana/Cargo.lock will be used (cargo --locked)"
else warn "NO committed solana/Cargo.lock: dependency versions float and an auditor cannot rebuild this .so. Strongly advised: build once on devnet (03-build.sh there prints the copy command), commit the lockfile, then come back. Step 03 asks you to confirm if it is missing."; fi

HASH="$(shasum -a 256 "$CONSTANTS" | awk '{print $1}')"
printf '%s\n' "$HASH" > "$WORK/.bull-configured"
printf 'mainnet-beta\n' > "$WORK/.bull-cluster"
cat <<TXT

DONE. Workspace configured for MAINNET-BETA (cluster tag $CLUSTER_TAG).
  constants.rs sha256 $HASH
  Next: $MSCRIPT_DIR/03-build.sh
TXT
