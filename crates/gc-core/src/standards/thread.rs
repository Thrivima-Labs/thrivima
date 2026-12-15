//! The one thread designation parser. Every consumer (cosmetic Thread, tapped
//! Hole, drawings, PMI, smart fasteners, MCP) resolves designations here, so a
//! size the tables do not cover is rejected the same way everywhere, naming
//! the nearest sizes.

use super::british::{self, BA, BA_MINOR, BSF};
use super::metric::{self, METRIC};
use super::pipe::{self, BSP, NPT, WHITWORTH_MINOR};
use super::trim;
use super::unified::{self, IN, SERIES, UNIFIED};
use serde::Serialize;

/// ISO 68-1 / ASME B1.1 basic internal minor diameter: D1 = D − 1.082532 P.
pub const INTERNAL_MINOR: f64 = 1.082532;
/// ISO 68-1 external minor (root) diameter: d3 = d − 1.226869 P.
pub const EXTERNAL_MINOR: f64 = 1.226869;
/// UNR external minor diameter (rounded root, max): d − 1.190754 P.
pub const UNR_MINOR: f64 = 1.190754;

/// A thread resolved against the standards tables. Lengths in millimetres.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ThreadSpec {
    /// Canonical designation without class or hand: `M8x1.25`, `1/4-20 UNC`,
    /// `G1/4`, `Rc1/4`, `1/8-27 NPT`.
    pub designation: String,
    /// `iso_metric`, `unified`, `bspp`, `bspt`, `npt` or `nptf`.
    pub family: &'static str,
    /// `coarse`/`fine`, `UNC`/`UNF`/`UNEF`, `G`, `R`/`Rc`/`Rp`, `NPT`/`NPTF`.
    pub series: &'static str,
    /// The nominal size: `M8`, `1/4`, `#10`, `1/4` (pipe).
    pub size: String,
    /// Major diameter (at the gauge plane for a taper thread).
    pub major: f64,
    pub pitch: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tpi: Option<f64>,
    pub flank_angle_deg: f64,
    /// Change of diameter per unit length: 0 parallel, 1/16 for NPT and BSPT.
    pub taper: f64,
    /// `right` or `left`.
    pub hand: &'static str,
    /// The class written in the designation (validated), else empty.
    pub class: String,
    /// The side the designation implies (`6H`, `Rc`: internal), if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub internal: Option<bool>,
    pub internal_class: &'static str,
    pub external_class: &'static str,
    pub minor_internal: f64,
    pub minor_external: f64,
    pub tap_drill: f64,
    /// The drill's own name: `#7`, `F`, `27/64`, or millimetres.
    pub tap_drill_label: String,
    /// Close, normal, loose clearance holes for a screw of this size.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub clearance: Option<[f64; 3]>,
    /// Taper threads: hand-tight engagement (NPT L1) or gauge length (ISO 7-1).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub engagement: Option<f64>,
    /// Taper threads: effective (NPT L2) or minimum useful (ISO 7-1) length.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_length: Option<f64>,
    /// The standard the row comes from.
    pub standard: &'static str,
}

#[derive(Debug, Clone, PartialEq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct ThreadError {
    pub message: String,
    /// Designations the tables do have, nearest first.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub nearest: Vec<String>,
}

fn err(message: impl Into<String>) -> ThreadError {
    ThreadError {
        message: message.into(),
        nearest: Vec::new(),
    }
}

fn near(message: String, nearest: Vec<String>) -> ThreadError {
    let message = if nearest.is_empty() {
        message
    } else {
        format!("{message}; nearest: {}", nearest.join(", "))
    };
    ThreadError { message, nearest }
}

const HINT: &str = "for example M6x1, M8x1.25-6H, 1/4-20 UNC-2B, G1/4, Rc1/4 or 1/8-27 NPT";

impl ThreadSpec {
    /// The designation with a class and hand, as written on a drawing:
    /// `M8x1.25-6H`, `1/4-20 UNC-2B`, `G1/4A`, `1/8-27 NPTF-1`, `M8x1-6g-LH`.
    pub fn with_class(&self, class: &str) -> String {
        let mut s = self.designation.clone();
        if !class.is_empty() {
            match self.family {
                "bspp" => s.push_str(class),
                _ => {
                    s.push('-');
                    s.push_str(class);
                }
            }
        }
        if self.hand == "left" {
            s.push_str("-LH");
        }
        s
    }

