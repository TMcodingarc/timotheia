# Timotheia on Solana (solana/)

## Source of the three Timotheia Solana programs (deployed addresses: docs/SOLANA-MAINNET.md)

- **First real build (a Mac, anchor-cli 1.0.0): cargo resolved `anchor-lang`/`anchor-spl` to 1.2.2 because `1.0.0` means `^1.0.0`. Use an anchor-cli that matches the crate minor, or pin `=1.0.0` in the three program Cargo.toml files once that is confirmed to resolve.** Fixes since then: ed25519/sysvar/hash imports via `bull_common` (new direct deps `solana-instructions-sysvar` 3, `solana-sdk-ids` 3, `solana-sha256-hasher` 3), `CpiContext::new*` now takes the program id.

- **Tests.** `solana/tests/` holds mocha integration tests for all three programs (`cd solana && npm install && npm run test:anchor`), a cfg-gated `testing` feature of bull_escrow that swaps the all-zero fee signer / treasury / cluster tag for PUBLIC test keys, and a transaction-size test. Read `tests/README.md` before running (flags, the feature, what is unverified). A release build must never enable `testing`.

Layout: `Cargo.toml` (workspace), `Anchor.toml`, `programs/bull_escrow`, `programs/bull_agreement`, `programs/bull_stream`, and `crates/bull_common` (shared by all three: the cluster tag mapping and the one Ed25519 precompile check; its pure data check was compiled and unit-tested with plain rustc, the Anchor-dependent parts were not).

## Shared rules (all three programs)
- **Cluster tag**: u32, devnet = 1, mainnet-beta = 2, localnet = 3, defined once in `crates/bull_common/src/cluster.rs` (escrow: compile-time `CLUSTER_TAG`; agreement/stream: `Config.cluster_tag`, `initialize_config` rejects anything else). Server mirror: `SOL_CLUSTER_TAG` in `lib/solquote.ts`.
- **Signed bytes**: a 32-byte digest of the canonical message, rebuilt on chain from the arguments.
- **Top level only**: every create instruction (escrow, agreement, stream) requires a direct call, not a CPI, because the precompile instructions are found by absolute position.
- **Ed25519 check**: one function (`bull_common::ed25519_data::check_ed25519_data`): exactly one signature, all three parts in the same instruction, ranges in bounds, public key equal, message length equal to the expected length and bytes equal.

## bull_escrow: instructions

Mirrors `contracts/BullEscrow.sol` v3. Fee model identical in numbers to `lib/fees.ts`: tiers are decided off-chain and carried as `fee_bps` in the signed quote; on-chain hard cap 250 bps; fee = `pay_amount * fee_bps / 10_000` rounded down, taken from the payment, paid to the treasury token account. No burner, no admin, no pause, no custody by Timotheia (vaults are PDA-owned token accounts).

| Instruction | Who | What |
|---|---|---|
| `create_deal(params)` | buyer (signer, pays rent) | Creates `Deal` PDA `["deal", buyer, nonce]`, `sell_vault` `["sell_vault", deal]`, `pay_vault` `["pay_vault", deal]`, and the permanent `QuoteUsed` marker `["quote_used", deal]` (seeded by the DEAL address, not by a quote hash: the deal PDA is unique per (buyer, nonce), which both signatures bind). Must be a top-level call (no CPI). Requires two Ed25519 precompile instructions directly before it: `[cur-2]` fee quote signed by `FEE_SIGNER`, `[cur-1]` consent signed by the seller, each over a 32-byte digest. |
| `fund_payment` | buyer | `transfer_checked` pay_amount into pay vault; vault balance delta must equal pay_amount exactly. |
| `fund_tokens` | seller (depositor) | Same for the sell asset. |
| `settle` | anyone | Needs both sides funded and `now <= deadline`. Sell vault to `buyer_receive`, payment minus fee to `seller_payout`, fee to treasury, vaults and deal closed (rent to buyer). Put it in the same transaction as the second funding instruction for EVM-like atomic settlement. |
| `cancel` | buyer or seller any time, anyone after `deadline` | Refunds both vaults to the buyer / seller, closes everything. All or nothing: if either vault is frozen it fails; use the two per-side instructions below. |
| `refund_payment` | same callers as `cancel` | Refunds ONLY the pay vault to the buyer and closes ONLY that vault (sets `Deal.pay_refunded`). The Deal stays open until the other side is also refunded. Accounts: caller, rent_receiver, deal, pay_mint, pay_vault, buyer_pay_ata, pay_token_program. |
| `refund_tokens` | same callers as `cancel` | Mirror for the sell vault to the seller (sets `Deal.sell_refunded`). Accounts: caller, rent_receiver, deal, sell_mint, sell_vault, seller_sell_ata, sell_token_program. The second of the two refunds also closes the Deal (rent to the buyer) and emits `Cancelled`. |

