//! Bull agreement program. See ../README.md.
//! Solana counterpart of contracts/BullAgreement.sol: "pay B when X happens", payer locks SPL tokens, conditions are data.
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

// PLACEHOLDER id (random, no known keypair). Replace via `anchor keys sync` once a real keypair exists.
declare_id!("FQxU6jh5zW9t8P4k4ctqSQGX6WDx6h7mdLF82d8BP7oz");

#[program]
pub mod bull_agreement {
    use super::*;

    /// One-time. Only the program's upgrade authority can call it (must happen BEFORE the authority is made final).
    /// Config is immutable afterwards (EVM parity: immutables). There is deliberately no way to rotate the fee signer.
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

    /// Payer creates the agreement, pays the native SOL fee to the treasury and locks `amount` tokens in a PDA vault.
    /// The transaction MUST contain the fee-signer's Ed25519 precompile instruction directly before this instruction, and this must be a
    /// top-level call (no CPI). The precompile signs the 32-byte quote digest (= `quote_hash`). `conditions_blob` is the raw conditions bytes.
    #[allow(clippy::too_many_arguments)]
    pub fn create_agreement(
        ctx: Context<CreateAgreement>,
        nonce: u64,
        quote_hash: [u8; 32],
        payee: Pubkey,
        amount: u64,
        expiry: i64,
        terms_hash: [u8; 32],
        conditions_blob: Vec<u8>,
        fee_lamports: u64,
        quote_expiry: i64,
    ) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let payer_key = ctx.accounts.payer.key();
        require!(
            payee != Pubkey::default()
                && payee != payer_key
                && payee != crate::ID
                && amount > 0
                && expiry > now,
            BullError::BadInput
        );
        // `conditions` is the raw blob (same bytes as in the signed form); parsed exactly, then hashed as received.
        let conditions = parse_conditions(&conditions_blob)?;
        validate_conditions(&conditions)?;
        require!(
            fee_lamports <= ctx.accounts.config.max_fee_lamports,
            BullError::FeeTooHigh
        );
        require!(quote_expiry >= now, BullError::QuoteExpired);
        tokenx::check_mint(&ctx.accounts.mint.to_account_info())?;

        // quote: bind everything, verify the ed25519 precompile instruction, then the single-use PDA (init above) burns it
        let msg = quote::message(&quote::QuoteFields {
            program_id: &crate::ID,
            cluster_tag: ctx.accounts.config.cluster_tag,
            payer: &payer_key,
            payee: &payee,
            mint: &ctx.accounts.mint.key(),
            amount,
            expiry,
            terms_hash: &terms_hash,
            conditions_hash: &quote::conditions_hash(&conditions_blob),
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

        // state
        let a = &mut ctx.accounts.agreement;
        a.payer = payer_key;
        a.payee = payee;
        a.mint = ctx.accounts.mint.key();
        a.amount = amount;
        a.expiry = expiry;
        a.terms_hash = terms_hash;
        a.status = Status::Open;
        a.nonce = nonce;
        a.bump = ctx.bumps.agreement;
        a.vault_bump = ctx.bumps.vault;
        a.version = ACCOUNT_VERSION;
        a._reserved = [0u8; 32];
        // Vec fields start empty (fresh `init`, zeroed data). Push one condition at a time: no large array temporary on the stack.
        a.conditions = Vec::with_capacity(conditions.len());
        a.states = Vec::with_capacity(conditions.len());
        for c in conditions.iter() {
            let mut s = Condition::EMPTY;
            s.kind = c.kind;
            s.party = c.party;
            s.value = c.value;
            s.index = c.index;
            s.k = c.k;
            s.n = c.voters.len() as u8;
            for (j, v) in c.voters.iter().enumerate() {
                s.voters[j] = *v;
            }
            a.conditions.push(s);
            a.states.push(CondState::EMPTY);
        }

        // native fee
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

        // lock tokens; vault was just created in this instruction so its balance must equal `amount` exactly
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
        emit!(AgreementCreated {
            agreement: ctx.accounts.agreement.key(),
            payer: payer_key,
            payee,
            mint: ctx.accounts.mint.key(),
            amount,
            expiry
        });
        Ok(())
    }

    /// The party named in an Attest condition confirms it.
    pub fn attest(ctx: Context<Act>, index: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.signer.key();
        let a = &mut ctx.accounts.agreement;
        require!(
            a.status == Status::Open && now <= a.expiry,
            BullError::BadState
        );
        let i = index as usize;
        require!(i < a.conditions.len(), BullError::BadInput);
        require!(
            a.conditions[i].kind == ConditionKind::Attest,
            BullError::BadInput
        );
        require_keys_eq!(a.conditions[i].party, signer, BullError::NotAuthorized);
        a.states[i].flag = true;
        if a.states[i].at == 0 {
            a.states[i].at = now;
        }
        Ok(())
    }

    /// The party named in an Unless or Veto condition objects inside its window. The condition then never becomes true.
    pub fn object(ctx: Context<Act>, index: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.signer.key();
        let a = &mut ctx.accounts.agreement;
        require!(
            a.status == Status::Open && now <= a.expiry,
            BullError::BadState
        );
        let i = index as usize;
        require!(i < a.conditions.len(), BullError::BadInput);
        let c = a.conditions[i];
        match c.kind {
            ConditionKind::Veto => {
                let at = a.states[c.index as usize].at;
                require!(at != 0, BullError::BadState);
                require!(
                    now < at.checked_add(c.value).ok_or(BullError::Overflow)?,
                    BullError::BadState
                );
            }
            ConditionKind::Unless => require!(now < c.value, BullError::BadState),
            _ => return err!(BullError::BadInput),
        }
        require_keys_eq!(c.party, signer, BullError::NotAuthorized);
        a.states[i].flag = true;
        Ok(())
    }

    /// One of the listed voters of a Quorum condition votes yes, once.
    pub fn vote(ctx: Context<Act>, index: u8) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let signer = ctx.accounts.signer.key();
        let a = &mut ctx.accounts.agreement;
        require!(
            a.status == Status::Open && now <= a.expiry,
            BullError::BadState
        );
        let i = index as usize;
        require!(i < a.conditions.len(), BullError::BadInput);
        let c = a.conditions[i];
        require!(c.kind == ConditionKind::Quorum, BullError::BadInput);
        let pos = c.voters[..c.n as usize]
            .iter()
            .position(|v| *v == signer)
            .ok_or(BullError::NotAuthorized)?;
        let bit = 1u16 << pos;
        require!(a.states[i].voted & bit == 0, BullError::BadState);
        a.states[i].voted |= bit;
        a.states[i].votes = a.states[i]
            .votes
            .checked_add(1)
            .ok_or(BullError::Overflow)?;
        Ok(())
    }