    pub fn default_class(&self, internal: bool) -> &'static str {
        if internal {
            self.internal_class
        } else {
            self.external_class
        }
    }

    /// Validate a class for one side; empty takes the side's default.
    pub fn resolve_class(&self, class: &str, internal: bool) -> Result<String, ThreadError> {
        let c = class.trim().trim_start_matches('-').trim();
        if c.is_empty() || c.eq_ignore_ascii_case("auto") {
            return Ok(self.default_class(internal).to_string());
        }
        // BA, BSF, and model-engineering TPI threads have no ISO/UN tolerance class;
        // callers like add_thread default class to "6g", so ignore an empty/default-free family gracefully when defaulted.
        if matches!(self.family, "ba" | "bsf" | "me_tpi")
            && (c == "6g" || c == "6H" || c.eq_ignore_ascii_case("medium"))
        {
            return Ok(String::new());
        }
        let side =
            class_side(self.family, c).map_err(|m| err(format!("{m} ({})", self.standard)))?;
        if let Some(is_internal) = side {
            if is_internal != internal {
                let (got, want) = if is_internal {
                    (
                        "an internal (nut or tapped hole)",
                        "an external (bolt) class such as",
                    )
                } else {
                    ("an external (bolt)", "an internal class such as")
                };
                return Err(err(format!(
                    "{c} is {got} class; {} needs {want} {}",
                    if internal {
                        "a tapped hole"
                    } else {
                        "a shaft or bolt"
                    },
                    self.default_class(internal)
                )));
            }
        }
        Ok(canonical_class(self.family, c))
    }
}

fn canonical_class(family: &str, c: &str) -> String {
    match family {
        "unified" | "bspp" => c.to_ascii_uppercase(),
        _ => c.to_string(),
    }
}

/// Which side a class is for (`Some(true)` internal), or why it is not valid.
fn class_side(family: &str, c: &str) -> Result<Option<bool>, String> {
    match family {
        "iso_metric" => iso965_side(c),
        "unified" => {
            let u = c.to_ascii_uppercase();
            let b = u.as_bytes();
            if b.len() == 2 && (b'1'..=b'3').contains(&b[0]) && (b[1] == b'A' || b[1] == b'B') {
                Ok(Some(b[1] == b'B'))
            } else {
                Err(format!("{c} is not a unified thread class: use 1A, 2A or 3A for a bolt, 1B, 2B or 3B for a tapped hole"))
            }
        }
        "bspp" => match c.to_ascii_uppercase().as_str() {
            "A" | "B" => Ok(Some(false)),
            _ => Err(format!("{c} is not an ISO 228-1 class: external threads take A or B, internal threads have one class (leave it empty)")),
        },
        "nptf" => match c {
            "1" | "2" => Ok(None),
            _ => Err(format!("{c} is not a dryseal class: use 1 or 2, or leave it empty")),
        },
        _ => Err(format!("{c}: taper pipe threads have no tolerance class; leave it empty")),
    }
}

/// ISO 965-1: internal `6H`, `5H6H` (grades 4–8, positions G/H); external
/// `6g`, `4h6h` (pitch-diameter grades 3–9, major-diameter grades 4, 6, 8;
/// positions e/f/g/h).
fn iso965_side(c: &str) -> Result<Option<bool>, String> {
    let b = c.as_bytes();
    let pairs: Vec<(u8, u8)> = match b.len() {
        2 => vec![(b[0], b[1])],
        4 => vec![(b[0], b[1]), (b[2], b[3])],
        _ => vec![],
    };
    let bad = || {
        format!("{c} is not an ISO 965 tolerance class: use 4H–8H or 4G–8G (e.g. 6H, 5H6H) in a hole, 3–9 with e, f, g or h (e.g. 6g, 4h6h) on a bolt")
    };
    if pairs.is_empty() || pairs.iter().any(|(g, _)| !g.is_ascii_digit()) {
        return Err(bad());
    }
    let pos = pairs[0].1;
    if pairs.iter().any(|p| p.1 != pos) {
        return Err(format!(
            "{c}: both parts of an ISO 965 class take the same tolerance position"
        ));
    }
    let grade = |i: usize| pairs[i].0 - b'0';
    match pos {
        b'G' | b'H' => {
            if (0..pairs.len()).all(|i| (4..=8).contains(&grade(i))) {
                Ok(Some(true))
            } else {
                Err(format!(
                    "{c}: internal threads take tolerance grades 4 to 8 (ISO 965-1)"
                ))
            }
        }
        b'e' | b'f' | b'g' | b'h' => {
            let major = grade(pairs.len() - 1);
            let pitch_ok = (3..=9).contains(&grade(0));
            if pitch_ok && matches!(major, 4 | 6 | 8) {
                Ok(Some(false))
            } else {
                Err(format!("{c}: external threads take pitch-diameter grades 3 to 9 and major-diameter grades 4, 6 or 8 (ISO 965-1), e.g. 6g or 5g6g"))
            }
        }
        _ => Err(bad()),
    }
}

