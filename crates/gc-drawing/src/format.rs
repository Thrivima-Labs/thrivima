//! Number, tolerance and field formatting for dimension and note text.

use crate::model::{DecimalSeparator, Drawing, Standard, TitleBlock, Tolerance, Units};
use std::collections::BTreeMap;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NumFmt {
    pub precision: u8,
    pub units: Units,
    pub standard: Standard,
    pub separator: DecimalSeparator,
    /// Keep millimetre trailing zeros to the precision (the drawing's choice).
    pub trailing_zeros: bool,
}

impl NumFmt {
    pub fn for_drawing(d: &Drawing, precision: Option<u8>) -> Self {
        Self {
            precision: precision.unwrap_or(d.default_precision),
            units: d.units,
            standard: d.standard,
            separator: d.decimal_separator,
            trailing_zeros: d.trailing_zeros,
        }
    }

    /// Model mm → drawing units.
    pub fn convert(&self, mm: f64) -> f64 {
        match self.units {
            Units::Mm => mm,
            Units::In => mm / 25.4,
        }
    }
}

/// Formats a value already in drawing units.
///
/// Millimetres (ISO 129-1, ASME Y14.5 metric): no trailing zeros, leading
/// zero kept (unless the drawing asks for trailing zeros). Inches: trailing zeros kept to the precision; ASME also drops
/// the leading zero (".500").
pub fn fmt_value(v: f64, f: &NumFmt) -> String {
    let p = f.precision.min(8) as usize;
    let mut s = format!("{:.*}", p, v);
    if s.starts_with('-') && s[1..].chars().all(|c| c == '0' || c == '.') {
        s.remove(0);
    }
    match f.units {
        Units::Mm => {
            if s.contains('.') && !f.trailing_zeros {
                s = s.trim_end_matches('0').trim_end_matches('.').to_string();
            }
        }
        Units::In => {
            if f.standard == Standard::Ansi {
                if let Some(rest) = s.strip_prefix("0.") {
                    s = format!(".{rest}");
                } else if let Some(rest) = s.strip_prefix("-0.") {
                    s = format!("-.{rest}");
                }
            }
        }
    }
    if f.separator == DecimalSeparator::Comma {
        s = s.replace('.', ",");
    }
    s.replace('-', "−")
}

/// Signed deviation: "+0.1", "−0.05", and a bare "0" for zero.
pub fn fmt_deviation(v: f64, f: &NumFmt) -> String {
    let s = fmt_value(v.abs(), f);
    let zero = s.chars().all(|c| matches!(c, '0' | '.' | ','));
    if zero {
        "0".into()
    } else if v < 0.0 {
        format!("−{s}")
    } else {
        format!("+{s}")
    }
}

/// The format for tolerance text. A tolerance is a stated value, not a
/// measured one, so it keeps the decimals it was given even when the
/// dimension prints with fewer: −0.013 on a one-decimal dimension must not
/// print as "0".
fn tol_fmt(f: &NumFmt, stated: &[f64]) -> NumFmt {
    let needs = |v: f64| {
        (0..=6u8)
            .find(|p| {
                let k = 10f64.powi(i32::from(*p));
                ((v * k).round() / k - v).abs() < 1e-9
            })
            .unwrap_or(6)
    };
    let precision = stated.iter().map(|v| needs(*v)).fold(f.precision, u8::max);
    NumFmt { precision, ..*f }
}

