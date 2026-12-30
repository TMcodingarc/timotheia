use anchor_lang::prelude::*;
use anchor_spl::token_interface::{
    close_account, transfer_checked, CloseAccount, Mint, TokenAccount, TokenInterface,
    TransferChecked,
};
use bull_common::hash::{sha256v, INSTRUCTIONS_SYSVAR_ID};

use crate::constants::*;
use crate::ed25519::{require_top_level, verify_ed25519_at};
use crate::errors::EscrowError;
use crate::events::*;
use crate::state::*;
use crate::token_checks::check_mint_allowed;

// ---------------------------------------------------------------------------------------------------------------------
// create_deal
// ---------------------------------------------------------------------------------------------------------------------

/// Deal terms. Mints, buyer and seller come from accounts so their keys are bound without being passed twice.
/// Unlike EVM there is no "0 = default" sentinel: seller_payout and buyer_receive must be explicit, non-zero.
#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct DealParams {
    pub nonce: u64,
    pub sell_amount: u64,
    pub pay_amount: u64,
    pub deadline: i64,
    pub seller_payout: Pubkey,
    pub buyer_receive: Pubkey,
    pub fee_bps: u16,
    pub quote_expiry: i64,
    pub consent_valid_until: i64,
}

#[derive(Accounts)]
#[instruction(params: DealParams)]
pub struct CreateDeal<'info> {
    #[account(mut)]
    pub buyer: Signer<'info>,

    /// CHECK: only its pubkey is used (the depositor). It signs off-chain via the ed25519 consent, it need not exist on-chain.
    #[account(constraint = seller.key() != buyer.key() @ EscrowError::BadInput)]
    pub seller: UncheckedAccount<'info>,

    #[account(mint::token_program = sell_token_program)]
    pub sell_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mint::token_program = pay_token_program,
        constraint = pay_mint.key() != sell_mint.key() @ EscrowError::BadInput
    )]
    pub pay_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        init,
        payer = buyer,
        space = 8 + Deal::INIT_SPACE,
        seeds = [DEAL_SEED, buyer.key().as_ref(), &params.nonce.to_le_bytes()],
        bump
    )]
    pub deal: Box<Account<'info, Deal>>,

    #[account(
        init,
        payer = buyer,
        seeds = [SELL_VAULT_SEED, deal.key().as_ref()],
        bump,
        token::mint = sell_mint,
        token::authority = deal,
        token::token_program = sell_token_program
    )]
    pub sell_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        init,
        payer = buyer,
        seeds = [PAY_VAULT_SEED, deal.key().as_ref()],
        bump,
        token::mint = pay_mint,
        token::authority = deal,
        token::token_program = pay_token_program
    )]
    pub pay_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    /// `init` (never `init_if_needed`): a second creation for the same deal address fails, and the marker is never closed.
    #[account(
        init,
        payer = buyer,
        space = 8 + QuoteUsed::INIT_SPACE,
        seeds = [QUOTE_SEED, deal.key().as_ref()],
        bump
    )]
    pub quote_used: Box<Account<'info, QuoteUsed>>,

    pub sell_token_program: Interface<'info, TokenInterface>,
    pub pay_token_program: Interface<'info, TokenInterface>,

    /// CHECK: address-pinned to the instructions sysvar.
    #[account(address = INSTRUCTIONS_SYSVAR_ID)]
    pub ix_sysvar: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

/// Terms bytes shared by the quote and the consent. Fixed-width fields only, so the encoding is unambiguous:
/// program_id(32) | cluster_tag u32 | buyer | seller | seller_payout | buyer_receive | sell_mint | sell_amount u64 | pay_mint | pay_amount u64
/// | deadline i64 | nonce u64 | fee_bps u16   (all integers little endian; 32*7 + 4 + 8*4 + 2 = 262 bytes).
fn terms_bytes(ctx: &Context<CreateDeal>, p: &DealParams) -> Vec<u8> {
    let a = &ctx.accounts;
    let mut v = Vec::with_capacity(32 * 7 + 4 + 8 * 4 + 2);
    v.extend_from_slice(crate::ID.as_ref());
    v.extend_from_slice(&CLUSTER_TAG.to_le_bytes());
    v.extend_from_slice(a.buyer.key().as_ref());
    v.extend_from_slice(a.seller.key().as_ref());
    v.extend_from_slice(p.seller_payout.as_ref());
    v.extend_from_slice(p.buyer_receive.as_ref());
    v.extend_from_slice(a.sell_mint.key().as_ref());
    v.extend_from_slice(&p.sell_amount.to_le_bytes());
    v.extend_from_slice(a.pay_mint.key().as_ref());
    v.extend_from_slice(&p.pay_amount.to_le_bytes());
    v.extend_from_slice(&p.deadline.to_le_bytes());
    v.extend_from_slice(&p.nonce.to_le_bytes());
    v.extend_from_slice(&p.fee_bps.to_le_bytes()); // fee is part of the SELLER's consent too (fixes the "bind fee in consent" class)
    v
}

