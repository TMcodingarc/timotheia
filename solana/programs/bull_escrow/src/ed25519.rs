//! Thin wrapper over the shared checks in `bull_common::ed25519` (identical strictness in escrow, agreement and stream).
use anchor_lang::prelude::*;

use crate::errors::EscrowError;

fn map(e: bull_common::ed25519_data::Ed25519Error) -> Error {
    if e.is_mismatch() {
        error!(EscrowError::BadSignature)
    } else {
        error!(EscrowError::BadEd25519)
    }
}

/// The running instruction must be a top-level call of this program (no CPI). Returns its index.
pub fn require_top_level(ix_sysvar: &AccountInfo) -> Result<usize> {
    bull_common::ed25519::require_top_level(ix_sysvar, &crate::ID).map_err(map)
}

/// Instruction at `index` must be an Ed25519 precompile call, one signature by `signer` over exactly `msg` (a 32-byte digest here).
pub fn verify_ed25519_at(
    ix_sysvar: &AccountInfo,
    index: usize,
    signer: &Pubkey,
    msg: &[u8],
) -> Result<()> {
    bull_common::ed25519::verify_ed25519_at(ix_sysvar, index, signer, msg).map_err(map)
}
