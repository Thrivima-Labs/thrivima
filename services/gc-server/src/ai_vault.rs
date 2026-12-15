//! Sealing of model-provider API keys kept for a user's account (BYOK).
//!
//! Each key is sealed with AES-256-GCM under the AI master key, with a fresh
//! random 96-bit nonce per write and associated data that binds the
//! ciphertext to its owner, provider and row id, so a ciphertext copied into
//! another user's row (or another provider's) does not open. Why AES-GCM and
//! not XChaCha20-Poly1305, and what the master key protects against, is in
//! docs/security/byok.md.
//!
//! The master key is `GC_AI_MASTER_KEY` (32 bytes, base64) when set;
//! otherwise it is derived with HKDF-SHA256 from the server secret
//! (`GC_SECRET_KEY` or `<data dir>/gc-secret.key`) under its own `info` label,
//! so it is independent of the key that seals SSO secrets and a database file
//! alone opens nothing.
//!
//! Nothing here logs, formats or returns key material: [`VaultError`] carries
//! no data, and [`MasterKey`]'s `Debug` prints only its public id.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use hkdf::Hkdf;
use sha2::{Digest, Sha256};
use zeroize::{Zeroize, Zeroizing};

/// `kdf` column: the master key was derived from the server secret.
pub const KDF_SERVER_SECRET: u8 = 1;
/// `kdf` column: the master key is `GC_AI_MASTER_KEY`.
pub const KDF_ENV: u8 = 2;
/// `version` column: AES-256-GCM, 96-bit nonce, AAD from [`aad`].
pub const FORMAT_V1: u8 = 1;

const HKDF_SALT: &[u8] = b"graphicad gc-server ai-vault salt v1";
/// Distinct from the SSO secret box's context, so the two keys are unrelated.
const HKDF_INFO: &[u8] = b"graphicad gc-server 2026-11 ai-provider-keys master v1";
const KEY_ID_LABEL: &[u8] = b"graphicad ai-vault key-id v1";
const AAD_LABEL: &[u8] = b"graphicad ai_provider_keys v1";
const NONCE_LEN: usize = 12;
/// `GC_AI_MASTER_KEY_PREVIOUS=derived`: the previous key was the one derived
/// from the server secret (moving to an explicit master key).
pub const PREVIOUS_DERIVED: &str = "derived";

#[derive(Debug, PartialEq, Eq, thiserror::Error)]
pub enum VaultError {
    #[error("GC_AI_MASTER_KEY must be exactly 32 bytes, base64-encoded (for example `openssl rand -base64 32`)")]
    BadMasterKey,
    #[error("GC_AI_MASTER_KEY_PREVIOUS must be `derived` or 32 bytes, base64-encoded")]
    BadPreviousKey,
    #[error("the key was sealed with a master key this server does not have")]
    UnknownMasterKey,
    #[error("the stored key cannot be decrypted (wrong master key, or the row was altered)")]
    Decrypt,
}

/// One AES-256 master key and its public id (a truncated hash of the key, to
/// tell which key sealed a row without trying to decrypt it).
pub struct MasterKey {
    cipher: Aes256Gcm,
    id: String,
    kdf: u8,
}

impl std::fmt::Debug for MasterKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("MasterKey")
            .field("id", &self.id)
            .field("kdf", &self.kdf)
            .finish_non_exhaustive()
    }
}

impl MasterKey {
    fn from_bytes(key: Zeroizing<[u8; 32]>, kdf: u8) -> Self {
        let mut h = Sha256::new();
        h.update(KEY_ID_LABEL);
        h.update(&key[..]);
        let id = hex(&h.finalize()[..8]);
        Self {
            cipher: Aes256Gcm::new((&*key).into()),
            id,
            kdf,
        }
    }

