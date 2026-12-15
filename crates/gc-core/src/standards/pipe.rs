//! Pipe threads. Millimetres unless the name says otherwise.
//!
//! - BSPP `G` (ISO 228-1): parallel, 55° Whitworth form; major diameter d and
//!   threads per inch from the standard; tapping drill d1 + about a third of
//!   the minor diameter tolerance (common practice).
//! - BSPT (ISO 7-1): `R` external taper, `Rc` internal taper, `Rp` internal
//!   parallel. Same d and pitch as G at the gauge plane; taper 1:16 on the
//!   diameter; gauge length and minimum useful thread length (external) from
//!   ISO 7-1; Rc tapping drills for a taper tap without reaming (practice).
//! - NPT (ASME B1.20.1) and NPTF dryseal (ASME B1.20.3): 60°, taper 1:16; E0
//!   (pitch diameter at the small end of the external thread), L1 (hand-tight
//!   engagement) and L2 (effective thread length) in inches from B1.20.1;
//!   NPTF shares them. Tap drills for tapping without reaming (practice); a
//!   reamed hole follows the 1:16 taper at the minor diameter.

use super::unified::IN;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BspRow {
    pub size: &'static str,
    /// Major diameter at the gauge plane.
    pub d: f64,
    pub tpi: f64,
    /// G (parallel) tapping drill.
    pub tap_g: f64,
    /// Rc (taper) tapping drill; 0 where ISO 7-1 has no size.
    pub tap_rc: f64,
    /// ISO 7-1 gauge length and minimum useful thread length; 0 if none.
    pub gauge: f64,
    pub useful: f64,
}

#[rustfmt::skip]
pub const BSP: &[BspRow] = &[
    BspRow { size: "1/16",  d: 7.723,  tpi: 28.0, tap_g: 6.8,   tap_rc: 6.6,   gauge: 4.0,  useful: 6.5 },
    BspRow { size: "1/8",   d: 9.728,  tpi: 28.0, tap_g: 8.8,   tap_rc: 8.4,   gauge: 4.0,  useful: 6.5 },
    BspRow { size: "1/4",   d: 13.157, tpi: 19.0, tap_g: 11.8,  tap_rc: 11.2,  gauge: 6.0,  useful: 9.7 },
    BspRow { size: "3/8",   d: 16.662, tpi: 19.0, tap_g: 15.25, tap_rc: 14.75, gauge: 6.4,  useful: 10.1 },
    BspRow { size: "1/2",   d: 20.955, tpi: 14.0, tap_g: 19.0,  tap_rc: 18.25, gauge: 8.2,  useful: 13.2 },
    BspRow { size: "5/8",   d: 22.911, tpi: 14.0, tap_g: 21.0,  tap_rc: 0.0,   gauge: 0.0,  useful: 0.0 },
    BspRow { size: "3/4",   d: 26.441, tpi: 14.0, tap_g: 24.5,  tap_rc: 23.75, gauge: 9.5,  useful: 14.5 },
    BspRow { size: "7/8",   d: 30.201, tpi: 14.0, tap_g: 28.25, tap_rc: 0.0,   gauge: 0.0,  useful: 0.0 },
    BspRow { size: "1",     d: 33.249, tpi: 11.0, tap_g: 30.75, tap_rc: 30.0,  gauge: 10.4, useful: 16.8 },
    BspRow { size: "1-1/8", d: 37.897, tpi: 11.0, tap_g: 35.25, tap_rc: 0.0,   gauge: 0.0,  useful: 0.0 },
    BspRow { size: "1-1/4", d: 41.910, tpi: 11.0, tap_g: 39.25, tap_rc: 38.5,  gauge: 12.7, useful: 19.1 },
    BspRow { size: "1-1/2", d: 47.803, tpi: 11.0, tap_g: 45.25, tap_rc: 44.5,  gauge: 12.7, useful: 19.1 },
    BspRow { size: "1-3/4", d: 53.746, tpi: 11.0, tap_g: 51.0,  tap_rc: 0.0,   gauge: 0.0,  useful: 0.0 },
    BspRow { size: "2",     d: 59.614, tpi: 11.0, tap_g: 57.0,  tap_rc: 56.0,  gauge: 15.9, useful: 23.4 },
];