pub fn create_deal_handler(ctx: Context<CreateDeal>, p: DealParams) -> Result<()> {
    // Fail closed until the placeholder constants are replaced.
    require!(
        FEE_SIGNER != Pubkey::default() && TREASURY != Pubkey::default(),
        EscrowError::NotConfigured
    );

    let now = Clock::get()?.unix_timestamp;
    require!(p.sell_amount > 0 && p.pay_amount > 0, EscrowError::BadInput);
    require!(p.deadline > now, EscrowError::BadInput);
    require!(p.fee_bps <= MAX_FEE_BPS, EscrowError::FeeTooHigh);
    require!(
        now <= p.quote_expiry && now <= p.consent_valid_until,
        EscrowError::Expired
    );
    let deal_key = ctx.accounts.deal.key();
    for k in [p.seller_payout, p.buyer_receive] {
        require!(
            k != Pubkey::default() && k != deal_key && k != crate::ID,
            EscrowError::BadInput
        );
    }
    // The payout owner must not be the treasury: keeps the payout and fee token accounts distinct at settlement.
    require!(p.seller_payout != TREASURY, EscrowError::BadInput);

    check_mint_allowed(&ctx.accounts.sell_mint.to_account_info())?;
    check_mint_allowed(&ctx.accounts.pay_mint.to_account_info())?;

    // Signatures. Positions are absolute: [cur-2] quote by FEE_SIGNER, [cur-1] consent by the seller.
    // What is signed is a 32-byte DIGEST (sha256 of tag | terms | expiry), recomputed here from the instruction arguments and the
    // accounts. The bulky terms therefore never travel inside the precompile instructions (keeps the tx under 1,232 bytes).
    let sysvar = ctx.accounts.ix_sysvar.to_account_info();
    let cur = require_top_level(&sysvar)?;
    require!(cur >= 2, EscrowError::BadEd25519);
    let terms = terms_bytes(&ctx, &p);
    let quote_digest = sha256v(&[QUOTE_TAG, &terms, &p.quote_expiry.to_le_bytes()]);
    let consent_digest = sha256v(&[CONSENT_TAG, &terms, &p.consent_valid_until.to_le_bytes()]);
    verify_ed25519_at(&sysvar, cur - 2, &FEE_SIGNER, &quote_digest)?;
    verify_ed25519_at(
        &sysvar,
        cur - 1,
        &ctx.accounts.seller.key(),
        &consent_digest,
    )?;

    let d = &mut ctx.accounts.deal;
    d.buyer = ctx.accounts.buyer.key();
    d.seller = ctx.accounts.seller.key();
    d.seller_payout = p.seller_payout;
    d.buyer_receive = p.buyer_receive;
    d.sell_mint = ctx.accounts.sell_mint.key();
    d.pay_mint = ctx.accounts.pay_mint.key();
    d.sell_amount = p.sell_amount;
    d.pay_amount = p.pay_amount;
    d.deadline = p.deadline;
    d.nonce = p.nonce;
    d.fee_bps = p.fee_bps;
    d.buyer_funded = false;
    d.seller_funded = false;
    d.bump = ctx.bumps.deal;
    d.sell_vault_bump = ctx.bumps.sell_vault;
    d.pay_vault_bump = ctx.bumps.pay_vault;
    d.pay_refunded = false;
    d.sell_refunded = false;
    d.version = ACCOUNT_VERSION;
    d._reserved = [0u8; 32];
    ctx.accounts.quote_used.used = true;

    emit!(DealCreated {
        deal: deal_key,
        buyer: d.buyer,
        seller: d.seller,
        fee_bps: d.fee_bps
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// fund_payment / fund_tokens
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Accounts)]
pub struct FundPayment<'info> {
    pub buyer: Signer<'info>,

    #[account(mut, has_one = buyer @ EscrowError::NotParty, has_one = pay_mint @ EscrowError::BadInput, constraint = deal.version == ACCOUNT_VERSION @ EscrowError::BadVersion)]
    pub deal: Box<Account<'info, Deal>>,

    #[account(mint::token_program = pay_token_program)]
    pub pay_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        seeds = [PAY_VAULT_SEED, deal.key().as_ref()],
        bump = deal.pay_vault_bump,
        token::mint = pay_mint,
        token::authority = deal,
        token::token_program = pay_token_program
    )]
    pub pay_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = pay_mint,
        token::authority = buyer,
        token::token_program = pay_token_program,
        constraint = buyer_pay_ata.key() != pay_vault.key() @ EscrowError::BadInput
    )]
    pub buyer_pay_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    pub pay_token_program: Interface<'info, TokenInterface>,
}

