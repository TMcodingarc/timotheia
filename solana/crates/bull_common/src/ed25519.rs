//! Instructions-sysvar plumbing around `ed25519_data::check_ed25519_data`. (UNVERIFIED: the
//! exact fn signatures were read from solana-sdk master (instructions-sysvar), the 3.x release line is what Anchor 1.x depends on).
use crate::ed25519_data::{check_ed25519_data, Ed25519Error};
use anchor_lang::prelude::*;
use solana_instructions_sysvar::{load_current_index_checked, load_instruction_at_checked};
use solana_sdk_ids::ed25519_program;

/// The currently running instruction must be a TOP-LEVEL instruction of `program_id` (not a CPI), because the signed ed25519
/// instructions are located by absolute position next to it. Returns the current instruction index. Used by ALL create paths.
pub fn require_top_level(
    ix_sysvar: &AccountInfo,
    program_id: &Pubkey,
) -> std::result::Result<usize, Ed25519Error> {
    let cur =
        load_current_index_checked(ix_sysvar).map_err(|_| Ed25519Error::NotTopLevel)? as usize;
    let me = load_instruction_at_checked(cur, ix_sysvar).map_err(|_| Ed25519Error::NotTopLevel)?;
    if me.program_id != *program_id {
        return Err(Ed25519Error::NotTopLevel);
    }
    Ok(cur)
}

/// The instruction at absolute `index` must be an Ed25519 precompile call (no accounts) that verified exactly one signature by
/// `signer` over exactly `msg` (see `check_ed25519_data` for the strictness, which is the same in all three programs).
pub fn verify_ed25519_at(
    ix_sysvar: &AccountInfo,
    index: usize,
    signer: &Pubkey,
    msg: &[u8],
) -> std::result::Result<(), Ed25519Error> {
    let ix = load_instruction_at_checked(index, ix_sysvar).map_err(|_| Ed25519Error::NotEd25519)?;
    if ix.program_id != ed25519_program::ID || !ix.accounts.is_empty() {
        return Err(Ed25519Error::NotEd25519);
    }
    check_ed25519_data(&ix.data, signer.as_ref(), msg)
}

/// Agreement and stream: top-level check, then the instruction directly BEFORE the current one (cur-1) is verified.
pub fn verify_preceding(
    ix_sysvar: &AccountInfo,
    program_id: &Pubkey,
    signer: &Pubkey,
    msg: &[u8],
) -> std::result::Result<(), Ed25519Error> {
    let cur = require_top_level(ix_sysvar, program_id)?;
    if cur == 0 {
        return Err(Ed25519Error::NotEd25519);
    }
    verify_ed25519_at(ix_sysvar, cur - 1, signer, msg)
}
