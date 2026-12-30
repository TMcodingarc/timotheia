//! Bull escrow / RFQ / DvP program for Solana. See solana/README.md.
//! Mirrors contracts/BullEscrow.sol (v3): two-party swap, fee taken from the payment, hard cap 250 bps, fee to a fixed
//! treasury (no burner), fee quote signed by an ed25519 fee signer, seller consent bound to the exact terms, refund + expiry,
//! no admin / no pause / no custody by Bull. Funds sit in PDA-owned vaults that only this program can move.
use anchor_lang::prelude::*;

pub mod constants;
pub mod ed25519;
pub mod errors;
pub mod events;
pub mod instructions;
pub mod state;
/// TEST KEYS for the integration tests (solana/tests). Exists ONLY with `--features testing`; a normal build does not compile this module at all.
#[cfg(feature = "testing")]
pub mod testkeys;
pub mod token_checks;

use instructions::*;

// PLACEHOLDER id (random 32 bytes, NO known keypair; it was the system program id before, which can never be deployed). Replace via `anchor keys sync`
// once a real program keypair exists. The same value is the localnet id in Anchor.toml, so `anchor test` can load the program there.
declare_id!("AVifPmh2LWqsMcZHtjEqHExa7NUAcMxFnpWvLCyY3Wg5");

#[program]
pub mod bull_escrow {
    use super::*;

    /// Buyer opens a deal. Needs, directly before this instruction in the same transaction, two Ed25519 precompile
    /// instructions: [cur-2] fee quote by FEE_SIGNER, [cur-1] consent by the seller. Creates deal + both vaults.
    pub fn create_deal(ctx: Context<CreateDeal>, params: DealParams) -> Result<()> {
        instructions::create_deal_handler(ctx, params)
    }

    /// Buyer deposits the payment into the pay vault.
    pub fn fund_payment(ctx: Context<FundPayment>) -> Result<()> {
        instructions::fund_payment_handler(ctx)
    }

    /// Seller deposits the sell asset into the sell vault.
    pub fn fund_tokens(ctx: Context<FundTokens>) -> Result<()> {
        instructions::fund_tokens_handler(ctx)
    }

    /// Permissionless. Once both sides are funded (and before the deadline) swaps both vaults, takes the fee, closes everything.
    /// Put it in the same transaction as the second funding instruction for EVM-like atomic settlement.
    pub fn settle(ctx: Context<Settle>) -> Result<()> {
        instructions::settle_handler(ctx)
    }

    /// Refunds both vaults and closes the deal. Buyer or seller any time before settlement, anyone after the deadline.
    pub fn cancel(ctx: Context<Cancel>) -> Result<()> {
        instructions::cancel_handler(ctx)
    }

    /// Refunds ONLY the payment vault to the buyer and closes it (same callers as `cancel`). Use it when the other vault is frozen and `cancel` cannot
    /// move it. The deal is closed by whichever of refund_payment / refund_tokens comes second.
    pub fn refund_payment(ctx: Context<RefundPayment>) -> Result<()> {
        instructions::refund_payment_handler(ctx)
    }

    /// Refunds ONLY the sell vault to the seller and closes it (same callers as `cancel`). Mirror of refund_payment.
    pub fn refund_tokens(ctx: Context<RefundTokens>) -> Result<()> {
        instructions::refund_tokens_handler(ctx)
    }
}