pub fn fund_payment_handler(ctx: Context<FundPayment>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let d = &mut ctx.accounts.deal;
    require!(now <= d.deadline, EscrowError::DealExpired);
    require!(!d.buyer_funded, EscrowError::BadState);
    require!(!d.pay_refunded && !d.sell_refunded, EscrowError::BadState); // a half-refunded deal takes no more deposits
    d.buyer_funded = true; // effects before interactions

    let before = ctx.accounts.pay_vault.amount;
    transfer_checked(
        CpiContext::new(
            ctx.accounts.pay_token_program.key(),
            TransferChecked {
                from: ctx.accounts.buyer_pay_ata.to_account_info(),
                mint: ctx.accounts.pay_mint.to_account_info(),
                to: ctx.accounts.pay_vault.to_account_info(),
                authority: ctx.accounts.buyer.to_account_info(),
            },
        ),
        d.pay_amount,
        ctx.accounts.pay_mint.decimals,
    )?;
    ctx.accounts.pay_vault.reload()?;
    let got = ctx
        .accounts
        .pay_vault
        .amount
        .checked_sub(before)
        .ok_or(EscrowError::Overflow)?;
    require!(got == d.pay_amount, EscrowError::WrongAmount); // exact amount in, else revert (no fee-on-transfer)
    emit!(Funded {
        deal: d.key(),
        by: ctx.accounts.buyer.key()
    });
    Ok(())
}

#[derive(Accounts)]
pub struct FundTokens<'info> {
    pub seller: Signer<'info>,

    #[account(mut, has_one = seller @ EscrowError::NotParty, has_one = sell_mint @ EscrowError::BadInput, constraint = deal.version == ACCOUNT_VERSION @ EscrowError::BadVersion)]
    pub deal: Box<Account<'info, Deal>>,

    #[account(mint::token_program = sell_token_program)]
    pub sell_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        seeds = [SELL_VAULT_SEED, deal.key().as_ref()],
        bump = deal.sell_vault_bump,
        token::mint = sell_mint,
        token::authority = deal,
        token::token_program = sell_token_program
    )]
    pub sell_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    #[account(
        mut,
        token::mint = sell_mint,
        token::authority = seller,
        token::token_program = sell_token_program,
        constraint = seller_sell_ata.key() != sell_vault.key() @ EscrowError::BadInput
    )]
    pub seller_sell_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    pub sell_token_program: Interface<'info, TokenInterface>,
}