H1 fix (review 2): a freeze of ONE vault no longer locks the OTHER side. `settle` stays atomic (a trade needs both sides), so when settle is blocked the exit is the per-side refund. The frozen asset itself stays locked until its freeze authority thaws it; that cannot be solved on chain. `Deal` grew by two bools appended at the end (`pay_refunded`, `sell_refunded`): a Deal created by the previous build cannot be deserialized by this one, so upgrade a program that has open deals only after they are settled or cancelled. A half-refunded deal rejects `fund_payment` / `fund_tokens` (`BadState`). The tests in `tests/10-escrow.ts` ("per-side refund") cover this.

Signed bytes (layout v2): the **32-byte sha256 digest** of `TAG || terms || expiry`, where `terms = program_id || cluster_tag(u32) || buyer || seller || seller_payout || buyer_receive || sell_mint || sell_amount || pay_mint || pay_amount || deadline || nonce || fee_bps` (262 bytes, fixed-width, little endian). Quote tag `BULL-ESCROW-V2/fee-quote\n` with `quote_expiry`; consent tag `BULL-ESCROW-V2/seller-consent\n` with `consent_valid_until`. The program recomputes both digests from the instruction arguments and accounts, so the terms never travel inside the precompile instructions. The fee is inside the seller's consent as well. Estimated transaction size (legacy, one signer, ComputeBudget limit instruction included): **1,023 bytes** (1,035 with a priority-fee instruction), limit 1,232; the old layout (full messages in both precompile instructions) was about 1,488. Hand computed with `lib/solclient.ts`, not measured. Client rule: the seller signs an opaque digest, so a client must show the terms and recompute the digest itself before signing.

### Deliberate differences from EVM
1. Settlement is a separate permissionless instruction, not inside the second funding call (account lists would double). Same transaction gives the same atomicity.
2. No `owed` / `claim()` ledger. If a payee token account is missing or frozen, `settle` fails; either party can `cancel` any time and anyone can after the deadline. If a VAULT is frozen (mint freeze authority), `cancel` fails too, but `refund_payment` / `refund_tokens` still return the non-frozen side (H1 fix, not yet compiled). A frozen refund account blocks only that one refund until thawed. The frozen asset itself is locked until its freeze authority acts.
2b. Fee base is the pay leg only (review 2, L1): a deal whose pay leg is dust-priced pays about 0 fee. The program cannot know prices and has no oracle; the server quote must refuse or raise `fee_bps` / require a minimum pay-leg value (USD) before signing. Documented, not changed on chain.
3. `seller_payout` and `buyer_receive` are explicit (no zero-means-default).
4. No global counter: the buyer picks a `nonce` (u64) per deal.
5. Treasury and fee signer are compile-time constants (like EVM immutables): rotation needs a program upgrade.
6. No permit/Fund-signature path; Solana has a separate fee payer, so a relayer can pay fees and rent.
7. Deal and vault accounts are closed at the end; only the 9-byte `QuoteUsed` marker stays (about 0.001 SOL, paid by the buyer) so a quote can never be replayed after close.

## Account-validation decisions

