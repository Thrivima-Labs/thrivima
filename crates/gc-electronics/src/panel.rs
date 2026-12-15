//! Panel export: a flat lid, or one wall as a front panel, as a DXF of the
//! outline and its openings with a cut list, for a laser or waterjet shop.
//!
//! Walls are drawn as seen from outside, bottom edge down, so what the shop
//! cuts is what the user sees. The lid is drawn as seen from above. Origin at
//! the panel's lower left corner; millimetres. Layers: `CUT` (outline and
//! openings, to be cut), `LABELS` (the opening names: do not cut) and `NOTES`.

use crate::aperture::{Aperture, Shape as ApShape, Status};
use crate::board::{Board, Edge};
use crate::dxf::DxfWriter;
use crate::enclosure::EnclosurePlan;
use crate::geom::{self, P2};
use crate::params::EnclosureParams;
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, thiserror::Error)]
pub enum PanelError {
    #[error("panel `{0}` is not lid, north, south, east or west")]
    Unknown(String),
    #[error("{0}")]
    Empty(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CutRow {
    pub panel: String,
    pub item: String,
    /// `outline`, `connector`, `cable`, `screw hole` or `vent`.
    pub feature: String,
    /// `polygon`, `rect` or `circle`.
    pub shape: String,
    /// Centre, from the panel's lower left corner.
    pub x_mm: f64,
    pub y_mm: f64,
    pub width_mm: Option<f64>,
    pub height_mm: Option<f64>,
    pub diameter_mm: Option<f64>,
    pub perimeter_mm: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PanelExport {
    pub panel: String,
    pub thickness_mm: f64,
    pub width_mm: f64,
    pub height_mm: f64,
    pub dxf: String,
    pub cut_list: Vec<CutRow>,
    pub csv: String,
    /// Total length of every cut line, for a laser quote.
    pub cut_length_mm: f64,
    pub notes: Vec<String>,
}

fn r3(x: f64) -> f64 {
    geom::r3(x)
}

fn perimeter(l: &[P2]) -> f64 {
    (0..l.len())
        .map(|i| geom::dist(l[i], l[(i + 1) % l.len()]))
        .sum()
}

fn csv_escape(s: &str) -> String {
    if s.contains([',', '"', '\n']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Which panels a plan can export: the lid and every wall with an opening.
pub fn panels_of(plan: &EnclosurePlan) -> Vec<String> {
    let mut v = vec!["lid".to_string()];
    for e in [Edge::North, Edge::South, Edge::East, Edge::West] {
        if plan
            .apertures
            .iter()
            .any(|a| a.edge == e && a.status != Status::Outside)
        {
            v.push(e.name().to_string());
        }
    }
    v
}

pub fn export(
    board: &Board,
    plan: &EnclosurePlan,
    p: &EnclosureParams,
    which: &str,
    labels: bool,
) -> Result<PanelExport, PanelError> {
    let _ = board;
    let sh = &plan.shell;
    let mut notes = Vec::new();
    let (outline, thickness, cuts): (Vec<P2>, f64, Vec<(String, String, Cut)>);

    enum Cut {
        Rect { c: P2, w: f64, h: f64 },
        Circle { c: P2, d: f64 },
    }

    if which == "lid" {
        let (lo, _) = geom::bbox(&sh.outer);
        let tr = |q: P2| [q[0] - lo[0], q[1] - lo[1]];
        outline = sh.outer.iter().map(|q| tr(*q)).collect();
        thickness = p.lid_thickness;
        let mut v = Vec::new();
        for b in &plan.bosses {
            v.push((
                format!("hole {}", b.hole),
                "screw hole".to_string(),
                Cut::Circle {
                    c: tr([b.x, b.y]),
                    d: b.hole_diameter,
                },
            ));
        }
        for (i, s) in plan.vents.iter().enumerate() {
            v.push((
                format!("vent {}", i + 1),
                "vent".to_string(),
                Cut::Rect {
                    c: tr([s.x, s.y]),
                    w: s.w,
                    h: s.h,
                },
            ));
        }
        cuts = v;
        notes.push("Lid, seen from above. The lip and the screw bosses are not part of the flat lid: this is the plate only.".into());
    } else {
        let edge = Edge::parse(which).ok_or_else(|| PanelError::Unknown(which.into()))?;
        let (lo, hi) = geom::bbox(&sh.outer);
        let (u0, u1) = if edge.along_x() {
            (lo[0], hi[0])
        } else {
            (lo[1], hi[1])
        };
        let (v0, v1) = (sh.z_floor_bottom, sh.z_lid_under);
        // Seen from outside: north and west walls run right to left along the board's x or y.
        let mirror = matches!(edge, Edge::North | Edge::West);
        let map = |u: f64, v: f64| -> P2 { [if mirror { u1 - u } else { u - u0 }, v - v0] };
        outline = geom::rect(0.0, 0.0, u1 - u0, v1 - v0);
        thickness = p.wall;
        let list: Vec<&Aperture> = plan
            .apertures
            .iter()
            .filter(|a| a.edge == edge && a.status != Status::Outside)
            .collect();
        if list.is_empty() {
            return Err(PanelError::Empty(format!(
                "the {} wall has no openings: there is nothing to cut but a plain rectangle",
                edge.name()
            )));
        }
        cuts = list
            .iter()
            .map(|a| match a.shape {
                ApShape::Rect => (
                    a.name.clone(),
                    a.source.clone(),
                    Cut::Rect {
                        c: map(a.u, a.v),
                        w: a.w,
                        h: a.h,
                    },
                ),
                ApShape::Circle => (
                    a.name.clone(),
                    a.source.clone(),
                    Cut::Circle {
                        c: map(a.u, a.v),
                        d: a.w,
                    },
                ),
            })
            .collect();
        if sh.outer.len() != 4 {
            notes.push("The wall is not a plain rectangle in the outline (rounded or notched corners): the panel is the bounding rectangle of the wall.".into());
        }
        notes.push(format!("{} wall, seen from outside. The base's wall is {} mm thick; a flat panel in its place should be cut from material of that thickness.", edge.name(), r3(thickness)));
    }

    let (w, h) = {
        let (lo, hi) = geom::bbox(&outline);
        (hi[0] - lo[0], hi[1] - lo[1])
    };
    let panel = which.to_string();
    let mut rows = vec![CutRow {
        panel: panel.clone(),
        item: "Outline".into(),
        feature: "outline".into(),
        shape: "polygon".into(),
        x_mm: r3(w / 2.0),
        y_mm: r3(h / 2.0),
        width_mm: Some(r3(w)),
        height_mm: Some(r3(h)),
        diameter_mm: None,
        perimeter_mm: r3(perimeter(&outline)),
    }];
    let mut dxf = DxfWriter::new();
    dxf.polygon("CUT", &outline);
    for (name, feature, c) in &cuts {
        match c {
            Cut::Rect { c, w, h } => {
                dxf.polygon(
                    "CUT",
                    &geom::rect(
                        c[0] - w / 2.0,
                        c[1] - h / 2.0,
                        c[0] + w / 2.0,
                        c[1] + h / 2.0,
                    ),
                );
                rows.push(CutRow {
                    panel: panel.clone(),
                    item: name.clone(),
                    feature: feature.clone(),
                    shape: "rect".into(),
                    x_mm: r3(c[0]),
                    y_mm: r3(c[1]),
                    width_mm: Some(r3(*w)),
                    height_mm: Some(r3(*h)),
                    diameter_mm: None,
                    perimeter_mm: r3(2.0 * (w + h)),
                });
                if labels {
                    dxf.text("LABELS", [c[0] - w / 2.0, c[1] + h / 2.0 + 1.0], 2.0, name);
                }
            }
            Cut::Circle { c, d } => {
                dxf.circle("CUT", *c, d / 2.0);
                rows.push(CutRow {
                    panel: panel.clone(),
                    item: name.clone(),
                    feature: feature.clone(),
                    shape: "circle".into(),
                    x_mm: r3(c[0]),
                    y_mm: r3(c[1]),
                    width_mm: None,
                    height_mm: None,
                    diameter_mm: Some(r3(*d)),
                    perimeter_mm: r3(std::f64::consts::PI * d),
                });
                if labels {
                    dxf.text("LABELS", [c[0] + d / 2.0 + 1.0, c[1]], 2.0, name);
                }
            }
        }
    }
    dxf.text(
        "NOTES",
        [0.0, -6.0],
        2.5,
        &format!(
            "{} panel {} x {} mm, material {} mm",
            panel,
            r3(w),
            r3(h),
            r3(thickness)
        ),
    );
    let dxf = dxf.finish(&[("CUT", 1), ("LABELS", 3), ("NOTES", 7)]);
    let cut_length = r3(rows.iter().map(|r| r.perimeter_mm).sum());

    let mut csv = String::from(
        "panel,item,feature,shape,x_mm,y_mm,width_mm,height_mm,diameter_mm,perimeter_mm\n",
    );
    for r in &rows {
        let f = |v: Option<f64>| v.map(|x| x.to_string()).unwrap_or_default();
        csv.push_str(&format!(
            "{},{},{},{},{},{},{},{},{},{}\n",
            csv_escape(&r.panel),
            csv_escape(&r.item),
            r.feature,
            r.shape,
            r.x_mm,
            r.y_mm,
            f(r.width_mm),
            f(r.height_mm),
            f(r.diameter_mm),
            r.perimeter_mm
        ));
    }
    Ok(PanelExport {
        panel,
        thickness_mm: r3(thickness),
        width_mm: r3(w),
        height_mm: r3(h),
        dxf,
        cut_list: rows,
        csv,
        cut_length_mm: cut_length,
        notes,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Sidecar;
    use crate::enclosure::{plan, Context};

    fn setup() -> (Board, EnclosureParams, EnclosurePlan) {
        let sc: Sidecar =
            serde_json::from_str(include_str!("../tests/synthetic-board.json")).unwrap();
        let b = Board::from_sidecar(&sc, None).unwrap();
        let p = EnclosureParams {
            vents: Some(crate::params::Vents::default()),
            ..Default::default()
        };
        let pl = plan(&b, &p, &Context::default()).unwrap();
        (b, p, pl)
    }

    #[test]
    fn the_lid_has_its_screw_holes_and_vents() {
        let (b, p, pl) = setup();
        let e = export(&b, &pl, &p, "lid", true).unwrap();
        assert_eq!((e.width_mm, e.height_mm), (66.0, 46.0));
        assert_eq!(
            e.cut_list
                .iter()
                .filter(|r| r.feature == "screw hole")
                .count(),
            4
        );
        assert_eq!(e.cut_list.iter().filter(|r| r.feature == "vent").count(), 5);
        // First screw hole: board (3.5, 3.5) in a lid whose lower left is (-3, -3).
        let h = e.cut_list.iter().find(|r| r.item == "hole 1").unwrap();
        assert_eq!((h.x_mm, h.y_mm, h.diameter_mm), (6.5, 6.5, Some(3.4)));
        assert_eq!(e.thickness_mm, 2.0);
    }

    #[test]
    fn a_wall_panel_is_mirrored_as_seen_from_outside_and_its_dxf_reads_back() {
        let (b, p, pl) = setup();
        // West wall: seen from outside, the board's y runs right to left. USB at y = 20 on a wall spanning y -3..43.
        let e = export(&b, &pl, &p, "west", false).unwrap();
        assert_eq!((e.width_mm, e.height_mm), (46.0, 23.1));
        let usb = e.cut_list.iter().find(|r| r.item == "USB-C").unwrap();
        assert_eq!(usb.x_mm, 23.0);
        assert_eq!((usb.width_mm, usb.height_mm), (Some(9.8), Some(4.1)));
        // Height of the opening's centre: 1.6 + 1.65 - (-6) = 9.25.
        assert_eq!(usb.y_mm, 9.25);
        // South wall is not mirrored: the DC jack at x = 30 on a wall spanning x -3..63 is at 33.
        let s = export(&b, &pl, &p, "south", false).unwrap();
        assert_eq!(
            s.cut_list
                .iter()
                .find(|r| r.item == "DC jack")
                .unwrap()
                .x_mm,
            33.0
        );
        let d = crate::dxf::read_outline(&e.dxf).unwrap();
        assert!((geom::signed_area(&d.outline) - 46.0 * 23.1).abs() < 1e-6);
        assert!(e.csv.lines().count() == 1 + e.cut_list.len());
        assert!(e.dxf.contains("CUT") && e.dxf.contains("EOF"));
    }

    #[test]
    fn a_wall_without_openings_and_an_unknown_panel_are_refused() {
        let (b, p, pl) = setup();
        assert!(matches!(
            export(&b, &pl, &p, "up", true),
            Err(PanelError::Unknown(_))
        ));
        let mut p2 = pl.clone();
        p2.apertures.clear();
        assert!(matches!(
            export(&b, &p2, &p, "north", true),
            Err(PanelError::Empty(_))
        ));
    }
}
