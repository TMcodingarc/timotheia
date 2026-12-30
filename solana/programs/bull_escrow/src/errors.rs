use anchor_lang::prelude::*;

#[error_code]
pub enum EscrowError {
    #[msg("Program constants (treasury / fee signer) are not configured")]
    NotConfigured,
    #[msg("Invalid input: zero amount, deadline not in the future, seller equals buyer, same mint on both sides, zero/program/deal/treasury payout or receive key, or a token account that is the vault itself or does not belong to the stored party")]
    BadInput,
    #[msg("Fee above the hard cap")]
    FeeTooHigh,
    #[msg("Quote or consent expired")]
    Expired,
    #[msg("Deal deadline passed")]
    DealExpired,
    #[msg("Deal is not in a state that allows this")]
    BadState,
    #[msg("Caller is not allowed to do this")]
    NotParty,
    #[msg("Deposit amount differs from the requested amount (fee-on-transfer or hook token)")]
    WrongAmount,
    #[msg("Mint uses a Token-2022 extension that is not on the allow-list")]
    UnsupportedMintExtension,
    #[msg("Mint is not owned by the SPL Token or Token-2022 program")]
    BadMintOwner,
    #[msg("Missing or malformed ed25519 verification instruction: create_deal needs two Ed25519 precompile instructions directly before it (quote at cur-2, seller consent at cur-1), each with one signature and a 32-byte message, and must be a top-level call (no CPI)")]
    BadEd25519,
    #[msg("Signature or signer does not match: the fee quote must be signed by the program FEE_SIGNER and the consent by the seller, each over the sha256 digest of exactly these terms")]
    BadSignature,
    #[msg("Arithmetic overflow")]
    Overflow,
    #[msg("Account layout version is not supported by this program build")]
    BadVersion,
}