/// ISO 286-1 size bands: over `BANDS[i-1]` up to and including `BANDS[i]` mm.
const BANDS: [f64; 13] = [
    3.0, 6.0, 10.0, 18.0, 30.0, 50.0, 80.0, 120.0, 180.0, 250.0, 315.0, 400.0, 500.0,
];
/// Standard tolerance grades IT5..IT11 per band, µm (ISO 286-1 table 1).
const IT: [[f64; 13]; 7] = [
    [4., 5., 6., 8., 9., 11., 13., 15., 18., 20., 23., 25., 27.],
    [6., 8., 9., 11., 13., 16., 19., 22., 25., 29., 32., 36., 40.],
    [
        10., 12., 15., 18., 21., 25., 30., 35., 40., 46., 52., 57., 63.,
    ],
    [
        14., 18., 22., 27., 33., 39., 46., 54., 63., 72., 81., 89., 97.,
    ],
    [
        25., 30., 36., 43., 52., 62., 74., 87., 100., 115., 130., 140., 155.,
    ],
    [
        40., 48., 58., 70., 84., 100., 120., 140., 160., 185., 210., 230., 250.,
    ],
    [
        60., 75., 90., 110., 130., 160., 190., 220., 250., 290., 320., 360., 400.,
    ],
];
/// Fundamental deviations per band, µm: the clearance letters by their
/// distance from zero (shaft upper deviation −x, hole lower deviation +x),
/// the interference letters by the shaft's lower deviation.
const FUND: [(char, [f64; 13]); 8] = [
    (
        'd',
        [
            20., 30., 40., 50., 65., 80., 100., 120., 145., 170., 190., 210., 230.,
        ],
    ),
    (
        'e',
        [
            14., 20., 25., 32., 40., 50., 60., 72., 85., 100., 110., 125., 135.,
        ],
    ),
    (
        'f',
        [
            6., 10., 13., 16., 20., 25., 30., 36., 43., 50., 56., 62., 68.,
        ],
    ),
    (
        'g',
        [2., 4., 5., 6., 7., 9., 10., 12., 14., 15., 17., 18., 20.],
    ),
    ('k', [0., 1., 1., 1., 2., 2., 2., 3., 3., 4., 4., 4., 5.]),
    (
        'm',
        [2., 4., 6., 7., 8., 9., 11., 13., 15., 17., 20., 21., 23.],
    ),
    (
        'n',
        [
            4., 8., 10., 12., 15., 17., 20., 23., 27., 31., 34., 37., 40.,
        ],
    ),
    (
        'p',
        [
            6., 12., 15., 18., 22., 26., 32., 37., 43., 50., 56., 62., 68.,
        ],
    ),
];

/// Upper and lower deviation in mm of an ISO 286 class at a nominal size:
/// holes H, JS, D–G and shafts h, js, d–g, k, m, n, p in grades 5 to 11, up
/// to 500 mm. `None` for anything else (the hole classes K to P need the Δ
/// corrections, which this table does not carry), so nothing is ever guessed.
pub fn fit_deviations(class: &str, size: f64) -> Option<(f64, f64)> {
    let split = class.find(|c: char| c.is_ascii_digit())?;
    let (letter, grade) = class.split_at(split);
    let grade: usize = grade.parse().ok()?;
    if !(5..=11).contains(&grade) || size <= 0.0 {
        return None;
    }
    let band = BANDS.iter().position(|b| size <= *b + 1e-9)?;
    let it = IT[grade - 5][band];
    let fund = |c: char| FUND.iter().find(|(l, _)| *l == c).map(|(_, v)| v[band]);
    let um = match letter {
        "H" => (it, 0.0),
        "h" => (0.0, -it),
        "JS" | "js" => (it / 2.0, -it / 2.0),
        "D" | "E" | "F" | "G" => {
            let ei = fund(letter.chars().next()?.to_ascii_lowercase())?;
            (ei + it, ei)
        }
        "d" | "e" | "f" | "g" => {
            let es = -fund(letter.chars().next()?)?;
            (es, es - it)
        }
        // k's small deviation holds for grades 4 to 7 only.
        "k" if grade > 7 => return None,
        "k" | "m" | "n" | "p" => {
            let ei = fund(letter.chars().next()?)?;
            (ei + it, ei)
        }
        _ => return None,
    };
    Some((um.0 / 1000.0, um.1 / 1000.0))
}

/// Dimension text split into the parts the renderer lays out separately.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct DimText {
    pub main: String,
    /// Stacked tolerance (upper deviation / upper limit).
    pub upper: Option<String>,
    pub lower: Option<String>,
    /// Basic (theoretically exact) dimension: drawn in a box.
    pub boxed: bool,
}

impl DimText {
    pub fn plain(s: impl Into<String>) -> Self {
        Self {
            main: s.into(),
            ..Default::default()
        }
    }

    /// One-line form, e.g. "20 +0.1/−0.05" (used for tests, tooltips and
    /// DXF/plain exports).
    pub fn single_line(&self) -> String {
        match (&self.upper, &self.lower) {
            (Some(u), Some(l)) if self.main.is_empty() => format!("{u}/{l}"),
            (Some(u), Some(l)) => format!("{} {u}/{l}", self.main),
            _ => self.main.clone(),
        }
    }
}

