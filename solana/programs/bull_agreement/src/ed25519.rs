//! Thin wrapper over the shared checks in `bull_common::ed25519` (identical strictness in escrow, agreement and stream).
use crate::errors::BullError;
use anchor_lang::prelude::*;

/// The running instruction must be a top-level call of this program (no CPI), and the instruction directly BEFORE it must be an
/// Ed25519 precompile call: one signature by `signer` over exactly `digest` (the 32-byte sha256 of the canonical quote message).
/// The precompile itself fails the whole transaction if the signature is invalid.
pub fn verify_quote(instructions: &AccountInfo, signer: &Pubkey, digest: &[u8; 32]) -> Result<()> {
    bull_common::ed25519::verify_preceding(instructions, &crate::ID, signer, digest)
        .map_err(|_| error!(BullError::BadQuote))
}