pub fn fund_tokens_handler(ctx: Context<FundTokens>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let d = &mut ctx.accounts.deal;
    require!(now <= d.deadline, EscrowError::DealExpired);
    require!(!d.seller_funded, EscrowError::BadState);
    require!(!d.pay_refunded && !d.sell_refunded, EscrowError::BadState); // a half-refunded deal takes no more deposits
    d.seller_funded = true;

    let before = ctx.accounts.sell_vault.amount;
    transfer_checked(
        CpiContext::new(
            ctx.accounts.sell_token_program.key(),
            TransferChecked {
                from: ctx.accounts.seller_sell_ata.to_account_info(),
                mint: ctx.accounts.sell_mint.to_account_info(),
                to: ctx.accounts.sell_vault.to_account_info(),
                authority: ctx.accounts.seller.to_account_info(),
            },
        ),
        d.sell_amount,
        ctx.accounts.sell_mint.decimals,
    )?;
    ctx.accounts.sell_vault.reload()?;
    let got = ctx
        .accounts
        .sell_vault
        .amount
        .checked_sub(before)
        .ok_or(EscrowError::Overflow)?;
    require!(got == d.sell_amount, EscrowError::WrongAmount);
    emit!(Funded {
        deal: d.key(),
        by: ctx.accounts.seller.key()
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// settle
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Settle<'info> {
    /// Rent of the deal and both vaults goes back to the buyer (who paid it). Pinned to the stored buyer.
    /// CHECK: address-pinned to deal.buyer; only receives lamports.
    #[account(mut, address = deal.buyer @ EscrowError::NotParty)]
    pub rent_receiver: UncheckedAccount<'info>,

    #[account(
        mut,
        close = rent_receiver,
        has_one = sell_mint @ EscrowError::BadInput,
        has_one = pay_mint @ EscrowError::BadInput,
        constraint = deal.buyer_funded && deal.seller_funded @ EscrowError::BadState,
        constraint = deal.version == ACCOUNT_VERSION @ EscrowError::BadVersion
    )]
    pub deal: Box<Account<'info, Deal>>,

    #[account(mint::token_program = sell_token_program)]
    pub sell_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mint::token_program = pay_token_program)]
    pub pay_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        seeds = [SELL_VAULT_SEED, deal.key().as_ref()],
        bump = deal.sell_vault_bump,
        token::mint = sell_mint,
        token::authority = deal,
        token::token_program = sell_token_program
    )]
    pub sell_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [PAY_VAULT_SEED, deal.key().as_ref()],
        bump = deal.pay_vault_bump,
        token::mint = pay_mint,
        token::authority = deal,
        token::token_program = pay_token_program
    )]
    pub pay_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Token account (sell mint) owned by deal.buyer_receive.
    #[account(
        mut,
        token::mint = sell_mint,
        token::authority = deal.buyer_receive,
        token::token_program = sell_token_program
    )]
    pub buyer_receive_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Token account (pay mint) owned by deal.seller_payout.
    #[account(
        mut,
        token::mint = pay_mint,
        token::authority = deal.seller_payout,
        token::token_program = pay_token_program
    )]
    pub seller_payout_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Token account (pay mint) owned by the constant TREASURY. Distinct from the payout account because
    /// create_deal forbids seller_payout == TREASURY.
    #[account(
        mut,
        token::mint = pay_mint,
        token::authority = TREASURY,
        token::token_program = pay_token_program
    )]
    pub treasury_pay_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    pub sell_token_program: Interface<'info, TokenInterface>,
    pub pay_token_program: Interface<'info, TokenInterface>,
}

pub fn settle_handler(ctx: Context<Settle>) -> Result<()> {
    require!(TREASURY != Pubkey::default(), EscrowError::NotConfigured);
    let now = Clock::get()?.unix_timestamp;
    let d = &ctx.accounts.deal;
    require!(now <= d.deadline, EscrowError::DealExpired);
    require!(d.fee_bps <= MAX_FEE_BPS, EscrowError::FeeTooHigh); // defence in depth, already checked at creation

    // fee = pay_amount * fee_bps / 10_000 (round down, as on EVM), in u128 so it cannot overflow.
    let fee_u128 = (d.pay_amount as u128)
        .checked_mul(d.fee_bps as u128)
        .ok_or(EscrowError::Overflow)?
        / BPS_DENOM;
    let fee: u64 = u64::try_from(fee_u128).map_err(|_| error!(EscrowError::Overflow))?;

    // Sweep the WHOLE vault balances, not just the nominal amounts, so a donation into a vault cannot make
    // close_account fail (griefing). Surplus goes to the receiver / seller.
    let sell_total = ctx.accounts.sell_vault.amount;
    let pay_total = ctx.accounts.pay_vault.amount;
    require!(
        sell_total >= d.sell_amount && pay_total >= d.pay_amount,
        EscrowError::BadState
    );
    let seller_gets = pay_total.checked_sub(fee).ok_or(EscrowError::Overflow)?;

    let nonce = d.nonce.to_le_bytes();
    let buyer = d.buyer;
    let bump = [d.bump];
    let seeds: &[&[u8]] = &[DEAL_SEED, buyer.as_ref(), &nonce, &bump];
    let signer = &[seeds];
    let deal_ai = ctx.accounts.deal.to_account_info();

    // 1. sell asset -> buyer_receive
    xfer(
        &ctx.accounts.sell_token_program,
        &ctx.accounts.sell_vault,
        &ctx.accounts.sell_mint,
        &ctx.accounts.buyer_receive_ata,
        &deal_ai,
        sell_total,
        signer,
    )?;
    // 2. payment minus fee -> seller_payout
    xfer(
        &ctx.accounts.pay_token_program,
        &ctx.accounts.pay_vault,
        &ctx.accounts.pay_mint,
        &ctx.accounts.seller_payout_ata,
        &deal_ai,
        seller_gets,
        signer,
    )?;
    // 3. fee -> treasury (skipped when 0)
    if fee > 0 {
        xfer(
            &ctx.accounts.pay_token_program,
            &ctx.accounts.pay_vault,
            &ctx.accounts.pay_mint,
            &ctx.accounts.treasury_pay_ata,
            &deal_ai,
            fee,
            signer,
        )?;
    }
    // 4. close both vaults, rent to the buyer
    close_vault(
        &ctx.accounts.sell_token_program,
        &ctx.accounts.sell_vault,
        &ctx.accounts.rent_receiver,
        &deal_ai,
        signer,
    )?;
    close_vault(
        &ctx.accounts.pay_token_program,
        &ctx.accounts.pay_vault,
        &ctx.accounts.rent_receiver,
        &deal_ai,
        signer,
    )?;

    emit!(Settled {
        deal: ctx.accounts.deal.key(),
        fee
    });
    Ok(()) // `close = rent_receiver` closes the Deal account on exit
}

