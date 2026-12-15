//! Two-step verification codes: TOTP (RFC 6238 over RFC 4226 HOTP,
//! HMAC-SHA1, 6 digits, 30 s steps; what every authenticator app accepts),
//! the `otpauth://` enrollment URI, and single-use recovery codes.
//!
//! Pure functions only: storage, sealing and rate limits live in
//! `store::security` and `api::two_factor`.

use hmac::{Hmac, Mac};
use sha1::Sha1;

/// Seconds per time step.
pub const PERIOD: u64 = 30;
/// Digits in a code.
pub const DIGITS: u32 = 6;
/// Steps either side of now that are accepted, for clock drift and typing time.
pub const SKEW_STEPS: i64 = 1;
/// The name authenticator apps show above the code for regular accounts.
pub const ISSUER: &str = "Thrivima";
/// The name authenticator apps show above the code for platform admin accounts.
pub const ADMIN_ISSUER: &str = "Thrivima Admin";
/// Recovery codes issued at a time.
pub const RECOVERY_CODES: usize = 10;
/// Bytes of a new shared secret (RFC 4226 recommends 160 bits).
pub const SECRET_BYTES: usize = 20;

const B32: &[u8; 32] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
/// Recovery-code alphabet: digits and lowercase letters without i, l, o, u,
/// so a code read aloud or written down survives being retyped.
const RECOVERY_ALPHABET: &[u8; 32] = b"0123456789abcdefghjkmnpqrstvwxyz";

/// A fresh random shared secret.
pub fn new_secret() -> Vec<u8> {
    let mut s = vec![0u8; SECRET_BYTES];
    rand::fill(&mut s[..]);
    s
}

/// RFC 4648 base32 without padding (the form `otpauth://` URIs use).
pub fn base32_encode(data: &[u8]) -> String {
    let mut out = String::with_capacity(data.len().div_ceil(5) * 8);
    let (mut buf, mut bits) = (0u32, 0u32);
    for &b in data {
        buf = (buf << 8) | u32::from(b);
        bits += 8;
        while bits >= 5 {
            bits -= 5;
            out.push(B32[((buf >> bits) & 31) as usize] as char);
        }
    }
    if bits > 0 {
        out.push(B32[((buf << (5 - bits)) & 31) as usize] as char);
    }
    out
}

/// Decode base32, ignoring case, spaces and `=` padding.
pub fn base32_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 5 / 8);
    let (mut buf, mut bits) = (0u32, 0u32);
    for ch in s.chars().filter(|c| !c.is_whitespace() && *c != '=') {
        let v = B32
            .iter()
            .position(|&b| b as char == ch.to_ascii_uppercase())? as u32;
        buf = (buf << 5) | v;
        bits += 5;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Some(out)
}

/// RFC 4226 HOTP value for `counter`, `digits` long.
pub fn hotp(secret: &[u8], counter: u64, digits: u32) -> u32 {
    let mut mac = Hmac::<Sha1>::new_from_slice(secret).expect("HMAC takes keys of any length");
    mac.update(&counter.to_be_bytes());
    let h = mac.finalize().into_bytes();
    let off = usize::from(h[h.len() - 1] & 0x0f);
    let bin = (u32::from(h[off]) & 0x7f) << 24
        | u32::from(h[off + 1]) << 16
        | u32::from(h[off + 2]) << 8
        | u32::from(h[off + 3]);
    bin % 10u32.pow(digits)
}

/// The time step a Unix time falls in.
pub fn step_at(unix_secs: u64) -> u64 {
    unix_secs / PERIOD
}

/// The TOTP code at `unix_secs`, zero-padded.
pub fn code_at(secret: &[u8], unix_secs: u64, digits: u32) -> String {
    format!(
        "{:0width$}",
        hotp(secret, step_at(unix_secs), digits),
        width = digits as usize
    )
}

/// What a person typed, reduced to digits if it looks like a TOTP code.
pub fn as_totp_code(input: &str) -> Option<String> {
    let s: String = input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect();
    (s.len() == DIGITS as usize && s.bytes().all(|b| b.is_ascii_digit())).then_some(s)
}

/// Check `code` against the steps around `unix_secs`. Returns the matching
/// step, which must be later than `last_step`: a code that was accepted once
/// is not accepted again, even within its 30 seconds.
pub fn verify(secret: &[u8], code: &str, unix_secs: u64, last_step: Option<i64>) -> Option<i64> {
    let code = as_totp_code(code)?;
    let now = step_at(unix_secs) as i64;
    let mut found = None;
    // Every candidate is computed, so the time taken does not say which step matched.
    for step in now - SKEW_STEPS..=now + SKEW_STEPS {
        if step < 0 {
            continue;
        }
        let want = format!(
            "{:0width$}",
            hotp(secret, step as u64, DIGITS),
            width = DIGITS as usize
        );
        if ct_eq(want.as_bytes(), code.as_bytes()) && last_step.is_none_or(|l| step > l) {
            found = found.or(Some(step));
        }
    }
    found
}

