//! Small helpers: ids, time, secrets.

use std::time::{SystemTime, UNIX_EPOCH};

/// Milliseconds since the Unix epoch. All timestamps in the API use this.
pub fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// Time-ordered id (UUID v7) so primary keys sort by creation time.
pub fn new_id() -> String {
    uuid::Uuid::now_v7().to_string()
}

/// A random 256-bit secret, hex encoded with a type prefix (e.g. `gcs_`).
pub fn new_secret(prefix: &str) -> String {
    let mut bytes = [0u8; 32];
    rand::fill(&mut bytes[..]);
    let mut s = String::with_capacity(prefix.len() + 64);
    s.push_str(prefix);
    for b in bytes {
        s.push_str(&format!("{b:02x}"));
    }
    s
}

/// Secrets are stored hashed so a database leak does not leak live tokens.
/// Tokens are high-entropy, so a fast hash (no salt/stretching) is sufficient.
pub fn hash_secret(secret: &str) -> String {
    blake3::hash(secret.as_bytes()).to_hex().to_string()
}

/// Stable per-user presence colour.
pub fn user_color(user_id: &str) -> String {
    const PALETTE: [&str; 12] = [
        "#e6194b", "#3cb44b", "#4363d8", "#f58231", "#911eb4", "#46a5a5", "#f032e6", "#9a6324",
        "#800000", "#008080", "#000075", "#b8860b",
    ];
    let h = blake3::hash(user_id.as_bytes());
    PALETTE[h.as_bytes()[0] as usize % PALETTE.len()].to_string()
}

pub fn ms_to_rfc3339(ms: i64) -> String {
    chrono::DateTime::from_timestamp_millis(ms)
        .map(|d| d.to_rfc3339_opts(chrono::SecondsFormat::Millis, true))
        .unwrap_or_default()
}

pub fn validate_name(what: &str, s: &str, max: usize) -> Result<String, crate::error::ApiError> {
    let t = s.trim();
    if t.is_empty() {
        return Err(crate::error::ApiError::bad(format!(
            "{what} must not be empty"
        )));
    }
    if t.chars().count() > max {
        return Err(crate::error::ApiError::bad(format!(
            "{what} must be at most {max} characters"
        )));
    }
    Ok(t.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn secrets_are_random_and_hashed() {
        let a = new_secret("gcs_");
        let b = new_secret("gcs_");
        assert_ne!(a, b);
        assert_eq!(a.len(), 4 + 64);
        assert_eq!(hash_secret(&a), hash_secret(&a));
        assert_ne!(hash_secret(&a), hash_secret(&b));
    }

    #[test]
    fn rfc3339() {
        assert_eq!(ms_to_rfc3339(0), "1970-01-01T00:00:00.000Z");
    }
}
