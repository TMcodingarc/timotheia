//! Bull stream program. See ../README.md.
//! Solana counterpart of contracts/BullStream.sol and contracts/BullVesting.sol in one program (`Kind::Stream` / `Kind::Vesting`).
use anchor_lang::prelude::*;
use anchor_spl::token_interface::{close_account, transfer_checked, CloseAccount, TransferChecked};

pub mod contexts;
pub mod ed25519;
pub mod errors;
pub mod quote;
pub mod state;
pub mod tokenx;

use contexts::*;
use errors::BullError;
use state::*;

// PLACEHOLDER id (random, no known keypair). Replace via `anchor keys sync`.
declare_id!("6UDrHvaHgCnpNNHmpCANucwWpXSkBEdpeKvnmdcMXgSn");

#[program]
pub mod bull_stream {
    use super::*;

    /// One-time, upgrade authority only. Config is immutable afterwards.
    pub fn initialize_config(
        ctx: Context<InitializeConfig>,
        treasury: Pubkey,
        fee_signer: Pubkey,
        max_fee_lamports: u64,
        cluster_tag: u32,
    ) -> Result<()> {
        // Review 3 F7: the Config is immutable, so refuse values that could never work (zero / System / program ids, treasury == fee signer, cap bounds).
        require!(
            bull_common::config_check::check_config(
                &treasury.to_bytes(),
                &fee_signer.to_bytes(),
                max_fee_lamports,
                &crate::ID.to_bytes(),
                &bull_common::hash::INSTRUCTIONS_SYSVAR_ID.to_bytes(),
                &bull_common::hash::ed25519_program_bytes(),
            )
            .is_ok(),
            BullError::BadInput
        );
        require!(
            bull_common::cluster::is_known(cluster_tag),
            BullError::BadInput
        );
        let c = &mut ctx.accounts.config;
        c.treasury = treasury;
        c.fee_signer = fee_signer;
        c.max_fee_lamports = max_fee_lamports;
        c.cluster_tag = cluster_tag;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    /// Creates a stream or a vesting lock and funds the vault. Needs the fee-signer Ed25519 precompile instruction directly before it.
    /// `start` 0 = now. Stream: cliff_secs = 0 and step_secs = 0. Vesting: arbiter = default pubkey.
    #[allow(clippy::too_many_arguments)]
    pub fn create_stream(
        ctx: Context<CreateStream>,
        nonce: u64,
        quote_hash: [u8; 32],
        kind: Kind,
        payee: Pubkey,
        arbiter: Pubkey,
        amount: u64,
        start: i64,
        duration_secs: i64,
        cliff_secs: i64,
        step_secs: i64,
        fee_lamports: u64,
        quote_expiry: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let payer_key = ctx.accounts.payer.key();
        let zero = Pubkey::default();
        require!(payee != zero && payee != crate::ID, BullError::BadInput);
        require!(
            amount > 0 && duration_secs >= 1 && duration_secs <= MAX_DURATION,
            BullError::BadInput
        );
        require!(
            cliff_secs >= 0
                && step_secs >= 0
                && cliff_secs <= duration_secs
                && step_secs <= duration_secs,
            BullError::BadInput
        );
        require!(start == 0 || start >= now, BullError::BadInput);
        match kind {
            Kind::Stream => {
                require!(
                    payee != payer_key && arbiter != payee && arbiter != payer_key,
                    BullError::BadInput
                );
                require!(cliff_secs == 0 && step_secs == 0, BullError::BadInput);
            }
            Kind::Vesting => require!(arbiter == zero, BullError::BadInput),
        }
        require!(
            fee_lamports <= ctx.accounts.config.max_fee_lamports,
            BullError::FeeTooHigh
        );
        require!(quote_expiry >= now, BullError::QuoteExpired);
        tokenx::check_mint(&ctx.accounts.mint.to_account_info())?;

        let msg = quote::message(&quote::QuoteFields {
            program_id: &crate::ID,
            cluster_tag: ctx.accounts.config.cluster_tag,
            kind: kind as u8,
            payer: &payer_key,
            payee: &payee,
            arbiter: &arbiter,
            mint: &ctx.accounts.mint.key(),
            amount,
            start,
            duration: duration_secs,
            cliff_secs,
            step_secs,
            nonce,
            fee_lamports,
            quote_expiry,
        });
        require!(quote::message_hash(&msg) == quote_hash, BullError::BadQuote);
        // the signed bytes are the 32-byte digest, which is also `quote_hash`; verify_quote also requires a top-level call (no CPI)
        ed25519::verify_quote(
            &ctx.accounts.instructions.to_account_info(),
            &ctx.accounts.config.fee_signer,
            &quote_hash,
        )?;
        ctx.accounts.quote_used.used_at = now;

        let st = if start == 0 { now } else { start };
        let end = st.checked_add(duration_secs).ok_or(BullError::Overflow)?;
        let cliff = st.checked_add(cliff_secs).ok_or(BullError::Overflow)?;
        let s = &mut ctx.accounts.stream;
        s.kind = kind;
        s.status = Status::Open;
        s.payer = payer_key;
        s.payee = payee;
        s.arbiter = arbiter;
        s.mint = ctx.accounts.mint.key();
        s.deposit = amount;
        s.withdrawn = 0;
        s.start = st;
        s.end = end;
        s.cliff = cliff;
        s.step = step_secs;
        s.paused_at = 0;
        s.nonce = nonce;
        s.bump = ctx.bumps.stream;
        s.vault_bump = ctx.bumps.vault;
        s.version = ACCOUNT_VERSION;
        s._reserved = [0u8; 32];

        if fee_lamports > 0 {
            anchor_lang::system_program::transfer(
                CpiContext::new(
                    ctx.accounts.system_program.key(),
                    anchor_lang::system_program::Transfer {
                        from: ctx.accounts.payer.to_account_info(),
                        to: ctx.accounts.treasury.to_account_info(),
                    },
                ),
                fee_lamports,
            )?;
        }
        transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.payer_token.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.vault.to_account_info(),
                    authority: ctx.accounts.payer.to_account_info(),
                },
            ),
            amount,
            ctx.accounts.mint.decimals,
        )?;
        ctx.accounts.vault.reload()?;
        require!(
            ctx.accounts.vault.amount == amount,
            BullError::VaultMismatch
        );
        emit!(StreamCreated {
            stream: ctx.accounts.stream.key(),
            payer: payer_key,
            payee,
            mint: ctx.accounts.mint.key(),
            amount,
            start: st,
            end
        });
        Ok(())
    }

    /// Anyone. Pays what has vested to a token account owned by the payee. The final withdrawal also pays out stray
    /// donations in the vault and closes it (rent to the payer).
    pub fn withdraw(ctx: Context<Withdraw>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let s = &mut ctx.accounts.stream;
        require!(
            s.status == Status::Open || s.status == Status::Cancelled,
            BullError::NotOpen
        );
        let vested = s.vested(now)?;
        let amount = vested.checked_sub(s.withdrawn).ok_or(BullError::Overflow)?;
        require!(amount > 0, BullError::Nothing);
        let expected_left = s
            .deposit
            .checked_sub(s.withdrawn)
            .ok_or(BullError::Overflow)?;
        require!(
            ctx.accounts.vault.amount >= expected_left,
            BullError::VaultMismatch
        );
        s.withdrawn = s.withdrawn.checked_add(amount).ok_or(BullError::Overflow)?;
        let done = s.withdrawn == s.deposit;
        if done {
            s.status = Status::Done;
        }
        let pay = if done {
            ctx.accounts.vault.amount
        } else {
            amount
        };
        let (payer, nonce, bump) = (s.payer, s.nonce, s.bump);
        let seeds: &[&[u8]] = &[b"stream", payer.as_ref(), &nonce.to_le_bytes(), &[bump]];
        let signer = &[seeds];
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.vault.to_account_info(),
                    mint: ctx.accounts.mint.to_account_info(),
                    to: ctx.accounts.payee_token.to_account_info(),
                    authority: ctx.accounts.stream.to_account_info(),
                },
                signer,
            ),
            pay,
            ctx.accounts.mint.decimals,
        )?;
        if done {
            close_account(CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                CloseAccount {
                    account: ctx.accounts.vault.to_account_info(),
                    destination: ctx.accounts.rent_receiver.to_account_info(),
                    authority: ctx.accounts.stream.to_account_info(),
                },
                signer,
            ))?;
        }
        emit!(Withdrawn {
            stream: ctx.accounts.stream.key(),
            amount: pay
        });
        Ok(())
    }

    /// Payer only, Stream kind only. Pro rata: the vested part stays claimable by the payee (withdraw), the unvested rest
    /// (plus any stray donation) goes back to the payer now. The payee's account can never block the payer's refund.
    pub fn cancel(ctx: Context<Cancel>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let s = &mut ctx.accounts.stream;
        require!(
            s.status == Status::Open && s.kind == Kind::Stream,
            BullError::NotOpen
        );
        let v = s.vested(now)?;
        let payee_part = v.checked_sub(s.withdrawn).ok_or(BullError::Overflow)?;
        let to_payer = ctx
            .accounts
            .vault
            .amount
            .checked_sub(payee_part)
            .ok_or(BullError::VaultMismatch)?;
        // consistency: vault must cover the payee part
        require!(
            ctx.accounts.vault.amount
                >= s.deposit
                    .checked_sub(s.withdrawn)
                    .ok_or(BullError::Overflow)?,
            BullError::VaultMismatch
        );
        s.deposit = v; // from now on the stream is worth exactly what had vested
        s.status = if payee_part == 0 {
            Status::Done
        } else {
            Status::Cancelled
        };
        let close_now = payee_part == 0;
        let (payer, nonce, bump) = (s.payer, s.nonce, s.bump);
        let seeds: &[&[u8]] = &[b"stream", payer.as_ref(), &nonce.to_le_bytes(), &[bump]];
        let signer = &[seeds];
        if to_payer > 0 {
            transfer_checked(
                CpiContext::new_with_signer(
                    ctx.accounts.token_program.key(),
                    TransferChecked {
                        from: ctx.accounts.vault.to_account_info(),
                        mint: ctx.accounts.mint.to_account_info(),
                        to: ctx.accounts.payer_token.to_account_info(),
                        authority: ctx.accounts.stream.to_account_info(),
                    },
                    signer,
                ),
                to_payer,
                ctx.accounts.mint.decimals,
            )?;
        }
        if close_now {
            close_account(CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                CloseAccount {
                    account: ctx.accounts.vault.to_account_info(),
                    destination: ctx.accounts.payer.to_account_info(),
                    authority: ctx.accounts.stream.to_account_info(),
                },
                signer,
            ))?;
        }
        emit!(Cancelled {
            stream: ctx.accounts.stream.key(),
            to_payee_claimable: payee_part,
            to_payer
        });
        Ok(())
    }

    /// Arbiter only. Stops the clock.
    pub fn pause(ctx: Context<Act>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.signer.key();
        let s = &mut ctx.accounts.stream;
        require!(
            s.status == Status::Open && s.kind == Kind::Stream,
            BullError::NotOpen
        );
        require!(
            s.arbiter != Pubkey::default() && s.arbiter == signer,
            BullError::NotAuthorized
        );
        require!(s.paused_at == 0 && now < s.end, BullError::BadInput);
        s.paused_at = now;
        Ok(())
    }

    /// Arbiter only. Restarts the clock; the schedule moves back by the time spent paused after the start.
    pub fn resume(ctx: Context<Act>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.signer.key();
        let s = &mut ctx.accounts.stream;
        require!(
            s.status == Status::Open && s.kind == Kind::Stream,
            BullError::NotOpen
        );
        require!(
            s.arbiter != Pubkey::default() && s.arbiter == signer,
            BullError::NotAuthorized
        );
        require!(s.paused_at != 0, BullError::BadInput);
        let from = s.paused_at.max(s.start);
        let shift = if now > from { now - from } else { 0 };
        s.start = s.start.checked_add(shift).ok_or(BullError::Overflow)?;
        s.end = s.end.checked_add(shift).ok_or(BullError::Overflow)?;
        s.cliff = s.cliff.checked_add(shift).ok_or(BullError::Overflow)?;
        s.paused_at = 0;
        Ok(())
    }

    /// The payee (or vesting beneficiary) hands future unlocks to another wallet.
    pub fn transfer_payee(ctx: Context<Act>, to: Pubkey) -> Result<()> {
        let signer = ctx.accounts.signer.key();
        let s = &mut ctx.accounts.stream;
        require!(s.status == Status::Open, BullError::NotOpen);
        require_keys_eq!(s.payee, signer, BullError::NotAuthorized);
        require!(
            to != Pubkey::default() && to != crate::ID,
            BullError::BadInput
        );
        if s.kind == Kind::Stream {
            require!(to != s.payer && to != s.arbiter, BullError::BadInput);
        }
        s.payee = to;
        Ok(())
    }

    /// Anyone, once Done (vault already closed). Closes the record; rent to the payer. Quote PDAs stay.
    pub fn close_stream(_ctx: Context<CloseStream>) -> Result<()> {
        Ok(())
    }
}

#[event]
pub struct StreamCreated {
    pub stream: Pubkey,
    pub payer: Pubkey,
    pub payee: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub start: i64,
    pub end: i64,
}

#[event]
pub struct Withdrawn {
    pub stream: Pubkey,
    pub amount: u64,
}

#[event]
pub struct Cancelled {
    pub stream: Pubkey,
    pub to_payee_claimable: u64,
    pub to_payer: u64,
}
