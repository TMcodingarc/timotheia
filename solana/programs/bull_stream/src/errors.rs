use anchor_lang::prelude::*;

#[error_code]
pub enum BullError {
    #[msg("bad input: check payee (not zero), amount > 0, duration 1 s to 10 years, cliff/step 0..duration, start 0 or not in the past, Stream: payee/arbiter/payer distinct and no cliff/step, Vesting: no arbiter, or a wrong destination token account")]
    BadInput,
    #[msg("fee quote rejected: the Ed25519 instruction must sit directly before this instruction, be signed by the configured fee signer over exactly the quote digest, this must be a top-level call (no CPI), and the digest must match the arguments")]
    BadQuote,
    #[msg("quote expired")]
    QuoteExpired,
    #[msg("fee above the configured cap")]
    FeeTooHigh,
    #[msg("stream not open (or not a Stream kind for cancel/pause/resume, or not Done for close_stream)")]
    NotOpen,
    #[msg("signer not allowed")]
    NotAuthorized,
    #[msg("nothing to withdraw")]
    Nothing,
    #[msg("mint rejected (Token-2022 extension or wrong owner)")]
    BadMint,
    #[msg("arithmetic overflow")]
    Overflow,
    #[msg("vault balance does not match")]
    VaultMismatch,
    #[msg("caller is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("account layout version is not supported by this program build")]
    BadVersion,
}
