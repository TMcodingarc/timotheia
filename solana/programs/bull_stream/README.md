# bull_stream (Solana)

Source of this Solana program (deployed addresses: docs/SOLANA-MAINNET.md).
No Anchor, no Solana toolchain and no network were available where this was written. The only check that was run: every `.rs` file was
parsed by `rustfmt` (syntax only). Expect compile errors. The program id is a random placeholder with no known keypair.
Do not deploy, do not announce, do not put funds in it, do not list it as a live block.

Solana counterpart of `contracts/BullStream.sol` and `contracts/BullVesting.sol` in one program (`Kind::Stream`, `Kind::Vesting`). Plan: an internal note.

## Instructions
| Instruction | Who | What |
|---|---|---|
| `initialize_config(treasury, fee_signer, max_fee_lamports, cluster_tag)` | program upgrade authority only | one-time, immutable |
| `create_stream(nonce, quote_hash, kind, payee, arbiter, amount, start, duration_secs, cliff_secs, step_secs, fee_lamports, quote_expiry)` | payer / locker | verified fee quote, native SOL fee to treasury, tokens into a PDA vault |
| `withdraw()` | anyone | pays what has vested to a token account owned by the payee; the final one pays the rest and closes the vault |
| `cancel()` | payer, Stream kind only | pro rata: unvested part (and stray donations) back to the payer now; the vested remainder stays claimable by the payee via `withdraw` |
| `pause()` / `resume()` | arbiter, Stream kind only | stops the clock; resume shifts start, end and cliff by the paused time (as `BullStream`) |
| `transfer_payee(to)` | payee / beneficiary | hands future unlocks to another wallet |
| `close_stream()` | anyone | after Done; rent to the payer |

Schedule: linear from `start` to `start + duration`; nothing before `cliff`; with `step_secs > 0` the elapsed time is floored to whole steps (as `BullVesting`).
`Kind::Stream`: no cliff/step, payer can cancel, optional arbiter. `Kind::Vesting`: no cancel, no pause, no arbiter, cliff and steps allowed, the creator may lock for themselves.
Differences from the EVM contracts: `start` in the past is rejected for vesting too; native SOL as the locked asset is not supported (use wSOL); no `owed`/`claim` ledger (see below).

## Fee
Native SOL, `fee_lamports` signed by the fee-signer ed25519 key. Only an absolute cap is enforced on chain (`config.max_fee_lamports`).
The Ed25519 precompile instruction must be directly before `create_stream`, and `create_stream` must be a top-level call (no CPI). The precompile signs the 32-byte sha256 digest of the message (also the `quote_hash` argument; the program rebuilds and compares). The message (`src/quote.rs`, cluster tag u32: devnet 1, mainnet-beta 2, localnet 3) binds program id, cluster tag, kind,
payer, **payee/beneficiary**, arbiter, mint, amount, start, duration, cliff, step, nonce, fee and quote expiry. Single use via a never-closed `QuoteUsed` PDA seeded `["quote", quote_hash]`. Estimated create transaction (legacy, hand computed, not measured): 890 bytes.

## Validation decisions
- Config init restricted to the upgrade authority (ProgramData check): init before making the program immutable.
- All PDAs re-derived with stored bumps (`stream` `["stream", payer, nonce]`, `vault` `["vault", stream]`, `config`, `quote`); `has_one = mint`, `has_one = payer` on cancel; vault `token::mint/authority/token_program`.
- Account types: `Account<T>`, `InterfaceAccount`, `Interface<TokenInterface>`; treasury address-bound; instructions sysvar address-bound.
- Token-2022: allow-list of harmless extensions, everything else (TransferFee, TransferHook, PermanentDelegate, DefaultAccountState, Confidential*, NonTransferable, MintCloseAuthority, Pausable, InterestBearing, ...) rejected; vault balance must equal the deposit right after funding. Freeze authority is not rejected.
- **No blocked refunds**: instead of the EVM `owed` ledger (a failing CPI cannot be caught on Solana), cancel pays the payer first and leaves the payee's vested share in the vault for a later `withdraw`. A frozen or odd payee account can only block the payee's own withdrawal. Payee token account need not be the ATA.
- Vault closing never depends on its balance being exactly zero by assumption: the final payout sweeps the whole vault balance to the payee (donations go to the recipient), then the vault is closed.
- Math: `u128` for `deposit * elapsed / total`, rounds down, `checked_*` elsewhere; durations 1 second to 10 years; negative inputs rejected; the vested amount never exceeds the deposit.
- Duplicates: payee token account != vault; Stream: payee != payer, arbiter != payee/payer.
- Re-init: `init` only, no `init_if_needed`; quote PDA blocks nonce reuse after a stream is closed.

## Unverified assumptions
Same list as `../bull_agreement/README.md` (crate versions and API names, `solana_program` module paths under Solana 3.x, the Ed25519 precompile data layout,
`ExtensionType` names, compute and transaction size, rent). Additionally:
1. `Stream` is an ordinary `Account` (about 250 bytes); fine for stack, but never measured.
2. The pause/resume and step rounding were ported by reading the Solidity, not by differential testing; no test vectors exist.
3. After a `cancel` with a vested remainder the stream stays in `Cancelled` until the payee withdraws; if the payee never does, the vault rent and record stay open. There is no timeout sweep.
4. `transfer_payee` is allowed in `Open` only; a payee of a Cancelled stream cannot reassign.
5. Tests are in `solana/tests/30-stream.ts`; the TS encoders are `lib/solclient.ts` and `lib/solquote.ts`.
