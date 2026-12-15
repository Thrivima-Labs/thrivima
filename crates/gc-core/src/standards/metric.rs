//! ISO metric screw threads and the hole and head sizes that go with them.
//! Millimetres.
//!
//! - Sizes and pitches: ISO 261 (general plan, M1–M64; coarse pitch first,
//!   then the fine pitches) as selected by ISO 262 for screws, bolts and nuts.
//!   Second-choice sizes M3.5, M7, M9, M14, M18, M22, M27, M33, M39, M45, M52 and
//!   M60 are included; third-choice sizes are not.
//! - Tap drills: ISO 2306 / common workshop practice for the coarse pitch
//!   (about d − P, rounded to a stock drill); a fine pitch drills d − P rounded
//!   to 0.05 mm.
//! - Clearance holes: ISO 273 fine / medium / coarse (close / normal / loose).
//!   M7 and M9 are not in ISO 273: their rows are interpolated between M6/M8 and M8/M10.
//! - Counterbores for ISO 4762 socket head cap screws: DIN 974-1 row 1
//!   (head diameter dk max plus clearance; depth k + clearance). Sizes outside
//!   ISO 4762 have none.
//! - Countersinks for ISO 10642 (90°): the theoretical maximum head diameter
//!   dk. ISO 10642 covers M3–M20; the M2, M2.5 and M24 rows are extrapolated
//!   and were in GraphiCAD's table before R8, so they stay.
//! - Counterbores for ISO 7380-1 button head screws: dk max + 0.8 mm rounded
//!   up to 0.5 mm; depth k max + 0.4 mm.
//! - ISO 4032 hex nuts: width across flats s, across corners e min, height m.

/// One ISO 261 size. Zero means "the standard has no value for this size".
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MetricRow {
    pub size: &'static str,
    pub d: f64,
    pub coarse: f64,
    pub fine: &'static [f64],
    pub tap_coarse: f64,
    /// ISO 273 fine, medium, coarse.
    pub clearance: [f64; 3],
    /// ISO 4762 counterbore diameter and depth.
    pub cbore_4762: [f64; 2],
    /// ISO 10642 countersink diameter (90°).
    pub csink_10642: f64,
    /// ISO 7380-1 counterbore diameter and depth.
    pub cbore_7380: [f64; 2],
    /// ISO 4032 nut: s, e, m.
    pub nut_4032: [f64; 3],
}

#[allow(clippy::too_many_arguments)]
const fn m(
    size: &'static str,
    d: f64,
    coarse: f64,
    fine: &'static [f64],
    tap_coarse: f64,
    clearance: [f64; 3],
    cbore_4762: [f64; 2],
    csink_10642: f64,
    cbore_7380: [f64; 2],
    nut_4032: [f64; 3],
) -> MetricRow {
    MetricRow {
        size,
        d,
        coarse,
        fine,
        tap_coarse,
        clearance,
        cbore_4762,
        csink_10642,
        cbore_7380,
        nut_4032,
    }
}

const N: [f64; 2] = [0.0, 0.0];
const NN: [f64; 3] = [0.0, 0.0, 0.0];

