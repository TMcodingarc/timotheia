# bull_agreement (Solana)

Source of this Solana program (deployed addresses: docs/SOLANA-MAINNET.md).
No Anchor, no Solana toolchain and no network were available where this was written. The only check that was run: every `.rs` file was
parsed by `rustfmt` (syntax only, no type checking, no dependency resolution). Expect compile errors. The program id in `lib.rs` is a
random placeholder with no known keypair. Do not deploy, do not announce, do not put funds in it, do not list it as a live block.

Solana counterpart of `contracts/BullAgreement.sol`: the payer locks SPL tokens, conditions are data, anyone releases to the payee when all
are met, anyone refunds the payer after the expiry. Plan: an internal note.

## Instructions
| Instruction | Who | What |
|---|---|---|
| `initialize_config(treasury, fee_signer, max_fee_lamports, cluster_tag)` | program upgrade authority only | one-time, immutable config (no rotation, EVM parity) |
| `create_agreement(nonce, quote_hash, payee, amount, expiry, terms_hash, conditions_blob, fee_lamports, quote_expiry)` | payer | top-level call only; verifies the fee quote, pays native SOL fee to treasury, locks tokens in a PDA vault |
| `attest(index)` | party of an Attest condition | confirms it, records first time (starts a Veto window) |
| `object(index)` | party of an Unless / Veto condition | objects inside the window; condition then never becomes true |
| `vote(index)` | a listed voter of a Quorum condition | one vote, tracked as a bitmask in the agreement (no per-voter account) |
| `release()` | anyone | all conditions met and not expired: whole vault to the payee, vault closed |
| `refund()` | anyone | after expiry: whole vault to the payer, vault closed |
| `close_agreement()` | anyone | terminal agreements only; rent to the payer |

Condition enum: `TimeAfter, Attest, Unless, Veto, Quorum, TokenBalanceGte` are implemented. `DealSettled, PriceGteHeld, PriceLteHeld` exist in the enum
but are **rejected at creation** (they need the bull_escrow Deal layout and verified Pyth/Orca/Raydium layouts; neither is available here).
Templates that need them (`after_deal`, price/performance variants) cannot be expressed yet. The held-balance variant is not implemented:
`TokenBalanceGte` is an instant check at release, so a balance that can be inflated temporarily (flash) is a weak condition.
Up to 8 conditions, quorum up to **6** distinct voters (lowered from 10: a 10-voter quorum alone needs a 1,233-byte transaction, see below).

## Conditions encoding (one form, signed and transmitted)
`conditions_blob` (Borsh `Vec<u8>`: u32 length prefix, then the blob) is parsed by `state.rs parse_conditions` and hashed as received (`conditions_hash = sha256(blob)`, bound in the quote). Per condition: `kind u8 | party(32) | value i64 LE | index u8 | k u8 | n u8 | n x voter(32)`. The voter count `n` is a **u8 in the signed form and in the transmitted form** (they are the same bytes; there is no second Borsh encoding with a u32 count). The parser rejects unknown kinds, `n > 6`, more than 8 conditions, truncated input and trailing bytes.

## Transaction size (legacy, one signer, ComputeBudget limit ix; hand computed with `lib/solclient.ts`, NOT measured)
Fixed part 869 bytes, so about 363 bytes remain for the blob (351 with a priority-fee instruction). A condition costs 44 bytes plus 32 per voter. 1 plain condition 913; 8 plain conditions 1,221 (1,233 with a priority-fee ix: does not fit); quorum of 3 voters 1,009; quorum of 6 voters 1,105; quorum of 6 plus 2 plain conditions 1,193; a quorum of 8 alone 1,169; a quorum of 10 alone 1,233 (does not fit). A v0 transaction with an address lookup table might carry more (UNVERIFIED, not designed).

## Fee
Native SOL, `fee_lamports` chosen by the server (0.5 % of value, min $0.05, max $250, converted to lamports off chain) and signed in an ed25519 quote.
On chain only an absolute cap (`config.max_fee_lamports`, set at init) is enforced: USD limits cannot be checked on chain without an oracle.
The transaction must contain the Ed25519 precompile instruction **immediately before** `create_agreement`. The signed bytes are the 32-byte sha256 digest of the message (the digest is also the `quote_hash` argument); the program rebuilds the message and compares. The message
(layout in `src/quote.rs`, cluster tag u32: devnet 1, mainnet-beta 2, localnet 3) binds program id, cluster tag, payer, payee, mint, amount, expiry, terms hash, hash of every condition, nonce, fee and quote expiry.
A `QuoteUsed` PDA seeded by the quote hash (`["quote", quote_hash]`) is created with `init` and never closed: a quote works once, even after the agreement is closed.