/// Parse a designation: `M8`, `M8x1`, `M8x1.25-6H`, `M8x1-6g LH`,
/// `1/4-20 UNC 2B`, `1/4-28 UNF-2A`, `#10-32`, `G1/4`, `R1/4`, `Rc1/4`,
/// `Rp1/4`, `NPT 1/8`, `1/8-27 NPT`, `NPTF 1/4`.
pub fn parse(raw: &str) -> Result<ThreadSpec, ThreadError> {
    let mut s = raw.trim().replace(['×', '*'], "x").replace('"', "");
    if s.is_empty() {
        return Err(err(format!("enter a thread designation, {HINT}")));
    }
    let mut hand = "right";
    for (suffix, h) in [("LH", "left"), ("RH", "right")] {
        let up = s.to_ascii_uppercase();
        if up.len() > 2 && up.ends_with(suffix) {
            let before = up.as_bytes()[up.len() - 3];
            if before == b'-'
                || before == b' '
                || before.is_ascii_digit()
                || before.is_ascii_alphabetic()
            {
                s.truncate(s.len() - 2);
                s = s.trim_end_matches([' ', '-']).to_string();
                hand = h;
            }
        }
    }
    let up = s.to_ascii_uppercase();
    let s_clean = s.trim_start_matches(['Ø', 'ø', '⌀', ' ']).to_string();
    let up_clean = s_clean.to_ascii_uppercase();
    let mut spec = if up_clean.contains("TPI") {
        parse_me_tpi(raw, &s_clean)?
    } else if is_ba(&up_clean) {
        parse_ba(raw, &up_clean)?
    } else if up_clean.contains("BSF") {
        parse_bsf(raw, &s_clean)?
    } else if up.starts_with('M') && s[1..].starts_with(|c: char| c.is_ascii_digit()) {
        parse_metric(raw, &s[1..])?
    } else if up.starts_with("NPT")
        || up.ends_with("NPT")
        || up.ends_with("NPTF")
        || up.contains("NPTF-")
        || up.contains(" NPTF")
    {
        parse_npt(raw, &s)?
    } else if let Some(rest) = strip_ci(&s, "Rc")
        .or_else(|| strip_ci(&s, "Rp"))
        .or_else(|| strip_ci(&s, "R"))
    {
        let series = match up.as_bytes().get(1) {
            Some(b'C') => "Rc",
            Some(b'P') => "Rp",
            _ => "R",
        };
        parse_bspt(raw, series, rest)?
    } else if let Some(rest) = strip_ci(&s, "G") {
        parse_bspp(raw, rest)?
    } else if s.starts_with('#') || s.starts_with(|c: char| c.is_ascii_digit()) {
        parse_unified(raw, &s)?
    } else {
        return Err(err(format!(
            "unknown thread designation `{}`: {HINT}",
            raw.trim()
        )));
    };
    spec.hand = hand;
    Ok(spec)
}

/// `s` without a case-insensitive prefix, when a digit follows it.
fn strip_ci<'a>(s: &'a str, prefix: &str) -> Option<&'a str> {
    let n = prefix.len();
    if s.len() > n && s[..n].eq_ignore_ascii_case(prefix) {
        let rest = s[n..].trim_start();
        rest.starts_with(|c: char| c.is_ascii_digit())
            .then_some(rest)
    } else {
        None
    }
}

fn number_prefix(s: &str) -> (&str, &str) {
    let end = s
        .find(|c: char| !(c.is_ascii_digit() || c == '.'))
        .unwrap_or(s.len());
    (&s[..end], &s[end..])
}

