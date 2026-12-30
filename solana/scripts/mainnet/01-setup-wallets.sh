#!/usr/bin/env bash
# 01 - Wallets (MAINNET). Creates a NEW deployer key and a SEPARATE mainnet fee-signer key (nothing from devnet is reused) and records YOUR treasury address.
# NO key is generated for the treasury: you supply the address (a hardware wallet or Squads vault address is best; it receives fees and never signs anything here).
# Secrets stay in ~/.config/timotheia-solana-mainnet/*.json (folder 700, files 600, never overwritten). Only PUBLIC keys are printed.
# Required env: TREASURY_PUBKEY=<your treasury address>        Optional: RPC_URL=https://<your mainnet provider>
set -euo pipefail
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/_lib.sh"

require_node
umask 077
[ -n "${TREASURY_PUBKEY:-}" ] || die "TREASURY_PUBKEY is not set" "run:  TREASURY_PUBKEY=<your treasury address> $0   (a public address only, never a secret)"

say "1/5 Mainnet check (nothing is created before this passes)"
info "RPC: $RPC_SHOWN"
assert_mainnet

say "2/5 Key folder"
secure_dir "$CFG_DIR"; secure_dir "$KEYS_DIR"; ok "$CFG_DIR (chmod 700)"

say "3/5 Keys: deployer (upgrade authority for a short time) and fee signer (hot key for the server). Existing files are kept, never overwritten."
r="$(mtool gen-key "$DEPLOYER_KP")"; info "deployer.json:   ${r%% *}"; DEPLOYER_PUB="${r#* }"
r="$(mtool gen-key "$FEE_SIGNER_KP")"; info "fee-signer.json: ${r%% *}"; FEE_PUB="${r#* }"
secure_file "$DEPLOYER_KP"; secure_file "$FEE_SIGNER_KP"
if command -v solana-keygen >/dev/null 2>&1; then
  [ "$DEPLOYER_PUB" = "$(solana-keygen pubkey "$DEPLOYER_KP")" ] || die "deployer public key differs between node and solana-keygen"
  [ "$FEE_PUB" = "$(solana-keygen pubkey "$FEE_SIGNER_KP")" ] || die "fee signer public key differs between node and solana-keygen"
  ok "both public keys cross-checked with solana-keygen"
else
  warn "solana-keygen not found: public keys not cross-checked (install the Solana CLI before step 05)"
fi

say "4/5 Treasury (your address) and distinctness checks (not a devnet / test key, three different keys, System-owned on chain)"
mtool write-pubkeys "$TREASURY_PUBKEY" >/dev/null
TREASURY_PUB="$(mtool get treasury)"
ok "public keys saved to $CFG_DIR/pubkeys.json"

say "5/5 Result (public data only)"
bal="$(balance_sol "$DEPLOYER_PUB" 2>/dev/null || true)"; bal="${bal:-0}"
printf '   deployer    %s   (%s SOL now)\n   fee signer  %s\n   treasury    %s   (yours, no key here)\n' "$DEPLOYER_PUB" "$bal" "$FEE_PUB" "$TREASURY_PUB"
cat <<TXT

== What to do now ==
  1. BACK UP the folder $CFG_DIR to an encrypted place (password manager / encrypted disk image). Without deployer.json nobody can upgrade or fix the programs until the
     upgrade authority has moved to your Squads multisig; without fee-signer.json the server cannot sign quotes.
  2. Do NOT fund the deployer yet. Step 04 tells you the exact amount in SOL and USD.
  3. The fee signer secret goes into Vercel LATER, at the go-live flip, Production ONLY (docs/LAUNCH-SOLANA-MAINNET.md, step 9). Nothing to do with it now. NEVER paste it into a chat.
  Next:  $MSCRIPT_DIR/02-configure.sh

== Send back to Claude (public values only) ==
  deployer $DEPLOYER_PUB
  fee signer $FEE_PUB
  treasury $TREASURY_PUB
TXT