#[rustfmt::skip]
pub const METRIC: &[MetricRow] = &[
    m("M1",   1.0,  0.25, &[0.2],              0.75, [1.1, 1.2, 1.3],    N,             0.0,   N,           NN),
    m("M1.2", 1.2,  0.25, &[0.2],              0.95, [1.3, 1.4, 1.5],    N,             0.0,   N,           NN),
    m("M1.4", 1.4,  0.3,  &[0.2],              1.1,  [1.5, 1.6, 1.8],    N,             0.0,   N,           NN),
    m("M1.6", 1.6,  0.35, &[0.2],              1.25, [1.7, 1.8, 2.0],    [3.5, 1.8],    0.0,   N,           [3.2, 3.41, 1.3]),
    m("M2",   2.0,  0.4,  &[0.25],             1.6,  [2.2, 2.4, 2.6],    [4.4, 2.2],    4.4,   N,           [4.0, 4.32, 1.6]),
    m("M2.5", 2.5,  0.45, &[0.35],             2.05, [2.7, 2.9, 3.1],    [5.5, 2.7],    5.5,   N,           [5.0, 5.45, 2.0]),
    m("M3",   3.0,  0.5,  &[0.35],             2.5,  [3.2, 3.4, 3.6],    [6.5, 3.3],    6.72,  [6.5, 2.1],  [5.5, 6.01, 2.4]),
    m("M3.5", 3.5,  0.6,  &[0.35],             2.9,  [3.7, 3.9, 4.2],    N,             0.0,   N,           [6.0, 6.58, 2.8]),
    m("M4",   4.0,  0.7,  &[0.5],              3.3,  [4.3, 4.5, 4.8],    [8.0, 4.4],    8.96,  [8.5, 2.6],  [7.0, 7.66, 3.2]),
    m("M5",   5.0,  0.8,  &[0.5],              4.2,  [5.3, 5.5, 5.8],    [10.0, 5.4],   11.2,  [10.5, 3.2], [8.0, 8.79, 4.7]),
    m("M6",   6.0,  1.0,  &[0.75],             5.0,  [6.4, 6.6, 7.0],    [11.0, 6.5],   13.44, [11.5, 3.7], [10.0, 11.05, 5.2]),
    m("M7",   7.0,  1.0,  &[0.75],             6.0,  [7.4, 7.6, 8.0],    N,             0.0,   N,           NN),
    m("M8",   8.0,  1.25, &[1.0, 0.75],        6.8,  [8.4, 9.0, 10.0],   [14.0, 8.6],   17.92, [15.0, 4.8], [13.0, 14.38, 6.8]),
    m("M9",   9.0,  1.25, &[1.0, 0.75],        7.8,  [9.5, 10.0, 11.0],  N,             0.0,   N,           NN),
    m("M10",  10.0, 1.5,  &[1.25, 1.0, 0.75],  8.5,  [10.5, 11.0, 12.0], [17.5, 10.8],  22.4,  [18.5, 5.9], [16.0, 17.77, 8.4]),
    m("M12",  12.0, 1.75, &[1.5, 1.25, 1.0],   10.2, [13.0, 13.5, 14.5], [20.0, 13.0],  26.88, [22.0, 7.0], [18.0, 20.03, 10.8]),
    m("M14",  14.0, 2.0,  &[1.5, 1.25, 1.0],   12.0, [15.0, 15.5, 16.5], [24.0, 15.0],  30.8,  N,           [21.0, 23.36, 12.8]),
    m("M16",  16.0, 2.0,  &[1.5, 1.0],         14.0, [17.0, 17.5, 18.5], [26.0, 17.5],  33.6,  [29.0, 9.2], [24.0, 26.75, 14.8]),
    m("M18",  18.0, 2.5,  &[2.0, 1.5, 1.0],    15.5, [19.0, 20.0, 21.0], N,             0.0,   N,           [27.0, 29.56, 15.8]),
    m("M20",  20.0, 2.5,  &[2.0, 1.5, 1.0],    17.5, [21.0, 22.0, 24.0], [33.0, 21.5],  40.32, N,           [30.0, 32.95, 18.0]),
    m("M22",  22.0, 2.5,  &[2.0, 1.5, 1.0],    19.5, [23.0, 24.0, 26.0], N,             0.0,   N,           [34.0, 37.29, 19.4]),
    m("M24",  24.0, 3.0,  &[2.0, 1.5, 1.0],    21.0, [25.0, 26.0, 28.0], [40.0, 25.5],  48.0,  N,           [36.0, 39.55, 21.5]),
    m("M27",  27.0, 3.0,  &[2.0, 1.5, 1.0],    24.0, [28.0, 30.0, 32.0], N,             0.0,   N,           [41.0, 45.2, 23.8]),
    m("M30",  30.0, 3.5,  &[3.0, 2.0, 1.5, 1.0], 26.5, [31.0, 33.0, 35.0], [50.0, 32.0], 0.0,  N,           [46.0, 50.85, 25.6]),
    m("M33",  33.0, 3.5,  &[3.0, 2.0, 1.5],    29.5, [34.0, 36.0, 38.0], N,             0.0,   N,           [50.0, 55.37, 28.7]),
    m("M36",  36.0, 4.0,  &[3.0, 2.0, 1.5],    32.0, [37.0, 39.0, 42.0], [58.0, 38.0],  0.0,   N,           [55.0, 60.79, 31.0]),
    m("M39",  39.0, 4.0,  &[3.0, 2.0, 1.5],    35.0, [40.0, 42.0, 45.0], N,             0.0,   N,           [60.0, 66.44, 33.4]),
    m("M42",  42.0, 4.5,  &[4.0, 3.0, 2.0, 1.5], 37.5, [43.0, 45.0, 48.0], [69.0, 44.0], 0.0,  N,           [65.0, 71.3, 34.0]),
    m("M45",  45.0, 4.5,  &[4.0, 3.0, 2.0, 1.5], 40.5, [46.0, 48.0, 52.0], N,           0.0,   N,           [70.0, 76.95, 36.0]),
    m("M48",  48.0, 5.0,  &[4.0, 3.0, 2.0, 1.5], 43.0, [50.0, 52.0, 56.0], [78.0, 50.0], 0.0,  N,           [75.0, 82.6, 38.0]),
    m("M52",  52.0, 5.0,  &[4.0, 3.0, 2.0, 1.5], 47.0, [54.0, 56.0, 62.0], N,           0.0,   N,           [80.0, 88.25, 42.0]),
    m("M56",  56.0, 5.5,  &[4.0, 3.0, 2.0, 1.5], 50.5, [58.0, 62.0, 66.0], [93.0, 58.0], 0.0,  N,           [85.0, 93.56, 45.0]),
    m("M60",  60.0, 5.5,  &[4.0, 3.0, 2.0, 1.5], 54.5, [62.0, 66.0, 70.0], N,           0.0,   N,           [90.0, 99.21, 48.0]),
    m("M64",  64.0, 6.0,  &[4.0, 3.0, 2.0, 1.5], 58.0, [66.0, 70.0, 74.0], [106.0, 66.0], 0.0, N,           [95.0, 104.86, 51.0]),
];

