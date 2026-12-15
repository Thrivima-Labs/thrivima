//! Just enough ZIP to read an XLSX: the central directory, then stored or
//! deflated members, each inflated under a size cap so a zip bomb fails
//! instead of filling memory.

use std::io::Read;

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum ZipError {
    #[error("not a ZIP archive")]
    NotZip,
    #[error("the archive is damaged ({0})")]
    Damaged(&'static str),
    #[error("`{0}` is larger than {1} MB once unpacked")]
    TooLarge(String, usize),
    #[error("`{0}` uses a compression method other than deflate")]
    Method(String),
}

pub struct Entry {
    pub name: String,
    method: u16,
    compressed: usize,
    size: usize,
    local_offset: usize,
}

fn u16_at(b: &[u8], i: usize) -> Option<u16> {
    Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?))
}
fn u32_at(b: &[u8], i: usize) -> Option<u32> {
    Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?))
}

/// The members listed in the central directory.
pub fn entries(b: &[u8]) -> Result<Vec<Entry>, ZipError> {
    // The end-of-central-directory record is in the last 64 KiB + 22 bytes.
    let from = b.len().saturating_sub(65_557);
    let eocd = (from..b.len().saturating_sub(21))
        .rev()
        .find(|&i| u32_at(b, i) == Some(0x0605_4b50))
        .ok_or(ZipError::NotZip)?;
    let count = u16_at(b, eocd + 10).ok_or(ZipError::NotZip)? as usize;
    let mut at = u32_at(b, eocd + 16).ok_or(ZipError::NotZip)? as usize;
    let mut out = Vec::with_capacity(count);
    for _ in 0..count {
        if u32_at(b, at) != Some(0x0201_4b50) {
            return Err(ZipError::Damaged("central directory"));
        }
        let field = |i| u16_at(b, at + i).ok_or(ZipError::Damaged("central directory"));
        let method = field(10)?;
        let compressed = u32_at(b, at + 20).ok_or(ZipError::Damaged("sizes"))? as usize;
        let size = u32_at(b, at + 24).ok_or(ZipError::Damaged("sizes"))? as usize;
        let (n, extra, comment) = (
            field(28)? as usize,
            field(30)? as usize,
            field(32)? as usize,
        );
        let local_offset = u32_at(b, at + 42).ok_or(ZipError::Damaged("offset"))? as usize;
        let name = b
            .get(at + 46..at + 46 + n)
            .ok_or(ZipError::Damaged("name"))?;
        out.push(Entry {
            name: String::from_utf8_lossy(name).into_owned(),
            method,
            compressed,
            size,
            local_offset,
        });
        at += 46 + n + extra + comment;
    }
    Ok(out)
}

/// One member's bytes, at most `cap` of them once inflated.
pub fn read(b: &[u8], e: &Entry, cap: usize) -> Result<Vec<u8>, ZipError> {
    let too_large = || ZipError::TooLarge(e.name.clone(), cap >> 20);
    if e.size > cap {
        return Err(too_large());
    }
    let lo = e.local_offset;
    if u32_at(b, lo) != Some(0x0403_4b50) {
        return Err(ZipError::Damaged("local header"));
    }
    let n = u16_at(b, lo + 26).ok_or(ZipError::Damaged("local header"))? as usize;
    let extra = u16_at(b, lo + 28).ok_or(ZipError::Damaged("local header"))? as usize;
    let start = lo + 30 + n + extra;
    let data = b
        .get(start..start + e.compressed)
        .ok_or(ZipError::Damaged("member data"))?;
    match e.method {
        0 => Ok(data.to_vec()),
        8 => {
            let mut out = Vec::with_capacity(e.size.min(cap));
            // One byte over the cap tells a lying size field from an honest one.
            flate2::read::DeflateDecoder::new(data)
                .take(cap as u64 + 1)
                .read_to_end(&mut out)
                .map_err(|_| ZipError::Damaged("deflate stream"))?;
            if out.len() > cap {
                return Err(too_large());
            }
            Ok(out)
        }
        _ => Err(ZipError::Method(e.name.clone())),
    }
}

/// The member named `name`, if present.
pub fn read_named(
    b: &[u8],
    all: &[Entry],
    name: &str,
    cap: usize,
) -> Result<Option<Vec<u8>>, ZipError> {
    match all.iter().find(|e| e.name == name) {
        Some(e) => read(b, e, cap).map(Some),
        None => Ok(None),
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use std::io::Write;

    /// A ZIP of deflated members, for the XLSX tests.
    pub fn build(members: &[(&str, &[u8])]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut central = Vec::new();
        for (name, data) in members {
            let mut enc =
                flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            enc.write_all(data).unwrap();
            let comp = enc.finish().unwrap();
            let offset = out.len() as u32;
            out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
            out.extend_from_slice(&[20, 0, 0, 0, 8, 0, 0, 0, 0, 0]);
            out.extend_from_slice(&0u32.to_le_bytes());
            out.extend_from_slice(&(comp.len() as u32).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(name.as_bytes());
            out.extend_from_slice(&comp);
            central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
            central.extend_from_slice(&[20, 0, 20, 0, 0, 0, 8, 0, 0, 0, 0, 0]);
            central.extend_from_slice(&0u32.to_le_bytes());
            central.extend_from_slice(&(comp.len() as u32).to_le_bytes());
            central.extend_from_slice(&(data.len() as u32).to_le_bytes());
            central.extend_from_slice(&(name.len() as u16).to_le_bytes());
            central.extend_from_slice(&[0; 12]);
            central.extend_from_slice(&offset.to_le_bytes());
            central.extend_from_slice(name.as_bytes());
        }
        let cd_offset = out.len() as u32;
        out.extend_from_slice(&central);
        out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
        out.extend_from_slice(&[0, 0, 0, 0]);
        out.extend_from_slice(&(members.len() as u16).to_le_bytes());
        out.extend_from_slice(&(members.len() as u16).to_le_bytes());
        out.extend_from_slice(&(central.len() as u32).to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn reads_members_and_refuses_bombs() {
        let big = vec![b'a'; 4096];
        let z = build(&[("a.txt", b"hello"), ("big.txt", &big)]);
        let all = entries(&z).unwrap();
        assert_eq!(all.len(), 2);
        assert_eq!(
            read_named(&z, &all, "a.txt", 100).unwrap().unwrap(),
            b"hello"
        );
        assert!(matches!(
            read_named(&z, &all, "big.txt", 1000),
            Err(ZipError::TooLarge(..))
        ));
        assert_eq!(read_named(&z, &all, "none", 10).unwrap(), None);
        assert_eq!(entries(b"not a zip").err(), Some(ZipError::NotZip));
    }
}