// ---------------------------------------------------------------------------------------------------------------------
// cancel
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Accounts)]
pub struct Cancel<'info> {
    pub caller: Signer<'info>,

    /// CHECK: address-pinned to deal.buyer; only receives lamports.
    #[account(mut, address = deal.buyer @ EscrowError::NotParty)]
    pub rent_receiver: UncheckedAccount<'info>,

    #[account(
        mut,
        close = rent_receiver,
        has_one = sell_mint @ EscrowError::BadInput,
        has_one = pay_mint @ EscrowError::BadInput,
        constraint = deal.version == ACCOUNT_VERSION @ EscrowError::BadVersion
    )]
    pub deal: Box<Account<'info, Deal>>,

    #[account(mint::token_program = sell_token_program)]
    pub sell_mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mint::token_program = pay_token_program)]
    pub pay_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        seeds = [SELL_VAULT_SEED, deal.key().as_ref()],
        bump = deal.sell_vault_bump,
        token::mint = sell_mint,
        token::authority = deal,
        token::token_program = sell_token_program
    )]
    pub sell_vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut,
        seeds = [PAY_VAULT_SEED, deal.key().as_ref()],
        bump = deal.pay_vault_bump,
        token::mint = pay_mint,
        token::authority = deal,
        token::token_program = pay_token_program
    )]
    pub pay_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Refund of the payment: a pay-mint token account owned by the BUYER (never by the caller).
    #[account(
        mut,
        token::mint = pay_mint,
        token::authority = deal.buyer,
        token::token_program = pay_token_program
    )]
    pub buyer_pay_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Refund of the sell asset: a sell-mint token account owned by the SELLER (the depositor).
    #[account(
        mut,
        token::mint = sell_mint,
        token::authority = deal.seller,
        token::token_program = sell_token_program
    )]
    pub seller_sell_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    pub sell_token_program: Interface<'info, TokenInterface>,
    pub pay_token_program: Interface<'info, TokenInterface>,
}

