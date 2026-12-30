use anchor_lang::prelude::*;

#[error_code]
pub enum BullError {
    #[msg("bad input: check payee (not zero, not payer), amount > 0, expiry in the future, 1-8 well-formed conditions (unused fields zero, quorum 1-6 distinct voters, Veto window 3600 s to 365 days pointing at an earlier Attest), or a wrong index / destination token account")]
    BadInput,
    #[msg("fee quote rejected: the Ed25519 instruction must sit directly before this instruction, be signed by the configured fee signer over exactly the quote digest, this must be a top-level call (no CPI), and the digest must match the arguments")]
    BadQuote,
    #[msg("quote expired")]
    QuoteExpired,
    #[msg("fee above the configured cap")]
    FeeTooHigh,
    #[msg("wrong state: agreement not Open, already expired, or the objection window / attestation is not in the required state")]
    BadState,
    #[msg("conditions not all met")]
    NotMet,
    #[msg("signer not allowed")]
    NotAuthorized,
    #[msg("not expired yet")]
    NotExpired,
    #[msg("expired")]
    Expired,
    #[msg("condition kind not supported")]
    UnsupportedCondition,
    #[msg("mint rejected (Token-2022 extension or wrong owner)")]
    BadMint,
    #[msg("missing or extra remaining account for a condition")]
    BadRemainingAccounts,
    #[msg("arithmetic overflow")]
    Overflow,
    #[msg("vault balance does not match")]
    VaultMismatch,
    #[msg("caller is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("account layout version is not supported by this program build")]
    BadVersion,
}