/// Whitworth form: d1 = d − 1.280654 P.
pub const WHITWORTH_MINOR: f64 = 1.280654;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NptRow {
    pub size: &'static str,
    pub tpi: f64,
    /// Outside diameter of the pipe (in).
    pub od_in: f64,
    /// Pitch diameter at the small end of the external thread (in).
    pub e0_in: f64,
    /// Hand-tight engagement (in).
    pub l1_in: f64,
    /// Effective thread length, external (in).
    pub l2_in: f64,
    /// Tap drill without reaming (label, in).
    pub tap: (&'static str, f64),
}

#[rustfmt::skip]
pub const NPT: &[NptRow] = &[
    NptRow { size: "1/16",  tpi: 27.0, od_in: 0.3125, e0_in: 0.27118, l1_in: 0.160,  l2_in: 0.2611, tap: ("D", 0.246) },
    NptRow { size: "1/8",   tpi: 27.0, od_in: 0.405,  e0_in: 0.36351, l1_in: 0.1615, l2_in: 0.2639, tap: ("R", 0.339) },
    NptRow { size: "1/4",   tpi: 18.0, od_in: 0.540,  e0_in: 0.47739, l1_in: 0.2278, l2_in: 0.4018, tap: ("7/16", 0.4375) },
    NptRow { size: "3/8",   tpi: 18.0, od_in: 0.675,  e0_in: 0.61201, l1_in: 0.240,  l2_in: 0.4078, tap: ("37/64", 0.5781) },
    NptRow { size: "1/2",   tpi: 14.0, od_in: 0.840,  e0_in: 0.75843, l1_in: 0.320,  l2_in: 0.5337, tap: ("23/32", 0.7188) },
    NptRow { size: "3/4",   tpi: 14.0, od_in: 1.050,  e0_in: 0.96768, l1_in: 0.339,  l2_in: 0.5457, tap: ("59/64", 0.9219) },
    NptRow { size: "1",     tpi: 11.5, od_in: 1.315,  e0_in: 1.21363, l1_in: 0.400,  l2_in: 0.6828, tap: ("1-5/32", 1.1562) },
    NptRow { size: "1-1/4", tpi: 11.5, od_in: 1.660,  e0_in: 1.55713, l1_in: 0.420,  l2_in: 0.7068, tap: ("1-1/2", 1.5000) },
    NptRow { size: "1-1/2", tpi: 11.5, od_in: 1.900,  e0_in: 1.79609, l1_in: 0.420,  l2_in: 0.7235, tap: ("1-47/64", 1.7344) },
    NptRow { size: "2",     tpi: 11.5, od_in: 2.375,  e0_in: 2.26902, l1_in: 0.436,  l2_in: 0.7565, tap: ("2-7/32", 2.2188) },
];

impl NptRow {
    pub fn pitch(&self) -> f64 {
        IN / self.tpi
    }
    /// Pitch diameter at the gauge (hand-tight) plane, mm.
    pub fn e1(&self) -> f64 {
        (self.e0_in + self.l1_in / 16.0) * IN
    }
    /// Thread height h = 0.8 P (truncated sharp V).
    pub fn h(&self) -> f64 {
        0.8 * self.pitch()
    }
}

/// Pipe sizes are written `1/4`, `1-1/4` or `1 1/4`.
pub fn normalize(raw: &str) -> String {
    raw.trim().replace(' ', "-").replace('"', "")
}

pub fn bsp(size: &str) -> Option<&'static BspRow> {
    let s = normalize(size);
    BSP.iter().find(|r| r.size == s)
}

pub fn npt(size: &str) -> Option<&'static NptRow> {
    let s = normalize(size);
    NPT.iter().find(|r| r.size == s)
}
