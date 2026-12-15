//! Sheet-metal gauge tables (R7-B): thickness, default inner bend radius and
//! K-factor per material and gauge, for air bending with a standard V-die.
//!
//! Thicknesses are the published gauge sizes (Manufacturers' Standard Gauge
//! for carbon steel, Brown & Sharpe for aluminium, the stainless gauge for
//! 304); the radius is the usual minimum inside radius for each, and the
//! K-factor a typical air-bending value. They are starting points: a shop's
//! own table goes in the sheet rules as a K-factor, bend allowance or bend
//! deduction.

use serde::Serialize;

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Gauge {
    pub material: &'static str,
    pub gauge: &'static str,
    pub thickness: f64,
    pub bend_radius: f64,
    pub k_factor: f64,
}

/// Materials with tables: (id, label, K-factor).
pub const MATERIALS: &[(&str, &str, f64)] = &[
    ("mild_steel", "Mild steel (MSG)", 0.44),
    ("aluminium_5052", "Aluminium 5052-H32", 0.43),
    ("stainless_304", "Stainless steel 304", 0.45),
];

/// Gauges: (gauge, thickness mm) per material, radius as a multiple of t.
const STEEL: &[(&str, f64)] = &[
    ("10", 3.416),
    ("11", 3.038),
    ("12", 2.657),
    ("13", 2.278),
    ("14", 1.897),
    ("16", 1.519),
    ("18", 1.214),
    ("20", 0.912),
    ("22", 0.759),
    ("24", 0.607),
];
const ALUMINIUM: &[(&str, f64)] = &[
    ("10", 2.588),
    ("11", 2.304),
    ("12", 2.052),
    ("13", 1.829),
    ("14", 1.628),
    ("16", 1.290),
    ("18", 1.024),
    ("20", 0.813),
    ("22", 0.643),
    ("24", 0.511),
];
const STAINLESS: &[(&str, f64)] = &[
    ("10", 3.571),
    ("11", 3.175),
    ("12", 2.778),
    ("13", 2.381),
    ("14", 1.984),
    ("16", 1.587),
    ("18", 1.270),
    ("20", 0.953),
    ("22", 0.794),
    ("24", 0.635),
];

/// (gauges, radius as a multiple of t, K).
type Table = (&'static [(&'static str, f64)], f64, f64);

fn table(material: &str) -> Option<Table> {
    // (gauges, radius / t, K)
    match material {
        "mild_steel" => Some((STEEL, 1.0, 0.44)),
        "aluminium_5052" => Some((ALUMINIUM, 1.0, 0.43)),
        "stainless_304" => Some((STAINLESS, 1.5, 0.45)),
        _ => None,
    }
}

/// The gauge entry, or why there is none.
pub fn lookup(material: &str, gauge: &str) -> Result<Gauge, String> {
    let (rows, rk, k) = table(material).ok_or_else(|| {
        format!(
            "no gauge table for material `{material}`; tables exist for {}",
            MATERIALS.iter().map(|m| m.0).collect::<Vec<_>>().join(", ")
        )
    })?;
    let g = gauge.trim().trim_end_matches("ga").trim();
    let &(name, t) = rows.iter().find(|(n, _)| *n == g).ok_or_else(|| {
        format!(
            "{material} has no gauge `{gauge}`; pick one of {}",
            rows.iter().map(|r| r.0).collect::<Vec<_>>().join(", ")
        )
    })?;
    let mat = MATERIALS
        .iter()
        .find(|m| m.0 == material)
        .map(|m| m.0)
        .unwrap_or("custom");
    Ok(Gauge {
        material: mat,
        gauge: name,
        thickness: t,
        bend_radius: (t * rk * 1000.0).round() / 1000.0,
        k_factor: k,
    })
}

/// Every table row, for `sheet_metal_info` and the dialog.
pub fn all() -> Vec<Gauge> {
    MATERIALS
        .iter()
        .flat_map(|(m, _, _)| {
            let (rows, _, _) = table(m).expect("material has a table");
            rows.iter().filter_map(move |(g, _)| lookup(m, g).ok())
        })
        .collect()
}

/// The K-factor a material has without a gauge.
pub fn material_k(material: &str) -> Option<f64> {
    MATERIALS.iter().find(|m| m.0 == material).map(|m| m.2)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn looks_up_gauges() {
        let g = lookup("mild_steel", "14").unwrap();
        assert!((g.thickness - 1.897).abs() < 1e-9 && (g.k_factor - 0.44).abs() < 1e-9);
        assert_eq!(lookup("aluminium_5052", "16 ga").unwrap().thickness, 1.290);
        assert!(lookup("stainless_304", "9").unwrap_err().contains("10, 11"));
        assert!(lookup("copper", "10").is_err());
        assert_eq!(all().len(), 30);
    }

    /// ai-core lists the same table for agents (sheet_metal_info gauges: true).
    #[test]
    fn ai_core_mirrors_the_table() {
        let ts = include_str!("../../../../../packages/ai-core/src/sheetMetal.ts");
        for g in all() {
            let row = format!(
                "[\"{}\", \"{}\", {}, {}, {}]",
                g.material, g.gauge, g.thickness, g.bend_radius, g.k_factor
            );
            assert!(
                ts.contains(&row),
                "packages/ai-core/src/sheetMetal.ts SHEET_GAUGES lacks {row}"
            );
        }
    }
}