/// Applies prefix/suffix and the tolerance to a formatted value.
/// `value` is in drawing units; `body` is the already-formatted text
/// (including symbols such as ⌀ or R).
/// Linear tolerances (`Symmetric`, `Deviation`, `Limits`) are stored in model
/// millimetres and converted via `f.convert()` into drawing units; angular
/// dimensions pass a `NumFmt` with `Units::Mm` so degree tolerances are not
/// scaled.
pub fn dim_text(body: &str, value: f64, tol: &Tolerance, f: &NumFmt) -> DimText {
    match tol {
        Tolerance::None => DimText::plain(body),
        Tolerance::Symmetric { value: t } => {
            let t = f.convert(*t);
            DimText::plain(format!("{body} ±{}", fmt_value(t, &tol_fmt(f, &[t]))))
        }
        Tolerance::Deviation { upper, lower } => {
            let u = f.convert(*upper);
            let l = f.convert(*lower);
            let tf = tol_fmt(f, &[u, l]);
            DimText {
                main: body.to_string(),
                upper: Some(fmt_deviation(u, &tf)),
                lower: Some(fmt_deviation(l, &tf)),
                boxed: false,
            }
        }
        Tolerance::Limits { upper, lower } => {
            let u = f.convert(*upper);
            let l = f.convert(*lower);
            let num_start = body
                .char_indices()
                .find(|&(i, c)| {
                    c.is_ascii_digit()
                        || (matches!(c, '.' | ',')
                            && body[i + c.len_utf8()..]
                                .chars()
                                .next()
                                .is_some_and(|n| n.is_ascii_digit()))
                })
                .map_or(body.len(), |(i, _)| i);
            let prefix = &body[..num_start];
            let tf = tol_fmt(f, &[u, l]);
            // The nominal is what the dimension prints, so the limits add up
            // on the sheet (a measured 19.9996 is "20", not 20.0996).
            let k = 10f64.powi(i32::from(f.precision.min(8)));
            let nominal = (value * k).round() / k;
            DimText {
                main: String::new(),
                upper: Some(format!("{prefix}{}", fmt_value(nominal + u, &tf))),
                lower: Some(format!("{prefix}{}", fmt_value(nominal + l, &tf))),
                boxed: false,
            }
        }
        Tolerance::Fit { fit, deviations } => {
            // The table is in mm; a class or size it does not hold prints bare.
            let limits = (*deviations && f.units == Units::Mm)
                .then(|| fit_deviations(fit, value))
                .flatten();
            match limits {
                Some((upper, lower)) => {
                    let tf = tol_fmt(f, &[upper, lower]);
                    DimText::plain(format!(
                        "{body} {fit} ({}/{})",
                        fmt_deviation(upper, &tf),
                        fmt_deviation(lower, &tf)
                    ))
                }
                None => DimText::plain(format!("{body} {fit}")),
            }
        }
        Tolerance::Basic => DimText {
            boxed: true,
            ..DimText::plain(body)
        },
        Tolerance::Reference => DimText::plain(format!("({body})")),
    }
}

/// Replaces `{{key}}` with title-block fields, then part properties.
/// Unknown keys are left in place so they are visible on the sheet.
pub fn substitute_fields(text: &str, tb: &TitleBlock, props: &BTreeMap<String, String>) -> String {
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after = &rest[start + 2..];
        let Some(end) = after.find("}}") else {
            out.push_str(&rest[start..]);
            return out;
        };
        let key = after[..end].trim();
        let val = tb
            .field(key)
            .filter(|v| !v.is_empty())
            .map(|v| {
                // Title-block values may themselves reference part properties.
                if v.contains("{{") {
                    substitute_fields(v, &TitleBlock::default(), props)
                } else {
                    v.to_string()
                }
            })
            .or_else(|| props.get(key).cloned());
        match val {
            Some(v) => out.push_str(&v),
            None => out.push_str(&rest[start..start + 2 + end + 2]),
        }
        rest = &after[end + 2..];
    }
    out.push_str(rest);
    out
}

fn gcd(mut a: u32, mut b: u32) -> u32 {
    while b != 0 {
        let r = a % b;
        a = b;
        b = r;
    }
    a
}

/// Engineering scale label: `"1:1"`, `"1:2"`, `"3:5"`, `"7:10"`, `"2:1"`,
/// `"5:2"`, … Simple integer ratios `p:q` (up to 20) within `1e-3` relative
/// error print as clean rational ratios instead of decimals like `"1:1.667"`.
pub fn scale_label(s: f64) -> String {
    if !s.is_finite() || s <= 0.0 {
        return "-".into();
    }
    if (s - 1.0).abs() / s.max(1.0) <= 1e-3 {
        return "1:1".into();
    }
    let t = |v: f64| {
        let r = format!("{v:.3}");
        r.trim_end_matches('0').trim_end_matches('.').to_string()
    };
    if s < 1.0 {
        for q in 2..=20u32 {
            let p = (s * f64::from(q)).round() as u32;
            if p >= 1 && p < q && gcd(p, q) == 1 {
                let ratio = f64::from(p) / f64::from(q);
                if (ratio - s).abs() / s <= 1e-3 {
                    return format!("{p}:{q}");
                }
            }
        }
        format!("1:{}", t(1.0 / s))
    } else {
        for q in 1..=20u32 {
            let p = (s * f64::from(q)).round() as u32;
            if p > q && p <= 20 && gcd(p, q) == 1 {
                let ratio = f64::from(p) / f64::from(q);
                if (ratio - s).abs() / s <= 1e-3 {
                    return format!("{p}:{q}");
                }
            }
        }
        format!("{}:1", t(s))
    }
}

