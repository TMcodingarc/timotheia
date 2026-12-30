#!/usr/bin/env bash
# 01 - Wallets (DEVNET; TIMOTHEIA_CLUSTER=localnet = local rehearsal, own key folder, airdrop from the local validator). Creates deployer, fee-signer and treasury keys, airdrops devnet SOL, checks balances. Idempotent: existing keys are kept.
# Secrets stay in ~/.config/timotheia-solana/*.json (chmod 600). Only PUBLIC keys are printed.
# Optional env: TREASURY_PUBKEY=<existing public key>  (use your own wallet as treasury instead of a new key file)
#               DEPLOYER_TARGET_SOL=12   (how much devnet SOL to try to get; default 12)   RPC_URL=...   TIMOTHEIA_SOLANA_DIR=...
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib.sh"

need solana; need solana-keygen; require_node
umask 077
if [ "$CLUSTER" = localnet ]; then TARGET="${DEPLOYER_TARGET_SOL:-100}"; AIRDROP_SOL=100; WAIT0=2   # local faucet: no rate limit expected
else TARGET="${DEPLOYER_TARGET_SOL:-12}"; AIRDROP_SOL=2; WAIT0=8; fi

say "1/5 Key folder"
secure_dir "$CFG_DIR"; ok "$CFG_DIR (chmod 700)"
secure_dir "$KEYS_DIR"

gen_key() { # $1 file
  if [ -s "$1" ]; then ok "kept existing $(basename "$1")"; else
    solana-keygen new --no-bip39-passphrase --silent --outfile "$1" >/dev/null
    ok "created $(basename "$1")"
  fi
  secure_file "$1"
}

say "2/5 Keys (deployer = upgrade authority, fee signer = signs quotes off-chain, treasury = receives fees)"
gen_key "$DEPLOYER_KP"
gen_key "$FEE_SIGNER_KP"
if [ -n "${TREASURY_PUBKEY:-}" ]; then
  keytool validate-pubkey "$TREASURY_PUBKEY" || die "TREASURY_PUBKEY is not a valid public key"
  TREASURY_REF="$TREASURY_PUBKEY"; ok "treasury = your public key from TREASURY_PUBKEY (no key file created)"
else
  gen_key "$TREASURY_KP"; TREASURY_REF="$TREASURY_KP"
fi

say "3/5 Verify the key files"
DEPLOYER_PUB="$(keytool pubkey "$DEPLOYER_KP")"
[ "$DEPLOYER_PUB" = "$(solana-keygen pubkey "$DEPLOYER_KP")" ] || die "deployer public key differs between node and solana-keygen"
FEE_PUB="$(keytool check-fee-signer "$FEE_SIGNER_KP")"
[ "$FEE_PUB" = "$(solana-keygen pubkey "$FEE_SIGNER_KP")" ] || die "fee signer public key differs between node and solana-keygen"
ok "fee-signer.json is in the format the Timotheia server accepts (JSON array of 64 numbers, halves match)"
keytool write-pubkeys "$DEPLOYER_KP" "$FEE_SIGNER_KP" "$TREASURY_REF" >/dev/null
TREASURY_PUB="$(keytool get treasury)"
ok "public keys saved to $CFG_DIR/pubkeys.json"

say "4/5 $(if [ "$CLUSTER" = localnet ]; then echo "Local test SOL from the validator faucet"; else echo "Devnet SOL"; fi) for the deployer (airdrop with retry; fee signer and treasury need none yet)"
assert_cluster
bal="$(balance_sol "$DEPLOYER_PUB" || echo 0)"; bal="${bal:-0}"
info "deployer balance now: $bal SOL, target: $TARGET SOL"
attempt=0; wait_s=$WAIT0
while ! ge "$bal" "$TARGET" && [ "$attempt" -lt 6 ]; do
  attempt=$((attempt + 1))
  if out="$(solana airdrop "$AIRDROP_SOL" "$DEPLOYER_PUB" --url "$RPC_URL" 2>&1)"; then
    ok "airdrop $attempt: +$AIRDROP_SOL SOL"
  else
    short="$(printf '%s' "$out" | tr '\n' ' ' | cut -c1-160)"
    case "$out" in
      *429*|*[Rr]ate*|*[Ll]imit*|*"Too many"*|*"too many"*) warn "faucet rate limit (attempt $attempt): $short";;
      *) warn "airdrop failed (attempt $attempt): $short";;
    esac
    info "waiting ${wait_s}s before the next try"
    sleep "$wait_s"; wait_s=$((wait_s * 2)); [ "$wait_s" -gt 120 ] && wait_s=120
  fi
  bal="$(balance_sol "$DEPLOYER_PUB" || echo "$bal")"
done

say "5/5 Result (public data only)"
bal="$(balance_sol "$DEPLOYER_PUB" || echo 0)"
printf '   deployer    %s   (%s SOL)\n   fee signer  %s\n   treasury    %s\n' "$DEPLOYER_PUB" "$bal" "$FEE_PUB" "$TREASURY_PUB"
if [ "$CLUSTER" = localnet ] && ! ge "$bal" 5; then
  die "local airdrop gave only $bal SOL" "is the validator running (00-local-rehearsal.sh status) and its faucet on port 9900? Try: solana airdrop 100 $DEPLOYER_PUB --url $RPC_URL"
fi
if [ "$CLUSTER" = localnet ]; then
  cat <<TXT

== LOCAL REHEARSAL: nothing to do with Vercel ==
  These keys live in $CFG_DIR (separate from ~/.config/timotheia-solana) and are throw-away. Do NOT put this fee signer into Vercel, do NOT use them on devnet or mainnet.
TXT
  exit 0
fi
if ! ge "$bal" 5; then
  cat <<TXT

  The deployer has only $bal SOL. Deploying the three programs needs more (step 04 prints the exact number).
  FALLBACK (browser faucet, free, devnet only):
    1. open https://faucet.solana.com
    2. choose "Devnet", paste this PUBLIC address: $DEPLOYER_PUB
    3. request SOL (the faucet limits requests per hour; if it says limit reached, wait and repeat, 5 SOL per request is typical but not guaranteed)
    4. run this script again, it only checks the balance then.
TXT
fi

cat <<TXT

== Vercel env var for the fee signer (do this yourself; NEVER paste the value into the chat) ==
  1. In Terminal:   pbcopy < "$FEE_SIGNER_KP"
  2. Vercel dashboard -> project -> Settings -> Environment Variables -> Add
        Name:  SOL_FEE_SIGNER_SECRET     Value: paste with Cmd+V     Environments: Preview ONLY (devnet key, never Production)     tick "Sensitive"
  3. Policy: the future MAINNET fee-signer key is a different key, Production only, never Preview; Preview needs its own KV/database (see docs/SOLANA-QUOTE-ROUTE.md).
  4. Back in Terminal clear the clipboard:   pbcopy < /dev/null
  The file holds a JSON array of 64 numbers, exactly the format the Timotheia server reads. Nothing goes live because of this: Solana stays off until the deployment config enables it.

== Back up (once) ==
  Copy the folder $CFG_DIR to an encrypted place (password manager / encrypted disk image). Without deployer.json nobody can upgrade the programs.

== Send back to the maintainers (public values only) ==
  deployer $DEPLOYER_PUB
  fee signer $FEE_PUB
  treasury $TREASURY_PUB
TXT
