#!/usr/bin/env bash
# 05 - Deploy the three programs to MAINNET-BETA with explicit program-id keypairs and the deployer wallet as upgrade authority. REAL MONEY (rent is locked).
# Gate: a typed confirmation after the full summary. No environment variable skips it.
# Idempotent: a program that is already on mainnet and byte-identical to the local build is skipped. A DIFFERENT program under the same id is refused unless UPGRADE=1
# (then it needs its own typed confirmation per program, and only while the deployer is still the upgrade authority).
# Env: RPC_URL=https://<your mainnet provider> (strongly advised over the public endpoint)   PRIORITY_MICROLAMPORTS (default 5000, 0 = none, max 500000)   UPGRADE=1
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_lib.sh"

need solana; need shasum; require_node
case "$RPC_URL" in *api.mainnet-beta.solana.com*) die "RPC_URL is not set (or is the public endpoint): the public RPC drops deploy transactions and leaves half-paid buffers" "set it in THIS terminal window: export RPC_URL='https://<your mainnet provider URL>'  (it only lives in the window where you set it)" ;; esac
umask 077
PRIO="${PRIORITY_MICROLAMPORTS:-5000}"
case "$PRIO" in ''|*[!0-9]*) die "PRIORITY_MICROLAMPORTS must be a whole number" ;; esac
[ "$PRIO" -le 500000 ] || die "PRIORITY_MICROLAMPORTS $PRIO is above 500000 (typo guard)"
PRIO_ARGS=(); [ "$PRIO" -eq 0 ] || PRIO_ARGS=(--with-compute-unit-price "$PRIO")

say "1/7 Build is fresh, unchanged and configured for MAINNET?"
[ -f "$WORK/.bull-built" ] || die "no build found" "run $MSCRIPT_DIR/03-build.sh first"
[ "$(cat "$WORK/.bull-cluster" 2>/dev/null || true)" = "mainnet-beta" ] || die "the workspace was not configured by the mainnet kit"
( cd "$WORK/target/deploy" && shasum -a 256 -c "$WORK/.bull-built" >/dev/null ) || die "the .so files changed since 03-build.sh" "run 03-build.sh again"
TREASURY="$(mtool get treasury)"; FEE_SIGNER="$(mtool get feeSigner)"
node "$MSCRIPT_DIR/gen-constants-mainnet.mjs" verify "$WORK/programs/bull_escrow/src/constants.rs" "$TREASURY" "$FEE_SIGNER" mainnet-beta >/dev/null || die "workspace constants.rs does not hold the mainnet values" "run 02 and 03 again"
ok ".so files match 03-build.sh; constants hold treasury / fee signer / tag 2"
DEPLOYER_PUB="$(mtool pubkey "$DEPLOYER_KP")"
[ "$DEPLOYER_PUB" = "$(mtool get deployer)" ] || die "deployer.json does not match pubkeys.json"
if command -v solana-keygen >/dev/null 2>&1; then [ "$DEPLOYER_PUB" = "$(solana-keygen pubkey "$DEPLOYER_KP")" ] || die "deployer public key differs between node and solana-keygen"; fi
info "deployer / upgrade authority: $DEPLOYER_PUB"
info "RPC: $RPC_SHOWN   (the solana CLI global config is NOT changed; every command carries --url)"
assert_mainnet

say "2/7 Funding (from the estimate of step 04)"
EST="$CFG_DIR/mainnet-estimate.json"
[ -f "$EST" ] || die "no $EST" "run node $MSCRIPT_DIR/04-estimate.mjs first"
NEED_LAMPORTS="$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")).totalLamports' "$EST")"
NEED_SOL="$(awk -v n="$NEED_LAMPORTS" 'BEGIN{printf "%.4f", n/1e9}')"
if [ "${UPGRADE:-0}" = 1 ]; then NEED_SOL="3.0000"; info "UPGRADE=1: needs one temporary buffer plus growth and fees, about $NEED_SOL SOL"; fi
bal="$(balance_sol "$DEPLOYER_PUB" || echo 0)"; bal="${bal:-0}"
info "deployer balance: $bal SOL, needed: $NEED_SOL SOL"
ge "$bal" "$NEED_SOL" || die "not enough SOL in the deployer (missing about $(awk -v n="$NEED_SOL" -v b="$bal" 'BEGIN{printf "%.4f", n-b}') SOL)" "send SOL to $DEPLOYER_PUB, then run node $MSCRIPT_DIR/04-estimate.mjs and this script again"
ok "enough SOL"