/// Compares without stopping at the first difference, so timing says nothing about how much of a secret matched.
pub fn ct_eq(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

fn pct(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The enrollment URI authenticator apps read from the QR code for `issuer`.
pub fn otpauth_uri_with_issuer(secret: &[u8], account: &str, issuer: &str) -> String {
    format!(
        "otpauth://totp/{issuer}:{account}?secret={secret}&issuer={issuer}&algorithm=SHA1&digits={DIGITS}&period={PERIOD}",
        issuer = pct(issuer),
        account = pct(account),
        secret = base32_encode(secret),
    )
}

/// The enrollment URI authenticator apps read from the QR code (default issuer `Thrivima`).
pub fn otpauth_uri(secret: &[u8], account: &str) -> String {
    otpauth_uri_with_issuer(secret, account, ISSUER)
}

/// A new recovery code, `xxxxx-xxxxx` (50 random bits).
pub fn new_recovery_code() -> String {
    let mut raw = [0u8; 10];
    rand::fill(&mut raw[..]);
    let mut s = String::with_capacity(11);
    for (i, b) in raw.iter().enumerate() {
        if i == 5 {
            s.push('-');
        }
        s.push(RECOVERY_ALPHABET[usize::from(b & 31)] as char);
    }
    s
}

/// A recovery code as stored and compared: lowercase, no separators, and
/// the letters people mistake for digits read as those digits.
pub fn normalize_recovery_code(input: &str) -> Option<String> {
    let s: String = input
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| match c.to_ascii_lowercase() {
            'o' => '0',
            'i' | 'l' => '1',
            c => c,
        })
        .collect();
    (s.len() == 10 && s.bytes().all(|b| RECOVERY_ALPHABET.contains(&b))).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const RFC_SEED: &[u8] = b"12345678901234567890";

    /// RFC 4226 appendix D.
    #[test]
    fn hotp_rfc4226_vectors() {
        let want = [
            755224, 287082, 359152, 969429, 338314, 254676, 287922, 162583, 399871, 520489,
        ];
        for (count, w) in want.iter().enumerate() {
            assert_eq!(hotp(RFC_SEED, count as u64, 6), *w, "count {count}");
        }
    }

    /// RFC 6238 appendix B, SHA-1 column (8 digits).
    #[test]
    fn totp_rfc6238_vectors() {
        for (t, want) in [
            (59u64, "94287082"),
            (1_111_111_109, "07081804"),
            (1_111_111_111, "14050471"),
            (1_234_567_890, "89005924"),
            (2_000_000_000, "69279037"),
            (20_000_000_000, "65353130"),
        ] {
            assert_eq!(code_at(RFC_SEED, t, 8), want, "T = {t}");
        }
    }

    #[test]
    fn verify_accepts_neighbouring_steps_once() {
        let t = 1_234_567_890;
        let code = code_at(RFC_SEED, t, DIGITS);
        let step = step_at(t) as i64;
        assert_eq!(verify(RFC_SEED, &code, t, None), Some(step));
        // Typed with a space, and checked 29 s later or a step early.
        let spaced = format!("{} {}", &code[..3], &code[3..]);
        assert_eq!(verify(RFC_SEED, &spaced, t + 29, None), Some(step));
        assert_eq!(verify(RFC_SEED, &code, t - 30, None), Some(step));
        // Two steps away is too far.
        assert_eq!(verify(RFC_SEED, &code, t + 2 * PERIOD, None), None);
        // Replay: the step was already used.
        assert_eq!(verify(RFC_SEED, &code, t, Some(step)), None);
        // A later code after an earlier one is fine.
        let next = code_at(RFC_SEED, t + PERIOD, DIGITS);
        assert_eq!(
            verify(RFC_SEED, &next, t + PERIOD, Some(step)),
            Some(step + 1)
        );
        // Wrong code, wrong length, letters.
        let wrong = format!("{:06}", (code.parse::<u32>().unwrap() + 1) % 1_000_000);
        assert_eq!(verify(RFC_SEED, &wrong, t, None), None);
        assert_eq!(verify(RFC_SEED, "12345", t, None), None);
        assert_eq!(verify(RFC_SEED, "abcdef", t, None), None);
    }

    #[test]
    fn base32_roundtrip_and_rfc4648() {
        assert_eq!(base32_encode(b"foobar"), "MZXW6YTBOI");
        assert_eq!(base32_encode(b"f"), "MY");
        assert_eq!(base32_decode("mzxw6ytboi======").unwrap(), b"foobar");
        assert_eq!(base32_decode("MZXW 6YTB OI").unwrap(), b"foobar");
        assert!(base32_decode("MZ1!").is_none());
        let s = new_secret();
        assert_eq!(s.len(), SECRET_BYTES);
        assert_eq!(base32_decode(&base32_encode(&s)).unwrap(), s);
    }

    #[test]
    fn otpauth_uri_is_escaped() {
        let uri = otpauth_uri(b"foobar", "ada+cad@example.com");
        assert_eq!(
            uri,
            "otpauth://totp/Thrivima:ada%2Bcad%40example.com?secret=MZXW6YTBOI&issuer=Thrivima&algorithm=SHA1&digits=6&period=30"
        );
        let admin_uri = otpauth_uri_with_issuer(b"foobar", "hello@thrivima.com", ADMIN_ISSUER);
        assert_eq!(
            admin_uri,
            "otpauth://totp/Thrivima%20Admin:hello%40thrivima.com?secret=MZXW6YTBOI&issuer=Thrivima%20Admin&algorithm=SHA1&digits=6&period=30"
        );
    }

    #[test]
    fn recovery_codes_normalize() {
        let c = new_recovery_code();
        assert_eq!(c.len(), 11);
        assert_eq!(&c[5..6], "-");
        let n = normalize_recovery_code(&c).unwrap();
        assert_eq!(n, c.replace('-', ""));
        assert_eq!(
            normalize_recovery_code(&c.to_uppercase()).as_deref(),
            Some(n.as_str())
        );
        assert_eq!(
            normalize_recovery_code("ABCDE OIL23").as_deref(),
            Some("abcde01123")
        );
        assert!(normalize_recovery_code("123456").is_none());
        assert!(as_totp_code("123 456").is_some());
        assert!(as_totp_code("abcde-fghjk").is_none());
    }
}