/// Alias for [`scale_label`].
pub fn format_scale(s: f64) -> String {
    scale_label(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mm() -> NumFmt {
        NumFmt {
            precision: 2,
            units: Units::Mm,
            standard: Standard::Iso,
            separator: DecimalSeparator::Point,
            trailing_zeros: false,
        }
    }

    #[test]
    fn numbers() {
        let f = mm();
        assert_eq!(fmt_value(20.0, &f), "20");
        assert_eq!(fmt_value(20.5, &f), "20.5");
        assert_eq!(fmt_value(0.25, &f), "0.25");
        assert_eq!(fmt_value(-0.001, &f), "0");
        let comma = NumFmt {
            separator: DecimalSeparator::Comma,
            ..f
        };
        assert_eq!(fmt_value(12.5, &comma), "12,5");
        let zeros = NumFmt {
            trailing_zeros: true,
            ..f
        };
        assert_eq!(fmt_value(5.5, &zeros), "5.50");
        assert_eq!(fmt_value(20.0, &zeros), "20.00");
        let inch = NumFmt {
            precision: 3,
            units: Units::In,
            standard: Standard::Ansi,
            ..f
        };
        assert_eq!(fmt_value(0.5, &inch), ".500");
        assert_eq!(fmt_value(1.25, &inch), "1.250");
    }

    #[test]
    fn tolerances() {
        let f = mm();
        let t = |tol: Tolerance| dim_text("20", 20.0, &tol, &f);
        assert_eq!(
            t(Tolerance::Symmetric { value: 0.1 }).single_line(),
            "20 ±0.1"
        );
        assert_eq!(
            t(Tolerance::Deviation {
                upper: 0.1,
                lower: -0.05
            })
            .single_line(),
            "20 +0.1/−0.05"
        );
        assert_eq!(
            t(Tolerance::Deviation {
                upper: 0.0,
                lower: -0.1
            })
            .single_line(),
            "20 0/−0.1"
        );
        assert_eq!(
            t(Tolerance::Fit {
                fit: "H7".into(),
                deviations: false
            })
            .single_line(),
            "20 H7"
        );
        let basic = t(Tolerance::Basic);
        assert!(basic.boxed);
        assert_eq!(basic.single_line(), "20");
        assert_eq!(t(Tolerance::Reference).single_line(), "(20)");
        assert_eq!(
            t(Tolerance::Limits {
                upper: 0.1,
                lower: -0.05
            })
            .single_line(),
            "20.1/19.95"
        );
    }

    #[test]
    fn fits_print_their_deviations_when_asked() {
        let f = mm();
        let t = |fit: &str, size: f64| {
            dim_text(
                "⌀",
                size,
                &Tolerance::Fit {
                    fit: fit.into(),
                    deviations: true,
                },
                &f,
            )
            .single_line()
        };
        assert_eq!(t("H7", 36.0), "⌀ H7 (+0.025/0)");
        assert_eq!(t("H7", 28.0), "⌀ H7 (+0.021/0)");
        assert_eq!(t("h7", 32.0), "⌀ h7 (0/−0.025)");
        assert_eq!(t("H8", 5.0), "⌀ H8 (+0.018/0)");
        assert_eq!(t("g6", 20.0), "⌀ g6 (−0.007/−0.02)");
        assert_eq!(t("k6", 12.0), "⌀ k6 (+0.012/+0.001)");
        assert_eq!(t("js6", 10.0), "⌀ js6 (+0.0045/−0.0045)");
        // Not in the table: the class alone, never a guess.
        assert_eq!(t("P7", 20.0), "⌀ P7");
        assert_eq!(t("H7", 600.0), "⌀ H7");
    }

    #[test]
    fn tolerances_keep_their_own_decimals() {
        let f = NumFmt {
            precision: 1,
            ..mm()
        };
        let t = |tol: Tolerance| dim_text("⌀25", 25.0, &tol, &f).single_line();
        assert_eq!(
            t(Tolerance::Deviation {
                upper: -0.007,
                lower: -0.02
            }),
            "⌀25 −0.007/−0.02"
        );
        assert_eq!(t(Tolerance::Symmetric { value: 0.05 }), "⌀25 ±0.05");
        assert_eq!(
            t(Tolerance::Limits {
                upper: 0.021,
                lower: 0.0
            }),
            "⌀25.021/⌀25"
        );
    }

    #[test]
    fn inch_and_angular_tolerances() {
        let inch = NumFmt {
            precision: 3,
            units: Units::In,
            standard: Standard::Ansi,
            separator: DecimalSeparator::Point,
            trailing_zeros: false,
        };
        // 25.4 mm = 1.000 in; tolerances in model mm: 0.127 mm = 0.005 in, 0.254 mm = 0.010 in.
        assert_eq!(
            dim_text("1.000", 1.0, &Tolerance::Symmetric { value: 0.127 }, &inch).single_line(),
            "1.000 ±.005"
        );
        assert_eq!(
            dim_text(
                "1.000",
                1.0,
                &Tolerance::Deviation {
                    upper: 0.254,
                    lower: -0.127,
                },
                &inch,
            )
            .single_line(),
            "1.000 +.010/−.005"
        );
        assert_eq!(
            dim_text(
                "1.000",
                1.0,
                &Tolerance::Limits {
                    upper: 0.254,
                    lower: -0.127,
                },
                &inch,
            )
            .single_line(),
            "1.010/.995"
        );
        // Sub-inch ANSI nominal drops leading zero (".500"); prefix must not grab ".".
        assert_eq!(
            dim_text(
                "⌀.500",
                0.5,
                &Tolerance::Limits {
                    upper: 0.127,
                    lower: -0.127,
                },
                &inch,
            )
            .single_line(),
            "⌀.505/⌀.495"
        );
        // Angular dimensions pass Units::Mm so degree tolerances are NOT divided by 25.4.
        let deg = NumFmt {
            precision: 0,
            units: Units::Mm,
            standard: Standard::Ansi,
            separator: DecimalSeparator::Point,
            trailing_zeros: false,
        };
        assert_eq!(
            dim_text("45", 45.0, &Tolerance::Symmetric { value: 0.5 }, &deg).single_line(),
            "45 ±0.5"
        );
        assert_eq!(
            dim_text(
                "45",
                45.0,
                &Tolerance::Deviation {
                    upper: 1.0,
                    lower: -0.5,
                },
                &deg,
            )
            .single_line(),
            "45 +1/−0.5"
        );
        assert_eq!(
            dim_text(
                "45",
                45.0,
                &Tolerance::Limits {
                    upper: 1.0,
                    lower: -0.5,
                },
                &deg,
            )
            .single_line(),
            "46/44.5"
        );
    }

    #[test]
    fn fields() {
        let tb = TitleBlock {
            title: "Bracket".into(),
            ..Default::default()
        };
        let mut props = BTreeMap::new();
        props.insert("material".to_string(), "AlMg3".to_string());
        assert_eq!(
            substitute_fields("{{title}} in {{ material }} {{nope}}", &tb, &props),
            "Bracket in AlMg3 {{nope}}"
        );
        assert_eq!(scale_label(0.5), "1:2");
        assert_eq!(scale_label(2.0), "2:1");
    }

    #[test]
    fn rational_scale_labels() {
        assert_eq!(format_scale(0.6), "3:5");
        assert_eq!(format_scale(0.7), "7:10");
        assert_eq!(format_scale(0.75), "3:4");
        assert_eq!(format_scale(0.4), "2:5");
        assert_eq!(format_scale(0.8), "4:5");
        assert_eq!(format_scale(0.3), "3:10");
        assert_eq!(format_scale(0.5), "1:2");
        assert_eq!(format_scale(1.0 / 3.0), "1:3");
        assert_eq!(format_scale(2.0 / 3.0), "2:3");
        assert_eq!(format_scale(0.25), "1:4");
        assert_eq!(format_scale(0.2), "1:5");
        assert_eq!(format_scale(0.1), "1:10");
        assert_eq!(format_scale(0.05), "1:20");
        assert_eq!(format_scale(0.02), "1:50");
        assert_eq!(format_scale(1.0), "1:1");
        assert_eq!(format_scale(1.5), "3:2");
        assert_eq!(format_scale(2.0), "2:1");
        assert_eq!(format_scale(2.5), "5:2");
        assert_eq!(format_scale(5.0), "5:1");
        assert_eq!(format_scale(10.0), "10:1");
        assert_eq!(format_scale(50.0), "50:1");
        assert_eq!(format_scale(0.0), "-");
        assert_eq!(format_scale(-0.5), "-");
    }
}