    /// HKDF-SHA256 from the server secret material.
    pub fn derived(server_material: &str) -> Self {
        let mut okm = Zeroizing::new([0u8; 32]);
        Hkdf::<Sha256>::new(Some(HKDF_SALT), server_material.as_bytes())
            .expand(HKDF_INFO, &mut okm[..])
            .expect("32 bytes is a valid HKDF-SHA256 output length");
        Self::from_bytes(okm, KDF_SERVER_SECRET)
    }

    /// A 32-byte key given as base64 (`GC_AI_MASTER_KEY`).
    pub fn from_base64(b64: &str) -> Result<Self, VaultError> {
        let raw = Zeroizing::new(
            B64.decode(b64.trim())
                .map_err(|_| VaultError::BadMasterKey)?,
        );
        let mut key = Zeroizing::new([0u8; 32]);
        if raw.len() != key.len() {
            return Err(VaultError::BadMasterKey);
        }
        key.copy_from_slice(&raw);
        Ok(Self::from_bytes(key, KDF_ENV))
    }

    pub fn id(&self) -> &str {
        &self.id
    }
}

/// A sealed secret as stored in `ai_provider_keys`.
#[derive(Clone, PartialEq, Eq)]
pub struct Sealed {
    pub cipher: Vec<u8>,
    pub nonce: Vec<u8>,
    pub kdf: u8,
    pub version: u8,
    pub master_key_id: String,
}

impl std::fmt::Debug for Sealed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Sealed")
            .field("kdf", &self.kdf)
            .field("version", &self.version)
            .field("master_key_id", &self.master_key_id)
            .finish_non_exhaustive()
    }
}

/// The current master key, and during a rotation the previous one (read-only).
#[derive(Debug)]
pub struct KeyVault {
    current: MasterKey,
    previous: Option<MasterKey>,
}

impl KeyVault {
    pub fn new(current: MasterKey, previous: Option<MasterKey>) -> Self {
        Self { current, previous }
    }

    /// From configuration: `GC_AI_MASTER_KEY` if set, else derived from the
    /// server secret; `previous` is `GC_AI_MASTER_KEY_PREVIOUS`.
    pub fn from_config(
        master: Option<&str>,
        previous: Option<&str>,
        server_material: &str,
    ) -> Result<Self, VaultError> {
        let current = match master.map(str::trim).filter(|s| !s.is_empty()) {
            Some(b64) => MasterKey::from_base64(b64)?,
            None => MasterKey::derived(server_material),
        };
        let previous = match previous.map(str::trim).filter(|s| !s.is_empty()) {
            None => None,
            Some(PREVIOUS_DERIVED) => Some(MasterKey::derived(server_material)),
            Some(b64) => Some(MasterKey::from_base64(b64).map_err(|_| VaultError::BadPreviousKey)?),
        };
        // A "previous" equal to the current key would only make every row
        // look like it needs re-sealing.
        let previous = previous.filter(|p| p.id != current.id);
        Ok(Self { current, previous })
    }

    pub fn current_id(&self) -> &str {
        &self.current.id
    }

    pub fn previous_id(&self) -> Option<&str> {
        self.previous.as_ref().map(|p| p.id.as_str())
    }

