#!/usr/bin/env bash
# 04 - Deploy the three programs to DEVNET with explicit program-id keypairs and the deployer wallet as upgrade authority.
# Idempotent: a program that is already on devnet and byte-identical to the local build is skipped; a different build needs UPGRADE=1.
# Env: UPGRADE=1 (allow upgrading an existing devnet program with the new build)  RPC_URL=...  DEPLOY_EXTRA_ARGS="..." (default "--use-rpc")
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

need solana; need solana-keygen; need shasum; require_node
umask 077
EXTRA="${DEPLOY_EXTRA_ARGS---use-rpc}"

say "1/6 Build is fresh and unchanged?"
[ -f "$WORK/.bull-built" ] || die "no build found" "run ./03-build.sh first"
( cd "$WORK/target/deploy" && shasum -a 256 -c "$WORK/.bull-built" >/dev/null ) || die "the .so files changed since 03-build.sh" "run ./03-build.sh again"
ok ".so files match the hashes recorded by 03-build.sh"
DEPLOYER_PUB="$(keytool pubkey "$DEPLOYER_KP")"
info "deployer / upgrade authority: $DEPLOYER_PUB"
info "RPC ($CLUSTER): $RPC_URL   (the solana CLI global config is NOT changed; every command gets --url)"
assert_cluster

say "2/6 Rent estimate (live from the RPC)"
SOS=(); for p in "${PROGRAMS[@]}"; do SOS+=("$WORK/target/deploy/$p.so"); done
EST="$(node "$SCRIPT_DIR/estimate-rent.mjs" "${SOS[@]}")"
printf '%s\n' "$EST" | sed '$d'
NEED_LAMPORTS="$(printf '%s\n' "$EST" | tail -1)"
NEED_SOL="$(awk -v n="$NEED_LAMPORTS" 'BEGIN{printf "%.4f", n/1e9}')"
# UPGRADE=1: the program accounts already hold their rent. An upgrade needs only one temporary buffer at a time (about 2.2 SOL, refunded after the upgrade)
# plus the growth of the program data account and fees, so the full new-deploy estimate above is far too high. 3 SOL covers the largest program with margin.
if [ "${UPGRADE:-0}" = 1 ]; then NEED_SOL="3.0000"; info "UPGRADE=1: needed is only one temporary buffer plus growth and fees, about $NEED_SOL SOL"; fi
bal="$(balance_sol "$DEPLOYER_PUB" || echo 0)"
info "deployer balance: $bal SOL, needed: about $NEED_SOL SOL"
if ! ge "$bal" "$NEED_SOL"; then
  short="$(awk -v n="$NEED_SOL" -v b="$bal" 'BEGIN{printf "%.2f", n-b}')"
  cat >&2 <<TXT

FEHLER / ERROR: not enough $CLUSTER SOL (missing about $short SOL).
  -> run ./01-setup-wallets.sh again (it retries the airdrop)$([ "$CLUSTER" = devnet ] && echo ", or use https://faucet.solana.com (Devnet, address $DEPLOYER_PUB)"), then run this script again.
TXT
  exit 1
fi
ok "enough SOL"

dump_hash() { # $1 program id, $2 size -> sha256 of the first $2 bytes of the on-chain program data (empty on failure)
  local tmp; tmp="$(mktemp)"
  if solana program dump "$1" "$tmp" --url "$RPC_URL" >/dev/null 2>&1; then head -c "$2" "$tmp" | shasum -a 256 | awk '{print $1}'; fi
  rm -f "$tmp"
}
exists() { solana program show "$1" --url "$RPC_URL" >/dev/null 2>&1; }