    /// Anyone. Pays the vault to the payee when EVERY condition is met and the agreement has not expired.
    /// remaining_accounts: one token account per TokenBalanceGte condition, in condition order.
    pub fn release(ctx: Context<Release>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (payer, nonce, bump) = {
            let a = &ctx.accounts.agreement;
            require!(
                a.status == Status::Open && now <= a.expiry,
                BullError::BadState
            );
            let mut extra = ctx.remaining_accounts.iter();
            for i in 0..a.conditions.len() {
                let c = &a.conditions[i];
                let s = &a.states[i];
                let met = match c.kind {
                    ConditionKind::TimeAfter => now >= c.value,
                    ConditionKind::Attest => s.flag,
                    ConditionKind::Unless => now >= c.value && !s.flag,
                    ConditionKind::Veto => {
                        let at = a.states[c.index as usize].at;
                        at != 0
                            && now >= at.checked_add(c.value).ok_or(BullError::Overflow)?
                            && !s.flag
                    }
                    ConditionKind::Quorum => s.votes >= c.k,
                    ConditionKind::TokenBalanceGte => {
                        let ai = extra.next().ok_or(BullError::BadRemainingAccounts)?;
                        require_keys_eq!(ai.key(), c.party, BullError::BadRemainingAccounts);
                        // owner (Token / Token-2022) and layout are checked by try_from
                        let ta = InterfaceAccount::<anchor_spl::token_interface::TokenAccount>::try_from(ai)?;
                        ta.amount >= c.value as u64 // value >= 0 enforced at creation
                    }
                    // reserved kinds are rejected at creation; never true here
                    ConditionKind::DealSettled
                    | ConditionKind::PriceGteHeld
                    | ConditionKind::PriceLteHeld => false,
                };
                require!(met, BullError::NotMet);
            }
            require!(extra.next().is_none(), BullError::BadRemainingAccounts);
            (a.payer, a.nonce, a.bump)
        };
        ctx.accounts.agreement.status = Status::Released;

        let amount_out = ctx.accounts.vault.amount; // everything in the vault (stray donations go to the payee)
        require!(
            amount_out >= ctx.accounts.agreement.amount,
            BullError::VaultMismatch
        );
        let seeds: &[&[u8]] = &[b"agr", payer.as_ref(), &nonce.to_le_bytes(), &[bump]];
        pay_out_and_close(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.mint.to_account_info(),
            &ctx.accounts.payee_token.to_account_info(),
            &ctx.accounts.agreement.to_account_info(),
            &ctx.accounts.rent_receiver.to_account_info(),
            amount_out,
            ctx.accounts.mint.decimals,
            seeds,
        )?;
        emit!(Settled {
            agreement: ctx.accounts.agreement.key(),
            released: true,
            amount: amount_out
        });
        Ok(())
    }

