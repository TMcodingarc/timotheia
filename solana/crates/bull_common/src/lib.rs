//! Shared code of the three Bull Solana programs (escrow, agreement, stream).
//! Exists so that two security-relevant things are defined ONCE: the cluster tag encoding and the Ed25519 precompile check.
pub mod cluster;
pub mod config_check;
pub mod ed25519;
pub mod ed25519_data;
pub mod hash;