## Validation decisions
- **Config creation** requires the program's upgrade authority (ProgramData check), so nobody can front-run the init. Consequence: init must happen before the authority is set to final, else the program is unusable.
- **PDAs**: every account is re-derived with stored bumps (`agreement` seeds `["agr", payer, nonce]`, `vault` `["vault", agreement]`, `config`, `quote`). `has_one = mint`, vault `token::mint/authority/token_program` constraints.
- **Owner/discriminator**: `Account<T>` for our state, `InterfaceAccount` for token accounts and mints, `Interface<TokenInterface>` for the token program (only Token or Token-2022 ids pass). Treasury is address-bound to config. Instructions sysvar is address-bound and read with the `_checked` loaders.
- **Signers**: payer signs create; attest/object/vote check `signer == condition party` (or listed voter); release/refund/close need no signer and can only pay fixed destinations.
- **Destinations**: payee token account must be owned by `agreement.payee` and match the mint, but need not be the ATA (a frozen ATA cannot lock the release path). Refund goes to a token account owned by the payer. Destination can never equal the vault.
- **Reinitialization**: `init` everywhere (fails if the account exists); the agreement PDA is seeded by payer+nonce and the quote PDA blocks nonce reuse after close; no `init_if_needed`.
- **Closing**: vault is always emptied and closed in the same instruction as release/refund (rent to the payer). The whole vault balance is paid, so a stray donation can neither block closing nor be stolen. The agreement record is closed only in a terminal state, rent to the payer, via Anchor `close`.
- **Overflow**: `checked_*` on all time and counter arithmetic; amounts are u64; negative `value` rejected.
- **Duplicates**: explicit `payee_token != vault`; payer == payee rejected; voters must be distinct and non-default; unused condition fields must be zero so the signed encoding is unambiguous.
- **Remaining accounts** (balance conditions): each must equal the stored pubkey, be a real Token/Token-2022 account (checked by `InterfaceAccount::try_from`), and none may be left over.
- **Token-2022**: mints are checked against an **allow-list** (metadata pointer, token metadata, group pointers/members). Everything else is rejected, which includes the reject-list from the plan (TransferFee, TransferHook, PermanentDelegate, DefaultAccountState, ConfidentialTransfer*, NonTransferable, MintCloseAuthority, Pausable, InterestBearing, ...). Defense in depth: the vault balance must equal `amount` right after the lock.
- Freeze authority is **not** rejected (USDC has one). A frozen vault or payer account blocks the affected path; there is no "owed" credit like the EVM `claim()`, because a failing CPI aborts the whole Solana transaction and cannot be caught.

## Unverified assumptions (check on a real toolchain)
1. Crate versions (`anchor-lang`/`anchor-spl` 1.0.0) and API names: `InterfaceAccount`, `Interface`, `token_interface::{close_account, transfer_checked}`, `ctx.bumps.<field>`, `Program::programdata_address`, `anchor_spl::token_2022::spl_token_2022`, `anchor_spl::token::ID`.
2. RESOLVED by the first real build (a Mac): those paths do NOT exist under Anchor 1.x. Now `bull_common` depends on `solana-instructions-sysvar` 3, `solana-sdk-ids` 3 and `solana-sha256-hasher` 3 and re-exports `hash::sha256v` and `hash::INSTRUCTIONS_SYSVAR_ID`. Also `CpiContext::new*` takes the program id (Pubkey), not an AccountInfo. The new paths are not yet compiled.
3. The Ed25519 precompile instruction data layout (1 count byte + 1 padding byte + 14-byte offsets struct, `u16::MAX` = same instruction) is from memory.
4. `ExtensionType` variant names and `StateWithExtensions::get_extension_types`.
5. Stack frames (first real build, a Mac): `Agreement::try_deserialize_unchecked` needed 4,160 bytes (limit 4,096) because Borsh builds the fixed `[Condition; 8]` on the stack and moves it. FIXED IN SOURCE, NOT RECOMPILED: `conditions` and `states` are now `Vec`s (read element by element onto the heap; `cond_len` removed, it is `conditions.len()`), all account fields in all contexts of all three programs are `Box`ed, and `create_agreement` pushes conditions one by one (no 1.9 KB array temporaries). Account layout CHANGED (Borsh `Vec` = u32 length + elements, still allocated at the maximum `Agreement::SIZE` = 2,188 bytes (2,155 + `version` u8 + `_reserved` [u8; 32] appended after the Vecs, review 3 F6), rent-exempt minimum about 15.9 million lamports = 0.0159 SOL, refunded to the payer by `close_agreement`); the test decoder `solana/tests/lib/decode.ts` follows this layout. Re-run `anchor build` and confirm no stack-offset errors remain. The 0.0159 SOL rent is computed by hand from `(128 + 2155) * 6,960` lamports, not read from a validator.
6. Transaction size: the numbers above are hand-computed from the wire format, never measured; the Ed25519 instruction now carries a 32-byte digest (144 bytes of data).
7. Compute units never measured.
8. The server (`lib/solquote.ts`, inert) builds the quote bytes as in `src/quote.rs` and the blob as in `state.rs`; tests/solana-quote.cjs pins golden digests, but nothing compiled the Rust against them.
9. Treasury must be able to receive the fee (a system account that exists or a fee above rent-exempt minimum).
10. No upgrade-authority / fee-signer-rotation policy decided .
11. `DealSettled` and price conditions: design only, no code.
12. Tests are in `solana/tests/20-agreement.ts`; `tests/solana-sync.cjs` (no toolchain needed) guards the Rust/TS agreement on field order, widths, error numbers and constants.
