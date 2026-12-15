//! Text metrics (Helvetica AFM widths, shared by layout and the PDF writer)
//! and vector glyphs for drafting symbols that the PDF base-14 fonts lack.

/// Cap height of Helvetica in em. Drawing text heights are cap heights
/// (ISO 3098), so font size = height / CAP_HEIGHT.
pub const CAP_HEIGHT: f64 = 0.718;

pub fn font_size(height: f64) -> f64 {
    height / CAP_HEIGHT
}

/// Helvetica advance widths (1/1000 em) for ASCII 32..=126.
const HELVETICA: [u16; 95] = [
    278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278,
    278, // ' '..'/'
    556, 556, 556, 556, 556, 556, 556, 556, 556, 556, // 0-9
    278, 278, 584, 584, 584, 556, 1015, // ':'..'@'
    667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667,
    611, 722, 667, 944, 667, 667, 611, // A-Z
    278, 278, 278, 469, 556, 333, // '['..'`'
    556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500,
    278, 556, 500, 722, 500, 500, 500, // a-z
    334, 260, 334, 584, // '{'..'~'
];

/// Advance of `c` in em.
pub fn advance(c: char) -> f64 {
    let code = c as u32;
    if (32..=126).contains(&code) {
        return HELVETICA[(code - 32) as usize] as f64 / 1000.0;
    }
    if let Some(g) = glyph(c) {
        return g.advance;
    }
    match c {
        '±' | '×' | '−' => 0.584,
        '°' => 0.4,
        'µ' => 0.556,
        _ => 0.6,
    }
}

/// Width of `text` at cap height `height`, in the same units as `height`.
pub fn text_width(text: &str, height: f64) -> f64 {
    text.chars().map(advance).sum::<f64>() * font_size(height)
}

/// Windows-1252 (WinAnsiEncoding) byte for `c`, if it has one.
pub fn win_ansi(c: char) -> Option<u8> {
    let code = c as u32;
    match code {
        32..=126 => Some(code as u8),
        0xA0..=0xFF => Some(code as u8),
        _ => match c {
            '−' | '‐' | '‑' => Some(b'-'),
            '€' => Some(0x80),
            '…' => Some(0x85),
            '‘' => Some(0x91),
            '’' => Some(0x92),
            '“' => Some(0x93),
            '”' => Some(0x94),
            '•' => Some(0x95),
            '–' => Some(0x96),
            '—' => Some(0x97),
            _ => None,
        },
    }
}

/// Drawing primitive of a vector glyph, in em units with the origin at the
/// left end of the baseline.
#[derive(Debug, Clone, PartialEq)]
pub enum Stroke {
    Line(Vec<[f64; 2]>),
    Closed(Vec<[f64; 2]>),
    Fill(Vec<[f64; 2]>),
    Circle([f64; 2], f64),
    /// Centre, radius, start and end angle (degrees, CCW).
    Arc([f64; 2], f64, f64, f64),
    /// A Helvetica character drawn at `size` em with its centre at the point.
    Char(char, [f64; 2], f64),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Glyph {
    pub advance: f64,
    pub strokes: Vec<Stroke>,
}

/// Plain-ASCII stand-in for symbols with neither a WinAnsi code nor a
/// vector glyph.
pub fn ascii_fallback(c: char) -> &'static str {
    match c {
        '⟨' => "<",
        '⟩' => ">",
        '≤' => "<=",
        '≥' => ">=",
        '≈' => "~",
        '√' => "V",
        _ => "?",
    }
}

const MID: f64 = CAP_HEIGHT / 2.0;

