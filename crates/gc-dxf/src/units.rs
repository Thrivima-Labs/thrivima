//! `$INSUNITS`: the drawing unit, and its length in millimetres.

use serde::Serialize;

/// A drawing unit: the `$INSUNITS` code, a short name and its size in mm.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Unit {
    pub code: i64,
    pub name: &'static str,
    pub mm: f64,
}

/// (code, short name, mm, other names accepted as an override).
const TABLE: &[(i64, &str, f64, &[&str])] = &[
    (1, "in", 25.4, &["inch", "inches", "\""]),
    (2, "ft", 304.8, &["foot", "feet", "'"]),
    (3, "mi", 1_609_344.0, &["mile", "miles"]),
    (
        4,
        "mm",
        1.0,
        &["millimeter", "millimeters", "millimetre", "millimetres"],
    ),
    (
        5,
        "cm",
        10.0,
        &["centimeter", "centimeters", "centimetre", "centimetres"],
    ),
    (6, "m", 1000.0, &["meter", "meters", "metre", "metres"]),
    (
        7,
        "km",
        1.0e6,
        &["kilometer", "kilometers", "kilometre", "kilometres"],
    ),
    (8, "µin", 25.4e-6, &["uin", "microinch", "microinches"]),
    (9, "mil", 0.0254, &["mils", "thou"]),
    (10, "yd", 914.4, &["yard", "yards"]),
    (11, "Å", 1.0e-7, &["angstrom", "angstroms"]),
    (
        12,
        "nm",
        1.0e-6,
        &["nanometer", "nanometers", "nanometre", "nanometres"],
    ),
    (
        13,
        "µm",
        1.0e-3,
        &[
            "um",
            "micron",
            "microns",
            "micrometer",
            "micrometers",
            "micrometre",
            "micrometres",
        ],
    ),
    (
        14,
        "dm",
        100.0,
        &["decimeter", "decimeters", "decimetre", "decimetres"],
    ),
    (
        15,
        "dam",
        1.0e4,
        &["decameter", "decameters", "decametre", "decametres"],
    ),
    (
        16,
        "hm",
        1.0e5,
        &["hectometer", "hectometers", "hectometre", "hectometres"],
    ),
    (
        17,
        "Gm",
        1.0e12,
        &["gigameter", "gigameters", "gigametre", "gigametres"],
    ),
    (18, "AU", 1.495_978_707e14, &["au"]),
    (
        19,
        "ly",
        9.460_730_472_580_8e18,
        &["light year", "light years"],
    ),
    (20, "pc", 3.085_677_581_491_367e19, &["parsec", "parsecs"]),
    // US survey units: 1 m = 39.37 in exactly.
    (
        21,
        "US survey ft",
        1200.0 / 3937.0 * 1000.0,
        &["us survey foot", "us survey feet", "usft"],
    ),
    (
        22,
        "US survey in",
        100.0 / 3937.0 * 1000.0,
        &["us survey inch", "us survey inches"],
    ),
    (
        23,
        "US survey yd",
        3600.0 / 3937.0 * 1000.0,
        &["us survey yard", "us survey yards"],
    ),
    (
        24,
        "US survey mi",
        6_336_000.0 / 3937.0 * 1000.0,
        &["us survey mile", "us survey miles"],
    ),
];

impl Unit {
    pub const MM: Unit = Unit {
        code: 4,
        name: "mm",
        mm: 1.0,
    };

    /// The unit of an `$INSUNITS` code; None for 0 (unitless) and unknown codes.
    pub fn from_code(code: i64) -> Option<Unit> {
        TABLE.iter().find(|u| u.0 == code).map(|u| Unit {
            code: u.0,
            name: u.1,
            mm: u.2,
        })
    }

    /// A unit by name ("in", "inch", "mm", "µm", …), case-insensitive.
    pub fn from_name(s: &str) -> Option<Unit> {
        let s = s.trim();
        let lower = s.to_lowercase();
        TABLE
            .iter()
            .find(|u| u.1 == s || u.1.to_lowercase() == lower || u.3.contains(&lower.as_str()))
            .map(|u| Unit {
                code: u.0,
                name: u.1,
                mm: u.2,
            })
    }

    /// Every unit name an override may use (for error messages).
    pub fn names() -> impl Iterator<Item = &'static str> {
        TABLE.iter().map(|u| u.1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn codes_and_names() {
        assert_eq!(Unit::from_code(1).unwrap().mm, 25.4);
        assert_eq!(Unit::from_code(4).unwrap(), Unit::MM);
        assert_eq!(Unit::from_code(13).unwrap().name, "µm");
        assert!(Unit::from_code(0).is_none());
        assert!(Unit::from_code(99).is_none());
        assert_eq!(Unit::from_name("Inches").unwrap().code, 1);
        assert_eq!(Unit::from_name("um").unwrap().code, 13);
        assert_eq!(Unit::from_name("M").unwrap().code, 6);
        assert!((Unit::from_code(21).unwrap().mm - 304.800_609_6).abs() < 1e-6);
    }
}
