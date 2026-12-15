//! Cutting tools: geometry for toolpaths, simulation and collision checks,
//! plus the built-in starter library.

use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ToolKind {
    #[default]
    Flat,
    Ball,
    Bull,
    Chamfer,
    Drill,
    Spot,
}

impl ToolKind {
    pub fn label(self) -> &'static str {
        match self {
            ToolKind::Flat => "Flat end mill",
            ToolKind::Ball => "Ball end mill",
            ToolKind::Bull => "Bull-nose end mill",
            ToolKind::Chamfer => "Chamfer mill",
            ToolKind::Drill => "Drill",
            ToolKind::Spot => "Spot drill",
        }
    }
}

fn d_flutes() -> u32 {
    2
}
fn d_angle() -> f64 {
    90.0
}
fn d_material() -> String {
    "carbide".into()
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Tool {
    #[serde(default)]
    pub name: String,
    /// Pocket number in the machine's tool changer (`T` word).
    #[serde(default)]
    pub number: u32,
    #[serde(default)]
    pub kind: ToolKind,
    pub diameter: f64,
    /// Bull-nose corner radius.
    #[serde(default)]
    pub corner_radius: f64,
    /// Included tip angle in degrees (chamfer, drill and spot drill).
    #[serde(default = "d_angle")]
    pub tip_angle: f64,
    /// Flat at the tip of a chamfer mill.
    #[serde(default)]
    pub tip_diameter: f64,
    #[serde(default = "d_flutes")]
    pub flutes: u32,
    #[serde(default)]
    pub flute_length: f64,
    #[serde(default)]
    pub overall_length: f64,
    /// Length from the holder face to the tip.
    #[serde(default)]
    pub stickout: f64,
    #[serde(default)]
    pub shank_diameter: f64,
    #[serde(default)]
    pub holder_diameter: f64,
    #[serde(default)]
    pub holder_length: f64,
    /// "carbide" or "hss".
    #[serde(default = "d_material")]
    pub material: String,
    #[serde(default)]
    pub vendor: String,
}

impl Tool {
    pub fn radius(&self) -> f64 {
        self.diameter * 0.5
    }
    fn half_angle(&self) -> f64 {
        (self.tip_angle.clamp(10.0, 179.0) * 0.5).to_radians()
    }
    pub fn flute(&self) -> f64 {
        if self.flute_length > 0.0 {
            self.flute_length
        } else {
            self.diameter * 3.0
        }
    }
    pub fn reach(&self) -> f64 {
        if self.stickout > 0.0 {
            self.stickout
        } else {
            self.flute() + self.diameter
        }
    }
    pub fn holder_radius(&self) -> f64 {
        if self.holder_diameter > 0.0 {
            self.holder_diameter * 0.5
        } else {
            self.diameter.max(self.shank_diameter) * 0.5 + 8.0
        }
    }
    pub fn shank_radius(&self) -> f64 {
        if self.shank_diameter > 0.0 {
            self.shank_diameter * 0.5
        } else {
            self.radius()
        }
    }

    /// Height of the cutting surface above the tip at distance `r` from the
    /// axis; `None` outside the tool.
    pub fn profile(&self, r: f64) -> Option<f64> {
        let rad = self.radius();
        if r > rad + 1e-9 {
            return None;
        }
        let r = r.min(rad);
        Some(match self.kind {
            ToolKind::Flat => 0.0,
            ToolKind::Ball => rad - (rad * rad - r * r).max(0.0).sqrt(),
            ToolKind::Bull => {
                let rc = self.corner_radius.clamp(0.0, rad);
                let flat = rad - rc;
                if r <= flat {
                    0.0
                } else {
                    let d = r - flat;
                    rc - (rc * rc - d * d).max(0.0).sqrt()
                }
            }
            ToolKind::Chamfer | ToolKind::Drill | ToolKind::Spot => {
                let tip = if self.kind == ToolKind::Chamfer {
                    self.tip_diameter * 0.5
                } else {
                    0.0
                };
                ((r - tip).max(0.0)) / self.half_angle().tan()
            }
        })
    }

    /// Height above the tip where the tool reaches its full diameter.
    pub fn tip_length(&self) -> f64 {
        self.profile(self.radius()).unwrap_or(0.0)
    }

    /// Radius of a cone tool (chamfer, drill, spot) at height `h` above its tip.
    pub fn radius_at(&self, h: f64) -> f64 {
        match self.kind {
            ToolKind::Chamfer | ToolKind::Drill | ToolKind::Spot => {
                let tip = if self.kind == ToolKind::Chamfer {
                    self.tip_diameter * 0.5
                } else {
                    0.0
                };
                (tip + h.max(0.0) * self.half_angle().tan()).min(self.radius())
            }
            ToolKind::Ball => {
                let r = self.radius();
                let h = h.clamp(0.0, r);
                (r * r - (r - h) * (r - h)).max(0.0).sqrt()
            }
            _ => self.radius(),
        }
    }

    pub fn is_tipped(&self) -> bool {
        matches!(
            self.kind,
            ToolKind::Chamfer | ToolKind::Drill | ToolKind::Spot
        )
    }

    pub fn describe(&self) -> String {
        let d = trim(self.diameter);
        match self.kind {
            ToolKind::Bull => format!("Ø{d} mm R{} bull-nose", trim(self.corner_radius)),
            ToolKind::Chamfer => format!("Ø{d} mm {}° chamfer mill", trim(self.tip_angle)),
            ToolKind::Drill => format!("Ø{d} mm drill"),
            ToolKind::Spot => format!("Ø{d} mm {}° spot drill", trim(self.tip_angle)),
            ToolKind::Ball => format!("Ø{d} mm ball end mill"),
            ToolKind::Flat => format!("Ø{d} mm flat end mill"),
        }
    }
}

pub fn trim(v: f64) -> String {
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".into()
    } else {
        s.to_string()
    }
}