fn parse_metric(raw: &str, body: &str) -> Result<ThreadSpec, ThreadError> {
    let (dtxt, rest) = number_prefix(body);
    let d: f64 = dtxt
        .parse()
        .map_err(|_| err(format!("could not read the size in `{raw}`: {HINT}")))?;
    let rest = rest.trim_start();
    let (pitch, rest) = match rest.strip_prefix(['x', 'X']) {
        Some(r) => {
            let (ptxt, r) = number_prefix(r.trim_start());
            let p: f64 = ptxt.parse().map_err(|_| {
                err(format!(
                    "could not read the pitch in `{raw}`: write it like M6x1"
                ))
            })?;
            (Some(p), r)
        }
        None => (None, rest),
    };
    let class = rest.trim().trim_start_matches('-').trim().to_string();
    let Some(row) = metric::row(d) else {
        let mut rows: Vec<&metric::MetricRow> = METRIC.iter().collect();
        rows.sort_by(|a, b| (a.d - d).abs().total_cmp(&(b.d - d).abs()));
        let mut names: Vec<&str> = rows.iter().take(2).map(|r| r.size).collect();
        names.sort_by(|a, b| metric_d(a).total_cmp(&metric_d(b)));
        return Err(near(
            format!("M{} is not an ISO 261 size", trim(d)),
            names.into_iter().map(String::from).collect(),
        ));
    };
    let p = pitch.unwrap_or(row.coarse);
    let all = metric::pitches(row);
    if !all.iter().any(|x| (x - p).abs() < 1e-9) {
        return Err(near(
            format!("M{}x{} is not an ISO 261 thread", trim(d), trim(p)),
            all.iter()
                .map(|x| format!("{}x{}", row.size, trim(*x)))
                .collect(),
        ));
    }
    let tap = metric::tap_drill(row, p);
    let mut spec = ThreadSpec {
        designation: format!("{}x{}", row.size, trim(p)),
        family: "iso_metric",
        series: if (p - row.coarse).abs() < 1e-9 {
            "coarse"
        } else {
            "fine"
        },
        size: row.size.to_string(),
        major: row.d,
        pitch: p,
        tpi: None,
        flank_angle_deg: 60.0,
        taper: 0.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "6H",
        external_class: "6g",
        minor_internal: row.d - INTERNAL_MINOR * p,
        minor_external: row.d - EXTERNAL_MINOR * p,
        tap_drill: tap,
        tap_drill_label: trim(tap),
        clearance: Some(row.clearance),
        engagement: None,
        thread_length: None,
        standard: "ISO 261, ISO 965-1",
    };
    set_class(&mut spec, &class)?;
    Ok(spec)
}

fn metric_d(size: &str) -> f64 {
    size[1..].parse().unwrap_or(0.0)
}

fn set_class(spec: &mut ThreadSpec, class: &str) -> Result<(), ThreadError> {
    if class.is_empty() {
        return Ok(());
    }
    let side =
        class_side(spec.family, class).map_err(|m| err(format!("{m} ({})", spec.standard)))?;
    spec.class = canonical_class(spec.family, class);
    spec.internal = side;
    Ok(())
}

/// Inch fractions: `1/4`, `1-1/4`, `#10`, `1`.
fn inch_value(size: &str) -> Option<f64> {
    if let Some(n) = size.strip_prefix('#') {
        let n: f64 = n.parse().ok()?;
        return Some(0.060 + 0.013 * n);
    }
    let (whole, frac) = match size.split_once('-') {
        Some((w, f)) => (w.parse::<f64>().ok()?, f),
        None if size.contains('/') => (0.0, size),
        None => return size.parse().ok(),
    };
    let (a, b) = frac.split_once('/')?;
    Some(whole + a.parse::<f64>().ok()? / b.parse::<f64>().ok()?)
}

