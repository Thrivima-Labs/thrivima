//! Error type shared by every fallible kernel call.

/// Errors returned by the kernel. C++ exceptions never cross the FFI boundary
/// as panics or aborts: the shim catches `Standard_Failure`, `std::exception`
/// and anything else, and they arrive here.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum OcctError {
    /// OCCT raised a `Standard_Failure` (e.g. `StdFail_NotDone`,
    /// `Standard_ConstructionError`). `kind` is the OCCT exception class name.
    #[error("OCCT {kind}{}", if .message.is_empty() { String::new() } else { format!(": {}", .message) })]
    Occt { kind: String, message: String },
    /// The algorithm ran but did not produce a (valid) result, e.g. a fillet
    /// radius that is too large for the adjacent faces.
    #[error("operation failed: {0}")]
    Failed(String),
    /// Bad arguments (out-of-range indices, zero vectors, open loops, ...).
    #[error("invalid input: {0}")]
    InvalidInput(String),
    /// Valid request the kernel cannot (yet) perform exactly.
    #[error("unsupported: {0}")]
    Unsupported(String),
    /// Reading or writing an exchange file failed.
    #[error("I/O error: {0}")]
    Io(String),
    /// Any other C++ exception.
    #[error("C++ exception: {0}")]
    Cxx(String),
}

/// Result alias for kernel calls.
pub type Result<T, E = OcctError> = std::result::Result<T, E>;

impl From<cxx::Exception> for OcctError {
    fn from(e: cxx::Exception) -> Self {
        parse(e.what())
    }
}

impl From<std::io::Error> for OcctError {
    fn from(e: std::io::Error) -> Self {
        OcctError::Io(e.to_string())
    }
}

/// Decode the shim's `"<kind>\x1f<text>"` exception messages.
fn parse(what: &str) -> OcctError {
    let Some((kind, msg)) = what.split_once('\x1f') else {
        return OcctError::Cxx(what.to_string());
    };
    let msg = msg.to_string();
    match kind {
        "occt" => {
            let (k, m) = msg.split_once(": ").unwrap_or((msg.as_str(), ""));
            OcctError::Occt {
                kind: k.to_string(),
                message: m.to_string(),
            }
        }
        "failed" => OcctError::Failed(msg),
        "invalid" => OcctError::InvalidInput(msg),
        "unsupported" => OcctError::Unsupported(msg),
        "io" => OcctError::Io(msg),
        _ => OcctError::Cxx(msg),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_shim_messages() {
        assert_eq!(
            parse("occt\x1fStdFail_NotDone: BRep_API: command not done"),
            OcctError::Occt {
                kind: "StdFail_NotDone".into(),
                message: "BRep_API: command not done".into()
            }
        );
        assert_eq!(
            parse("invalid\x1fbad"),
            OcctError::InvalidInput("bad".into())
        );
        assert_eq!(parse("weird"), OcctError::Cxx("weird".into()));
    }
}
