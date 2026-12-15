//! Feeds and speeds: spindle speed from cutting speed, feed from chip load,
//! with radial chip thinning for light stepovers (adaptive clearing).

use crate::tool::{Tool, ToolKind};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize)]
pub struct Material {
    pub id: &'static str,
    pub name: &'static str,
    /// Cutting speed, m/min, for carbide and HSS tools.
    pub vc_carbide: f64,
    pub vc_hss: f64,
    /// Chip load per tooth as a fraction of the tool diameter (mills).
    pub fz_per_d: f64,
    /// Feed per revolution as a fraction of the diameter (drills).
    pub fr_per_d: f64,
    /// Axial depth for adaptive clearing, in diameters.
    pub adaptive_ap: f64,
    /// Radial stepover for adaptive clearing, in diameters.
    pub adaptive_ae: f64,
    /// Axial depth for full-width (slotting, pocketing) cuts, in diameters.
    pub slot_ap: f64,
}

pub const MATERIALS: &[Material] = &[
    Material {
        id: "aluminium-6061",
        name: "Aluminium 6061-T6",
        vc_carbide: 250.0,
        vc_hss: 80.0,
        fz_per_d: 0.008,
        fr_per_d: 0.02,
        adaptive_ap: 1.5,
        adaptive_ae: 0.1,
        slot_ap: 0.3,
    },
    Material {
        id: "aluminium-7075",
        name: "Aluminium 7075-T6",
        vc_carbide: 220.0,
        vc_hss: 70.0,
        fz_per_d: 0.007,
        fr_per_d: 0.018,
        adaptive_ap: 1.5,
        adaptive_ae: 0.1,
        slot_ap: 0.25,
    },
    Material {
        id: "steel-1018",
        name: "Mild steel 1018",
        vc_carbide: 120.0,
        vc_hss: 30.0,
        fz_per_d: 0.005,
        fr_per_d: 0.015,
        adaptive_ap: 1.5,
        adaptive_ae: 0.08,
        slot_ap: 0.15,
    },
    Material {
        id: "stainless-304",
        name: "Stainless steel 304",
        vc_carbide: 80.0,
        vc_hss: 15.0,
        fz_per_d: 0.004,
        fr_per_d: 0.012,
        adaptive_ap: 1.0,
        adaptive_ae: 0.07,
        slot_ap: 0.1,
    },
    Material {
        id: "brass",
        name: "Brass C360",
        vc_carbide: 200.0,
        vc_hss: 90.0,
        fz_per_d: 0.008,
        fr_per_d: 0.02,
        adaptive_ap: 1.5,
        adaptive_ae: 0.12,
        slot_ap: 0.3,
    },
    Material {
        id: "plywood",
        name: "Plywood (birch)",
        vc_carbide: 500.0,
        vc_hss: 300.0,
        fz_per_d: 0.025,
        fr_per_d: 0.04,
        adaptive_ap: 1.0,
        adaptive_ae: 0.25,
        slot_ap: 0.5,
    },
    Material {
        id: "mdf",
        name: "MDF",
        vc_carbide: 500.0,
        vc_hss: 300.0,
        fz_per_d: 0.03,
        fr_per_d: 0.05,
        adaptive_ap: 1.5,
        adaptive_ae: 0.3,
        slot_ap: 0.6,
    },
    Material {
        id: "hardwood",
        name: "Hardwood (oak, maple)",
        vc_carbide: 450.0,
        vc_hss: 250.0,
        fz_per_d: 0.02,
        fr_per_d: 0.04,
        adaptive_ap: 1.0,
        adaptive_ae: 0.2,
        slot_ap: 0.4,
    },
    Material {
        id: "acrylic",
        name: "Acrylic (cast PMMA)",
        vc_carbide: 300.0,
        vc_hss: 150.0,
        fz_per_d: 0.015,
        fr_per_d: 0.03,
        adaptive_ap: 1.0,
        adaptive_ae: 0.2,
        slot_ap: 0.4,
    },
    Material {
        id: "hdpe",
        name: "HDPE",
        vc_carbide: 350.0,
        vc_hss: 200.0,
        fz_per_d: 0.025,
        fr_per_d: 0.04,
        adaptive_ap: 1.5,
        adaptive_ae: 0.25,
        slot_ap: 0.5,
    },
    Material {
        id: "pom",
        name: "Acetal (POM, Delrin)",
        vc_carbide: 300.0,
        vc_hss: 180.0,
        fz_per_d: 0.02,
        fr_per_d: 0.035,
        adaptive_ap: 1.5,
        adaptive_ae: 0.2,
        slot_ap: 0.5,
    },
];

