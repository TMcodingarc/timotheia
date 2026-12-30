use anchor_lang::prelude::*;

pub const MAX_CONDITIONS: usize = 8;
/// Quorum voter limit. LOWERED from 10 to 6 because of the 1,232-byte transaction limit: a create_agreement transaction has about
/// 363 bytes left for the conditions blob (estimator in lib/solclient.ts), so one 10-voter quorum (364 bytes) does not fit at all.
/// The count is ONE byte (u8) in the blob, which is both the signed form and the instruction-argument form.
pub const MAX_VOTERS: usize = 6;
pub const MIN_VETO_WINDOW: i64 = 3_600;
pub const MAX_VETO_WINDOW: i64 = 365 * 86_400;

#[account]
pub struct Config {
    pub treasury: Pubkey,
    pub fee_signer: Pubkey,
    /// Absolute cap of the native fee in lamports (USD cap cannot be known on chain). Immutable after init.
    pub max_fee_lamports: u64,
    /// Bound into every quote. One of bull_common::cluster (devnet = 1, mainnet-beta = 2, localnet = 3); validated at initialize_config.
    pub cluster_tag: u32,
    pub bump: u8,
}
impl Config {
    pub const SIZE: usize = 8 + 32 + 32 + 8 + 4 + 1;
}

/// A used quote. Never closed, so a quote can never be replayed even after the agreement account is closed.
#[account]
pub struct QuoteUsed {
    pub used_at: i64,
}
impl QuoteUsed {
    pub const SIZE: usize = 8 + 8;
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum ConditionKind {
    /// true once now >= value
    TimeAfter,
    /// party (attester/arbiter) calls attest()
    Attest,
    /// true from time `value` on, unless party objected before then (optimistic)
    Unless,
    /// objection window of `value` seconds after the Attest condition at `index`; party may object inside it
    Veto,
    /// at least k of voters[..n] voted (two_of_three, panel)
    Quorum,
    /// token account `party` holds >= value base units (checked at release, not held)
    TokenBalanceGte,
    /// RESERVED: needs the bull_escrow Deal layout (owned by another agent). Rejected at creation.
    DealSettled,
    /// RESERVED: price conditions need verified Pyth/Orca/Raydium layouts. Rejected at creation.
    PriceGteHeld,
    /// RESERVED, see above.
    PriceLteHeld,
}

/// Parsed form of one condition of the `conditions` instruction argument. The argument is a raw byte blob (Borsh `Vec<u8>`: u32 length
/// prefix, then these bytes) so that the SIGNED form and the TRANSMITTED form are the same bytes with the same widths:
/// per condition kind u8 | party(32) | value i64 LE | index u8 | k u8 | n u8 | n x voter(32). n is a u8 everywhere.
#[derive(Clone, Debug)]
pub struct ConditionArg {
    pub kind: ConditionKind,
    pub party: Pubkey,
    pub value: i64,
    pub index: u8,
    pub k: u8,
    pub voters: Vec<Pubkey>,
}

/// Exact parser of the conditions blob: 1..=MAX_CONDITIONS conditions, kind known, n <= MAX_VOTERS, no trailing bytes.
/// Because the whole blob must be consumed and is what the fee quote hashes, there is exactly one valid encoding per list.
pub fn parse_conditions(blob: &[u8]) -> Result<Vec<ConditionArg>> {
    let bad = || error!(crate::errors::BullError::BadInput);
    let mut at = 0usize;
    let mut out: Vec<ConditionArg> = Vec::new();
    while at < blob.len() {
        require!(
            out.len() < MAX_CONDITIONS,
            crate::errors::BullError::BadInput
        );
        let head = blob.get(at..at + 44).ok_or_else(bad)?;
        let kind = match head[0] {
            0 => ConditionKind::TimeAfter,
            1 => ConditionKind::Attest,
            2 => ConditionKind::Unless,
            3 => ConditionKind::Veto,
            4 => ConditionKind::Quorum,
            5 => ConditionKind::TokenBalanceGte,
            6 => ConditionKind::DealSettled,
            7 => ConditionKind::PriceGteHeld,
            8 => ConditionKind::PriceLteHeld,
            _ => return Err(bad()),
        };
        let party = Pubkey::new_from_array(head[1..33].try_into().map_err(|_| bad())?);
        let value = i64::from_le_bytes(head[33..41].try_into().map_err(|_| bad())?);
        let (index, k, n) = (head[41], head[42], head[43] as usize);
        require!(n <= MAX_VOTERS, crate::errors::BullError::BadInput);
        at += 44;
        let mut voters = Vec::with_capacity(n);
        for _ in 0..n {
            let v = blob.get(at..at + 32).ok_or_else(bad)?;
            voters.push(Pubkey::new_from_array(v.try_into().map_err(|_| bad())?));
            at += 32;
        }
        out.push(ConditionArg {
            kind,
            party,
            value,
            index,
            k,
            voters,
        });
    }
    require!(!out.is_empty(), crate::errors::BullError::BadInput);
    Ok(out)
}

/// Stored form, fixed size.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct Condition {
    pub kind: ConditionKind,
    pub party: Pubkey,
    pub value: i64,
    pub index: u8,
    pub k: u8,
    pub n: u8,
    pub voters: [Pubkey; MAX_VOTERS],
}
impl Condition {
    pub const SIZE: usize = 1 + 32 + 8 + 1 + 1 + 1 + 32 * MAX_VOTERS;
    pub const EMPTY: Condition = Condition {
        kind: ConditionKind::TimeAfter,
        party: Pubkey::new_from_array([0u8; 32]),
        value: 0,
        index: 0,
        k: 0,
        n: 0,
        voters: [Pubkey::new_from_array([0u8; 32]); MAX_VOTERS],
    };
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug)]
pub struct CondState {
    /// Attest: confirmed. Unless/Veto: objected.
    pub flag: bool,
    /// Attest: time of first confirmation (starts a Veto window). 0 = not yet.
    pub at: i64,
    pub votes: u8,
    /// bit i set = voters[i] has voted
    pub voted: u16,
}
impl CondState {
    pub const SIZE: usize = 1 + 8 + 1 + 2;
    pub const EMPTY: CondState = CondState {
        flag: false,
        at: 0,
        votes: 0,
        voted: 0,
    };
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, Debug)]
pub enum Status {
    Open,
    Released,
    Refunded,
}