pub fn cancel_handler(ctx: Context<Cancel>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let d = &ctx.accounts.deal;
    let c = ctx.accounts.caller.key();
    require!(
        c == d.buyer || c == d.seller || now > d.deadline,
        EscrowError::NotParty
    );

    let nonce = d.nonce.to_le_bytes();
    let buyer = d.buyer;
    let bump = [d.bump];
    let seeds: &[&[u8]] = &[DEAL_SEED, buyer.as_ref(), &nonce, &bump];
    let signer = &[seeds];
    let deal_ai = ctx.accounts.deal.to_account_info();

    // Refund whole vault balances (includes any donation) to the depositors, then close the vaults.
    let pay_total = ctx.accounts.pay_vault.amount;
    let sell_total = ctx.accounts.sell_vault.amount;
    if pay_total > 0 {
        xfer(
            &ctx.accounts.pay_token_program,
            &ctx.accounts.pay_vault,
            &ctx.accounts.pay_mint,
            &ctx.accounts.buyer_pay_ata,
            &deal_ai,
            pay_total,
            signer,
        )?;
    }
    if sell_total > 0 {
        xfer(
            &ctx.accounts.sell_token_program,
            &ctx.accounts.sell_vault,
            &ctx.accounts.sell_mint,
            &ctx.accounts.seller_sell_ata,
            &deal_ai,
            sell_total,
            signer,
        )?;
    }
    close_vault(
        &ctx.accounts.sell_token_program,
        &ctx.accounts.sell_vault,
        &ctx.accounts.rent_receiver,
        &deal_ai,
        signer,
    )?;
    close_vault(
        &ctx.accounts.pay_token_program,
        &ctx.accounts.pay_vault,
        &ctx.accounts.rent_receiver,
        &deal_ai,
        signer,
    )?;

    emit!(Cancelled {
        deal: ctx.accounts.deal.key(),
        by: c
    });
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// refund_payment / refund_tokens (per-side refund: a frozen vault on one side cannot trap the other side's deposit)
// ---------------------------------------------------------------------------------------------------------------------

#[derive(Accounts)]
pub struct RefundPayment<'info> {
    pub caller: Signer<'info>,

    /// CHECK: address-pinned to deal.buyer; only receives lamports.
    #[account(mut, address = deal.buyer @ EscrowError::NotParty)]
    pub rent_receiver: UncheckedAccount<'info>,

    /// Not closed by a constraint: the handler closes it only when the other side is already refunded.
    #[account(mut, has_one = pay_mint @ EscrowError::BadInput, constraint = deal.version == ACCOUNT_VERSION @ EscrowError::BadVersion)]
    pub deal: Box<Account<'info, Deal>>,

    #[account(mint::token_program = pay_token_program)]
    pub pay_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        seeds = [PAY_VAULT_SEED, deal.key().as_ref()],
        bump = deal.pay_vault_bump,
        token::mint = pay_mint,
        token::authority = deal,
        token::token_program = pay_token_program
    )]
    pub pay_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Refund of the payment: a pay-mint token account owned by the BUYER (never by the caller).
    #[account(
        mut,
        token::mint = pay_mint,
        token::authority = deal.buyer,
        token::token_program = pay_token_program
    )]
    pub buyer_pay_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    pub pay_token_program: Interface<'info, TokenInterface>,
}

pub fn refund_payment_handler(ctx: Context<RefundPayment>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let c = ctx.accounts.caller.key();
    let d = &mut ctx.accounts.deal;
    require!(
        c == d.buyer || c == d.seller || now > d.deadline,
        EscrowError::NotParty
    );
    require!(!d.pay_refunded, EscrowError::BadState);
    d.pay_refunded = true; // effects before interactions
    let both = d.sell_refunded;
    let nonce = d.nonce.to_le_bytes();
    let buyer = d.buyer;
    let bump = [d.bump];
    let seeds: &[&[u8]] = &[DEAL_SEED, buyer.as_ref(), &nonce, &bump];
    let signer = &[seeds];
    let deal_ai = ctx.accounts.deal.to_account_info();

    // Whole vault balance (includes any donation) back to the buyer, then close this vault only.
    let pay_total = ctx.accounts.pay_vault.amount;
    xfer(
        &ctx.accounts.pay_token_program,
        &ctx.accounts.pay_vault,
        &ctx.accounts.pay_mint,
        &ctx.accounts.buyer_pay_ata,
        &deal_ai,
        pay_total,
        signer,
    )?;
    close_vault(
        &ctx.accounts.pay_token_program,
        &ctx.accounts.pay_vault,
        &ctx.accounts.rent_receiver,
        &deal_ai,
        signer,
    )?;

    let deal_key = ctx.accounts.deal.key();
    emit!(Refunded {
        deal: deal_key,
        by: c,
        pay_side: true
    });
    if both {
        // Both vaults are gone: close the Deal too (rent to the buyer).
        anchor_lang::AccountsClose::close(&*ctx.accounts.deal, ctx.accounts.rent_receiver.to_account_info())?;
        emit!(Cancelled {
            deal: deal_key,
            by: c
        });
    }
    Ok(())
}