fn parse_unified(raw: &str, s: &str) -> Result<ThreadSpec, ThreadError> {
    // Numbers first (`1/4-20`), then the series and class (`UNC-2B`, `UNF 2A`).
    let alpha = s.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(s.len());
    let (mut num, mut tail) = (s[..alpha].trim().to_string(), s[alpha..].trim().to_string());
    // `1/4-20-2B`: the class's digit sits at the end of the numbers.
    if tail.len() == 1
        || tail.starts_with(|c: char| matches!(c.to_ascii_uppercase(), 'A' | 'B'))
            && !tail.to_ascii_uppercase().starts_with("UN")
    {
        if let Some(cut) = num.rfind(['-', ' ']) {
            if num[cut + 1..].len() == 1 && num[cut + 1..].starts_with(['1', '2', '3']) {
                tail = format!("{}{}", &num[cut + 1..], tail);
                num.truncate(cut);
            }
        }
    }
    let num = num.trim().trim_end_matches('-').replace(' ', "-");
    let mut series_given = None;
    let mut class = String::new();
    for tok in tail.split([' ', '-']).filter(|t| !t.is_empty()) {
        let up = tok.to_ascii_uppercase();
        if up.starts_with("UN") {
            series_given = Some(up);
        } else {
            class = tok.to_string();
        }
    }
    let (size_txt, tpi) = match num.rsplit_once('-') {
        // `1-1/4` alone is a size, not 1 inch at 1/4 tpi.
        Some((a, b)) if !b.contains('/') => (
            a.to_string(),
            Some(b.parse::<f64>().map_err(|_| {
                err(format!(
                    "could not read the threads per inch in `{raw}`: write it like 1/4-20 UNC"
                ))
            })?),
        ),
        _ => (num.clone(), None),
    };
    let mut row = unified::row(&size_txt);
    if let (Some(r), Some(t)) = (row, tpi) {
        // `1-64` is #1-64, not 1 inch.
        if !r.tpi.contains(&t) && !size_txt.starts_with('#') && !size_txt.contains('/') {
            if let Some(alt) = unified::row(&format!("#{size_txt}")) {
                if alt.tpi.contains(&t) {
                    row = Some(alt);
                }
            }
        }
    }
    let Some(row) = row else {
        let Some(v) = inch_value(&unified::normalize_size(&size_txt)) else {
            return Err(err(format!(
                "unknown thread designation `{}`: {HINT}",
                raw.trim()
            )));
        };
        let mut rows: Vec<&unified::UnifiedRow> = UNIFIED.iter().collect();
        rows.sort_by(|a, b| (a.d_in - v).abs().total_cmp(&(b.d_in - v).abs()));
        let mut two: Vec<&unified::UnifiedRow> = rows.into_iter().take(2).collect();
        two.sort_by(|a, b| a.d_in.total_cmp(&b.d_in));
        return Err(near(
            format!("{} is not an ASME B1.1 size", raw.trim()),
            two.iter()
                .map(|r| unified_name(r, first_series(r)))
                .collect(),
        ));
    };
    let Some(tpi) = tpi else {
        if let Some(sg) = &series_given {
            if let Some(i) = SERIES.iter().position(|x| x == sg) {
                if row.tpi[i] > 0.0 {
                    return unified_spec(row, i, &class);
                }
            }
        }
        return Err(near(
            format!("{} needs its threads per inch", row.size),
            (0..3)
                .filter(|&i| row.tpi[i] > 0.0)
                .map(|i| unified_name(row, i))
                .collect(),
        ));
    };
    let Some(i) = (0..3).find(|&i| row.tpi[i] > 0.0 && (row.tpi[i] - tpi).abs() < 1e-9) else {
        let best = (0..3)
            .filter(|&i| row.tpi[i] > 0.0)
            .min_by(|&a, &b| {
                (row.tpi[a] - tpi)
                    .abs()
                    .total_cmp(&(row.tpi[b] - tpi).abs())
            })
            .unwrap_or(0);
        return Err(near(
            format!("{}-{} is not UNC/UNF/UNEF", row.size, trim(tpi)),
            vec![unified_name(row, best)],
        ));
    };
    if let Some(sg) = series_given {
        if sg != SERIES[i] && sg != "UN" && sg != "UNS" {
            return Err(near(
                format!("{}-{} is {}, not {sg}", row.size, trim(tpi), SERIES[i]),
                vec![unified_name(row, i)],
            ));
        }
    }
    unified_spec(row, i, &class)
}

fn first_series(r: &unified::UnifiedRow) -> usize {
    (0..3).find(|&i| r.tpi[i] > 0.0).unwrap_or(0)
}

fn unified_name(r: &unified::UnifiedRow, i: usize) -> String {
    format!("{}-{} {}", r.size, trim(r.tpi[i]), SERIES[i])
}

fn unified_spec(
    row: &unified::UnifiedRow,
    i: usize,
    class: &str,
) -> Result<ThreadSpec, ThreadError> {
    let p = IN / row.tpi[i];
    let d = row.d_in * IN;
    let (label, tap_in) = row.tap[i];
    let mut spec = ThreadSpec {
        designation: unified_name(row, i),
        family: "unified",
        series: SERIES[i],
        size: row.size.to_string(),
        major: d,
        pitch: p,
        tpi: Some(row.tpi[i]),
        flank_angle_deg: 60.0,
        taper: 0.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "2B",
        external_class: "2A",
        minor_internal: d - INTERNAL_MINOR * p,
        minor_external: d - UNR_MINOR * p,
        tap_drill: tap_in * IN,
        tap_drill_label: label.to_string(),
        clearance: Some(row.clearance.map(|c| c * IN)),
        engagement: None,
        thread_length: None,
        standard: "ASME B1.1",
    };
    set_class(&mut spec, class)?;
    Ok(spec)
}

/// A pipe size and what follows it: `1/4A` → (`1/4`, `A`).
fn pipe_size(s: &str) -> (String, String) {
    let end = s
        .find(|c: char| !(c.is_ascii_digit() || c == '/' || c == '-' || c == ' '))
        .unwrap_or(s.len());
    (
        pipe::normalize(s[..end].trim().trim_end_matches('-')),
        s[end..].trim().to_string(),
    )
}