    pub fn seal(&self, plaintext: &str, aad: &[u8]) -> Sealed {
        let mut nonce = [0u8; NONCE_LEN];
        rand::fill(&mut nonce[..]);
        let cipher = self
            .current
            .cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext.as_bytes(),
                    aad,
                },
            )
            .expect("AES-GCM encryption of a small buffer cannot fail");
        Sealed {
            cipher,
            nonce: nonce.to_vec(),
            kdf: self.current.kdf,
            version: FORMAT_V1,
            master_key_id: self.current.id.clone(),
        }
    }

    /// Decrypt with whichever configured key sealed it. Fails closed: an
    /// unknown key id, a bad nonce, a tag mismatch or non-UTF-8 plaintext are
    /// all errors, never an empty or partial key.
    pub fn open(&self, sealed: &Sealed, aad: &[u8]) -> Result<Zeroizing<String>, VaultError> {
        if sealed.version != FORMAT_V1 || sealed.nonce.len() != NONCE_LEN {
            return Err(VaultError::Decrypt);
        }
        let key = if sealed.master_key_id == self.current.id {
            &self.current
        } else {
            match &self.previous {
                Some(p) if sealed.master_key_id == p.id => p,
                _ => return Err(VaultError::UnknownMasterKey),
            }
        };
        let mut pt = key
            .cipher
            .decrypt(
                Nonce::from_slice(&sealed.nonce),
                Payload {
                    msg: &sealed.cipher,
                    aad,
                },
            )
            .map_err(|_| VaultError::Decrypt)?;
        match String::from_utf8(std::mem::take(&mut pt)) {
            Ok(s) => Ok(Zeroizing::new(s)),
            Err(e) => {
                e.into_bytes().zeroize();
                Err(VaultError::Decrypt)
            }
        }
    }

    /// Whether a row sealed with `master_key_id` should be re-sealed with the
    /// current key (it was sealed with the previous one).
    pub fn needs_reseal(&self, master_key_id: &str) -> bool {
        self.previous_id() == Some(master_key_id)
    }
}

/// Associated data: `user_id || provider || id`, each length-prefixed so no
/// two different triples encode the same bytes.
pub fn aad(user_id: &str, provider: &str, id: &str) -> Vec<u8> {
    let mut out =
        Vec::with_capacity(AAD_LABEL.len() + 12 + user_id.len() + provider.len() + id.len());
    out.extend_from_slice(AAD_LABEL);
    for part in [user_id, provider, id] {
        out.extend_from_slice(&(part.len() as u32).to_be_bytes());
        out.extend_from_slice(part.as_bytes());
    }
    out
}

/// First 16 hex digits of SHA-256(key): shown to the user and used to spot a
/// key saved twice. Not secret for a high-entropy provider key (see the doc
/// for why it is unsalted).
pub fn fingerprint(plaintext: &str) -> String {
    hex(&Sha256::digest(plaintext.as_bytes())[..8])
}

/// The key's last four characters, or nothing for a key short enough that
/// four characters would be a large part of it.
pub fn last4(plaintext: &str) -> String {
    let n = plaintext.chars().count();
    if n < 16 {
        return String::new();
    }
    plaintext.chars().skip(n - 4).collect()
}

/// Replace every occurrence of `secret` in a message that goes back to the
/// browser (some hosts echo the key they were given in their error text).
pub fn redact(message: &str, secret: &str) -> String {
    let s = secret.trim();
    if s.len() < 8 {
        return message.to_string();
    }
    message.replace(s, "[redacted key]")
}