- **Owner/type checks:** every program-owned account is `Account<T>` (owner + discriminator checked); mints/token accounts are `InterfaceAccount` with `mint::token_program` / `token::token_program` pinned to the passed token program, so a mint and its program cannot be mismatched. Two token programs are passed (sell and pay mints may live in different programs).
- **Signers:** `buyer`/`seller` are `Signer` and tied to the stored deal by `has_one`. `settle` needs no signer (outputs are fully determined by stored state). `cancel` allows `caller` = buyer or seller, or anyone after the deadline; refunds go only to token accounts whose authority is the stored buyer/seller, never to the caller.
- **PDA seeds and bumps:** deal seeds include buyer and nonce; vault seeds include the deal key; later instructions verify `seeds` with the stored canonical bump (`bump = deal.x_bump`), no bump passed by callers.
- **Mint / token-account matching:** deal stores both mints; `has_one` ties passed mints to it; every token account is checked for `mint` and `authority` (vault authority = deal PDA; payout/receive/refund accounts = the stored owners; treasury account authority = `TREASURY` constant).
- **Reinitialization:** only `init`, never `init_if_needed`. Deal PDA is unique per (buyer, nonce); `QuoteUsed` is never closed, so closing a deal does not allow replaying the quote. Anchor's close zeroes the discriminator.
- **Closing:** `close = rent_receiver` with `rent_receiver` pinned to `deal.buyer`; vaults closed through token-program CPI with the same destination. Vaults are swept whole (donations included) first so a dust donation cannot block `close_account`.
- **Arithmetic:** `overflow-checks = true` in release profile, `checked_*` and `u128` for the fee.
- **Duplicate mutable accounts:** sell/pay mints must differ; buyer != seller; `seller_payout != TREASURY` (so payout and fee accounts differ); user token accounts must differ from the vaults; payout/receive owners cannot be the deal PDA, the program id or the zero key.
- **Token-2022:** deny-by-default mint extension list (only metadata/group pointer style extensions accepted); classic SPL accepted. TransferFee, TransferHook, PermanentDelegate, DefaultAccountState, NonTransferable, MintCloseAuthority, InterestBearing, Confidential*, Pausable, ScaledUiAmount and any unknown extension are rejected. A transfer hook cannot call arbitrary programs from us, so there is no reentrancy surface. Exact-amount deposit check (balance delta) as a second line.
- **ed25519:** instruction sysvar address pinned; current instruction must be a top-level call of this program (no CPI); precompile instructions are read at fixed positions `cur-2`, `cur-1`; each must be program `ed25519`, no accounts, exactly one signature, every `*_instruction_index` equal to `0xFFFF` (data inside the same instruction), offsets bounds-checked, public key equal, message length equal to 32 and the digest compared byte for byte. Same code in all three programs (`crates/bull_common`).

## Account layout versioning, config checks, lockfiles (review 3 F6, F7, F14; NOT COMPILED, NOT RUN)

**Account layouts (F6).** `Deal`, `Agreement` and `Stream` end with `version: u8` (= `ACCOUNT_VERSION` = 1, in each `state.rs`) and `_reserved: [u8; 32]`, appended LAST so every older offset is unchanged. Every create path writes `version = 1` and zero reserved bytes; every instruction that loads an existing account checks `version == ACCOUNT_VERSION` (new error `BadVersion`, the LAST variant of each error enum, so older error numbers are unchanged: escrow 6013, agreement 6015, stream 6011).

| Account | Old size | New size (bytes, 8-byte discriminator included) | Where the new bytes are |
|---|---|---|---|
| `Deal` (bull_escrow) | 241 | **274** | `version` at offset 241, `_reserved` 242..274 |
| `Stream` (bull_stream) | 204 | **237** | `version` at offset 204, `_reserved` 205..237 |
| `Agreement` (bull_agreement) | 2155 | **2188** | after the two Borsh `Vec`s, i.e. at a VARIABLE offset: 171 + 236 * n + 12 * n for n conditions (n = 1..8); `_reserved` follows. The account is still allocated at the maximum, so no realloc |
| `Config` (agreement, stream) | 85 | 85 (unchanged) | not versioned on purpose: immutable, written once, never rewritten; a new Config field would need a new program anyway |
| `QuoteUsed` (all) | 9 / 16 | unchanged | permanent markers |

Rent changes (hand computed `(128 + size) * 6,960`, not read from a validator): Deal 241 -> 274 = +229,680 lamports, Stream 204 -> 237 = +229,680, Agreement 2155 -> 2188 = +229,680 (+0.00023 SOL each, refunded on close except QuoteUsed).

How an old-layout account behaves: Borsh needs the 33 extra bytes, so an old Deal (241 bytes) or Stream (204) fails to deserialize (`AccountDidNotDeserialize`) and an old full Agreement fails too. An old SHORTER agreement (fewer than 8 conditions) has zero padding after its Vecs and would deserialize with `version = 0`; the `version == ACCOUNT_VERSION` constraint rejects it with `BadVersion`. The TS decoders (`tests/lib/decode.ts`, `lib/solclient.ts`, `public/sdk/timotheia-solana.mjs`) accept ONLY the exact new size and version 1 and return `null` / throw `LayoutError` otherwise (tested in `tests/00-keys-and-layout.ts` and `tests/solana-client.cjs`). To add a field later: use the reserved bytes (layout stays the same size), bump `ACCOUNT_VERSION`, accept both versions in the constraint and in the decoders, and write the migration (upgrade-authority instruction) before the upgrade.

**Migration plan / redeploy.** Mainnet: nothing is deployed, so nothing to migrate (build the mainnet programs from this layout). Devnet: the devnet escrow holds 241-byte Deals that the new program can no longer read. Either (a) in-place upgrade, only after every open Deal, Agreement and Stream on devnet is settled / cancelled / closed (Configs are unchanged, no new init needed; check with `getProgramAccounts` that no account of size 241 / 204 / 2155 remains), or (b) a clean devnet redeploy with NEW program keypairs (delete `~/.config/timotheia-solana/program-keypairs`, rerun 03, 04, 05; new ids go into `lib/solcfg.ts` through 07-export-ids). Recommended: (b), devnet holds test data only and a fresh Config init exercises the new `initialize_config` checks. No live value is at stake either way.

