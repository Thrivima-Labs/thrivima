//! Encryption of secrets at rest (AES-256-GCM) and the server key that backs it.
//!
//! The key comes from `GC_SECRET_KEY` / `--secret-key`; without one, a random
//! key is generated on first start and persisted in the data directory (see
//! ADR 0009). Ciphertexts are `v1:<base64(nonce || ciphertext+tag)>` and are
//! bound to a caller-chosen context string (associated data), so a ciphertext
//! copied into another row does not decrypt.

use aes_gcm::aead::{Aead, KeyInit, Payload};
use aes_gcm::{Aes256Gcm, Nonce};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use std::path::Path;

const KEY_FILE: &str = "gc-secret.key";
const KDF_CONTEXT: &str = "graphicad gc-server 2026-11 secrets-at-rest v1";
const MAC_CONTEXT: &str = "graphicad gc-server 2026-12 keyed-hashes v1";

#[derive(Debug, thiserror::Error)]
pub enum CryptoError {
    #[error("cannot read or create the secret key file {path}: {source}")]
    KeyFile {
        path: String,
        source: std::io::Error,
    },
    #[error("malformed ciphertext")]
    Malformed,
    #[error("decryption failed (wrong GC_SECRET_KEY, or the data was tampered with)")]
    Decrypt,
}

/// Encrypts and decrypts small secrets with the server key.
pub struct SecretBox {
    cipher: Aes256Gcm,
    mac_key: [u8; 32],
}

impl SecretBox {
    /// Derive the AES key from arbitrary key material.
    pub fn from_material(material: &str) -> Self {
        let key = blake3::derive_key(KDF_CONTEXT, material.as_bytes());
        Self {
            cipher: Aes256Gcm::new(&key.into()),
            mac_key: blake3::derive_key(MAC_CONTEXT, material.as_bytes()),
        }
    }

    /// Use `configured` if set; otherwise load or create `<data_dir>/gc-secret.key`.
    pub fn load(configured: Option<&str>, data_dir: &Path) -> Result<Self, CryptoError> {
        Ok(Self::from_material(&load_material(configured, data_dir)?))
    }

    pub fn encrypt(&self, plaintext: &str, context: &str) -> String {
        let mut nonce = [0u8; 12];
        rand::fill(&mut nonce[..]);
        let ct = self
            .cipher
            .encrypt(
                Nonce::from_slice(&nonce),
                Payload {
                    msg: plaintext.as_bytes(),
                    aad: context.as_bytes(),
                },
            )
            .expect("AES-GCM encryption of a small buffer cannot fail");
        let mut out = Vec::with_capacity(12 + ct.len());
        out.extend_from_slice(&nonce);
        out.extend_from_slice(&ct);
        format!("v1:{}", B64.encode(out))
    }

    /// A keyed hash (BLAKE3 with a key derived from the server secret) for
    /// short secrets such as recovery codes: 50 random bits are too few to
    /// survive an offline guess against a plain hash of a leaked database,
    /// but without the server key there is nothing to guess against.
    pub fn keyed_hash(&self, context: &str, data: &str) -> String {
        let mut h = blake3::Hasher::new_keyed(&self.mac_key);
        h.update(context.as_bytes());
        h.update(&[0]);
        h.update(data.as_bytes());
        h.finalize().to_hex().to_string()
    }

    pub fn decrypt(&self, sealed: &str, context: &str) -> Result<String, CryptoError> {
        let raw = sealed
            .strip_prefix("v1:")
            .and_then(|b| B64.decode(b).ok())
            .filter(|r| r.len() > 12)
            .ok_or(CryptoError::Malformed)?;
        let (nonce, ct) = raw.split_at(12);
        let pt = self
            .cipher
            .decrypt(
                Nonce::from_slice(nonce),
                Payload {
                    msg: ct,
                    aad: context.as_bytes(),
                },
            )
            .map_err(|_| CryptoError::Decrypt)?;
        String::from_utf8(pt).map_err(|_| CryptoError::Malformed)
    }
}

/// The server secret: `configured` if set; otherwise the contents of
/// `<data_dir>/gc-secret.key`, created on first start. Both the SSO secret
/// box and the AI key vault (ai_vault.rs) derive their keys from it, under
/// different labels.
pub fn load_material(
    configured: Option<&str>,
    data_dir: &Path,
) -> Result<zeroize::Zeroizing<String>, CryptoError> {
    use zeroize::Zeroizing;
    if let Some(k) = configured.filter(|k| !k.trim().is_empty()) {
        return Ok(Zeroizing::new(k.trim().to_string()));
    }
    let path = data_dir.join(KEY_FILE);
    let err = |source| CryptoError::KeyFile {
        path: path.display().to_string(),
        source,
    };
    match std::fs::read_to_string(&path).map(Zeroizing::new) {
        Ok(s) if !s.trim().is_empty() => return Ok(Zeroizing::new(s.trim().to_string())),
        Ok(_) => {}
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
        Err(e) => return Err(err(e)),
    }
    let material = Zeroizing::new(crate::util::new_secret(""));
    std::fs::create_dir_all(data_dir).map_err(err)?;
    write_private(&path, &material).map_err(err)?;
    tracing::warn!(
        path = %path.display(),
        "GC_SECRET_KEY is not set: generated a new secret key. Back this file up; \
         encrypted settings (SSO client secrets, saved AI provider keys) cannot be read without it"
    );
    Ok(material)
}

#[cfg(unix)]
fn write_private(path: &Path, contents: &str) -> std::io::Result<()> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?;
    f.write_all(contents.as_bytes())?;
    f.sync_all()
}

#[cfg(not(unix))]
fn write_private(path: &Path, contents: &str) -> std::io::Result<()> {
    std::fs::write(path, contents)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrip_and_context_binding() {
        let b = SecretBox::from_material("k1");
        let s = b.encrypt("hunter2", "org:a");
        assert!(s.starts_with("v1:"));
        assert_ne!(s, b.encrypt("hunter2", "org:a"), "nonces are random");
        assert_eq!(b.decrypt(&s, "org:a").unwrap(), "hunter2");
        assert!(b.decrypt(&s, "org:b").is_err());
        assert!(SecretBox::from_material("k2").decrypt(&s, "org:a").is_err());
        assert!(b.decrypt("v1:AAAA", "org:a").is_err());
    }

    #[test]
    fn generated_key_is_persisted() {
        let dir = tempfile::tempdir().unwrap();
        let a = SecretBox::load(None, dir.path()).unwrap();
        let sealed = a.encrypt("x", "c");
        let b = SecretBox::load(None, dir.path()).unwrap();
        assert_eq!(b.decrypt(&sealed, "c").unwrap(), "x");
        let c = SecretBox::load(Some("explicit"), dir.path()).unwrap();
        assert!(c.decrypt(&sealed, "c").is_err());
    }
}