fn hex(bytes: &[u8]) -> String {
    use std::fmt::Write;
    bytes
        .iter()
        .fold(String::with_capacity(bytes.len() * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    const KEY: &str = "sk-test-0123456789abcdefWXYZ";

    fn vault(material: &str) -> KeyVault {
        KeyVault::from_config(None, None, material).unwrap()
    }

    #[test]
    fn roundtrip() {
        let v = vault("server-secret");
        let a = aad("u1", "openai", "k1");
        let s = v.seal(KEY, &a);
        assert_eq!(s.nonce.len(), 12);
        assert_eq!(s.kdf, KDF_SERVER_SECRET);
        assert!(!s.cipher.windows(KEY.len()).any(|w| w == KEY.as_bytes()));
        assert_ne!(s.nonce, v.seal(KEY, &a).nonce, "a fresh nonce per write");
        assert_eq!(v.open(&s, &a).unwrap().as_str(), KEY);
    }

    #[test]
    fn wrong_master_key_fails_closed() {
        let a = aad("u1", "openai", "k1");
        let s = vault("server-secret").seal(KEY, &a);
        // Another server secret: a different derived key, so the row's key id is unknown.
        assert_eq!(
            vault("other-secret").open(&s, &a).unwrap_err(),
            VaultError::UnknownMasterKey
        );
        // Same id claimed but a different key (a forged id): the tag fails.
        let other = vault("other-secret");
        let mut forged = s.clone();
        forged.master_key_id = other.current_id().to_string();
        assert_eq!(other.open(&forged, &a).unwrap_err(), VaultError::Decrypt);
        // An explicit master key is not the derived one.
        let env =
            KeyVault::from_config(Some(&B64.encode([7u8; 32])), None, "server-secret").unwrap();
        assert!(env.open(&s, &a).is_err());
    }

    #[test]
    fn aad_mismatch_fails() {
        let v = vault("server-secret");
        let s = v.seal(KEY, &aad("u1", "openai", "k1"));
        for wrong in [
            aad("u2", "openai", "k1"),
            aad("u1", "anthropic", "k1"),
            aad("u1", "openai", "k2"),
        ] {
            assert_eq!(v.open(&s, &wrong).unwrap_err(), VaultError::Decrypt);
        }
        // Length prefixes: moving a character between fields changes the AAD.
        assert_ne!(aad("ab", "c", "d"), aad("a", "bc", "d"));
        let mut tampered = s.clone();
        tampered.cipher[0] ^= 1;
        assert_eq!(
            v.open(&tampered, &aad("u1", "openai", "k1")).unwrap_err(),
            VaultError::Decrypt
        );
    }

    #[test]
    fn env_master_key_and_rotation() {
        assert_eq!(
            KeyVault::from_config(Some("short"), None, "m").unwrap_err(),
            VaultError::BadMasterKey
        );
        assert_eq!(
            KeyVault::from_config(Some(&B64.encode([1u8; 31])), None, "m").unwrap_err(),
            VaultError::BadMasterKey
        );
        let a = aad("u", "p", "i");
        let old = vault("m");
        let sealed = old.seal(KEY, &a);
        let new_key = B64.encode([9u8; 32]);
        let rotated = KeyVault::from_config(Some(&new_key), Some(PREVIOUS_DERIVED), "m").unwrap();
        assert!(rotated.needs_reseal(&sealed.master_key_id));
        let pt = rotated.open(&sealed, &a).unwrap();
        let resealed = rotated.seal(&pt, &a);
        assert_eq!(resealed.kdf, KDF_ENV);
        assert!(!rotated.needs_reseal(&resealed.master_key_id));
        // After the rotation the previous key can go.
        let after = KeyVault::from_config(Some(&new_key), None, "m").unwrap();
        assert_eq!(after.open(&resealed, &a).unwrap().as_str(), KEY);
        assert_eq!(
            after.open(&sealed, &a).unwrap_err(),
            VaultError::UnknownMasterKey
        );
        // A previous key equal to the current one is ignored.
        let same = KeyVault::from_config(Some(&new_key), Some(&new_key), "m").unwrap();
        assert_eq!(same.previous_id(), None);
    }

    #[test]
    fn display_and_debug_carry_no_key_material() {
        let v = KeyVault::from_config(Some(&B64.encode([5u8; 32])), None, "m").unwrap();
        let dbg = format!("{v:?}");
        assert!(!dbg.contains(&B64.encode([5u8; 32])));
        assert!(!dbg.contains("cipher"));
        let s = v.seal(KEY, b"x");
        assert!(!format!("{s:?}").contains("cipher"));
        for e in [
            VaultError::Decrypt,
            VaultError::UnknownMasterKey,
            VaultError::BadMasterKey,
        ] {
            assert!(!e.to_string().contains(KEY));
        }
    }

    #[test]
    fn fingerprint_last4_and_redaction() {
        assert_eq!(fingerprint(KEY).len(), 16);
        assert_eq!(fingerprint(KEY), fingerprint(KEY));
        assert_ne!(fingerprint(KEY), fingerprint("sk-other"));
        assert_eq!(last4(KEY), "WXYZ");
        assert_eq!(last4("ollama"), "");
        assert_eq!(
            redact(&format!("Incorrect API key provided: {KEY}."), KEY),
            "Incorrect API key provided: [redacted key]."
        );
    }
}