**`initialize_config` checks (F7).** Agreement and stream now call `bull_common::config_check::check_config` (unit tests inside that file, run with `cargo test -p bull_common`). Rejected with `BadInput`: zero key (this is also the System Program id), the program's own id, the instructions sysvar, the Ed25519 precompile, the Token, Token-2022 and Associated Token program ids, as treasury or as fee signer; `treasury == fee_signer`; `max_fee_lamports` outside 100,000 ..= 100,000,000,000 (0.0001 to 100 SOL; the USD cap is 250 USD). The existing zero-key, cap > 0 and cluster tag checks stay. NOT checked on chain (cannot be): that the treasury is an existing System-owned wallet. `scripts/05-init.mjs` does that with `getAccountInfo` (must not exist or be System-owned) and applies the same bounds before sending the irreversible instruction. Escrow has no `initialize_config` (compile-time constants, checked by `gen-constants.mjs`).

**Lockfiles (F7): how a maintainer generates and commits `Cargo.lock` and `package-lock.json` on the Mac (once, then on every dependency change).**

```
cd ~/bull-family && git pull
cd solana/scripts && ./02-configure.sh && ./03-build.sh      # builds in ~/timotheia-solana-build, cargo writes Cargo.lock THERE
cp ~/timotheia-solana-build/Cargo.lock solana/Cargo.lock
cd solana && npm install                         # writes package-lock.json (needs no changes to package.json)
cd ~/bull-family && git add solana/Cargo.lock solana/package-lock.json
git commit -m "solana: commit Cargo.lock and package-lock.json" && git push
```

From then on `02-configure.sh` copies the committed `Cargo.lock` into the workspace (rsync now PROTECTS `Cargo.lock` and `package-lock.json` from `--delete`; before, a lockfile that cargo had written in the workspace was deleted by the next run when the repo had none) and `03-build.sh` runs `anchor build -- --locked`, failing if the lock would change, and stops with an error if the workspace lock differs from the committed one. Without a committed lock `03-build.sh` prints a WARN and the exact `cp` command after the build. Use `npm ci` instead of `npm install` once `package-lock.json` is committed. Note: the lockfile resolves `anchor-lang = "1.0.0"` to whatever cargo picked (1.2.2 on the first Mac build); pinning `=1.0.0` in the three `Cargo.toml` files is a separate decision. The lockfile of the deployed devnet `.so` was never saved, so the deployed binary cannot be rebuilt byte for byte; the next devnet build is the first reproducible one. `anchor build --verifiable` or `solana-verify` from a tagged commit is still open (needs Docker; not done here).

**Agreement / stream id reuse after close (F14, analysed, deliberately NOT changed on chain).** `close_agreement` / `close_stream` free the PDA `["agr" | "stream", payer, nonce]`, so the same payer can create a new agreement / stream with the same nonce later (it needs a fresh fee quote: the quote hash includes expiry and terms, and `QuoteUsed` is keyed by quote hash, so an OLD quote can never be replayed). On chain this is harmless: the closed one is settled, the new one is an independent account at the same address, no funds are shared, and two simultaneous quotes with one nonce just race for the PDA (the second `init` fails). The risk is only off-chain: anything keyed by `payer:nonce` (webhook "created" claim, KV memo `solidx:agr:`, receipts by address) can confuse or skip the second agreement. A minimal safe on-chain fix does not exist: it needs either a permanent per-(payer, nonce) marker account (extra account and rent in every create, a new instruction account list in Rust, TS builders, SDK, MCP, tests) or `quote_hash` inside the PDA seeds (changes every address derivation). Recommended instead, off-chain: key all agreement / stream state by the AGREEMENT address plus the creation signature (or the quote hash), never by `payer:nonce` alone; and the quote route may refuse a nonce whose PDA exists or ever existed (`getSignaturesForAddress`). Escrow is not affected (permanent `QuoteUsed` per deal).

**Before any redeploy (Mac, in this order):** (1) `cd solana && npm install && cargo test -p bull_common` (unit tests of the config checks), (2) `anchor build` through `scripts/03-build.sh` and fix any compiler error (nothing here was compiled), (3) `npm run test:anchor` (the whole suite: new layout, `BadVersion` numbers 6013 / 6015 / 6011, bad-config cases), (4) commit the lockfiles as above, (5) then 04, 05, 06.

