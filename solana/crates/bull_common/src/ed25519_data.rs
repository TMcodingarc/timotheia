//! Pure (dependency free) check of the DATA of an Ed25519 precompile instruction. Kept separate from the sysvar plumbing so it
//! can be unit tested with plain rustc. The JS port in tests/solana-quote.cjs (rustCheck) must stay identical to this function.
//!
//! Precompile instruction data (one signature): [0]=num_signatures, [1]=padding, then 7 x u16 LE from byte 2:
//! signature_offset, signature_ix_index, pubkey_offset, pubkey_ix_index, message_offset, message_size, message_ix_index.
//! (UNVERIFIED: layout from memory of the Solana docs, never run against a validator.)
pub const HEADER_LEN: usize = 16;
pub const SAME_IX: u16 = u16::MAX;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Ed25519Error {
    /// The current instruction is not a top-level call of the program (CPI), or the sysvar could not be read.
    NotTopLevel,
    /// The instruction at the expected position is missing, is not the Ed25519 program, or has accounts.
    NotEd25519,
    /// Header too short, not exactly one signature, an index other than "this instruction", or offsets out of range.
    Malformed,
    /// The embedded public key differs from the expected signer.
    WrongSigner,
    /// The message length differs from the expected message length, or its bytes differ.
    WrongMessage,
}
impl Ed25519Error {
    /// True when the structure was fine but signer or message did not match (escrow reports that as BadSignature).
    pub fn is_mismatch(&self) -> bool {
        matches!(self, Ed25519Error::WrongSigner | Ed25519Error::WrongMessage)
    }
}

fn rd16(d: &[u8], at: usize) -> Option<u16> {
    let s = d.get(at..at.checked_add(2)?)?;
    Some(u16::from_le_bytes([s[0], s[1]]))
}

/// Strict check, identical for all three programs: exactly ONE signature; signature, public key and message all live in this
/// very instruction (index u16::MAX), every range inside the data; the public key equals `signer`; the message LENGTH equals
/// `msg.len()` exactly and the bytes are equal. The precompile itself fails the whole transaction if the signature is invalid,
/// so presence plus matching bytes is proof of a valid signature over `msg`.
pub fn check_ed25519_data(d: &[u8], signer: &[u8], msg: &[u8]) -> Result<(), Ed25519Error> {
    use Ed25519Error::*;
    if d.len() < HEADER_LEN || d[0] != 1 {
        return Err(Malformed);
    }
    let f = |o: usize| rd16(d, o).ok_or(Malformed);
    let (sig_off, sig_ix, pk_off, pk_ix, msg_off, msg_len, msg_ix) = (
        f(2)? as usize,
        f(4)?,
        f(6)? as usize,
        f(8)?,
        f(10)? as usize,
        f(12)? as usize,
        f(14)?,
    );
    if sig_ix != SAME_IX || pk_ix != SAME_IX || msg_ix != SAME_IX {
        return Err(Malformed);
    }
    let sig_end = sig_off.checked_add(64).ok_or(Malformed)?;
    let pk_end = pk_off.checked_add(32).ok_or(Malformed)?;
    let msg_end = msg_off.checked_add(msg_len).ok_or(Malformed)?;
    if sig_end > d.len() || pk_end > d.len() || msg_end > d.len() {
        return Err(Malformed);
    }
    if d[pk_off..pk_end] != *signer {
        return Err(WrongSigner);
    }
    if msg_len != msg.len() || d[msg_off..msg_end] != *msg {
        return Err(WrongMessage);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build(pk: &[u8; 32], sig: &[u8; 64], msg: &[u8]) -> Vec<u8> {
        let mut d = vec![1u8, 0];
        for v in [48u16, SAME_IX, 16, SAME_IX, 112, msg.len() as u16, SAME_IX] {
            d.extend_from_slice(&v.to_le_bytes());
        }
        d.extend_from_slice(pk);
        d.extend_from_slice(sig);
        d.extend_from_slice(msg);
        d
    }

    #[test]
    fn accepts_exact() {
        let (pk, sig, msg) = ([7u8; 32], [9u8; 64], [3u8; 32]);
        assert_eq!(
            check_ed25519_data(&build(&pk, &sig, &msg), &pk, &msg),
            Ok(())
        );
    }

    #[test]
    fn rejects_everything_else() {
        let (pk, sig, msg) = ([7u8; 32], [9u8; 64], [3u8; 32]);
        let d = build(&pk, &sig, &msg);
        assert_eq!(
            check_ed25519_data(&d, &[8u8; 32], &msg),
            Err(Ed25519Error::WrongSigner)
        );
        assert_eq!(
            check_ed25519_data(&d, &pk, &[4u8; 32]),
            Err(Ed25519Error::WrongMessage)
        );
        assert_eq!(
            check_ed25519_data(&d, &pk, &[3u8; 31]),
            Err(Ed25519Error::WrongMessage)
        );
        assert_eq!(
            check_ed25519_data(&d, &pk, &[3u8; 33]),
            Err(Ed25519Error::WrongMessage)
        );
        let mut two = d.clone();
        two[0] = 2;
        assert_eq!(
            check_ed25519_data(&two, &pk, &msg),
            Err(Ed25519Error::Malformed)
        );
        for at in [4usize, 8, 14] {
            let mut x = d.clone();
            x[at] = 0;
            x[at + 1] = 0;
            assert_eq!(
                check_ed25519_data(&x, &pk, &msg),
                Err(Ed25519Error::Malformed)
            );
        }
        let mut far = d.clone();
        far[10] = 0xff;
        far[11] = 0xff;
        assert_eq!(
            check_ed25519_data(&far, &pk, &msg),
            Err(Ed25519Error::Malformed)
        );
        assert_eq!(
            check_ed25519_data(&d[..15], &pk, &msg),
            Err(Ed25519Error::Malformed)
        );
        assert_eq!(
            check_ed25519_data(&d[..d.len() - 1], &pk, &msg),
            Err(Ed25519Error::Malformed)
        );
    }
}
