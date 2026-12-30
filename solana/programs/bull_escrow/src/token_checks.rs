use anchor_lang::prelude::*;
use anchor_spl::token_2022::spl_token_2022::{
    self,
    extension::{BaseStateWithExtensions, ExtensionType, StateWithExtensions},
    state::Mint as RawMint,
};

use crate::errors::EscrowError;

/// Mint gate, run at deal creation for both mints.
/// - Classic SPL Token mint: no extensions exist, accepted.
/// - Token-2022 mint: DENY BY DEFAULT. Only pure-metadata extensions are accepted. This is stricter than a reject-list and
///   therefore also covers extensions added to Token-2022 later. Known-dangerous ones that this rejects: TransferFeeConfig,
///   TransferHook, PermanentDelegate, DefaultAccountState, NonTransferable, MintCloseAuthority, InterestBearingConfig,
///   ConfidentialTransferMint/FeeConfig, Pausable, ScaledUiAmount, and any other.
/// - Any other owner: rejected.
pub fn check_mint_allowed(mint: &AccountInfo) -> Result<()> {
    if *mint.owner == anchor_spl::token::ID {
        return Ok(());
    }
    require_keys_eq!(*mint.owner, spl_token_2022::ID, EscrowError::BadMintOwner);
    let data = mint.try_borrow_data()?;
    let state = StateWithExtensions::<RawMint>::unpack(&data)
        .map_err(|_| error!(EscrowError::BadMintOwner))?;
    let exts = state
        .get_extension_types()
        .map_err(|_| error!(EscrowError::UnsupportedMintExtension))?;
    for e in exts {
        match e {
            ExtensionType::MetadataPointer
            | ExtensionType::TokenMetadata
            | ExtensionType::GroupPointer
            | ExtensionType::GroupMemberPointer
            | ExtensionType::TokenGroup
            | ExtensionType::TokenGroupMember => {}
            _ => return err!(EscrowError::UnsupportedMintExtension),
        }
    }
    Ok(())
}
