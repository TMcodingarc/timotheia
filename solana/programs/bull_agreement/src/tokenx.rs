//! Mint validation. Allow-list of Token-2022 extensions: anything not listed is rejected, which includes the reject-list
//! (TransferFeeConfig, TransferHook, PermanentDelegate, DefaultAccountState, ConfidentialTransfer*, NonTransferable,
//! MintCloseAuthority, Pausable, InterestBearing, ScaledUiAmount, ...). Variant names are from memory, unverified.
use crate::errors::BullError;
use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::{
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    state::Mint as RawMint,
};

const ALLOWED: &[ExtensionType] = &[
    ExtensionType::MetadataPointer,
    ExtensionType::TokenMetadata,
    ExtensionType::GroupPointer,
    ExtensionType::GroupMemberPointer,
    ExtensionType::TokenGroup,
    ExtensionType::TokenGroupMember,
];

pub fn check_mint(mint: &AccountInfo) -> Result<()> {
    if *mint.owner == anchor_spl::token::ID {
        return Ok(()); // classic SPL mints have no extensions
    }
    require_keys_eq!(*mint.owner, anchor_spl::token_2022::ID, BullError::BadMint);
    let data = mint.try_borrow_data()?;
    let st =
        StateWithExtensions::<RawMint>::unpack(&data).map_err(|_| error!(BullError::BadMint))?;
    let exts = st
        .get_extension_types()
        .map_err(|_| error!(BullError::BadMint))?;
    for e in exts.iter() {
        require!(ALLOWED.contains(e), BullError::BadMint);
    }
    Ok(())
}