## SECURITY checklist (all open; none checked by a tool)

- [ ] Compile with the pinned Anchor 1.0.x toolchain; fix API drift; `cargo clippy`, `anchor build` with IDL.
- [x] Unit tests: ed25519 parser with malformed headers (`crates/bull_common/src/ed25519_data.rs` `#[cfg(test)]`, compiled and run with plain `rustc --test`; JS port in `tests/solana-quote.cjs`).
- [ ] Negative tests per instruction: wrong mint, wrong token program, wrong owner on every token account, swapped vaults, foreign deal, other buyer's PDA, non-signer buyer/seller, duplicate accounts, expired deal/quote/consent, fee 251 bps, zero amounts.
- [ ] Replay tests: same quote after close; quote of deal A for nonce B; devnet quote on mainnet (cluster tag).
- [ ] Token-2022 tests: each rejected extension, an allowed metadata mint, mixed SPL + Token-2022 deal.
- [ ] Donation/griefing tests: donate to vault before fund, before settle, before cancel.
- [ ] Frozen account tests (settle and cancel) and the consequences: written in `tests/10-escrow.ts` ("per-side refund").
- [ ] Confirm `anchor_lang::solana_program::{ed25519_program, sysvar::instructions}` and `anchor_spl::token_2022::spl_token_2022` paths in Anchor 1.0.x.
- [ ] Fuzz (trident or similar) settle/cancel/fund state machine.
- [ ] Compute-unit and transaction-size measurement (two ed25519 ix + create_deal with 4 init accounts).
- [ ] Independent audit before any mainnet funds; per-deal caps at launch; decide upgrade authority (plan, section 4).
- [ ] Independent review findings to work through before any deploy: an internal note (the treasury token account must exist even for a zero fee, treasury rent funding, freeze authority, upgrade authority trust).
- [ ] Replace placeholders: program id (Anchor.toml and `declare_id!`), `TREASURY`, `FEE_SIGNER` (new ed25519 key, not the EVM relayer key), `CLUSTER_TAG` (u32, `bull_common::cluster`: devnet = 1, mainnet-beta = 2, localnet = 3; default is devnet) per build; treasury token accounts must exist for each mint.

## Assumptions that matter most

1. Crate versions `anchor-lang`/`anchor-spl` `1.0.0` and feature names (`token`, `token_2022`, `associated_token`, `idl-build`) are guesses.
2. Import paths: `anchor_lang::solana_program::ed25519_program`, `...::sysvar::instructions::{load_instruction_at_checked, load_current_index_checked}`, `anchor_spl::token_2022::spl_token_2022::extension::{StateWithExtensions, BaseStateWithExtensions, ExtensionType}`, `anchor_spl::token_interface::{transfer_checked, close_account, ...}`. Anchor 1.0 split solana-program into smaller crates; re-exports may have moved.
3. Ed25519 precompile instruction data layout (16-byte header, one signature, `0xFFFF` self-reference) is from memory of the Solana docs, not re-read.
4. `Pubkey::new_from_array` as a `const`, `Pubkey::default()` comparisons, `ctx.bumps.<account>` field access for `init` accounts, `token::authority = TREASURY` (const) and `token::authority = deal.buyer_receive` (field expression) inside constraints, `mint::token_program` on `InterfaceAccount<Mint>`: all assumed to work as in Anchor 0.30/0.31.
5. `StateWithExtensions::unpack` also rejects uninitialized mints; `get_extension_types` lists every extension on the mint.
6. Closing a token account via CPI plus Anchor `close` on the deal in one instruction has no ordering problem; Anchor 1.0 duplicate-mutable-account rejection is on by default (plan says so) but was not relied on.
7. Freeze authority: a mint freeze authority (for example the issuer of USDC) can freeze a vault or payout account and block `settle`/`cancel`. Mitigated for the other side by `refund_payment` / `refund_tokens` (uncompiled); the frozen asset itself stays locked. Client verify-before-sign should still show `freeze_authority`. Whether SPL `CloseAccount` works on a frozen zero-balance vault is unverified.
8. Wallet signing: whether Phantom/Solflare/Ledger sign these raw consent bytes via `signMessage` (and how they wrap them) is unknown. The consent flow may need a SIWS-like text format instead.
9. Fixed-position ed25519 instructions (`cur-2`, `cur-1`) and compute limits were not measured; transaction sizes are hand-computed estimates (see above), not measured. `QuoteUsed` rent is estimated.
10. Upgrade authority and key rotation (fee signer, treasury) are set per deployment.
