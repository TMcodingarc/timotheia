use crate::state::*;
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = Config::SIZE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    // Only the program's upgrade authority may create the config (prevents init front-running).
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::BullAgreement>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ crate::errors::BullError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64, quote_hash: [u8; 32])]
pub struct CreateAgreement<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(mut, address = config.treasury)]
    pub treasury: SystemAccount<'info>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = payer, token::token_program = token_program)]
    pub payer_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        init, payer = payer, space = Agreement::SIZE,
        seeds = [b"agr", payer.key().as_ref(), &nonce.to_le_bytes()], bump
    )]
    pub agreement: Box<Account<'info, Agreement>>,
    #[account(
        init, payer = payer,
        seeds = [b"vault", agreement.key().as_ref()], bump,
        token::mint = mint, token::authority = agreement, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(init, payer = payer, space = QuoteUsed::SIZE, seeds = [b"quote", quote_hash.as_ref()], bump)]
    pub quote_used: Box<Account<'info, QuoteUsed>>,
    /// CHECK: must be the instructions sysvar
    #[account(address = bull_common::hash::INSTRUCTIONS_SYSVAR_ID)]
    pub instructions: UncheckedAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
    pub system_program: Program<'info, System>,
}

/// Attest / object / vote: one signer, one agreement.
#[derive(Accounts)]
pub struct Act<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [b"agr", agreement.payer.as_ref(), &agreement.nonce.to_le_bytes()], bump = agreement.bump, constraint = agreement.version == ACCOUNT_VERSION @ crate::errors::BullError::BadVersion)]
    pub agreement: Box<Account<'info, Agreement>>,
}

#[derive(Accounts)]
pub struct Release<'info> {
    #[account(
        mut, seeds = [b"agr", agreement.payer.as_ref(), &agreement.nonce.to_le_bytes()], bump = agreement.bump,
        has_one = mint,
        constraint = agreement.version == ACCOUNT_VERSION @ crate::errors::BullError::BadVersion
    )]
    pub agreement: Box<Account<'info, Agreement>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, seeds = [b"vault", agreement.key().as_ref()], bump = agreement.vault_bump,
        token::mint = mint, token::authority = agreement, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Any token account of the mint owned by the payee (need not be the ATA: a frozen ATA cannot block release).
    #[account(
        mut, token::mint = mint, token::authority = agreement.payee, token::token_program = token_program,
        constraint = payee_token.key() != vault.key() @ crate::errors::BullError::BadInput
    )]
    pub payee_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = agreement.payer)]
    pub rent_receiver: SystemAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct Refund<'info> {
    #[account(
        mut, seeds = [b"agr", agreement.payer.as_ref(), &agreement.nonce.to_le_bytes()], bump = agreement.bump,
        has_one = mint,
        constraint = agreement.version == ACCOUNT_VERSION @ crate::errors::BullError::BadVersion
    )]
    pub agreement: Box<Account<'info, Agreement>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, seeds = [b"vault", agreement.key().as_ref()], bump = agreement.vault_bump,
        token::mint = mint, token::authority = agreement, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut, token::mint = mint, token::authority = agreement.payer, token::token_program = token_program,
        constraint = payer_token.key() != vault.key() @ crate::errors::BullError::BadInput
    )]
    pub payer_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = agreement.payer)]
    pub rent_receiver: SystemAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct CloseAgreement<'info> {
    #[account(
        mut, close = rent_receiver,
        seeds = [b"agr", agreement.payer.as_ref(), &agreement.nonce.to_le_bytes()], bump = agreement.bump,
        constraint = agreement.status != Status::Open @ crate::errors::BullError::BadState,
        constraint = agreement.version == ACCOUNT_VERSION @ crate::errors::BullError::BadVersion
    )]
    pub agreement: Box<Account<'info, Agreement>>,
    #[account(mut, address = agreement.payer)]
    pub rent_receiver: SystemAccount<'info>,
}
