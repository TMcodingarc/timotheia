#!/usr/bin/env bash
# Shared helpers, sourced by 01..04. Not meant to be run directly.
# Rules: no secret is ever printed; secrets live only in files under $CFG_DIR (chmod 600); everything targets DEVNET only.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_SOLANA="$(cd "$SCRIPT_DIR/.." && pwd)"
REPO_ROOT="$(cd "$REPO_SOLANA/.." && pwd)"
# Cluster switch: unset / "devnet" = devnet flow (unchanged). TIMOTHEIA_CLUSTER=localnet = LOCAL REHEARSAL (00-local-rehearsal.sh): own key folder, own workspace, localhost RPC only.
CLUSTER="${TIMOTHEIA_CLUSTER:-devnet}"
case "$CLUSTER" in
  devnet)
    CFG_DIR="${TIMOTHEIA_SOLANA_DIR:-$HOME/.config/timotheia-solana}"
    WORK="${TIMOTHEIA_SOLANA_WORK:-$HOME/timotheia-solana-build}"     # throw-away COPY of solana/ where the deploy build happens (the repo checkout stays clean)
    RPC_URL="${RPC_URL:-https://api.devnet.solana.com}"
    CLUSTER_TAG=1 ;;
  localnet)
    # TIMOTHEIA_SOLANA_DIR / TIMOTHEIA_SOLANA_WORK are deliberately ignored here so devnet (or future mainnet) keys can never be mixed into a rehearsal.
    CFG_DIR="${TIMOTHEIA_SOLANA_LOCAL_DIR:-$HOME/.config/timotheia-solana-local}"
    WORK="${TIMOTHEIA_SOLANA_LOCAL_WORK:-$HOME/timotheia-solana-build-local}"
    RPC_URL="${RPC_URL:-http://127.0.0.1:8899}"
    CLUSTER_TAG=3
    [ "$CFG_DIR" != "$HOME/.config/timotheia-solana" ] && [ "$CFG_DIR" != "$HOME/.config/timotheia-solana/" ] || { printf '\nFEHLER / ERROR: local rehearsal must not use %s\n' "$HOME/.config/timotheia-solana" >&2; exit 1; }
    [ "$WORK" != "$HOME/timotheia-solana-build" ] || { printf '\nFEHLER / ERROR: local rehearsal must not use the devnet workspace %s\n' "$WORK" >&2; exit 1; }
    case "$RPC_URL" in
      http://127.0.0.1:*|http://localhost:*|http://\[::1\]:*) ;;
      *) printf '\nFEHLER / ERROR: local rehearsal RPC must be localhost, got %s\n' "$RPC_URL" >&2; exit 1 ;;
    esac ;;
  *) printf '\nFEHLER / ERROR: TIMOTHEIA_CLUSTER=%s is not supported (devnet or localnet). This kit never targets mainnet.\n' "$CLUSTER" >&2; exit 1 ;;
esac
CLUSTER_UC="$(printf '%s' "$CLUSTER" | tr 'a-z' 'A-Z')"
KEYS_DIR="$CFG_DIR/program-keypairs"
DEPLOYER_KP="$CFG_DIR/deployer.json"
FEE_SIGNER_KP="$CFG_DIR/fee-signer.json"
TREASURY_KP="$CFG_DIR/treasury.json"
PROGRAMS=(bull_escrow bull_agreement bull_stream)
if [ "$CLUSTER" = localnet ]; then
  unset TIMOTHEIA_SOLANA_DIR TIMOTHEIA_SOLANA_WORK
  export TIMOTHEIA_CLUSTER=localnet TIMOTHEIA_SOLANA_LOCAL_DIR="$CFG_DIR" TIMOTHEIA_SOLANA_LOCAL_WORK="$WORK" RPC_URL
else
  export TIMOTHEIA_SOLANA_DIR="$CFG_DIR" TIMOTHEIA_SOLANA_WORK="$WORK" RPC_URL
fi
export NODE_NO_WARNINGS=1

say()  { printf '\n== %s ==\n' "$*"; }
info() { printf '   %s\n' "$*"; }
ok()   { printf '  OK   %s\n' "$*"; }
warn() { printf '  WARN %s\n' "$*" >&2; }
die()  { printf '\nFEHLER / ERROR: %s\n' "$1" >&2; [ -n "${2:-}" ] && printf '  -> %s\n' "$2" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' not found in PATH" "${2:-install it first (see solana/DEPLOY.md, section 0)}"; }

secure_dir()  { mkdir -p "$1"; chmod 700 "$1"; }
secure_file() { chmod 600 "$1"; }

keytool() { node "$SCRIPT_DIR/keytool.mjs" "$@"; }

# Balance in SOL (float as text) of a PUBLIC key on devnet.
balance_sol() { solana balance "$1" --url "$RPC_URL" 2>/dev/null | awk '{print $1}'; }
# Returns 0 if $1 >= $2 (floats).
ge() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a+0 >= b+0)}'; }

# Refuses to continue unless the RPC is devnet (genesis hash). Uses node + fetch only.
assert_devnet() {
  node --input-type=module -e 'import { assertDevnetRpc } from "'"$SCRIPT_DIR"'/_common.mjs"; await assertDevnetRpc();' \
    || die "devnet check failed" "see message above"
}
# Local rehearsal check: RPC is localhost AND genesis is not mainnet/devnet/testnet.
assert_local() {
  node --input-type=module -e 'import { assertLocalRpc } from "'"$SCRIPT_DIR"'/_common.mjs"; await assertLocalRpc();' \
    || die "local validator check failed" "see message above"
}
# Devnet flow: assert_devnet (unchanged). Local flow: assert_local.
assert_cluster() { if [ "$CLUSTER" = localnet ]; then assert_local; else assert_devnet; fi; }

require_node() {
  need node "install Node.js 20 or newer (https://nodejs.org)"
  local major; major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 20 ] || die "Node $major is too old (need 20+; built-in fetch is used)"
}

require_npm_deps() {
  [ -d "$REPO_SOLANA/node_modules/@solana/web3.js" ] || die "npm packages missing" "run:  cd \"$REPO_SOLANA\" && npm install"
  [ -d "$REPO_SOLANA/node_modules/@solana/spl-token" ] || die "npm packages missing" "run:  cd \"$REPO_SOLANA\" && npm install"
}

# Never run mainnet by accident: refuse if the solana CLI default cluster config is irrelevant (we always pass --url) but warn when RPC_URL looks like mainnet.
case "$RPC_URL" in
  *mainnet*) die "RPC_URL looks like mainnet ($RPC_URL). This kit is devnet only (or a localhost rehearsal)." ;;
esac