    /// Anyone, after the expiry. Sends the vault back to the payer.
    pub fn refund(ctx: Context<Refund>) -> Result<()> {
        let now = Clock::get()?.unix_timestamp;
        let (payer, nonce, bump) = {
            let a = &ctx.accounts.agreement;
            require!(a.status == Status::Open, BullError::BadState);
            require!(now > a.expiry, BullError::NotExpired);
            (a.payer, a.nonce, a.bump)
        };
        ctx.accounts.agreement.status = Status::Refunded;
        let amount_out = ctx.accounts.vault.amount;
        require!(
            amount_out >= ctx.accounts.agreement.amount,
            BullError::VaultMismatch
        );
        let seeds: &[&[u8]] = &[b"agr", payer.as_ref(), &nonce.to_le_bytes(), &[bump]];
        pay_out_and_close(
            &ctx.accounts.token_program.to_account_info(),
            &ctx.accounts.vault.to_account_info(),
            &ctx.accounts.mint.to_account_info(),
            &ctx.accounts.payer_token.to_account_info(),
            &ctx.accounts.agreement.to_account_info(),
            &ctx.accounts.rent_receiver.to_account_info(),
            amount_out,
            ctx.accounts.mint.decimals,
            seeds,
        )?;
        emit!(Settled {
            agreement: ctx.accounts.agreement.key(),
            released: false,
            amount: amount_out
        });
        Ok(())
    }

    /// Anyone, after release/refund. Closes the agreement record; rent goes to the payer. Quote PDAs stay, so quotes stay single-use.
    pub fn close_agreement(_ctx: Context<CloseAgreement>) -> Result<()> {
        Ok(())
    }
}

/// Moves the whole vault to `dest`, then closes the (now empty) vault; the vault rent goes to `rent_receiver`.
#[allow(clippy::too_many_arguments)]
fn pay_out_and_close<'info>(
    token_program: &AccountInfo<'info>,
    vault: &AccountInfo<'info>,
    mint: &AccountInfo<'info>,
    dest: &AccountInfo<'info>,
    authority: &AccountInfo<'info>,
    rent_receiver: &AccountInfo<'info>,
    amount: u64,
    decimals: u8,
    seeds: &[&[u8]],
) -> Result<()> {
    let signer = &[seeds];
    transfer_checked(
        CpiContext::new_with_signer(
            *token_program.key,
            TransferChecked {
                from: vault.clone(),
                mint: mint.clone(),
                to: dest.clone(),
                authority: authority.clone(),
            },
            signer,
        ),
        amount,
        decimals,
    )?;
    close_account(CpiContext::new_with_signer(
        *token_program.key,
        CloseAccount {
            account: vault.clone(),
            destination: rent_receiver.clone(),
            authority: authority.clone(),
        },
        signer,
    ))
}

/// Per-kind structural rules. Unused fields must be zero so the signed canonical encoding is unambiguous.
fn validate_conditions(cs: &[ConditionArg]) -> Result<()> {
    let zero = Pubkey::default();
    for (i, c) in cs.iter().enumerate() {
        require!(c.value >= 0, BullError::BadInput);
        match c.kind {
            ConditionKind::TimeAfter => {
                require!(
                    c.party == zero && c.index == 0 && c.k == 0 && c.voters.is_empty(),
                    BullError::BadInput
                )
            }
            ConditionKind::Attest => {
                require!(
                    c.party != zero
                        && c.value == 0
                        && c.index == 0
                        && c.k == 0
                        && c.voters.is_empty(),
                    BullError::BadInput
                )
            }
            ConditionKind::Unless => {
                require!(
                    c.party != zero && c.index == 0 && c.k == 0 && c.voters.is_empty(),
                    BullError::BadInput
                )
            }
            ConditionKind::Veto => {
                require!(
                    c.party != zero && c.k == 0 && c.voters.is_empty(),
                    BullError::BadInput
                );
                require!(
                    c.value >= MIN_VETO_WINDOW && c.value <= MAX_VETO_WINDOW,
                    BullError::BadInput
                );
                let ai = c.index as usize;
                require!(
                    ai < i && cs[ai].kind == ConditionKind::Attest,
                    BullError::BadInput
                );
            }
            ConditionKind::Quorum => {
                require!(
                    c.party == zero && c.value == 0 && c.index == 0,
                    BullError::BadInput
                );
                let n = c.voters.len();
                require!(
                    n >= 1 && n <= MAX_VOTERS && c.k >= 1 && (c.k as usize) <= n,
                    BullError::BadInput
                );
                for a in 0..n {
                    require!(c.voters[a] != zero, BullError::BadInput);
                    for b in (a + 1)..n {
                        require!(c.voters[a] != c.voters[b], BullError::BadInput);
                    }
                }
            }
            ConditionKind::TokenBalanceGte => {
                require!(
                    c.party != zero
                        && c.value > 0
                        && c.index == 0
                        && c.k == 0
                        && c.voters.is_empty(),
                    BullError::BadInput
                )
            }
            ConditionKind::DealSettled
            | ConditionKind::PriceGteHeld
            | ConditionKind::PriceLteHeld => return err!(BullError::UnsupportedCondition),
        }
    }
    Ok(())
}

#[event]
pub struct AgreementCreated {
    pub agreement: Pubkey,
    pub payer: Pubkey,
    pub payee: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub expiry: i64,
}

#[event]
pub struct Settled {
    pub agreement: Pubkey,
    pub released: bool,
    pub amount: u64,
}
