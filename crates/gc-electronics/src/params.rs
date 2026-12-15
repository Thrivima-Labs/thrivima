//! Enclosure parameters, their validation and the geometry derived from them
//! (the shell outlines and the heights, all in the board's frame, mm).

use crate::board::Board;
use crate::geom::{self, P2};
use serde::{Deserialize, Serialize};

/// What the caller may set. Every field has a default; unknown keys are refused.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct EnclosureParams {
    /// Wall thickness of the base and the lid's rim.
    pub wall: f64,
    /// Base floor thickness.
    pub floor: f64,
    pub lid_thickness: f64,
    /// Gap between the board's edge and the inside of the wall.
    pub clearance: f64,
    /// Gap between the tallest component and the underside of the lid.
    pub clearance_above: f64,
    /// Board underside to floor top: the standoff height.
    pub standoff_height: f64,
    pub standoff_diameter: f64,
    /// Pilot hole in the standoff for a self-tapping screw (M3: 2.5 mm).
    pub pilot_diameter: f64,
    pub pilot_depth: f64,
    /// Clearance hole through the lid boss (M3: 3.4 mm).
    pub screw_clearance: f64,
    pub boss_diameter: f64,
    pub lip_height: f64,
    pub lip_thickness: f64,
    /// Fit gap between the lid's lip and the base wall.
    pub lip_clearance: f64,
    /// Round the outside corners (tessellated); mitred corners when false.
    pub round_corners: bool,
    /// Added to a connector's size on each side to size its opening.
    pub aperture_clearance: f64,
    pub vents: Option<Vents>,
    pub cable_passes: Vec<CablePass>,
    /// Component the enclosure is built in. An existing tab with this id is replaced.
    pub tab_id: String,
    pub tab_name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Vents {
    pub count: usize,
    pub slot_width: f64,
    pub slot_length: f64,
    /// Centre to centre.
    pub pitch: f64,
    /// Slots run along x when true, along y otherwise.
    pub along_x: bool,
}

