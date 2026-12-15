//! Document refs used by diff, branch creation and merges:
//! `branch:<name>`, `version:<id>`, `seq:<branch>:<n>`; a bare string is a branch name.

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Ref {
    Branch(String),
    Version(String),
    Seq(String, u64),
}

pub fn parse(s: &str) -> Result<Ref, String> {
    let s = s.trim();
    if let Some(b) = s.strip_prefix("branch:") {
        return Ok(Ref::Branch(b.to_string()));
    }
    if let Some(v) = s.strip_prefix("version:") {
        return Ok(Ref::Version(v.to_string()));
    }
    if let Some(rest) = s.strip_prefix("seq:") {
        let (b, n) = rest
            .rsplit_once(':')
            .ok_or_else(|| format!("invalid ref `{s}`: expected seq:<branch>:<n>"))?;
        let n = n
            .parse()
            .map_err(|_| format!("invalid ref `{s}`: `{n}` is not a sequence number"))?;
        return Ok(Ref::Seq(b.to_string(), n));
    }
    if s.is_empty() || s.contains(':') {
        return Err(format!(
            "invalid ref `{s}`: use branch:<name>, version:<id> or seq:<branch>:<n>"
        ));
    }
    Ok(Ref::Branch(s.to_string()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses() {
        assert_eq!(parse("branch:main"), Ok(Ref::Branch("main".into())));
        assert_eq!(parse("main"), Ok(Ref::Branch("main".into())));
        assert_eq!(parse("version:abc"), Ok(Ref::Version("abc".into())));
        assert_eq!(
            parse("seq:feature/x:12"),
            Ok(Ref::Seq("feature/x".into(), 12))
        );
        assert!(parse("seq:main").is_err());
        assert!(parse("foo:bar").is_err());
    }
}
