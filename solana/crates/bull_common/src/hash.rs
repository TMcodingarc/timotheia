//! SHA-256 and the instructions sysvar id, re-exported once so the programs need no direct Solana crate dependencies.
//! Anchor 1.x no longer re-exports `solana_program::hash` or `solana_program::sysvar::instructions::ID`.

/// The instructions sysvar address (`solana_instructions_sysvar::ID`, a re-export of `solana_sdk_ids::sysvar::instructions::ID`).
pub use solana_instructions_sysvar::ID as INSTRUCTIONS_SYSVAR_ID;

/// SHA-256 over the concatenation of `parts` (syscall on chain). Same digest as the former `solana_program::hash::hashv`.
pub fn sha256v(parts: &[&[u8]]) -> [u8; 32] {
    solana_sha256_hasher::hashv(parts).to_bytes()
}

/// The Ed25519 precompile program id as raw bytes (for `config_check`, which works on plain bytes).
pub fn ed25519_program_bytes() -> [u8; 32] {
    solana_sdk_ids::ed25519_program::ID.to_bytes()
}
