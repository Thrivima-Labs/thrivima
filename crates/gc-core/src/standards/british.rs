//! British Association (BA, BS 93) and British Standard Fine (BSF, BS 84)
//! screw threads. Lengths in millimetres unless a field says inches.
//!
//! - BA (BS 93:1951): 47.5° flank angle, thread depth h = 0.6 P (`minor = d − 1.2 P`).
//!   Accepted spellings: `4BA`, `BA8`, `BA-8`, `8 BA`, `10BA`.
//! - BSF (BS 84:2007): 55° Whitworth form (`minor = d − 1.280654 P`).
//!   Accepted spellings: `1/4 BSF`, `1/4-26 BSF`, `3/8-20 BSF`.

use super::unified::IN;

/// BA thread depth decrement on diameter: 2 × 0.6 P = 1.2 P (BS 93).
pub const BA_MINOR: f64 = 1.2;

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BaRow {
    pub size: &'static str,
    pub number: u8,
    pub major: f64,
    pub pitch: f64,
    pub tap_drill: f64,
    /// Close, normal, loose clearance holes (mm).
    pub clearance: [f64; 3],
}

#[rustfmt::skip]
pub const BA: &[BaRow] = &[
    BaRow { size: "0BA",  number: 0,  major: 6.00, pitch: 1.00, tap_drill: 4.90, clearance: [6.1, 6.3, 6.6] },
    BaRow { size: "1BA",  number: 1,  major: 5.30, pitch: 0.90, tap_drill: 4.30, clearance: [5.4, 5.6, 5.9] },
    BaRow { size: "2BA",  number: 2,  major: 4.70, pitch: 0.81, tap_drill: 3.85, clearance: [4.8, 5.0, 5.2] },
    BaRow { size: "3BA",  number: 3,  major: 4.10, pitch: 0.73, tap_drill: 3.30, clearance: [4.2, 4.4, 4.6] },
    BaRow { size: "4BA",  number: 4,  major: 3.60, pitch: 0.66, tap_drill: 2.90, clearance: [3.7, 3.9, 4.1] },
    BaRow { size: "5BA",  number: 5,  major: 3.20, pitch: 0.59, tap_drill: 2.60, clearance: [3.3, 3.5, 3.7] },
    BaRow { size: "6BA",  number: 6,  major: 2.80, pitch: 0.53, tap_drill: 2.20, clearance: [2.9, 3.1, 3.3] },
    BaRow { size: "7BA",  number: 7,  major: 2.50, pitch: 0.48, tap_drill: 2.00, clearance: [2.6, 2.8, 3.0] },
    BaRow { size: "8BA",  number: 8,  major: 2.20, pitch: 0.43, tap_drill: 1.80, clearance: [2.25, 2.4, 2.6] },
    BaRow { size: "9BA",  number: 9,  major: 1.90, pitch: 0.39, tap_drill: 1.50, clearance: [2.0, 2.15, 2.3] },
    BaRow { size: "10BA", number: 10, major: 1.70, pitch: 0.35, tap_drill: 1.35, clearance: [1.80, 1.95, 2.1] },
    BaRow { size: "11BA", number: 11, major: 1.50, pitch: 0.31, tap_drill: 1.20, clearance: [1.6, 1.7, 1.85] },
    BaRow { size: "12BA", number: 12, major: 1.30, pitch: 0.28, tap_drill: 1.05, clearance: [1.4, 1.5, 1.65] },
];

pub fn ba_row(n: u8) -> Option<&'static BaRow> {
    BA.iter().find(|r| r.number == n)
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BsfRow {
    pub size: &'static str,
    pub d_in: f64,
    pub tpi: f64,
    pub tap_drill: f64,
    /// Close, normal, loose clearance holes (mm).
    pub clearance: [f64; 3],
}

#[rustfmt::skip]
pub const BSF: &[BsfRow] = &[
    BsfRow { size: "3/16",  d_in: 0.1875, tpi: 32.0, tap_drill: 4.00, clearance: [4.9, 5.1, 5.3] },
    BsfRow { size: "7/32",  d_in: 0.21875, tpi: 28.0, tap_drill: 4.60, clearance: [5.7, 5.9, 6.2] },
    BsfRow { size: "1/4",   d_in: 0.2500, tpi: 26.0, tap_drill: 5.30, clearance: [6.5, 6.7, 7.1] },
    BsfRow { size: "9/32",  d_in: 0.28125, tpi: 26.0, tap_drill: 6.10, clearance: [7.3, 7.6, 8.0] },
    BsfRow { size: "5/16",  d_in: 0.3125, tpi: 22.0, tap_drill: 6.80, clearance: [8.1, 8.4, 8.8] },
    BsfRow { size: "3/8",   d_in: 0.3750, tpi: 20.0, tap_drill: 8.20, clearance: [9.7, 10.0, 10.5] },
    BsfRow { size: "7/16",  d_in: 0.4375, tpi: 18.0, tap_drill: 9.60, clearance: [11.3, 11.7, 12.2] },
    BsfRow { size: "1/2",   d_in: 0.5000, tpi: 16.0, tap_drill: 11.00, clearance: [12.9, 13.3, 14.0] },
    BsfRow { size: "9/16",  d_in: 0.5625, tpi: 16.0, tap_drill: 12.60, clearance: [14.5, 15.0, 15.7] },
    BsfRow { size: "5/8",   d_in: 0.6250, tpi: 14.0, tap_drill: 14.00, clearance: [16.2, 16.7, 17.5] },
    BsfRow { size: "3/4",   d_in: 0.7500, tpi: 12.0, tap_drill: 16.80, clearance: [19.4, 20.0, 21.0] },
    BsfRow { size: "7/8",   d_in: 0.8750, tpi: 11.0, tap_drill: 19.75, clearance: [22.6, 23.3, 24.5] },
    BsfRow { size: "1",     d_in: 1.0000, tpi: 10.0, tap_drill: 22.75, clearance: [25.8, 26.5, 27.8] },
];

pub fn bsf_row(size: &str) -> Option<&'static BsfRow> {
    let s = size.trim().replace(' ', "-").replace('"', "");
    BSF.iter().find(|r| r.size == s)
}

impl BsfRow {
    pub fn pitch_mm(&self) -> f64 {
        IN / self.tpi
    }
    pub fn major_mm(&self) -> f64 {
        self.d_in * IN
    }
}