say "3/6 Deploy"
mkdir -p "$CFG_DIR/buffers"; chmod 700 "$CFG_DIR/buffers"
for p in "${PROGRAMS[@]}"; do
  so="$WORK/target/deploy/$p.so"; kp="$KEYS_DIR/$p-keypair.json"
  id="$(solana-keygen pubkey "$kp")"; size="$(wc -c < "$so" | tr -d ' ')"; local_hash="$(shasum -a 256 "$so" | awk '{print $1}')"
  printf '\n -- %s (%s)\n' "$p" "$id"
  if exists "$id"; then
    show="$(solana program show "$id" --url "$RPC_URL" 2>&1)"
    printf '%s\n' "$show" | grep -q "$DEPLOYER_PUB" || die "$p exists on $CLUSTER but the deployer is NOT its authority" "do not continue; send the output of: solana program show $id --url $RPC_URL"
    if [ "$(dump_hash "$id" "$size")" = "$local_hash" ]; then ok "already deployed and identical, skipping"; continue; fi
    [ "${UPGRADE:-0}" = 1 ] || die "$p is on $CLUSTER but differs from the local build" "run again with UPGRADE=1 to upgrade it (devnet only)"
    info "upgrading existing program"
    # The loader refuses to grow a program by less than 10240 bytes (ExtendProgram: "requires a minimum of 10240 additional bytes"), and
    # `solana program deploy` asks for exactly the missing bytes. So when the new binary is larger than the ProgramData account, extend it ourselves first.
    cur="$(printf '%s\n' "$show" | awk '/^Data Length:/ {print $3; exit}')"
    if [ -n "$cur" ] && [ "$size" -gt "$cur" ]; then
      need=$((size - cur)); ext=$need; [ "$ext" -ge 10240 ] || ext=10240
      info "program data is $cur bytes, the new build needs $size: extending by $ext bytes (rent for about $(awk -v b="$ext" 'BEGIN{printf "%.4f", b*6960/1e9}') SOL)"
      solana program extend "$id" "$ext" --keypair "$DEPLOYER_KP" --url "$RPC_URL" || die "extending $p failed" "send this output to Claude"
    fi
  fi
  bufkp="$CFG_DIR/buffers/$p-buffer.json"
  [ -s "$bufkp" ] || { solana-keygen new --no-bip39-passphrase --silent --outfile "$bufkp" >/dev/null; chmod 600 "$bufkp"; }
  done_ok=0
  for attempt in 1 2 3; do
    info "attempt $attempt: solana program deploy ($size bytes)"
    # shellcheck disable=SC2086
    if solana program deploy "$so" --program-id "$kp" --upgrade-authority "$DEPLOYER_KP" --keypair "$DEPLOYER_KP" \
         --buffer "$bufkp" --url "$RPC_URL" --max-sign-attempts 10 $EXTRA; then done_ok=1; break; fi
    warn "deploy attempt $attempt failed; the buffer keypair is kept so the next attempt RESUMES the upload"
    sleep $((attempt * 10))
  done
  [ "$done_ok" = 1 ] || die "deploy of $p failed 3 times" "see solana/DEPLOY.md failure table; the partial upload stays in a buffer ($bufkp). Re-running this script resumes it."
  rm -f "$bufkp"
done

say "4/6 Verify on chain"
for p in "${PROGRAMS[@]}"; do
  so="$WORK/target/deploy/$p.so"; id="$(solana-keygen pubkey "$KEYS_DIR/$p-keypair.json")"
  size="$(wc -c < "$so" | tr -d ' ')"; local_hash="$(shasum -a 256 "$so" | awk '{print $1}')"
  show="$(solana program show "$id" --url "$RPC_URL" 2>&1)" || die "$p not found on $CLUSTER after deploy"
  printf '%s\n' "$show" | sed 's/^/     /'
  printf '%s\n' "$show" | grep -q "$DEPLOYER_PUB" || die "$p: authority is not the deployer"
  [ "$(dump_hash "$id" "$size")" = "$local_hash" ] || die "$p: on-chain bytes differ from the local .so" "do not continue; tell Claude"
  ok "$p: on chain, authority = deployer, bytes identical to the local build"
done

say "5/6 Leftover buffers (should be none)"
bufs="$(solana program show --buffers --keypair "$DEPLOYER_KP" --url "$RPC_URL" 2>&1 || true)"
printf '%s\n' "$bufs" | sed 's/^/     /'
info "if a buffer is listed it holds SOL; reclaim with: solana program close --buffers --keypair \"$DEPLOYER_KP\" --url $RPC_URL"

say "6/6 Done (public values, send to Claude)"
for p in "${PROGRAMS[@]}"; do
  id="$(solana-keygen pubkey "$KEYS_DIR/$p-keypair.json")"
  if [ "$CLUSTER" = localnet ]; then printf '   %-16s %s\n' "$p" "$id"; else printf '   %-16s %s\n   %-16s https://explorer.solana.com/address/%s?cluster=devnet\n' "$p" "$id" "" "$id"; fi
done
printf '\nNext: cd "%s" && npm install   (once, if not done) then   node scripts/05-init.mjs\n' "$REPO_SOLANA"