fn nearest_pipe<T>(
    rows: &[T],
    d: impl Fn(&T) -> f64,
    name: impl Fn(&T) -> String,
    v: Option<f64>,
) -> Vec<String> {
    let Some(v) = v else { return Vec::new() };
    let mut idx: Vec<usize> = (0..rows.len()).collect();
    idx.sort_by(|&a, &b| (d(&rows[a]) - v).abs().total_cmp(&(d(&rows[b]) - v).abs()));
    let mut two: Vec<usize> = idx.into_iter().take(2).collect();
    two.sort();
    two.into_iter().map(|i| name(&rows[i])).collect()
}

fn bsp_base(row: &pipe::BspRow, series: &'static str, family: &'static str) -> ThreadSpec {
    let p = IN / row.tpi;
    let minor = row.d - WHITWORTH_MINOR * p;
    ThreadSpec {
        designation: format!("{series}{}", row.size),
        family,
        series,
        size: row.size.to_string(),
        major: row.d,
        pitch: p,
        tpi: Some(row.tpi),
        flank_angle_deg: 55.0,
        taper: 0.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "",
        external_class: "",
        minor_internal: minor,
        minor_external: minor,
        tap_drill: row.tap_g,
        tap_drill_label: trim(row.tap_g),
        clearance: None,
        engagement: None,
        thread_length: None,
        standard: "ISO 228-1",
    }
}

fn parse_bspp(raw: &str, rest: &str) -> Result<ThreadSpec, ThreadError> {
    let (size, tail) = pipe_size(rest);
    let Some(row) = pipe::bsp(&size) else {
        return Err(near(
            format!("G{size} is not an ISO 228-1 size"),
            nearest_pipe(
                BSP,
                |r| inch_value(r.size).unwrap_or(0.0),
                |r| format!("G{}", r.size),
                inch_value(&size),
            ),
        ));
    };
    let _ = raw;
    let mut spec = bsp_base(row, "G", "bspp");
    spec.external_class = "A";
    set_class(&mut spec, tail.trim_start_matches('-').trim())?;
    Ok(spec)
}

fn parse_bspt(raw: &str, series: &'static str, rest: &str) -> Result<ThreadSpec, ThreadError> {
    let (size, tail) = pipe_size(rest);
    let row = pipe::bsp(&size).filter(|r| r.gauge > 0.0);
    let Some(row) = row else {
        let rows: Vec<&pipe::BspRow> = BSP.iter().filter(|r| r.gauge > 0.0).collect();
        return Err(near(
            format!("{series}{size} is not an ISO 7-1 size"),
            nearest_pipe(
                &rows,
                |r| inch_value(r.size).unwrap_or(0.0),
                |r| format!("{series}{}", r.size),
                inch_value(&size),
            ),
        ));
    };
    if !tail.is_empty() {
        return Err(err(format!(
            "{}: ISO 7-1 pipe threads have no tolerance class; write it like Rc1/4",
            raw.trim()
        )));
    }
    let mut spec = bsp_base(row, series, "bspt");
    spec.standard = "ISO 7-1";
    spec.internal = Some(series != "R");
    if series != "Rp" {
        spec.taper = 1.0 / 16.0;
        spec.tap_drill = row.tap_rc;
        spec.tap_drill_label = trim(row.tap_rc);
    }
    spec.engagement = Some(row.gauge);
    spec.thread_length = Some(row.useful);
    Ok(spec)
}

