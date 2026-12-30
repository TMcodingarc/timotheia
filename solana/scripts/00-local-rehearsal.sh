#!/usr/bin/env bash
# 00 - LOCAL REHEARSAL (no SOL, no faucet, no devnet). Starts a local `solana-test-validator --reset` and runs the whole kit (steps 01 to 07) against it.
#
#   00-local-rehearsal.sh            same as "run": start validator, run steps 01..07, stop the validator again (also on error or Ctrl-C)
#   00-local-rehearsal.sh run        (same)
#   00-local-rehearsal.sh start      only start the validator in the background and leave it running (use the steps by hand with TIMOTHEIA_CLUSTER=localnet)
#   00-local-rehearsal.sh stop       stop the validator started by this script
#   00-local-rehearsal.sh status     is it running, is the RPC answering
# Env: KEEP_VALIDATOR=1 (with "run": leave the validator running at the end)   RPC_URL=http://127.0.0.1:<port> (must be localhost)
#
# Safety: TIMOTHEIA_CLUSTER=localnet makes every step use a SEPARATE key folder (~/.config/timotheia-solana-local, never ~/.config/timotheia-solana), a separate workspace
# (~/timotheia-solana-build-local), cluster tag 3 (localnet) and refuses any RPC that is not localhost or whose genesis hash is mainnet, devnet or testnet.
# The build is the normal release build with the generated constants (NO `testing` feature). Nothing here touches any hosted service or configuration.
set -euo pipefail
export TIMOTHEIA_CLUSTER=localnet
# shellcheck disable=SC1091
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

CMD="${1:-run}"
LEDGER="$CFG_DIR/local-ledger"
PIDFILE="$CFG_DIR/validator.pid"
LOGFILE="$CFG_DIR/validator.log"
PORT="${RPC_URL##*:}"; PORT="${PORT%%/*}"
case "$PORT" in ''|*[!0-9]*) die "cannot read the port from RPC_URL=$RPC_URL" ;; esac

rpc_alive() { curl -s -m 2 -X POST -H 'content-type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"getLatestBlockhash"}' "$RPC_URL" 2>/dev/null | grep -q '"blockhash"'; }
pid_is_validator() { [ -n "${1:-}" ] && ps -p "$1" -o command= 2>/dev/null | grep -q 'solana-test-validator'; }

stop_validator() {
  local pid=""
  [ -f "$PIDFILE" ] && pid="$(cat "$PIDFILE" 2>/dev/null || true)"
  if pid_is_validator "$pid"; then
    kill "$pid" 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8 9 10; do pid_is_validator "$pid" || break; sleep 1; done
    pid_is_validator "$pid" && kill -9 "$pid" 2>/dev/null || true
    ok "local validator (pid $pid) stopped"
  else
    info "no validator of this script is running"
  fi
  rm -f "$PIDFILE"
}

start_validator() {
  need solana-test-validator "it ships with the Solana CLI; check PATH (export PATH=\"\$HOME/.local/share/solana/install/active_release/bin:\$PATH\")"
  need curl "curl is preinstalled on macOS"
  secure_dir "$CFG_DIR"
  if rpc_alive; then die "something already answers on $RPC_URL" "stop it first (00-local-rehearsal.sh stop) or pick another port with RPC_URL=http://127.0.0.1:<port>"; fi
  say "Starting solana-test-validator --reset (ledger $LEDGER, log $LOGFILE)"
  info "(--reset wipes ONLY this local ledger: a fresh local chain every time; your key files in $CFG_DIR are kept)"
  nohup solana-test-validator --reset --quiet --ledger "$LEDGER" --bind-address 127.0.0.1 --rpc-port "$PORT" >"$LOGFILE" 2>&1 &
  local pid=$!
  echo "$pid" >"$PIDFILE"
  info "validator pid $pid. To stop it:  $SCRIPT_DIR/00-local-rehearsal.sh stop     (or: kill $pid)"
  local i
  for i in $(seq 1 90); do
    if rpc_alive; then ok "local RPC $RPC_URL answers (after ${i}s)"; return 0; fi
    kill -0 "$pid" 2>/dev/null || { tail -15 "$LOGFILE" | sed 's/^/     /' >&2; rm -f "$PIDFILE"; die "the validator exited during start" "see the log lines above ($LOGFILE)"; }
    sleep 1
  done
  tail -15 "$LOGFILE" | sed 's/^/     /' >&2
  stop_validator
  die "RPC $RPC_URL did not answer within 90 s" "log: $LOGFILE"
}

case "$CMD" in
  stop) stop_validator; exit 0 ;;
  status)
    pid=""; [ -f "$PIDFILE" ] && pid="$(cat "$PIDFILE" 2>/dev/null || true)"
    if pid_is_validator "$pid"; then ok "validator running (pid $pid)"; else info "no validator of this script is running"; fi
    if rpc_alive; then ok "RPC $RPC_URL answers"; else info "RPC $RPC_URL does not answer"; fi
    exit 0 ;;
  start) require_node; start_validator
    cat <<TXT

Validator is running in the background. Run the steps by hand if you like (note the variable):
  export TIMOTHEIA_CLUSTER=localnet
  $SCRIPT_DIR/01-setup-wallets.sh   ...   (then 02, 03, 04, and from solana/: node scripts/05-init.mjs, 06-smoke.mjs, 07-export-ids.mjs)
Stop it with:  $SCRIPT_DIR/00-local-rehearsal.sh stop
TXT
    exit 0 ;;
  run) ;;
  *) die "unknown command '$CMD'" "use: run | start | stop | status" ;;
esac

# ---- run: validator + steps 01..07
need solana; need solana-keygen; need anchor; need cargo; need rsync; need shasum; require_node; require_npm_deps
if [ "${KEEP_VALIDATOR:-0}" = 1 ]; then
  trap 'printf "\nValidator left running (KEEP_VALIDATOR=1). Stop it with: %s/00-local-rehearsal.sh stop\n" "$SCRIPT_DIR"' EXIT
else
  trap 'printf "\nStopping the local validator ...\n"; stop_validator' EXIT
  trap 'exit 130' INT TERM
fi
start_validator

step() { # $1 title, rest = command
  local title="$1"; shift
  printf '\n############################################################\n# LOCAL REHEARSAL: %s\n############################################################\n' "$title"
  "$@" || { printf '\nREHEARSAL STOPPED at: %s (exit %s). Validator log: %s\n' "$title" "$?" "$LOGFILE" >&2; exit 1; }
}
cd "$REPO_SOLANA"
step "01 wallets"    "$SCRIPT_DIR/01-setup-wallets.sh"
step "02 configure"  "$SCRIPT_DIR/02-configure.sh"
step "03 build"      "$SCRIPT_DIR/03-build.sh"
step "04 deploy"     "$SCRIPT_DIR/04-deploy-devnet.sh"
step "05 init"       node "$SCRIPT_DIR/05-init.mjs"
if [ -f "$SCRIPT_DIR/06-smoke.mjs" ]; then step "06 smoke test" node "$SCRIPT_DIR/06-smoke.mjs"; else say "06 smoke test skipped (not part of this checkout)"; fi
step "07 export ids" node "$SCRIPT_DIR/07-export-ids.mjs"

printf '\nLOCAL REHEARSAL PASSED (steps 01 to 07 on a local validator, cluster tag 3). Nothing was sent to devnet or mainnet; no real keys were used (%s).\n' "$CFG_DIR"
