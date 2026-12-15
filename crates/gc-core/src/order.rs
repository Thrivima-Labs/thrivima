//! Fractional indexing: string keys that sort lexicographically and always have
//! room for a new key between any two neighbours. Used for feature and tab order
//! so concurrent inserts and moves never need to renumber siblings.

const DIGITS: &[u8] = b"0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

fn digit_index(c: u8) -> usize {
    DIGITS
        .iter()
        .position(|&d| d == c)
        .expect("invalid order key digit")
}

fn midpoint(a: &[u8], b: Option<&[u8]>) -> Vec<u8> {
    if let Some(b) = b {
        // Shared prefix.
        let mut n = 0;
        while n < b.len() && a.get(n).copied().unwrap_or(b'0') == b[n] {
            n += 1;
        }
        if n > 0 {
            let mut out = b[..n].to_vec();
            let rest_a = if n <= a.len() { &a[n..] } else { &[][..] };
            out.extend(midpoint(rest_a, Some(&b[n..])));
            return out;
        }
    }
    let da = a.first().map(|&c| digit_index(c)).unwrap_or(0);
    let db = b
        .and_then(|b| b.first())
        .map(|&c| digit_index(c))
        .unwrap_or(DIGITS.len());
    if db - da > 1 {
        vec![DIGITS[(da + db).div_ceil(2)]]
    } else if let Some(b) = b.filter(|b| b.len() > 1) {
        vec![b[0]]
    } else {
        let mut out = vec![DIGITS[da]];
        out.extend(midpoint(if a.is_empty() { a } else { &a[1..] }, None));
        out
    }
}

/// A key strictly between `a` and `b` (either may be open-ended).
///
/// # Panics
/// If `a >= b` or a key ends in `'0'` (keys produced here never do).
pub fn key_between(a: Option<&str>, b: Option<&str>) -> String {
    if let (Some(a), Some(b)) = (a, b) {
        assert!(a < b, "key_between: {a:?} >= {b:?}");
    }
    let k = midpoint(a.unwrap_or("").as_bytes(), b.map(str::as_bytes));
    String::from_utf8(k).expect("ascii")
}

/// `n` evenly spread keys after `a`, useful for bulk appends.
pub fn keys_after(mut a: Option<String>, n: usize) -> Vec<String> {
    (0..n)
        .map(|_| {
            let k = key_between(a.as_deref(), None);
            a = Some(k.clone());
            k
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ordering_invariants() {
        let a = key_between(None, None);
        let b = key_between(Some(&a), None);
        let c = key_between(Some(&a), Some(&b));
        let d = key_between(None, Some(&a));
        assert!(d < a && a < c && c < b, "{d} {a} {c} {b}");
        // Repeated inserts at the same spot keep working.
        let mut lo = a.clone();
        for _ in 0..200 {
            let m = key_between(Some(&lo), Some(&c));
            assert!(lo < m && m < c);
            assert!(!m.ends_with('0'));
            lo = m;
        }
        let mut hi = c.clone();
        for _ in 0..200 {
            let m = key_between(Some(&a), Some(&hi));
            assert!(a < m && m < hi, "{a} {m} {hi}");
            hi = m;
        }
        let ks = keys_after(None, 50);
        assert!(ks.windows(2).all(|w| w[0] < w[1]));
    }
}
