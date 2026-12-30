use anchor_lang::prelude::*;

/// One deal. PDA seeds ["deal", buyer, nonce_le]. Closed (rent to buyer) on settle or cancel.
/// There is no status field: the account existing means Open. Re-creation of the same (buyer, nonce) is blocked by the
/// permanent `QuoteUsed` marker, so a closed deal cannot be revived with a replayed quote.
#[account]
#[derive(InitSpace)]
pub struct Deal {
    pub buyer: Pubkey,
    pub seller: Pubkey, // depositor of the sell asset (Ghost mode: a one-time wallet)
    pub seller_payout: Pubkey, // owner of the token account that receives the payment
    pub buyer_receive: Pubkey, // owner of the token account that receives the sell asset
    pub sell_mint: Pubkey,
    pub pay_mint: Pubkey,
    pub sell_amount: u64,
    pub pay_amount: u64,
    pub deadline: i64,
    pub nonce: u64,
    pub fee_bps: u16,
    pub buyer_funded: bool,
    pub seller_funded: bool,
    pub bump: u8,
    pub sell_vault_bump: u8,
    pub pay_vault_bump: u8,
    // Appended LAST (H1 fix): per-side refund state. A side is `refunded` once its vault was refunded and closed by refund_payment / refund_tokens.
    // The Deal account is closed when both are true (or by `cancel` / `settle`, which move both vaults at once). Appended so the older offsets are unchanged.
    pub pay_refunded: bool,
    pub sell_refunded: bool,
    // Appended LAST (review 3 F6): layout version and reserved space so a later field can be added without bricking live accounts.
    // `version` must equal ACCOUNT_VERSION; a Deal of an older layout is shorter than this struct and fails to deserialize (never misread).
    pub version: u8,
    pub _reserved: [u8; 32],
}

/// Current layout version of `Deal` (review 3 F6). Bump it, and use the reserved bytes, when a field is added.
pub const ACCOUNT_VERSION: u8 = 1;

/// Permanent marker: a (buyer, nonce) pair, and therefore a fee quote + consent, opens exactly one deal. Never closed.
#[account]
#[derive(InitSpace)]
pub struct QuoteUsed {
    pub used: bool,
}
