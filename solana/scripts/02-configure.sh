#!/usr/bin/env bash
# 02 - Configure (DEVNET). Copies solana/ to a throw-away deploy workspace (~/timotheia-solana-build), writes the real TREASURY / FEE_SIGNER / CLUSTER_TAG
# into the generated block of bull_escrow constants.rs THERE (the repo checkout is never modified), and refuses to continue if the `testing` feature is on.
# Idempotent: re-running refreshes the workspace from the repo and regenerates the block (target/ build cache is kept).
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

need cargo "install Rust: https://rustup.rs"; need rsync; require_node

say "1/5 Public keys from step 01"
[ -f "$CFG_DIR/pubkeys.json" ] || die "no $CFG_DIR/pubkeys.json" "run ./01-setup-wallets.sh first"
TREASURY="$(keytool get treasury)"; FEE_SIGNER="$(keytool get feeSigner)"
info "TREASURY   $TREASURY"
info "FEE_SIGNER $FEE_SIGNER"
[ "$TREASURY" != "$FEE_SIGNER" ] || die "treasury and fee signer are identical"

say "2/5 Deploy workspace $WORK (copy of $REPO_SOLANA)"
case "$WORK" in
  ""|"/"|"$HOME"|"$HOME/"|"$REPO_SOLANA"|"$REPO_SOLANA"/*|"$REPO_ROOT") die "unsafe TIMOTHEIA_SOLANA_WORK=$WORK" "use a new folder like ~/timotheia-solana-build" ;;
esac
mkdir -p "$WORK"
# --delete removes stale files in the workspace; excluded paths (build cache) are kept
# Review 3 F7: Cargo.lock and package-lock.json are PROTECTED (never deleted in the workspace by --delete) and are COPIED from the repo when the repo has them,
# so the workspace builds with exactly the committed dependency versions. If the repo has none, the workspace keeps the one cargo generated last time.
rsync -a --delete --filter 'P Cargo.lock' --filter 'P package-lock.json' --exclude node_modules --exclude target --exclude .anchor --exclude test-ledger --exclude '.bull-*' "$REPO_SOLANA/" "$WORK/"
rm -f "$WORK"/.bull-configured "$WORK"/.bull-built
ok "workspace refreshed"
CONSTANTS="$WORK/programs/bull_escrow/src/constants.rs"
[ -f "$CONSTANTS" ] || die "missing $CONSTANTS"

say "3/5 Write the generated block (types checked against constants.rs: Pubkey [u8;32] x2, CLUSTER_TAG u32)"
node "$SCRIPT_DIR/gen-constants.mjs" write "$CONSTANTS" "$TREASURY" "$FEE_SIGNER" "$CLUSTER"
node "$SCRIPT_DIR/gen-constants.mjs" verify "$CONSTANTS" "$TREASURY" "$FEE_SIGNER" "$CLUSTER" >/dev/null && ok "re-read and verified"
if grep -q "BULL-DEPLOY-GENERATED" "$REPO_SOLANA/programs/bull_escrow/src/constants.rs" && grep -q "TREASURY   = " "$REPO_SOLANA/programs/bull_escrow/src/constants.rs"; then
  die "the repo checkout's constants.rs contains generated keys" "run: git -C \"$REPO_ROOT\" checkout -- solana/programs/bull_escrow/src/constants.rs"
fi
ok "repo checkout still has the zero placeholders (nothing to commit)"

say "4/5 Refuse if the 'testing' feature is enabled anywhere"
# a) environment that could inject features or cfgs
for v in RUSTFLAGS CARGO_ENCODED_RUSTFLAGS CARGO_BUILD_RUSTFLAGS CARGO_BUILD_TARGET_DIR_FEATURES; do
  if [ -n "${!v:-}" ] && printf '%s' "${!v}" | grep -q 'testing'; then die "$v mentions 'testing'" "unset $v and run again"; fi
done
# b) Cargo.toml: testing must not be default and must not be requested by a dependency
for p in "${PROGRAMS[@]}"; do
  toml="$WORK/programs/$p/Cargo.toml"
  grep -Eq '^default *= *\[\]' "$toml" || die "$p: default features are not empty" "inspect $toml"
  if grep -E 'features *= *\[[^]]*"testing"' "$toml" >/dev/null; then die "$p: a dependency requests feature testing" "$toml"; fi
done
ok "no default or dependency feature 'testing' in the three Cargo.toml"
# c) the resolver: cargo tree -e features lists every ENABLED feature of every workspace crate
(cd "$WORK" && for p in "${PROGRAMS[@]}"; do
  tree="$(cargo tree -e features -p "$p" 2>&1)" || { printf '%s\n' "$tree" | tail -15; die "cargo tree failed for $p" "fix the error above (network? Rust installed?)"; }
  hits="$(printf '%s\n' "$tree" | grep -E '(^|[^A-Za-z0-9_-])timotheia_[a-z_]+ feature "testing"' || true)"
  if [ -n "$hits" ]; then
    printf '%s\n' "$hits" | head -5
    die "feature 'testing' is ENABLED for $p" "remove it (never use --features testing for a deploy build)"
  fi
  ok "cargo tree -e features -p $p: no 'testing'"
done)
# d) the checked-in build config must not turn it on (comment lines are ignored)
hits="$(grep -RIn --include=Anchor.toml --include=config.toml -E 'features *=.*testing|--features[ =]testing' "$WORK" --exclude-dir=target --exclude-dir=node_modules 2>/dev/null | grep -v '#' || true)"
[ -z "$hits" ] || { printf '%s\n' "$hits"; die "a build config enables the testing feature"; }
ok "no config file enables it"

say "5/5 Binary key scan (only if an earlier build exists)"
SO="$WORK/target/deploy/bull_escrow.so"
if [ -f "$SO" ]; then
  warn "an earlier build exists: it is STALE now. 03-build.sh will rebuild."
  (cd "$WORK" && node tests/check-no-test-keys.cjs target/deploy/bull_escrow.so) || warn "test keys found in the OLD binary; the rebuild in step 03 is checked again"
else
  info "no .so yet; 03-build.sh runs tests/check-no-test-keys.cjs on the fresh build"
fi

HASH="$(shasum -a 256 "$CONSTANTS" | awk '{print $1}')"
printf '%s\n' "$HASH" > "$WORK/.bull-configured"
cat <<TXT

DONE. Workspace configured for $CLUSTER_UC (cluster tag $CLUSTER_TAG).
  constants.rs sha256 $HASH
  Next: ./03-build.sh
TXT