say "3/7 What is on mainnet right now?"
PLAN=()
for p in "${PROGRAMS[@]}"; do
  so="$WORK/target/deploy/$p.so"; id="$(mtool program-ids | awk -v n="$p" '$1==n{print $2}')"
  st="$(mtool program-state "$id" "$so")"
  printf '   %-16s %s   %s bytes   on chain: %s\n' "$p" "$id" "$(wc -c < "$so" | tr -d ' ')" "$st"
  case "$st" in
    absent) PLAN+=("$p:new") ;;
    "same $DEPLOYER_PUB") PLAN+=("$p:skip") ;;
    same*) PLAN+=("$p:skip"); warn "$p is identical to the build but its authority is not the deployer (${st#same }): fine for a re-run after the handover" ;;
    differs*)
      [ "${st#differs }" = "$DEPLOYER_PUB" ] || die "$p exists on mainnet with a DIFFERENT build and the deployer is NOT its authority (${st#differs })" "do not continue; upgrades after the handover go through Squads (docs/LAUNCH-SOLANA-MAINNET.md)"
      [ "${UPGRADE:-0}" = 1 ] || die "$p is on mainnet but differs from the local build" "to upgrade it (while the deployer is still the authority): UPGRADE=1 $0"
      PLAN+=("$p:upgrade") ;;
    *) die "unexpected program state: $st" ;;
  esac
done

NEW=0; for x in "${PLAN[@]}"; do case "$x" in *:new|*:upgrade) NEW=1 ;; esac; done
if [ "$NEW" = 1 ]; then
  say "4/7 Confirmation (REAL MONEY: the rent of new programs stays locked on chain)"
  cat <<TXT
   RPC               $RPC_SHOWN (mainnet-beta, genesis checked)
   deployer          $DEPLOYER_PUB  (balance $bal SOL)
   treasury          $TREASURY  (yours, compiled into bull_escrow)
   fee signer        $FEE_SIGNER
   cluster tag       2 (mainnet-beta)
   plan              ${PLAN[*]}
   build record      $(head -2 "$CFG_DIR/mainnet-build-info.txt" 2>/dev/null | tr '\n' ' ')
TXT
  confirm_typed "DEPLOY BULL TO SOLANA MAINNET"
else
  say "4/7 Nothing to deploy (all identical)"
fi

dump_ok() { mtool verify-program "$1" "$2" "$3"; }
mkdir -p "$CFG_DIR/buffers"; chmod 700 "$CFG_DIR/buffers"
say "5/7 Deploy"
for x in "${PLAN[@]}"; do
  p="${x%%:*}"; action="${x##*:}"
  so="$WORK/target/deploy/$p.so"; kp="$KEYS_DIR/$p-keypair.json"; id="$(mtool pubkey "$kp")"; size="$(wc -c < "$so" | tr -d ' ')"
  printf '\n -- %s (%s) : %s\n' "$p" "$id" "$action"
  [ "$action" != skip ] || { ok "already deployed and identical, skipping"; continue; }
  if [ "$action" = upgrade ]; then confirm_typed "UPGRADE $p ON MAINNET"; fi
  bufkp="$CFG_DIR/buffers/$p-buffer.json"
  [ -s "$bufkp" ] || { mtool gen-key "$bufkp" >/dev/null; chmod 600 "$bufkp"; }
  done_ok=0
  for attempt in 1 2 3; do
    info "attempt $attempt: solana program deploy ($size bytes)"
    if solana program deploy "$so" --program-id "$kp" --upgrade-authority "$DEPLOYER_KP" --keypair "$DEPLOYER_KP" \
         --buffer "$bufkp" --url "$RPC_URL" --max-sign-attempts 10 ${PRIO_ARGS[@]+"${PRIO_ARGS[@]}"} --use-rpc; then done_ok=1; break; fi
    warn "deploy attempt $attempt failed; the buffer keypair is kept so the next attempt RESUMES the upload"
    sleep $((attempt * 10))
  done
  [ "$done_ok" = 1 ] || die "deploy of $p failed 3 times" "the partial upload stays in a buffer ($bufkp). Re-running this script resumes it. Reclaim later with: solana program close --buffers --keypair \"$DEPLOYER_KP\" --url <rpc>"
  rm -f "$bufkp"
done

say "6/7 Verify on chain (authority = deployer, bytes identical to the local build)"
mtool program-ids | while read -r p id; do dump_ok "$id" "$WORK/target/deploy/$p.so" "$DEPLOYER_PUB" || exit 1; done
ok "all three programs verified"

say "7/7 Leftover buffers (should be none) and balance"
solana program show --buffers --keypair "$DEPLOYER_KP" --url "$RPC_URL" 2>&1 | sed 's/^/     /' || true
info "if a buffer is listed it holds SOL; reclaim with: solana program close --buffers --keypair \"$DEPLOYER_KP\" --url <your rpc>"
info "deployer balance now: $(balance_sol "$DEPLOYER_PUB" || echo '?') SOL"
printf '\nDONE (public values, send to Claude):\n'
mtool program-ids | while read -r p id; do printf '   %-16s %s\n   %-16s https://explorer.solana.com/address/%s\n' "$p" "$id" "" "$id"; done
printf '\nThe programs have NO config yet and bull_escrow is live code with your treasury inside: do not announce anything.\nNext: cd "%s" && npm install   (once) then   node %s/06-init.mjs\n' "$REPO_SOLANA" "$MSCRIPT_DIR"
