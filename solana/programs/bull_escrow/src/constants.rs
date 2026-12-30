use anchor_lang::prelude::*;

/// Hard cap, same as the EVM contract (2.5%). Enforced on every deal, whatever the signer says.
pub const MAX_FEE_BPS: u16 = 250;
pub const BPS_DENOM: u128 = 10_000;

/// PLACEHOLDERS (all zero = system program id). Every instruction that needs them FAILS CLOSED while they are zero.
/// Like the EVM immutables, they are compile-time constants: no admin, no setter. Consequence: rotating the fee signer or
/// the treasury needs a program upgrade (see README, same weakness as EVM report #708).
///
/// `testing` feature (integration tests only, `anchor test ... -- --features testing`, see solana/tests/README.md): the three constants below are replaced by
/// the PUBLIC test keys in `testkeys.rs` and CLUSTER_TAG becomes localnet (3), so a quote signed for a test can never be valid for devnet (1) or mainnet-beta (2).
/// Every `cfg(feature = "testing")` item has a `cfg(not(...))` twin, so a build WITHOUT the feature compiles exactly the old constants and cannot reach test keys.
// ---------------------------------------------------------------------------------------------------------------------------------------------
// DEPLOY BLOCK. The repository keeps the zero placeholders (fail closed) and the localnet-safe defaults. For a real devnet deploy,
// solana/scripts/02-configure.sh rewrites ONLY the text between the two marker lines below, in a throw-away COPY of solana/ (~/bull-solana-build),
// never in this checkout. Do not edit the markers; tests/00-keys-and-layout.ts and scripts/gen-constants.mjs parse them.
// ---------------------------------------------------------------------------------------------------------------------------------------------
// === BULL-DEPLOY-GENERATED-BEGIN ===
// (repository default: placeholders, nothing generated)
#[cfg(not(feature = "testing"))]
pub const TREASURY: Pubkey = Pubkey::new_from_array([0u8; 32]);
#[cfg(not(feature = "testing"))]
pub const FEE_SIGNER: Pubkey = Pubkey::new_from_array([0u8; 32]);
/// Solana has no chain id. Bound into every signed digest so a devnet quote cannot be replayed on mainnet.
/// u32 tag from the ONE shared mapping in `bull_common::cluster` (devnet = 1, mainnet-beta = 2, localnet = 3). Set per build.
#[cfg(not(feature = "testing"))]
pub const CLUSTER_TAG: u32 = bull_common::cluster::CLUSTER_DEVNET;
// === BULL-DEPLOY-GENERATED-END ===
#[cfg(feature = "testing")]
pub const TREASURY: Pubkey = Pubkey::new_from_array(crate::testkeys::TREASURY);
#[cfg(feature = "testing")]
pub const FEE_SIGNER: Pubkey = Pubkey::new_from_array(crate::testkeys::FEE_SIGNER);
/// With `testing` the tag is localnet (3): a test quote can never be valid on devnet (1) or mainnet-beta (2).
#[cfg(feature = "testing")]
pub const CLUSTER_TAG: u32 = bull_common::cluster::CLUSTER_LOCALNET;
const _: () = assert!(bull_common::cluster::is_known(CLUSTER_TAG));

pub const DEAL_SEED: &[u8] = b"deal";
pub const SELL_VAULT_SEED: &[u8] = b"sell_vault";
pub const PAY_VAULT_SEED: &[u8] = b"pay_vault";
pub const QUOTE_SEED: &[u8] = b"quote_used";

pub const QUOTE_TAG: &[u8] = b"BULL-ESCROW-V2/fee-quote\n";
pub const CONSENT_TAG: &[u8] = b"BULL-ESCROW-V2/seller-consent\n";