pub fn material(id: &str) -> Option<&'static Material> {
    MATERIALS.iter().find(|m| m.id == id)
}

#[derive(Debug, Clone, Deserialize)]
pub struct FeedsInput {
    pub material: String,
    pub tool: Tool,
    /// Radial engagement (mm); 0 = full width.
    #[serde(default)]
    pub stepover: f64,
    #[serde(default = "d_max_rpm")]
    pub max_rpm: f64,
    #[serde(default)]
    pub min_rpm: f64,
    /// Machine feed limit, mm/min.
    #[serde(default = "d_max_feed")]
    pub max_feed: f64,
    /// When true and `stepover == 0`, compute adaptive clearing depths and
    /// chip-thinned feeds instead of full-width slotting defaults.
    #[serde(default)]
    pub adaptive: bool,
}
fn d_max_rpm() -> f64 {
    24000.0
}
fn d_max_feed() -> f64 {
    5000.0
}

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Feeds {
    pub rpm: f64,
    /// Cutting feed, mm/min.
    pub feed: f64,
    pub plunge_feed: f64,
    /// Chip load per tooth used (mm), after chip thinning.
    pub chip_load: f64,
    /// Cutting speed actually reached (m/min), lower when the spindle limit binds.
    pub surface_speed: f64,
    /// Suggested depths for this material and tool (mm).
    pub stepdown: f64,
    pub stepover: f64,
    pub note: String,
}

/// Radial chip thinning: at stepover `ae` below half the diameter the chip is
/// thinner than the feed per tooth, so the feed can rise to keep it.
pub fn chip_thinning(d: f64, ae: f64) -> f64 {
    if ae <= 0.0 || ae >= d * 0.5 {
        return 1.0;
    }
    (d / (2.0 * (d * ae - ae * ae).sqrt())).min(3.0)
}

pub fn calculate(i: &FeedsInput) -> Option<Feeds> {
    let m = material(&i.material)?;
    let d = i.tool.diameter.max(0.1);
    let hss = i.tool.material.eq_ignore_ascii_case("hss");
    let vc = if hss { m.vc_hss } else { m.vc_carbide };
    let ideal = vc * 1000.0 / (std::f64::consts::PI * d);
    let rpm = ideal.min(i.max_rpm).max(i.min_rpm).round();
    let flutes = f64::from(i.tool.flutes.max(1));
    let (feed, chip_load, stepdown, stepover, note);
    if matches!(i.tool.kind, ToolKind::Drill | ToolKind::Spot) {
        let fr = m.fr_per_d * d;
        chip_load = fr / 2.0;
        feed = rpm * fr;
        stepdown = d;
        stepover = 0.0;
        note = format!(
            "{} with a {}: feed per revolution {} mm",
            m.name,
            i.tool.kind.label().to_lowercase(),
            crate::tool::trim(fr)
        );
    } else {
        let ae = if i.stepover > 0.0 {
            i.stepover
        } else if i.adaptive {
            m.adaptive_ae * d
        } else {
            d
        };
        let thin = chip_thinning(d, ae);
        chip_load = m.fz_per_d * d * thin;
        feed = rpm * flutes * chip_load;
        stepdown = if ae < d * 0.5 {
            m.adaptive_ap * d
        } else {
            m.slot_ap * d
        };
        stepover = if i.stepover > 0.0 {
            i.stepover
        } else {
            m.adaptive_ae * d
        };
        note = if thin > 1.01 {
            format!(
                "Chip thinning ×{:.2} at {} mm stepover",
                thin,
                crate::tool::trim(ae)
            )
        } else {
            String::new()
        };
    }
    let feed = feed.min(i.max_feed).round();
    let surface_speed = rpm * std::f64::consts::PI * d / 1000.0;
    Some(Feeds {
        rpm,
        feed,
        plunge_feed: (feed * 0.35).round().max(1.0),
        chip_load,
        surface_speed,
        stepdown: stepdown.min(i.tool.flute()),
        stepover,
        note,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aluminium_6mm_carbide() {
        let tool = crate::tool::starter_library().remove(0).1;
        let f = calculate(&FeedsInput {
            material: "aluminium-6061".into(),
            tool,
            stepover: 0.6,
            max_rpm: 24000.0,
            min_rpm: 0.0,
            max_feed: 5000.0,
            adaptive: false,
        })
        .expect("known");
        assert_eq!(f.rpm, 13263.0);
        // 0.048 mm/tooth thinned at 10% stepover: about 1.67×.
        assert!(f.chip_load > 0.07 && f.chip_load < 0.09, "{}", f.chip_load);
        assert!(f.feed <= 5000.0);
    }
}
