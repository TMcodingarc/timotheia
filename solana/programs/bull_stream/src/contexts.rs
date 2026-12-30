use crate::errors::BullError;
use crate::state::*;
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{Mint, TokenAccount, TokenInterface};

#[derive(Accounts)]
pub struct InitializeConfig<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = Config::SIZE, seeds = [b"config"], bump)]
    pub config: Box<Account<'info, Config>>,
    #[account(constraint = program.programdata_address()? == Some(program_data.key()))]
    pub program: Program<'info, crate::program::BullStream>,
    #[account(constraint = program_data.upgrade_authority_address == Some(authority.key()) @ BullError::NotUpgradeAuthority)]
    pub program_data: Account<'info, ProgramData>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64, quote_hash: [u8; 32])]
pub struct CreateStream<'info> {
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
        init, payer = payer, space = Stream::SIZE,
        seeds = [b"stream", payer.key().as_ref(), &nonce.to_le_bytes()], bump
    )]
    pub stream: Box<Account<'info, Stream>>,
    #[account(
        init, payer = payer,
        seeds = [b"vault", stream.key().as_ref()], bump,
        token::mint = mint, token::authority = stream, token::token_program = token_program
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

/// Withdraw by anyone; tokens always go to a token account owned by the payee.
#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(
        mut, seeds = [b"stream", stream.payer.as_ref(), &stream.nonce.to_le_bytes()], bump = stream.bump,
        has_one = mint,
        constraint = stream.version == ACCOUNT_VERSION @ BullError::BadVersion
    )]
    pub stream: Box<Account<'info, Stream>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, seeds = [b"vault", stream.key().as_ref()], bump = stream.vault_bump,
        token::mint = mint, token::authority = stream, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(
        mut, token::mint = mint, token::authority = stream.payee, token::token_program = token_program,
        constraint = payee_token.key() != vault.key() @ BullError::BadInput
    )]
    pub payee_token: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, address = stream.payer)]
    pub rent_receiver: SystemAccount<'info>,
    pub token_program: Interface<'info, TokenInterface>,
}

#[derive(Accounts)]
pub struct Cancel<'info> {
    #[account(mut)]
    pub payer: Signer<'info>,
    #[account(
        mut, seeds = [b"stream", stream.payer.as_ref(), &stream.nonce.to_le_bytes()], bump = stream.bump,
        has_one = mint, has_one = payer @ BullError::NotAuthorized,
        constraint = stream.version == ACCOUNT_VERSION @ BullError::BadVersion
    )]
    pub stream: Box<Account<'info, Stream>>,
    #[account(mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(
        mut, seeds = [b"vault", stream.key().as_ref()], bump = stream.vault_bump,
        token::mint = mint, token::authority = stream, token::token_program = token_program
    )]
    pub vault: Box<InterfaceAccount<'info, TokenAccount>>,
    /// Payer's own refund account. A frozen/odd payee account can never block this.
    #[account(
        mut, token::mint = mint, token::authority = payer, token::token_program = token_program,
        constraint = payer_token.key() != vault.key() @ BullError::BadInput
    )]
    pub payer_token: Box<InterfaceAccount<'info, TokenAccount>>,
    pub token_program: Interface<'info, TokenInterface>,
}

/// Pause / resume by the arbiter, transfer_payee by the payee. One signer, one stream.
#[derive(Accounts)]
pub struct Act<'info> {
    pub signer: Signer<'info>,
    #[account(mut, seeds = [b"stream", stream.payer.as_ref(), &stream.nonce.to_le_bytes()], bump = stream.bump, constraint = stream.version == ACCOUNT_VERSION @ BullError::BadVersion)]
    pub stream: Box<Account<'info, Stream>>,
}

#[derive(Accounts)]
pub struct CloseStream<'info> {
    #[account(
        mut, close = rent_receiver,
        seeds = [b"stream", stream.payer.as_ref(), &stream.nonce.to_le_bytes()], bump = stream.bump,
        constraint = stream.status == Status::Done @ BullError::NotOpen,
        constraint = stream.version == ACCOUNT_VERSION @ BullError::BadVersion
    )]
    pub stream: Box<Account<'info, Stream>>,
    #[account(mut, address = stream.payer)]
    pub rent_receiver: SystemAccount<'info>,
}