/// Vector outline for drafting symbols (GD&T characteristics, modifiers,
/// hole symbols).
pub fn glyph(c: char) -> Option<Glyph> {
    use Stroke::*;
    let g = |advance: f64, strokes: Vec<Stroke>| Some(Glyph { advance, strokes });
    let h = CAP_HEIGHT;
    match c {
        // Diameter.
        '⌀' => g(
            0.8,
            vec![
                Circle([0.4, MID], 0.27),
                Line(vec![[0.16, -0.04], [0.64, h + 0.04]]),
            ],
        ),
        // Perpendicularity (both code points in use).
        '⊥' | '⟂' => g(
            0.9,
            vec![
                Line(vec![[0.45, 0.0], [0.45, h]]),
                Line(vec![[0.1, 0.0], [0.8, 0.0]]),
            ],
        ),
        '∥' => g(
            0.9,
            vec![
                Line(vec![[0.2, 0.0], [0.45, h]]),
                Line(vec![[0.45, 0.0], [0.7, h]]),
            ],
        ),
        '⌖' => g(
            0.9,
            vec![
                Circle([0.45, MID], 0.24),
                Line(vec![[0.09, MID], [0.81, MID]]),
                Line(vec![[0.45, MID - 0.36], [0.45, MID + 0.36]]),
            ],
        ),
        '⏥' => g(
            0.9,
            vec![Closed(vec![
                [0.08, 0.16],
                [0.58, 0.16],
                [0.82, 0.56],
                [0.32, 0.56],
            ])],
        ),
        '⏤' => g(0.9, vec![Line(vec![[0.1, MID], [0.8, MID]])]),
        '○' => g(0.9, vec![Circle([0.45, MID], 0.33)]),
        '◎' => g(
            0.9,
            vec![Circle([0.45, MID], 0.33), Circle([0.45, MID], 0.17)],
        ),
        '⌭' => g(
            0.9,
            vec![
                Circle([0.45, MID], 0.24),
                Line(vec![[0.05, 0.0], [0.4, h]]),
                Line(vec![[0.5, 0.0], [0.85, h]]),
            ],
        ),
        '⌒' => g(0.9, vec![Arc([0.45, 0.05], 0.38, 10.0, 170.0)]),
        '⌓' => g(
            0.9,
            vec![
                Arc([0.45, 0.05], 0.38, 10.0, 170.0),
                Line(vec![[0.076, 0.116], [0.824, 0.116]]),
            ],
        ),
        '∠' => g(
            0.9,
            vec![Line(vec![[0.8, h * 0.75], [0.1, 0.0], [0.8, 0.0]])],
        ),
        '⌯' => g(
            0.9,
            vec![
                Line(vec![[0.2, 0.14], [0.7, 0.14]]),
                Line(vec![[0.05, MID], [0.85, MID]]),
                Line(vec![[0.2, h - 0.14], [0.7, h - 0.14]]),
            ],
        ),
        '↗' => g(
            0.9,
            vec![
                Line(vec![[0.15, 0.02], [0.68, 0.6]]),
                Fill(vec![[0.78, 0.7], [0.5, 0.6], [0.68, 0.42]]),
            ],
        ),
        '⌰' => g(
            0.9,
            vec![
                Line(vec![[0.05, 0.02], [0.35, 0.02]]),
                Line(vec![[0.05, 0.02], [0.4, 0.52]]),
                Line(vec![[0.35, 0.02], [0.7, 0.52]]),
                Fill(vec![[0.47, 0.64], [0.28, 0.54], [0.44, 0.42]]),
                Fill(vec![[0.77, 0.64], [0.58, 0.54], [0.74, 0.42]]),
            ],
        ),
        // Depth: ▽ (older callouts) and ↧ (ISO 129-1:2018 and ASME Y14.5).
        '▽' => g(0.8, vec![Closed(vec![[0.08, h], [0.72, h], [0.4, 0.0]])]),
        '↧' => g(
            0.8,
            vec![
                Line(vec![[0.15, h], [0.65, h]]),
                Line(vec![[0.4, h], [0.4, 0.15]]),
                Fill(vec![[0.4, 0.0], [0.28, 0.25], [0.52, 0.25]]),
            ],
        ),
        // Counterbore and countersink.
        '⌴' => g(
            0.9,
            vec![Line(vec![[0.1, h], [0.1, 0.1], [0.8, 0.1], [0.8, h]])],
        ),
        '⌵' => g(0.9, vec![Line(vec![[0.1, h], [0.45, 0.0], [0.8, h]])]),
        // Circled capital letters Ⓐ..Ⓩ (material and zone modifiers).
        '\u{24B6}'..='\u{24CF}' => {
            let letter = char::from_u32('A' as u32 + (c as u32 - 0x24B6)).unwrap_or('?');
            g(
                0.95,
                vec![Circle([0.475, MID], 0.43), Char(letter, [0.475, MID], 0.62)],
            )
        }
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn widths() {
        assert_eq!(advance('0'), 0.556);
        assert_eq!(advance('W'), 0.944);
        assert!(text_width("20", 3.5) > 3.0);
        assert!(glyph('Ⓜ').is_some() && glyph('⌀').is_some());
        assert_eq!(win_ansi('±'), Some(0xB1));
        assert_eq!(win_ansi('⌀'), None);
    }
}