fn parse_npt(raw: &str, s: &str) -> Result<ThreadSpec, ThreadError> {
    let up = s.to_ascii_uppercase();
    let dryseal = up.contains("NPTF");
    let series = if dryseal { "NPTF" } else { "NPT" };
    // Split off the series word wherever it is; what is left is the size,
    // an optional threads-per-inch and (NPTF) a class 1 or 2.
    let at = up.find("NPT").unwrap_or(0);
    let word = if dryseal { 4 } else { 3 };
    let before = s[..at].trim().trim_end_matches('-').trim();
    let after = s[at + word..].trim().trim_start_matches('-').trim();
    let (size_part, class) = if before.is_empty() {
        let (size, tail) = pipe_size(after);
        (size, tail.trim_start_matches('-').trim().to_string())
    } else {
        (before.to_string(), after.to_string())
    };
    let (size, tpi) = match size_part.rsplit_once('-') {
        Some((a, b)) if !b.contains('/') && !a.is_empty() => (a.to_string(), b.parse::<f64>().ok()),
        _ => (size_part.clone(), None),
    };
    let size = pipe::normalize(&size);
    let Some(row) = pipe::npt(&size) else {
        return Err(near(
            format!("{series} {size} is not an ASME B1.20.1 size"),
            nearest_pipe(
                NPT,
                |r| inch_value(r.size).unwrap_or(0.0),
                |r| format!("{}-{} {series}", r.size, trim(r.tpi)),
                inch_value(&size),
            ),
        ));
    };
    if let Some(t) = tpi {
        if (t - row.tpi).abs() > 1e-9 {
            return Err(near(
                format!(
                    "{} {series} has {} threads per inch, not {}",
                    row.size,
                    trim(row.tpi),
                    trim(t)
                ),
                vec![format!("{}-{} {series}", row.size, trim(row.tpi))],
            ));
        }
    }
    let _ = raw;
    let p = row.pitch();
    let e1 = row.e1();
    let mut spec = ThreadSpec {
        designation: format!("{}-{} {series}", row.size, trim(row.tpi)),
        family: if dryseal { "nptf" } else { "npt" },
        series,
        size: row.size.to_string(),
        major: e1 + row.h(),
        pitch: p,
        tpi: Some(row.tpi),
        flank_angle_deg: 60.0,
        taper: 1.0 / 16.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "",
        external_class: "",
        minor_internal: e1 - row.h(),
        minor_external: e1 - row.h(),
        tap_drill: row.tap.1 * IN,
        tap_drill_label: row.tap.0.to_string(),
        clearance: None,
        engagement: Some(row.l1_in * IN),
        thread_length: Some(row.l2_in * IN),
        standard: if dryseal {
            "ASME B1.20.3"
        } else {
            "ASME B1.20.1"
        },
    };
    set_class(&mut spec, &class)?;
    Ok(spec)
}

/// Every designation the tables cover (for pickers and `list_hole_sizes`).
pub fn all() -> Vec<ThreadSpec> {
    let mut out = Vec::new();
    for r in METRIC {
        for p in metric::pitches(r) {
            if let Ok(s) = parse(&format!("{}x{}", r.size, trim(p))) {
                out.push(s);
            }
        }
    }
    for r in UNIFIED {
        for i in 0..3 {
            if r.tpi[i] > 0.0 {
                if let Ok(s) = unified_spec(r, i, "") {
                    out.push(s);
                }
            }
        }
    }
    for r in BSP {
        out.push(bsp_base(r, "G", "bspp"));
    }
    for r in BSP.iter().filter(|r| r.gauge > 0.0) {
        for series in ["Rc", "Rp", "R"] {
            if let Ok(s) = parse_bspt("", series, r.size) {
                out.push(s);
            }
        }
    }
    for r in NPT {
        for w in ["NPT", "NPTF"] {
            if let Ok(s) = parse_npt("", &format!("{}-{} {w}", r.size, trim(r.tpi))) {
                out.push(s);
            }
        }
    }
    for r in BA {
        out.push(ba_spec(r));
    }
    for r in BSF {
        out.push(bsf_spec(r));
    }
    out
}

fn is_ba(up: &str) -> bool {
    let t = up.trim();
    t.starts_with("BA")
        || (t.ends_with("BA")
            && t[..t.len() - 2]
                .trim_end()
                .chars()
                .all(|c| c.is_ascii_digit()))
}

fn ba_spec(row: &british::BaRow) -> ThreadSpec {
    let minor = row.major - BA_MINOR * row.pitch;
    ThreadSpec {
        designation: row.size.to_string(),
        family: "ba",
        series: "BA",
        size: row.size.to_string(),
        major: row.major,
        pitch: row.pitch,
        tpi: None,
        flank_angle_deg: 47.5,
        taper: 0.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "",
        external_class: "",
        minor_internal: minor,
        minor_external: minor,
        tap_drill: row.tap_drill,
        tap_drill_label: trim(row.tap_drill),
        clearance: Some(row.clearance),
        engagement: None,
        thread_length: None,
        standard: "BS 93 (BA)",
    }
}

fn parse_ba(raw: &str, up: &str) -> Result<ThreadSpec, ThreadError> {
    let digits: String = if let Some(rest) = up.strip_prefix("BA") {
        rest.trim_start_matches(['-', ' ']).to_string()
    } else if let Some(rest) = up.strip_suffix("BA") {
        rest.trim_end_matches(['-', ' ']).to_string()
    } else {
        String::new()
    };
    let Ok(n) = digits.parse::<u8>() else {
        return Err(err(format!(
            "could not read BA size in `{}` (try 0BA..12BA)",
            raw.trim()
        )));
    };
    let Some(row) = british::ba_row(n) else {
        return Err(near(
            format!("{n}BA is not a BS 93 BA size (0BA–12BA)"),
            vec!["0BA".into(), "4BA".into(), "8BA".into()],
        ));
    };
    Ok(ba_spec(row))
}

