//! OpenSCAD lexer (clean-room implementation from the public language reference).

use crate::Diagnostic;

#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Num(f64),
    Str(String),
    Ident(String),
    /// `use <path>` / `include <path>` target.
    Path(String),
    Kw(Kw),
    Sym(&'static str),
    Eof,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kw {
    Module,
    Function,
    If,
    Else,
    For,
    Let,
    Each,
    True,
    False,
    Undef,
    Use,
    Include,
    Assert,
    Echo,
}

#[derive(Debug, Clone, PartialEq)]
pub struct Token {
    pub tok: Tok,
    pub pos: usize,
}

const SYMS: &[&str] = &[
    "<=", ">=", "==", "!=", "&&", "||", "+", "-", "*", "/", "%", "^", "!", "<", ">", "?", ":", "=",
    ",", ";", "(", ")", "[", "]", "{", "}", ".", "#",
];

fn keyword(s: &str) -> Option<Kw> {
    Some(match s {
        "module" => Kw::Module,
        "function" => Kw::Function,
        "if" => Kw::If,
        "else" => Kw::Else,
        "for" => Kw::For,
        "let" => Kw::Let,
        "each" => Kw::Each,
        "true" => Kw::True,
        "false" => Kw::False,
        "undef" => Kw::Undef,
        "use" => Kw::Use,
        "include" => Kw::Include,
        "assert" => Kw::Assert,
        "echo" => Kw::Echo,
        _ => return None,
    })
}

pub fn lex(src: &str) -> Result<Vec<Token>, Diagnostic> {
    let b = src.as_bytes();
    let mut i = 0usize;
    let mut out: Vec<Token> = Vec::new();
    while i < b.len() {
        let c = b[i];
        // Whitespace
        if c.is_ascii_whitespace() {
            i += 1;
            continue;
        }
        // Comments
        if c == b'/' && b.get(i + 1) == Some(&b'/') {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && b.get(i + 1) == Some(&b'*') {
            let start = i;
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            if i + 1 >= b.len() {
                return Err(Diagnostic::error(src, start, "unterminated block comment"));
            }
            i += 2;
            continue;
        }
        // use/include path: `<...>` right after the keyword
        if c == b'<' {
            if let Some(Token {
                tok: Tok::Kw(Kw::Use | Kw::Include),
                ..
            }) = out.last()
            {
                let start = i + 1;
                let end = src[start..]
                    .find('>')
                    .map(|k| start + k)
                    .ok_or_else(|| Diagnostic::error(src, i, "unterminated `<path>`"))?;
                out.push(Token {
                    tok: Tok::Path(src[start..end].trim().to_string()),
                    pos: i,
                });
                i = end + 1;
                continue;
            }
        }
        // Numbers: 12, 1.5, .5, 1e-3
        if c.is_ascii_digit() || (c == b'.' && b.get(i + 1).is_some_and(u8::is_ascii_digit)) {
            let start = i;
            while i < b.len() && b[i].is_ascii_digit() {
                i += 1;
            }
            if i < b.len()
                && b[i] == b'.'
                && b.get(i + 1)
                    .is_none_or(|d| d.is_ascii_digit() || !d.is_ascii_alphabetic())
            {
                i += 1;
                while i < b.len() && b[i].is_ascii_digit() {
                    i += 1;
                }
            }
            if i < b.len() && (b[i] == b'e' || b[i] == b'E') {
                let save = i;
                i += 1;
                if i < b.len() && (b[i] == b'+' || b[i] == b'-') {
                    i += 1;
                }
                if i < b.len() && b[i].is_ascii_digit() {
                    while i < b.len() && b[i].is_ascii_digit() {
                        i += 1;
                    }
                } else {
                    i = save;
                }
            }
            let text = &src[start..i];
            let v = text
                .parse::<f64>()
                .map_err(|_| Diagnostic::error(src, start, format!("bad number `{text}`")))?;
            out.push(Token {
                tok: Tok::Num(v),
                pos: start,
            });
            continue;
        }
        // Strings
        if c == b'"' {
            let start = i;
            i += 1;
            let mut s = String::new();
            loop {
                let Some(ch) = src[i..].chars().next() else {
                    return Err(Diagnostic::error(src, start, "unterminated string"));
                };
                i += ch.len_utf8();
                match ch {
                    '"' => break,
                    '\\' => {
                        let Some(e) = src[i..].chars().next() else {
                            return Err(Diagnostic::error(src, start, "unterminated string"));
                        };
                        i += e.len_utf8();
                        match e {
                            'n' => s.push('\n'),
                            't' => s.push('\t'),
                            'r' => s.push('\r'),
                            '"' => s.push('"'),
                            '\\' => s.push('\\'),
                            'x' => {
                                let hex = src.get(i..i + 2).unwrap_or("");
                                if let Ok(v) = u8::from_str_radix(hex, 16) {
                                    s.push(char::from(v.min(0x7f)));
                                    i += 2;
                                }
                            }
                            'u' | 'U' => {
                                let n = if e == 'u' { 4 } else { 6 };
                                let hex = src.get(i..i + n).unwrap_or("");
                                if let Some(ch) =
                                    u32::from_str_radix(hex, 16).ok().and_then(char::from_u32)
                                {
                                    s.push(ch);
                                    i += n;
                                }
                            }
                            other => {
                                s.push('\\');
                                s.push(other);
                            }
                        }
                    }
                    other => s.push(other),
                }
            }
            out.push(Token {
                tok: Tok::Str(s),
                pos: start,
            });
            continue;
        }
        // Identifiers / keywords (incl. `$fn`)
        if c.is_ascii_alphabetic() || c == b'_' || c == b'$' {
            let start = i;
            i += 1;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
                i += 1;
            }
            let word = &src[start..i];
            let tok = match keyword(word) {
                Some(k) => Tok::Kw(k),
                None => Tok::Ident(word.to_string()),
            };
            out.push(Token { tok, pos: start });
            continue;
        }
        if let Some(sym) = SYMS.iter().find(|s| src[i..].starts_with(**s)) {
            out.push(Token {
                tok: Tok::Sym(sym),
                pos: i,
            });
            i += sym.len();
            continue;
        }
        let ch = src[i..].chars().next().unwrap_or('?');
        return Err(Diagnostic::error(
            src,
            i,
            format!("unexpected character `{ch}`"),
        ));
    }
    out.push(Token {
        tok: Tok::Eof,
        pos: src.len(),
    });
    Ok(out)
}
