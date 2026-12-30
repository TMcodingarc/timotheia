use anchor_lang::prelude::*;

#[event]
pub struct DealCreated {
    pub deal: Pubkey,
    pub buyer: Pubkey,
    pub seller: Pubkey,
    pub fee_bps: u16,
}
#[event]
pub struct Funded {
    pub deal: Pubkey,
    pub by: Pubkey,
}
#[event]
pub struct Settled {
    pub deal: Pubkey,
    pub fee: u64,
}
#[event]
pub struct Cancelled {
    pub deal: Pubkey,
    pub by: Pubkey,
}
#[event]
pub struct Refunded {
    pub deal: Pubkey,
    pub by: Pubkey,
    pub pay_side: bool, // true: payment vault refunded to the buyer; false: sell vault refunded to the seller
}
