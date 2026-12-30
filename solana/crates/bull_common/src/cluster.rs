//! Cluster tags. Solana has no chain id, so every signed quote binds one of these u32 constants; the server (lib/solquote.ts
//! SOL_CLUSTER_TAG) uses the same numbers. THE mapping, written down once:
//!
//!   devnet = 1, mainnet-beta = 2, localnet = 3.
//!
//! Zero is never valid (an unset field must not be accepted as a cluster). Encoding in every signed message: u32 little endian.
//! - bull_escrow: compile-time constant `CLUSTER_TAG` in its constants.rs (set per build).
//! - bull_agreement / bull_stream: `Config.cluster_tag`, written once by `initialize_config`, which rejects any value not listed here.
pub const CLUSTER_DEVNET: u32 = 1;
pub const CLUSTER_MAINNET: u32 = 2;
pub const CLUSTER_LOCALNET: u32 = 3;

pub const fn is_known(tag: u32) -> bool {
    tag == CLUSTER_DEVNET || tag == CLUSTER_MAINNET || tag == CLUSTER_LOCALNET
}
