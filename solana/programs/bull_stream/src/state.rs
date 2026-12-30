use anchor_lang::prelude::*;

pub const MAX_DURATION: i64 = 3650 * 86_400;

#[account]
pub struct Config {
    pub treasury: Pubkey,
    pub fee_signer: Pubkey,
    pub max_fee_lamports: u64,
    pub cluster_tag: u32,
    pub bump: u8,
}
impl Config {
    pub const SIZE: usize = 8 + 32 + 32 + 8 + 4 + 1;
}

#[account]
pub struct QuoteUsed {
    pub used_at: i64,
}
impl QuoteUsed {
    pub const SIZE: usize = 8 + 8;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    /// payer can cancel (pro rata), optional arbiter can pause/resume
    Stream,
    /// beneficiary-locked: nobody can cancel, pause or withdraw early; cliff and optional steps
    Vesting,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Open,
    /// payer was refunded the unvested part; the payee may still withdraw the vested rest
    Cancelled,
    /// vault settled and closed
    Done,
}

#[account]
pub struct Stream {
    pub kind: Kind,
    pub status: Status,
    pub payer: Pubkey,
    /// payee (stream) or beneficiary (vesting)
    pub payee: Pubkey,
    /// Pubkey::default() = nobody can pause. Always default for Vesting.
    pub arbiter: Pubkey,
    pub mint: Pubkey,
    pub deposit: u64,
    pub withdrawn: u64,
    pub start: i64,
    pub end: i64,
    pub cliff: i64,
    pub step: i64,
    /// 0 = running
    pub paused_at: i64,
    pub nonce: u64,
    pub bump: u8,
    pub vault_bump: u8,
    // Appended LAST (review 3 F6): layout version and reserved space. `version` must equal ACCOUNT_VERSION; an older, shorter account fails to
    // deserialize (or reads version 0, which every instruction rejects with BadVersion), so it is never silently misread.
    pub version: u8,
    pub _reserved: [u8; 32],
}
/// Current layout version of `Stream` (review 3 F6).
pub const ACCOUNT_VERSION: u8 = 1;
impl Stream {
    pub const SIZE: usize = 8 + 1 + 1 + 32 * 4 + 8 + 8 + 8 * 5 + 8 + 1 + 1 + 1 + 32;

    /// Amount unlocked so far (withdrawn or not). Integer math in u128, rounds down.
    pub fn vested(&self, now: i64) -> Result<u64> {
        use crate::errors::BullError;
        if self.status != Status::Open {
            // Cancelled: `deposit` was cut down to the vested amount at cancel time. Done: everything.
            return Ok(self.deposit);
        }
        let t = if self.paused_at != 0 {
            self.paused_at
        } else {
            now
        };
        if t < self.cliff || t <= self.start {
            return Ok(0);
        }
        if t >= self.end {
            return Ok(self.deposit);
        }
        let mut elapsed = t.checked_sub(self.start).ok_or(BullError::Overflow)?;
        let total = self
            .end
            .checked_sub(self.start)
            .ok_or(BullError::Overflow)?;
        if self.step > 0 {
            elapsed = (elapsed / self.step)
                .checked_mul(self.step)
                .ok_or(BullError::Overflow)?;
        }
        let v = (self.deposit as u128)
            .checked_mul(elapsed as u128)
            .ok_or(BullError::Overflow)?
            / (total as u128);
        u64::try_from(v).map_err(|_| error!(BullError::Overflow))
    }
}
