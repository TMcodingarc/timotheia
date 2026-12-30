//! Canonical fee-quote message and its digest. The Bull server signs the 32-byte DIGEST sha256(message) with the fee-signer
//! ed25519 key; the program recomputes the message from its arguments and the accounts, hashes it, and requires that hash to
//! equal both the `quote_hash` argument and the message of the Ed25519 precompile instruction. Layout (little endian):
//!   "BULL-SOL-AGREEMENT-QUOTE-v2" | program_id(32) | cluster_tag u32 | payer(32) | payee(32) | mint(32) | amount u64
//!   | expiry i64 | terms_hash(32) | conditions_hash(32) | nonce u64 | fee_lamports u64 | quote_expiry i64      (263 bytes)
//! conditions_hash = sha256(conditions blob), the blob being exactly the bytes passed as the `conditions` instruction argument
//! (see state.rs `parse_conditions`; each condition: kind u8 | party(32) | value i64 | index u8 | k u8 | n u8 | n voters x 32).
//! The cluster_tag is one of bull_common::cluster (devnet = 1, mainnet-beta = 2, localnet = 3).
use anchor_lang::prelude::*;
use bull_common::hash::sha256v;

pub const DOMAIN: &[u8] = b"BULL-SOL-AGREEMENT-QUOTE-v2";

pub struct QuoteFields<'a> {
    pub program_id: &'a Pubkey,
    pub cluster_tag: u32,
    pub payer: &'a Pubkey,
    pub payee: &'a Pubkey,
    pub mint: &'a Pubkey,
    pub amount: u64,
    pub expiry: i64,
    pub terms_hash: &'a [u8; 32],
    pub conditions_hash: &'a [u8; 32],
    pub nonce: u64,
    pub fee_lamports: u64,
    pub quote_expiry: i64,
}

/// Hash of the raw conditions blob as passed in the instruction (the same bytes the server hashed).
pub fn conditions_hash(blob: &[u8]) -> [u8; 32] {
    sha256v(&[blob])
}

pub fn message(f: &QuoteFields) -> Vec<u8> {
    let mut m = Vec::with_capacity(263);
    m.extend_from_slice(DOMAIN);
    m.extend_from_slice(f.program_id.as_ref());
    m.extend_from_slice(&f.cluster_tag.to_le_bytes());
    m.extend_from_slice(f.payer.as_ref());
    m.extend_from_slice(f.payee.as_ref());
    m.extend_from_slice(f.mint.as_ref());
    m.extend_from_slice(&f.amount.to_le_bytes());
    m.extend_from_slice(&f.expiry.to_le_bytes());
    m.extend_from_slice(f.terms_hash);
    m.extend_from_slice(f.conditions_hash);
    m.extend_from_slice(&f.nonce.to_le_bytes());
    m.extend_from_slice(&f.fee_lamports.to_le_bytes());
    m.extend_from_slice(&f.quote_expiry.to_le_bytes());
    m
}

/// The signed digest (also the `quote_hash` argument and the seed of the QuoteUsed PDA).
pub fn message_hash(msg: &[u8]) -> [u8; 32] {
    sha256v(&[msg])
}
