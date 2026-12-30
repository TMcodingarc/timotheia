//! Sanity checks for the immutable `initialize_config` of bull_agreement and bull_stream (review 3 F7). The Config can never be changed, so a wrong
//! value means a new deployment. Pure functions on raw bytes (no Anchor types) so they are unit-testable with plain `cargo test -p bull_common`.
//! NOT COMPILED in the sandbox that wrote it.

/// Lower bound of `max_fee_lamports`: 0.0001 SOL. A cap below the minimum fee (0.25 USD) would make every create fail for good.
pub const MIN_MAX_FEE_LAMPORTS: u64 = 100_000;
/// Upper bound of `max_fee_lamports`: 100 SOL. The USD fee cap is 250 USD, so no sane SOL price needs more; an absurd cap defeats its purpose.
pub const MAX_MAX_FEE_LAMPORTS: u64 = 100_000_000_000;

const TOKEN_PROGRAM: [u8; 32] = [
    6, 221, 246, 225, 215, 101, 161, 147, 217, 203, 225, 70, 206, 235, 121, 172, 28, 180, 133, 237, 95, 91, 55, 145, 58, 140, 245, 133, 126, 255, 0, 169,
];
const TOKEN_2022_PROGRAM: [u8; 32] = [
    6, 221, 246, 225, 238, 117, 143, 222, 24, 66, 93, 188, 228, 108, 205, 218, 182, 26, 252, 77, 131, 185, 13, 39, 254, 189, 249, 40, 216, 161, 139, 252,
];
const ASSOCIATED_TOKEN_PROGRAM: [u8; 32] = [
    140, 151, 37, 143, 78, 36, 137, 241, 187, 61, 16, 41, 20, 142, 13, 131, 11, 90, 19, 153, 218, 255, 16, 132, 4, 142, 123, 216, 219, 233, 248, 89,
];

/// True for the all-zero key, which is also the System Program id (11111111111111111111111111111111), and for well-known program ids and the
/// instructions sysvar, none of which can be a plain wallet: a treasury that is one of them makes every `create_*` fail forever (the program needs a
/// System-owned treasury), a fee signer that is one of them can never sign a quote.
pub fn is_lookalike(key: &[u8; 32], this_program: &[u8; 32], instructions_sysvar: &[u8; 32], ed25519_program: &[u8; 32]) -> bool {
    key == &[0u8; 32]
        || key == this_program
        || key == instructions_sysvar
        || key == ed25519_program
        || key == &TOKEN_PROGRAM
        || key == &TOKEN_2022_PROGRAM
        || key == &ASSOCIATED_TOKEN_PROGRAM
}

/// All checks. `Err(reason)` is for tests and logs; the programs map any Err to `BadInput`.
pub fn check_config(
    treasury: &[u8; 32],
    fee_signer: &[u8; 32],
    max_fee_lamports: u64,
    this_program: &[u8; 32],
    instructions_sysvar: &[u8; 32],
    ed25519_program: &[u8; 32],
) -> Result<(), &'static str> {
    if is_lookalike(treasury, this_program, instructions_sysvar, ed25519_program) {
        return Err("treasury is zero, the System Program or another program / sysvar id");
    }
    if is_lookalike(fee_signer, this_program, instructions_sysvar, ed25519_program) {
        return Err("fee signer is zero, the System Program or another program / sysvar id");
    }
    // The fee signer is a hot server key that signs quotes; the treasury receives revenue. One key for both would put the revenue behind the hot key.
    if treasury == fee_signer {
        return Err("treasury and fee signer must differ");
    }
    if !(MIN_MAX_FEE_LAMPORTS..=MAX_MAX_FEE_LAMPORTS).contains(&max_fee_lamports) {
        return Err("max_fee_lamports outside 100_000 ..= 100_000_000_000");
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const P: [u8; 32] = [9u8; 32];
    const IX: [u8; 32] = [8u8; 32];
    const ED: [u8; 32] = [7u8; 32];
    const T: [u8; 32] = [1u8; 32];
    const F: [u8; 32] = [2u8; 32];
    fn chk(t: &[u8; 32], f: &[u8; 32], m: u64) -> Result<(), &'static str> {
        check_config(t, f, m, &P, &IX, &ED)
    }
    #[test]
    fn accepts_sane_values() {
        assert!(chk(&T, &F, 5_000_000).is_ok());
        assert!(chk(&T, &F, MIN_MAX_FEE_LAMPORTS).is_ok());
        assert!(chk(&T, &F, MAX_MAX_FEE_LAMPORTS).is_ok());
    }
    #[test]
    fn rejects_zero_system_program_and_lookalikes() {
        for bad in [[0u8; 32], P, IX, ED, TOKEN_PROGRAM, TOKEN_2022_PROGRAM, ASSOCIATED_TOKEN_PROGRAM] {
            assert!(chk(&bad, &F, 5_000_000).is_err());
            assert!(chk(&T, &bad, 5_000_000).is_err());
        }
    }
    #[test]
    fn rejects_equal_keys_and_bad_caps() {
        assert!(chk(&T, &T, 5_000_000).is_err());
        assert!(chk(&T, &F, 0).is_err());
        assert!(chk(&T, &F, MIN_MAX_FEE_LAMPORTS - 1).is_err());
        assert!(chk(&T, &F, MAX_MAX_FEE_LAMPORTS + 1).is_err());
        assert!(chk(&T, &F, u64::MAX).is_err());
    }
}
