//! Unified inch screw threads (ASME B1.1: UNC, UNF, UNEF), inches.
//!
//! - Sizes and threads per inch: ASME B1.1 standard series, #0 to 1-1/2.
//! - Tap drills: the standard number, letter or fractional drill of common
//!   practice (about 75 % thread). A few UNEF sizes drill a hair under the
//!   basic minor diameter on those charts; the tap cuts it.
//! - Clearance holes: close and normal are ASME B18.2.8 close / normal fit
//!   drills; loose is about D + 1/32 (number sizes) or D + 1/16 (larger).
//! - Counterbores: socket head cap screws, ASME B18.3 (head diameter plus
//!   clearance; depth = head height = D). Sizes outside B18.3 have none.
//! - Countersinks (82°): head diameter of ASME B18.6.3 flat head machine screws
//!   up to 7/16, of ASME B18.3 flat socket head cap screws from 1/2.
//!
//! The #4–1/2 UNC rows keep GraphiCAD's pre-R8 values exactly, so older
//! documents rebuild to the same volume.

pub const IN: f64 = 25.4;

/// The three series, in table order.
pub const SERIES: [&str; 3] = ["UNC", "UNF", "UNEF"];

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct UnifiedRow {
    /// `#10`, `1/4`, `1-1/4`.
    pub size: &'static str,
    pub d_in: f64,
    /// Threads per inch for UNC, UNF, UNEF (0: not in the series).
    pub tpi: [f64; 3],
    /// Tap drill (label, inches) for each series.
    pub tap: [(&'static str, f64); 3],
    /// Close, normal, loose clearance (inches).
    pub clearance: [f64; 3],
    /// B18.3 socket head counterbore diameter and depth (inches).
    pub cbore: [f64; 2],
    /// 82° flat head countersink diameter (inches).
    pub csink: f64,
}

const fn u(
    size: &'static str,
    d_in: f64,
    tpi: [f64; 3],
    tap: [(&'static str, f64); 3],
    clearance: [f64; 3],
    cbore: [f64; 2],
    csink: f64,
) -> UnifiedRow {
    UnifiedRow {
        size,
        d_in,
        tpi,
        tap,
        clearance,
        cbore,
        csink,
    }
}

const NO: (&str, f64) = ("", 0.0);

#[rustfmt::skip]
pub const UNIFIED: &[UnifiedRow] = &[
    u("#0", 0.060, [0.0, 80.0, 0.0], [NO, ("3/64", 0.0469), NO], [0.0635, 0.0700, 0.0781], [0.125, 0.060], 0.119),
    u("#1", 0.073, [64.0, 72.0, 0.0], [("#53", 0.0595), ("#53", 0.0595), NO], [0.0760, 0.0810, 0.0938], [0.156, 0.073], 0.146),
    u("#2", 0.086, [56.0, 64.0, 0.0], [("#50", 0.0700), ("#50", 0.0700), NO], [0.0890, 0.0960, 0.1094], [0.188, 0.086], 0.172),
    u("#3", 0.099, [48.0, 56.0, 0.0], [("#47", 0.0785), ("#45", 0.0820), NO], [0.1040, 0.1100, 0.1250], [0.219, 0.099], 0.199),
    u("#4", 0.112, [40.0, 48.0, 0.0], [("#43", 0.089), ("#42", 0.0935), NO], [0.116, 0.1285, 0.140], [0.218, 0.112], 0.225),
    u("#5", 0.125, [40.0, 44.0, 0.0], [("#38", 0.1015), ("#37", 0.1040), NO], [0.1285, 0.1360, 0.1562], [0.250, 0.125], 0.252),
    u("#6", 0.138, [32.0, 40.0, 0.0], [("#36", 0.1065), ("#33", 0.1130), NO], [0.144, 0.1495, 0.1695], [0.250, 0.138], 0.279),
    u("#8", 0.164, [32.0, 36.0, 0.0], [("#29", 0.136), ("#29", 0.136), NO], [0.1695, 0.177, 0.191], [0.3125, 0.164], 0.332),
    u("#10", 0.190, [24.0, 32.0, 0.0], [("#25", 0.1495), ("#21", 0.1590), NO], [0.196, 0.201, 0.2188], [0.375, 0.190], 0.385),
    u("#12", 0.216, [24.0, 28.0, 32.0], [("#16", 0.1770), ("#14", 0.1820), ("#13", 0.1850)], [0.2210, 0.2280, 0.2500], [0.0, 0.0], 0.438),
    u("1/4", 0.250, [20.0, 28.0, 32.0], [("#7", 0.201), ("#3", 0.2130), ("7/32", 0.2188)], [0.257, 0.266, 0.281], [0.4375, 0.250], 0.507),
    u("5/16", 0.3125, [18.0, 24.0, 32.0], [("F", 0.257), ("I", 0.2720), ("9/32", 0.2812)], [0.323, 0.332, 0.344], [0.5625, 0.3125], 0.635),
    u("3/8", 0.375, [16.0, 24.0, 32.0], [("5/16", 0.3125), ("Q", 0.3320), ("11/32", 0.3438)], [0.386, 0.397, 0.4219], [0.625, 0.375], 0.762),
    u("7/16", 0.4375, [14.0, 20.0, 28.0], [("U", 0.3680), ("25/64", 0.3906), ("Y", 0.4040)], [0.4531, 0.4688, 0.5000], [0.719, 0.4375], 0.812),
    u("1/2", 0.500, [13.0, 20.0, 28.0], [("27/64", 0.4219), ("29/64", 0.4531), ("15/32", 0.4688)], [0.5156, 0.5312, 0.5625], [0.8125, 0.500], 1.016),
    u("9/16", 0.5625, [12.0, 18.0, 24.0], [("31/64", 0.4844), ("33/64", 0.5156), ("33/64", 0.5156)], [0.5781, 0.5938, 0.6250], [0.0, 0.0], 1.143),
    u("5/8", 0.625, [11.0, 18.0, 24.0], [("17/32", 0.5312), ("37/64", 0.5781), ("37/64", 0.5781)], [0.6406, 0.6562, 0.6875], [1.000, 0.625], 1.270),
    u("3/4", 0.750, [10.0, 16.0, 20.0], [("21/32", 0.6562), ("11/16", 0.6875), ("45/64", 0.7031)], [0.7656, 0.7812, 0.8125], [1.1875, 0.750], 1.524),
    u("7/8", 0.875, [9.0, 14.0, 20.0], [("49/64", 0.7656), ("13/16", 0.8125), ("53/64", 0.8281)], [0.8906, 0.9062, 0.9375], [1.375, 0.875], 1.778),
    u("1", 1.000, [8.0, 12.0, 20.0], [("7/8", 0.8750), ("59/64", 0.9219), ("61/64", 0.9531)], [1.0156, 1.0312, 1.0625], [1.625, 1.000], 2.032),
    u("1-1/8", 1.125, [7.0, 12.0, 18.0], [("63/64", 0.9844), ("1-3/64", 1.0469), ("1-5/64", 1.0781)], [1.1406, 1.1562, 1.1875], [1.8125, 1.125], 2.286),
    u("1-1/4", 1.250, [7.0, 12.0, 18.0], [("1-7/64", 1.1094), ("1-11/64", 1.1719), ("1-3/16", 1.1875)], [1.2656, 1.2812, 1.3125], [2.000, 1.250], 2.540),
    u("1-3/8", 1.375, [6.0, 12.0, 18.0], [("1-7/32", 1.2188), ("1-19/64", 1.2969), ("1-5/16", 1.3125)], [1.3906, 1.4062, 1.4375], [0.0, 0.0], 2.794),
    u("1-1/2", 1.500, [6.0, 12.0, 18.0], [("1-11/32", 1.3438), ("1-27/64", 1.4219), ("1-7/16", 1.4375)], [1.5156, 1.5312, 1.5625], [2.375, 1.500], 3.048),
];

pub fn row(size: &str) -> Option<&'static UnifiedRow> {
    let s = normalize_size(size);
    UNIFIED.iter().find(|r| r.size == s)
}

/// `10` → `#10`, `1 1/4` → `1-1/4`, `0.25` → `1/4`.
pub fn normalize_size(raw: &str) -> String {
    let s = raw.trim().replace(' ', "-");
    if let Ok(v) = s.parse::<f64>() {
        // A bare integer up to 12 is a number size (#10), except 1 (the
        // 1-inch size needs its "1-8" spelling and is handled by the caller).
        if v.fract() == 0.0 && (0.0..=12.0).contains(&v) && v != 1.0 {
            return format!("#{}", v as u32);
        }
        if let Some(r) = UNIFIED
            .iter()
            .find(|r| (r.d_in - v).abs() < 1e-6 && !r.size.starts_with('#'))
        {
            return r.size.to_string();
        }
    }
    s
}