pub fn row(d: f64) -> Option<&'static MetricRow> {
    METRIC.iter().find(|r| (r.d - d).abs() < 1e-6)
}

/// Every ISO 261 pitch of a size, coarse first.
pub fn pitches(r: &MetricRow) -> Vec<f64> {
    std::iter::once(r.coarse)
        .chain(r.fine.iter().copied())
        .collect()
}

/// Tap drill for a pitch: the table value for the coarse pitch, else d − P
/// rounded to 0.05 mm.
pub fn tap_drill(r: &MetricRow, pitch: f64) -> f64 {
    if (pitch - r.coarse).abs() < 1e-9 {
        r.tap_coarse
    } else {
        ((r.d - pitch) * 20.0).round() / 20.0
    }
}

// ISO 965-1 tolerances, micrometres. Grade 6 by the standard's formulae; the
// other grades scale by its factors (4: 0.63, 5: 0.8, 7: 1.25, 8: 1.6; 3 and 9
// for external pitch diameters: 0.5 and 2.0).

fn grade_factor(g: u8) -> f64 {
    match g {
        3 => 0.5,
        4 => 0.63,
        5 => 0.8,
        7 => 1.25,
        8 => 1.6,
        9 => 2.0,
        _ => 1.0,
    }
}

/// TD1, the internal minor diameter tolerance (mm).
pub fn td1(pitch: f64, grade: u8) -> f64 {
    let um = if pitch < 1.0 {
        433.0 * pitch - 190.0 * pitch.powf(1.22)
    } else {
        230.0 * pitch.powf(0.7)
    };
    um * grade_factor(grade) / 1000.0
}

/// Fundamental deviation of a tolerance position (mm): EI for G/H, es for
/// e/f/g/h (negative).
pub fn deviation(pos: char, pitch: f64) -> f64 {
    let um = match pos {
        'G' => 15.0 + 11.0 * pitch,
        'e' => -(50.0 + 11.0 * pitch),
        'f' => -(30.0 + 11.0 * pitch),
        'g' => -(15.0 + 11.0 * pitch),
        _ => 0.0,
    };
    um / 1000.0
}