#[derive(Accounts)]
pub struct RefundTokens<'info> {
    pub caller: Signer<'info>,

    /// CHECK: address-pinned to deal.buyer; only receives lamports.
    #[account(mut, address = deal.buyer @ EscrowError::NotParty)]
    pub rent_receiver: UncheckedAccount<'info>,

    /// Not closed by a constraint: the handler closes it only when the other side is already refunded.
    #[account(mut, has_one = sell_mint @ EscrowError::BadInput, constraint = deal.version == ACCOUNT_VERSION @ EscrowError::BadVersion)]
    pub deal: Box<Account<'info, Deal>>,

    #[account(mint::token_program = sell_token_program)]
    pub sell_mint: Box<InterfaceAccount<'info, Mint>>,

    #[account(
        mut,
        seeds = [SELL_VAULT_SEED, deal.key().as_ref()],
        bump = deal.sell_vault_bump,
        token::mint = sell_mint,
        token::authority = deal,
        token::token_program = sell_token_program
    )]
    pub sell_vault: Box<InterfaceAccount<'info, TokenAccount>>,

    /// Refund of the sell asset: a sell-mint token account owned by the SELLER (the depositor).
    #[account(
        mut,
        token::mint = sell_mint,
        token::authority = deal.seller,
        token::token_program = sell_token_program
    )]
    pub seller_sell_ata: Box<InterfaceAccount<'info, TokenAccount>>,

    pub sell_token_program: Interface<'info, TokenInterface>,
}

pub fn refund_tokens_handler(ctx: Context<RefundTokens>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let c = ctx.accounts.caller.key();
    let d = &mut ctx.accounts.deal;
    require!(
        c == d.buyer || c == d.seller || now > d.deadline,
        EscrowError::NotParty
    );
    require!(!d.sell_refunded, EscrowError::BadState);
    d.sell_refunded = true; // effects before interactions
    let both = d.pay_refunded;
    let nonce = d.nonce.to_le_bytes();
    let buyer = d.buyer;
    let bump = [d.bump];
    let seeds: &[&[u8]] = &[DEAL_SEED, buyer.as_ref(), &nonce, &bump];
    let signer = &[seeds];
    let deal_ai = ctx.accounts.deal.to_account_info();

    let sell_total = ctx.accounts.sell_vault.amount;
    xfer(
        &ctx.accounts.sell_token_program,
        &ctx.accounts.sell_vault,
        &ctx.accounts.sell_mint,
        &ctx.accounts.seller_sell_ata,
        &deal_ai,
        sell_total,
        signer,
    )?;
    close_vault(
        &ctx.accounts.sell_token_program,
        &ctx.accounts.sell_vault,
        &ctx.accounts.rent_receiver,
        &deal_ai,
        signer,
    )?;

    let deal_key = ctx.accounts.deal.key();
    emit!(Refunded {
        deal: deal_key,
        by: c,
        pay_side: false
    });
    if both {
        anchor_lang::AccountsClose::close(&*ctx.accounts.deal, ctx.accounts.rent_receiver.to_account_info())?;
        emit!(Cancelled {
            deal: deal_key,
            by: c
        });
    }
    Ok(())
}

// ---------------------------------------------------------------------------------------------------------------------
// helpers
// ---------------------------------------------------------------------------------------------------------------------

fn xfer<'info>(
    program: &Interface<'info, TokenInterface>,
    from: &InterfaceAccount<'info, TokenAccount>,
    mint: &InterfaceAccount<'info, Mint>,
    to: &InterfaceAccount<'info, TokenAccount>,
    authority: &AccountInfo<'info>,
    amount: u64,
    signer: &[&[&[u8]]],
) -> Result<()> {
    if amount == 0 {
        return Ok(());
    }
    transfer_checked(
        CpiContext::new_with_signer(
            program.key(),
            TransferChecked {
                from: from.to_account_info(),
                mint: mint.to_account_info(),
                to: to.to_account_info(),
                authority: authority.clone(),
            },
            signer,
        ),
        amount,
        mint.decimals,
    )
}

fn close_vault<'info>(
    program: &Interface<'info, TokenInterface>,
    vault: &InterfaceAccount<'info, TokenAccount>,
    destination: &UncheckedAccount<'info>,
    authority: &AccountInfo<'info>,
    signer: &[&[&[u8]]],
) -> Result<()> {
    close_account(CpiContext::new_with_signer(
        program.key(),
        CloseAccount {
            account: vault.to_account_info(),
            destination: destination.to_account_info(),
            authority: authority.clone(),
        },
        signer,
    ))
}