impl Default for Vents {
    fn default() -> Self {
        Vents {
            count: 5,
            slot_width: 2.0,
            slot_length: 20.0,
            pitch: 5.0,
            along_x: true,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct CablePass {
    pub id: String,
    pub edge: String,
    /// Centre along the edge, a coordinate of the board frame.
    pub position: f64,
    pub diameter: f64,
    /// Centre above the board's top surface (default 3).
    #[serde(default)]
    pub z: Option<f64>,
}

impl Default for EnclosureParams {
    fn default() -> Self {
        EnclosureParams {
            wall: 2.0,
            floor: 2.0,
            lid_thickness: 2.0,
            clearance: 1.0,
            clearance_above: 2.0,
            standoff_height: 4.0,
            standoff_diameter: 6.0,
            pilot_diameter: 2.5,
            pilot_depth: 6.0,
            screw_clearance: 3.4,
            boss_diameter: 7.0,
            lip_height: 2.0,
            lip_thickness: 1.0,
            lip_clearance: 0.2,
            round_corners: false,
            aperture_clearance: 0.4,
            vents: None,
            cable_passes: Vec::new(),
            tab_id: "enclosure".into(),
            tab_name: "Enclosure".into(),
        }
    }
}

impl EnclosureParams {
    /// Every problem with the parameters, with the range that is accepted.
    pub fn validate(&self, board: &Board) -> Vec<String> {
        let mut bad = Vec::new();
        let mut range = |name: &str, v: f64, lo: f64, hi: f64| {
            if !(v.is_finite() && v >= lo && v <= hi) {
                bad.push(format!("{name}: {v} is not between {lo} and {hi} mm"));
            }
        };
        range("wall", self.wall, 0.8, 10.0);
        range("floor", self.floor, 0.8, 10.0);
        range("lid_thickness", self.lid_thickness, 0.8, 10.0);
        range("clearance", self.clearance, 0.0, 20.0);
        range("clearance_above", self.clearance_above, 0.0, 50.0);
        range("standoff_height", self.standoff_height, 1.0, 30.0);
        range("standoff_diameter", self.standoff_diameter, 2.0, 20.0);
        range("pilot_diameter", self.pilot_diameter, 1.0, 10.0);
        range("pilot_depth", self.pilot_depth, 1.0, 30.0);
        range("screw_clearance", self.screw_clearance, 1.0, 12.0);
        range("boss_diameter", self.boss_diameter, 3.0, 24.0);
        range("lip_height", self.lip_height, 0.5, 15.0);
        range("lip_thickness", self.lip_thickness, 0.6, 5.0);
        range("lip_clearance", self.lip_clearance, 0.0, 2.0);
        range("aperture_clearance", self.aperture_clearance, 0.0, 3.0);
        if self.pilot_diameter + 1.6 > self.standoff_diameter {
            bad.push(format!("standoff_diameter: {} mm leaves less than 0.8 mm of plastic around the {} mm pilot hole", self.standoff_diameter, self.pilot_diameter));
        }
        if self.screw_clearance + 1.6 > self.boss_diameter {
            bad.push(format!("boss_diameter: {} mm leaves less than 0.8 mm of plastic around the {} mm screw hole", self.boss_diameter, self.screw_clearance));
        }
        if self.lip_thickness + self.lip_clearance + 0.5 > self.wall {
            bad.push(format!(
                "lip_thickness: the lip ({} mm) and its fit gap ({} mm) must fit in the {} mm wall",
                self.lip_thickness, self.lip_clearance, self.wall
            ));
        }
        if self.lip_height > self.clearance_above + board.max_height().max(1.0) {
            bad.push("lip_height: the lip is taller than the space under the lid".into());
        }
        if self.tab_id.trim().is_empty()
            || !self
                .tab_id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
        {
            bad.push(format!(
                "tab_id: `{}` must be letters, digits, - or _",
                self.tab_id
            ));
        }
        for (i, h) in board.holes.iter().enumerate() {
            if h.diameter > self.standoff_diameter - 0.8 {
                bad.push(format!(
                    "standoff_diameter: {} mm is too small around the {} mm mounting hole {}",
                    self.standoff_diameter,
                    h.diameter,
                    i + 1
                ));
            }
        }
        if let Some(v) = &self.vents {
            if v.count == 0
                || v.count > 60
                || v.slot_width < 0.8
                || v.slot_length < 2.0
                || v.pitch < v.slot_width + 0.8
            {
                bad.push("vents: count 1–60, slot_width ≥ 0.8, slot_length ≥ 2 and pitch at least slot_width + 0.8 mm".into());
            }
        }
        let mut seen = std::collections::BTreeSet::new();
        for c in &self.cable_passes {
            if !seen.insert(c.id.clone()) || c.id.trim().is_empty() {
                bad.push(format!("cable_passes: id `{}` is empty or repeated", c.id));
            }
            if crate::board::Edge::parse(&c.edge).is_none() {
                bad.push(format!(
                    "cable_passes `{}`: edge `{}` is not north, south, east or west",
                    c.id, c.edge
                ));
            }
            if !(c.diameter.is_finite() && (1.0..=40.0).contains(&c.diameter)) {
                bad.push(format!(
                    "cable_passes `{}`: diameter {} is not between 1 and 40 mm",
                    c.id, c.diameter
                ));
            }
        }
        bad
    }
}

/// The shell's outlines and heights, derived from a board and the parameters.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Shell {
    /// Outside of the base and the lid plate.
    pub outer: Vec<P2>,
    /// Inside of the base wall: the cavity.
    pub inner: Vec<P2>,
    /// Outside of the lid's lip.
    pub lip_outer: Vec<P2>,
    pub lip_inner: Vec<P2>,
    pub z_floor_bottom: f64,
    pub z_floor_top: f64,
    pub z_board_bottom: f64,
    pub z_board_top: f64,
    /// Underside of the lid plate: the top of the base wall.
    pub z_lid_under: f64,
    pub z_lid_top: f64,
    pub z_lip_bottom: f64,
}

impl Shell {
    pub fn new(board: &Board, p: &EnclosureParams) -> Result<Shell, String> {
        let outer = geom::offset(&board.outline, p.clearance + p.wall, p.round_corners);
        let inner = geom::offset(&board.outline, p.clearance, p.round_corners);
        let lip_outer = geom::offset(&inner, -p.lip_clearance, false);
        let lip_inner = geom::offset(&inner, -(p.lip_clearance + p.lip_thickness), false);
        if outer.len() < 3 || inner.len() < 3 || lip_outer.len() < 3 || lip_inner.len() < 3 {
            return Err("the lid lip does not fit inside the cavity: make the board outline larger or the lip thinner".into());
        }
        let bz = board.bottom_z;
        let z_floor_top = bz - p.standoff_height;
        let z_lid_under = board.top_z() + board.max_height() + p.clearance_above;
        Ok(Shell {
            outer,
            inner,
            lip_outer,
            lip_inner,
            z_floor_bottom: z_floor_top - p.floor,
            z_floor_top,
            z_board_bottom: bz,
            z_board_top: board.top_z(),
            z_lid_under,
            z_lid_top: z_lid_under + p.lid_thickness,
            z_lip_bottom: z_lid_under - p.lip_height,
        })
    }

    pub fn outer_bbox(&self) -> (P2, P2) {
        geom::bbox(&self.outer)
    }
}