#[account]
pub struct Agreement {
    pub payer: Pubkey,
    pub payee: Pubkey,
    pub mint: Pubkey,
    pub amount: u64,
    pub expiry: i64,
    pub terms_hash: [u8; 32],
    pub status: Status,
    pub nonce: u64,
    pub bump: u8,
    pub vault_bump: u8,
    /// 1..=MAX_CONDITIONS entries. A `Vec` (not a fixed array) on purpose: Borsh builds a fixed `[Condition; 8]` on the stack and then moves it into
    /// the struct, which made `Agreement::try_deserialize_unchecked` need a 4,160-byte SBF frame (limit 4,096). A `Vec` is read element by element
    /// straight onto the heap. The account is still allocated at its MAXIMUM size (`Agreement::SIZE`), so no realloc is ever needed.
    pub conditions: Vec<Condition>,
    /// Same length as `conditions` (index i is the state of condition i).
    pub states: Vec<CondState>,
    // Appended LAST (review 3 F6), AFTER the two Vecs: they sit at a variable offset (4 + 4 + used bytes of both Vecs), read them by walking the Vecs.
    // `version` must equal ACCOUNT_VERSION. An account of an older, shorter layout either fails to deserialize or reads version 0, which every
    // instruction rejects (BadVersion), so it is never silently misread.
    pub version: u8,
    pub _reserved: [u8; 32],
}
/// Current layout version of `Agreement` (review 3 F6).
pub const ACCOUNT_VERSION: u8 = 1;
impl Agreement {
    pub const SIZE: usize = 8
        + 32 * 3
        + 8
        + 8
        + 32
        + 1
        + 8
        + 1
        + 1
        + (4 + Condition::SIZE * MAX_CONDITIONS)
        + (4 + CondState::SIZE * MAX_CONDITIONS)
        + 1
        + 32;
}
