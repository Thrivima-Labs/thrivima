//! Engineering standards tables used by the Hole feature, threads, drawings,
//! PMI and the standard parts library: the single source of truth. Values in
//! millimetres unless a name says inches.
//!
//! - [`metric`]: ISO 261/262 sizes and pitches, ISO 965-1 tolerances, ISO 273
//!   clearances, ISO 4762 / ISO 7380-1 counterbores, ISO 10642 countersinks,
//!   ISO 4032 nuts.
//! - [`unified`]: ASME B1.1 UNC/UNF/UNEF with number/letter/fraction drills,
//!   ASME B18.2.8 clearances, ASME B18.3 counterbores, 82° countersinks.
//! - [`pipe`]: ISO 228-1 (G), ISO 7-1 (R/Rc/Rp), ASME B1.20.1 NPT and
//!   B1.20.3 NPTF.
//! - [`thread`]: the one designation parser ([`ThreadSpec`]).
//! - [`hole`]: the Hole wizard's rules and the one callout formatter.
//!
//! Trapezoidal Tr (ISO 2904) is not covered.

pub mod api;
pub mod british;
pub mod hole;
pub mod metric;
pub mod pipe;
pub mod thread;
pub mod unified;

pub use hole::{
    callout_lines, resolve, CalloutStyle, HoleError, HoleRequest, HoleSpec, ResolvedHole,
};
pub use thread::{parse as parse_thread, ThreadError, ThreadSpec};

use serde::Serialize;

/// One hole size as the pre-R8 table had it (still served to the web as
/// `hole_standards`): screw threads only, one row per designation.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct HoleSize {
    pub standard: &'static str,
    /// The designation the Hole feature's `size` takes: `M8`, `M8x1`, `1/4-20`.
    pub size: String,
    /// Nominal major diameter.
    pub nominal: f64,
    pub pitch: f64,
    pub tap_drill: f64,
    pub clearance_close: f64,
    pub clearance_normal: f64,
    pub clearance_loose: f64,
    /// Socket head cap screw counterbore (ISO 4762 / ASME B18.3); 0 if none.
    pub cbore_diameter: f64,
    pub cbore_depth: f64,
    /// Countersink outer diameter for a flat head (ISO 10642 90° / 82°); 0 if none.
    pub csink_diameter: f64,
    pub class_internal: &'static str,
    pub class_external: &'static str,
    pub series: &'static str,
}

fn hole_size(t: &ThreadSpec) -> Option<HoleSize> {
    let clr = t.clearance?;
    let (standard, size, cb, csk) = match t.family {
        "iso_metric" => {
            let r = metric::row(t.major)?;
            let size = if t.series == "coarse" {
                r.size.to_string()
            } else {
                t.designation.clone()
            };
            ("iso", size, r.cbore_4762, r.csink_10642)
        }
        "unified" => {
            let r = unified::row(&t.size)?;
            (
                "ansi_inch",
                format!("{}-{}", r.size, trim(t.tpi.unwrap_or(0.0))),
                r.cbore.map(|v| v * unified::IN),
                r.csink * unified::IN,
            )
        }
        "ba" => ("ba", t.designation.clone(), [0.0, 0.0], 0.0),
        "bsf" => ("bsf", t.designation.clone(), [0.0, 0.0], 0.0),
        _ => return None,
    };
    Some(HoleSize {
        standard,
        size,
        nominal: t.major,
        pitch: t.pitch,
        tap_drill: t.tap_drill,
        clearance_close: clr[0],
        clearance_normal: clr[1],
        clearance_loose: clr[2],
        cbore_diameter: cb[0],
        cbore_depth: cb[1],
        csink_diameter: csk,
        class_internal: t.internal_class,
        class_external: t.external_class,
        series: t.series,
    })
}

/// Every screw-thread hole size (ISO metric coarse and fine, UNC/UNF/UNEF).
pub fn holes() -> Vec<HoleSize> {
    thread::all().iter().filter_map(hole_size).collect()
}

/// A screw-thread size: `hole("iso", "M5")`, `hole("iso", "M8x1")`,
/// `hole("ansi_inch", "1/4-20")`.
pub fn hole(standard: &str, size: &str) -> Option<HoleSize> {
    let t = hole::parse_in(standard, size, false).ok()?;
    hole_size(&t)
}

/// Designations a standard offers, as the Hole feature's `size` takes them.
pub fn sizes(standard: &str) -> Vec<String> {
    match standard {
        "iso" | "ansi_inch" | "ba" | "bsf" => holes()
            .into_iter()
            .filter(|h| h.standard == standard)
            .map(|h| h.size)
            .collect(),
        "bsp" => thread::all()
            .into_iter()
            .filter(|t| matches!(t.family, "bspp" | "bspt") && t.series != "R")
            .map(|t| t.designation)
            .collect(),
        "npt" => thread::all()
            .into_iter()
            .filter(|t| matches!(t.family, "npt" | "nptf"))
            .map(|t| t.designation)
            .collect(),
        _ => Vec::new(),
    }
}

/// Shortest decimal text: 5.50 → "5.5", 8.0 → "8".
pub fn trim(v: f64) -> String {
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".to_string()
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests;