#[allow(clippy::too_many_arguments)]
fn t(
    id: &str,
    number: u32,
    kind: ToolKind,
    d: f64,
    flutes: u32,
    flute: f64,
    stickout: f64,
    material: &str,
) -> (String, Tool) {
    let tip_angle = match kind {
        ToolKind::Drill => 118.0,
        _ => 90.0,
    };
    let tool = Tool {
        name: String::new(),
        number,
        kind,
        diameter: d,
        corner_radius: if kind == ToolKind::Bull { 0.5 } else { 0.0 },
        tip_angle,
        tip_diameter: 0.0,
        flutes,
        flute_length: flute,
        overall_length: stickout + 20.0,
        stickout,
        shank_diameter: d.max(3.175),
        holder_diameter: 32.0,
        holder_length: 40.0,
        material: material.into(),
        vendor: String::new(),
    };
    let mut tool = tool;
    tool.name = tool.describe();
    (id.to_string(), tool)
}

/// Built-in starter library: what a maker's router or a small VMC is likely
/// to have. Ids are stable so documents can refer to them before copying.
pub fn starter_library() -> Vec<(String, Tool)> {
    use ToolKind::*;
    vec![
        t("std-flat-6", 1, Flat, 6.0, 3, 18.0, 30.0, "carbide"),
        t("std-flat-3", 2, Flat, 3.0, 2, 12.0, 20.0, "carbide"),
        t("std-flat-10", 3, Flat, 10.0, 3, 22.0, 35.0, "carbide"),
        t("std-flat-3175", 4, Flat, 3.175, 2, 12.0, 22.0, "carbide"),
        t("std-flat-1", 5, Flat, 1.0, 2, 3.0, 12.0, "carbide"),
        t("std-ball-6", 6, Ball, 6.0, 2, 18.0, 30.0, "carbide"),
        t("std-ball-3", 7, Ball, 3.0, 2, 10.0, 22.0, "carbide"),
        t("std-bull-6", 8, Bull, 6.0, 4, 16.0, 30.0, "carbide"),
        t("std-chamfer-6", 9, Chamfer, 6.0, 2, 4.0, 25.0, "carbide"),
        t("std-spot-6", 10, Spot, 6.0, 2, 6.0, 25.0, "carbide"),
        t("std-drill-34", 11, Drill, 3.4, 2, 25.0, 35.0, "hss"),
        t("std-drill-25", 12, Drill, 2.5, 2, 20.0, 30.0, "hss"),
        t("std-drill-42", 13, Drill, 4.2, 2, 30.0, 40.0, "hss"),
        t("std-drill-55", 14, Drill, 5.5, 2, 35.0, 45.0, "hss"),
        t("std-face-25", 15, Flat, 25.0, 3, 6.0, 30.0, "carbide"),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn profiles() {
        let lib = starter_library();
        let get = |id: &str| {
            lib.iter()
                .find(|(i, _)| i == id)
                .map(|(_, t)| t.clone())
                .unwrap_or_else(|| panic!("{id}"))
        };
        let ball = get("std-ball-6");
        assert!((ball.profile(3.0).unwrap_or(-1.0) - 3.0).abs() < 1e-9);
        assert!(ball.profile(3.1).is_none());
        let ch = get("std-chamfer-6");
        assert!((ch.profile(1.0).unwrap_or(-1.0) - 1.0).abs() < 1e-9);
        assert!((ch.radius_at(2.0) - 2.0).abs() < 1e-9);
        let drill = get("std-drill-34");
        assert!(drill.tip_length() > 0.9 && drill.tip_length() < 1.1);
    }
}
