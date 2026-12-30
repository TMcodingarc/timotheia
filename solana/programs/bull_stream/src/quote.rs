//! Canonical fee-quote message (all integers little endian). The server signs the 32-byte DIGEST sha256(message); the program recomputes the
//! message, hashes it, and requires the hash to equal both the `quote_hash` argument and the Ed25519 precompile message (253 bytes):
//!   "BULL-SOL-STREAM-QUOTE-v2" | program_id(32) | cluster_tag u32 (bull_common::cluster: devnet 1, mainnet-beta 2, localnet 3) | kind u8 | payer(32) | payee(32) | arbiter(32) | mint(32)
//!   | amount u64 | start i64 | duration i64 | cliff_secs i64 | step_secs i64 | nonce u64 | fee_lamports u64 | quote_expiry i64
//! `payee` is the beneficiary for vesting (EVM v4 note: the vesting quote now binds the beneficiary).
use anchor_lang::prelude::*;
use bull_common::hash::sha256v;

pub const DOMAIN: &[u8] = b"BULL-SOL-STREAM-QUOTE-v2";

pub struct QuoteFields<'a> {
    pub program_id: &'a Pubkey,
    pub cluster_tag: u32,
    pub kind: u8,
    pub payer: &'a Pubkey,
    pub payee: &'a Pubkey,
    pub arbiter: &'a Pubkey,
    pub mint: &'a Pubkey,
    pub amount: u64,
    pub start: i64,
    pub duration: i64,
    pub cliff_secs: i64,
    pub step_secs: i64,
    pub nonce: u64,
    pub fee_lamports: u64,
    pub quote_expiry: i64,
}

pub fn message(f: &QuoteFields) -> Vec<u8> {
    let mut m = Vec::with_capacity(320);
    m.extend_from_slice(DOMAIN);
    m.extend_from_slice(f.program_id.as_ref());
    m.extend_from_slice(&f.cluster_tag.to_le_bytes());
    m.push(f.kind);
    m.extend_from_slice(f.payer.as_ref());
    m.extend_from_slice(f.payee.as_ref());
    m.extend_from_slice(f.arbiter.as_ref());
    m.extend_from_slice(f.mint.as_ref());
    m.extend_from_slice(&f.amount.to_le_bytes());
    m.extend_from_slice(&f.start.to_le_bytes());
    m.extend_from_slice(&f.duration.to_le_bytes());
    m.extend_from_slice(&f.cliff_secs.to_le_bytes());
    m.extend_from_slice(&f.step_secs.to_le_bytes());
    m.extend_from_slice(&f.nonce.to_le_bytes());
    m.extend_from_slice(&f.fee_lamports.to_le_bytes());
    m.extend_from_slice(&f.quote_expiry.to_le_bytes());
    m
}

/// The signed digest (also the `quote_hash` argument and the seed of the QuoteUsed PDA).
pub fn message_hash(msg: &[u8]) -> [u8; 32] {
    sha256v(&[msg])
}