fn bsf_spec(row: &british::BsfRow) -> ThreadSpec {
    let p = row.pitch_mm();
    let d = row.major_mm();
    let minor = d - WHITWORTH_MINOR * p;
    ThreadSpec {
        designation: format!("{}-{} BSF", row.size, trim(row.tpi)),
        family: "bsf",
        series: "BSF",
        size: row.size.to_string(),
        major: d,
        pitch: p,
        tpi: Some(row.tpi),
        flank_angle_deg: 55.0,
        taper: 0.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "",
        external_class: "",
        minor_internal: minor,
        minor_external: minor,
        tap_drill: row.tap_drill,
        tap_drill_label: trim(row.tap_drill),
        clearance: Some(row.clearance),
        engagement: None,
        thread_length: None,
        standard: "BS 84 (BSF)",
    }
}

fn parse_bsf(_raw: &str, s: &str) -> Result<ThreadSpec, ThreadError> {
    let up = s.to_ascii_uppercase();
    let at = up.find("BSF").unwrap_or(s.len());
    let before = s[..at].trim().trim_end_matches('-').trim();
    let (size_part, tpi_opt) = match before.rsplit_once('-') {
        Some((a, b)) if !b.contains('/') && !a.is_empty() && b.parse::<f64>().is_ok() => {
            (a.trim(), b.parse::<f64>().ok())
        }
        _ => (before, None),
    };
    let Some(row) = british::bsf_row(size_part) else {
        return Err(near(
            format!("{size_part} BSF is not a BS 84 size"),
            nearest_pipe(
                BSF,
                |r| r.d_in,
                |r| format!("{} BSF", r.size),
                inch_value(size_part),
            ),
        ));
    };
    if let Some(t) = tpi_opt {
        if (t - row.tpi).abs() > 1e-6 {
            return Err(near(
                format!("{} BSF is {} TPI, not {}", row.size, trim(row.tpi), trim(t)),
                vec![format!("{}-{} BSF", row.size, trim(row.tpi))],
            ));
        }
    }
    Ok(bsf_spec(row))
}

/// Model-engineering fine TPI threads: e.g. `Ø30-40 TPI`, `30-40 TPI`, `24-40 TPI`.
fn parse_me_tpi(raw: &str, s: &str) -> Result<ThreadSpec, ThreadError> {
    let up = s.to_ascii_uppercase();
    let at = up.find("TPI").unwrap_or(s.len());
    let body = s[..at]
        .trim()
        .trim_start_matches(['M', 'm', 'D', 'd', 'Ø', 'ø', '⌀', ' ']);
    let (dtxt, rest) = number_prefix(body);
    let d: f64 = dtxt.parse().map_err(|_| {
        err(format!(
            "could not read diameter in `{}` (e.g. 30-40 TPI)",
            raw.trim()
        ))
    })?;
    let ttxt = rest.trim_start_matches(['-', 'x', 'X', ' ']);
    let (tpitxt, _) = number_prefix(ttxt);
    let tpi: f64 = tpitxt.parse().map_err(|_| {
        err(format!(
            "could not read TPI in `{}` (e.g. 30-40 TPI)",
            raw.trim()
        ))
    })?;
    if !(1.0..=200.0).contains(&d) || !(4.0..=100.0).contains(&tpi) {
        return Err(err(format!(
            "out-of-range model engineering thread `{}`",
            raw.trim()
        )));
    }
    let p = IN / tpi;
    let minor = d - WHITWORTH_MINOR * p;
    let tap = ((minor) * 20.0).round() / 20.0;
    Ok(ThreadSpec {
        designation: format!("Ø{}-{} TPI", trim(d), trim(tpi)),
        family: "me_tpi",
        series: "ME",
        size: format!("Ø{}", trim(d)),
        major: d,
        pitch: p,
        tpi: Some(tpi),
        flank_angle_deg: 55.0,
        taper: 0.0,
        hand: "right",
        class: String::new(),
        internal: None,
        internal_class: "",
        external_class: "",
        minor_internal: minor,
        minor_external: minor,
        tap_drill: tap,
        tap_drill_label: trim(tap),
        clearance: Some([d + 0.1, d + 0.25, d + 0.5]),
        engagement: None,
        thread_length: None,
        standard: "ME TPI (55°)",
    })
}
