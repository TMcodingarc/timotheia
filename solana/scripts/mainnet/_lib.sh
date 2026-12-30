#!/usr/bin/env bash
# Shared helpers of the MAINNET kit, sourced by 01, 02, 03 and 05. Not meant to be run directly.
# Rules: no secret is ever printed; secrets live only in files under $CFG_DIR (folder 700, files 600); every script checks the RPC genesis hash is MAINNET-BETA;
# irreversible steps need a typed confirmation (mtool.mjs confirm): there is no environment variable or flag that skips it.
set -euo pipefail

MSCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SCRIPTS_DIR="$(cd "$MSCRIPT_DIR/.." && pwd)"
REPO_SOLANA="$(cd "$SCRIPTS_DIR/.." && pwd)"
REPO_ROOT="$(cd "$REPO_SOLANA/.." && pwd)"

# This kit has its own folders. The devnet and local-rehearsal folders are never touched. TIMOTHEIA_CLUSTER is meaningless here and refused if set to anything else.
if [ -n "${TIMOTHEIA_CLUSTER:-}" ] && [ "${TIMOTHEIA_CLUSTER}" != "mainnet-beta" ]; then
  printf '\nFEHLER / ERROR: TIMOTHEIA_CLUSTER=%s is set. The mainnet kit does not use it (unset it).\n' "$TIMOTHEIA_CLUSTER" >&2; exit 1
fi
unset TIMOTHEIA_CLUSTER TIMOTHEIA_SOLANA_DIR TIMOTHEIA_SOLANA_WORK TIMOTHEIA_SOLANA_LOCAL_DIR TIMOTHEIA_SOLANA_LOCAL_WORK
CFG_DIR="${TIMOTHEIA_SOLANA_MAINNET_DIR:-$HOME/.config/timotheia-solana-mainnet}"
WORK="${TIMOTHEIA_SOLANA_MAINNET_WORK:-$HOME/timotheia-solana-build-mainnet}"
for bad in "$HOME/.config/timotheia-solana" "$HOME/.config/timotheia-solana/" "$HOME/.config/timotheia-solana-local"; do
  [ "$CFG_DIR" != "$bad" ] || { printf '\nFEHLER / ERROR: the mainnet key folder must not be %s\n' "$bad" >&2; exit 1; }
done
for bad in "$HOME/timotheia-solana-build" "$HOME/timotheia-solana-build-local" "$HOME" "/" "$REPO_ROOT" "$REPO_SOLANA"; do
  [ "$WORK" != "$bad" ] || { printf '\nFEHLER / ERROR: unsafe mainnet workspace %s\n' "$WORK" >&2; exit 1; }
done
KEYS_DIR="$CFG_DIR/program-keypairs"
DEPLOYER_KP="$CFG_DIR/deployer.json"
FEE_SIGNER_KP="$CFG_DIR/fee-signer.json"
PROGRAMS=(bull_escrow bull_agreement bull_stream)
CLUSTER_TAG=2
RPC_URL="${RPC_URL:-https://api.mainnet-beta.solana.com}"
export TIMOTHEIA_SOLANA_MAINNET_DIR="$CFG_DIR" TIMOTHEIA_SOLANA_MAINNET_WORK="$WORK" RPC_URL
export NODE_NO_WARNINGS=1

say()  { printf '\n== %s ==\n' "$*"; }
info() { printf '   %s\n' "$*"; }
ok()   { printf '  OK   %s\n' "$*"; }
warn() { printf '  WARN %s\n' "$*" >&2; }
die()  { printf '\nFEHLER / ERROR: %s\n' "$1" >&2; [ -n "${2:-}" ] && printf '  -> %s\n' "$2" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' not found in PATH" "${2:-install it first (see solana/DEPLOY.md, section 0)}"; }

secure_dir()  { mkdir -p "$1"; chmod 700 "$1"; }
secure_file() { chmod 600 "$1"; }

mtool() { node "$MSCRIPT_DIR/mtool.mjs" "$@"; }

require_node() {
  need node "install Node.js 20 or newer (https://nodejs.org)"
  local major; major="$(node -p 'process.versions.node.split(".")[0]')"
  [ "$major" -ge 20 ] || die "Node $major is too old (need 20+; built-in fetch is used)"
}
# Refuses to continue unless the RPC is https and its genesis hash is mainnet-beta.
assert_mainnet() { mtool assert-rpc || die "mainnet check failed" "see message above; nothing was changed"; }
# Typed confirmation in a real terminal. $1 = the exact phrase. No bypass.
confirm_typed() { mtool confirm "$1" || die "not confirmed: stopped before the irreversible step" "nothing was changed"; }
# Returns 0 if $1 >= $2 (floats).
ge() { awk -v a="$1" -v b="$2" 'BEGIN{exit !(a+0 >= b+0)}'; }
balance_sol() { solana balance "$1" --url "$RPC_URL" 2>/dev/null | awk '{print $1}'; }
RPC_SHOWN="$(node -e 'try{const u=new URL(process.argv[1]);console.log(u.protocol+"//"+u.host+((u.pathname!=="/"||u.search)?"/...":""))}catch{console.log("(invalid url)")}' "$RPC_URL")"
