//! The board model and its JSON sidecar.
//!
//! A board lives in its own coordinate frame, kept as it came: x and y as in
//! the outline DXF or the STEP file, `z = bottom_z` the underside of the board
//! (0 unless the sidecar says otherwise) and `bottom_z + thickness` its top.
//! Everything the sidecar says is in that frame. See docs/electronics.md for
//! the format.

use crate::dxf::DxfOutline;
use crate::geom::{self, P2};
use serde::{Deserialize, Serialize};

/// Value of `format` in a sidecar written for this reader.
pub const FORMAT: &str = "graphicad-board/1";

#[derive(Debug, Clone, thiserror::Error)]
pub enum BoardError {
    /// Every problem found, so a caller can fix them in one go.
    #[error("the board description is not valid: {}", .0.join("; "))]
    Invalid(Vec<String>),
}

/// The sidecar as written. Unknown keys are refused: a typo such as `heigth` would otherwise be silently ignored.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Sidecar {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `mm` (default), `in` or `mil`. Applies to every length in the sidecar and to the outline DXF.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub units: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thickness: Option<f64>,
    /// z of the board's underside in its frame (STEP files from some tools put the board elsewhere than z = 0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bottom_z: Option<f64>,
    /// Closed outline, counter-clockwise or not. Optional when an outline DXF is given or `size` is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outline: Option<Vec<P2>>,
    /// A rectangular board: `[width, height]` from `origin` (default `[0, 0]`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub size: Option<P2>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub origin: Option<P2>,
    /// When absent, circles of 1.5 to 8 mm in the outline DXF are the mounting holes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mounting_holes: Option<Vec<HoleIn>>,
    #[serde(default)]
    pub connectors: Vec<ConnectorIn>,
    #[serde(default)]
    pub components: Vec<ComponentIn>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct HoleIn {
    pub x: f64,
    pub y: f64,
    pub diameter: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ConnectorIn {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// `north` (+y), `south` (-y), `east` (+x) or `west` (-x): the board edge the connector faces. Also `top`/`bottom`/`left`/`right` for the same.
    pub edge: String,
    /// Where the connector's centre is along the edge, as a coordinate of the board frame (x for north and south, y for east and west).
    pub position: f64,
    /// Opening width along the edge.
    pub width: f64,
    /// Connector body height (the opening's height).
    pub height: f64,
    /// Bottom of the connector above the board's top surface (default 0; negative for a part on the underside).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z: Option<f64>,
    /// How far the body reaches into the board from the edge (default 8).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth: Option<f64>,
    /// How far the body sticks out past the board edge (default 0).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub overhang: Option<f64>,
    /// `usb`, `rj45`, `barrel`, `header`, … a label only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct ComponentIn {
    pub name: String,
    pub x: f64,
    pub y: f64,
    /// Footprint `[width, depth]` before rotation.
    pub size: P2,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotation: Option<f64>,
    /// Height above the board's top surface.
    pub height: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Edge {
    North,
    South,
    East,
    West,
}

impl Edge {
    pub fn parse(s: &str) -> Option<Edge> {
        Some(match s.trim().to_ascii_lowercase().as_str() {
            "north" | "top" | "+y" | "back" => Edge::North,
            "south" | "bottom" | "-y" | "front" => Edge::South,
            "east" | "right" | "+x" => Edge::East,
            "west" | "left" | "-x" => Edge::West,
            _ => return None,
        })
    }
    pub fn name(self) -> &'static str {
        match self {
            Edge::North => "north",
            Edge::South => "south",
            Edge::East => "east",
            Edge::West => "west",
        }
    }
    /// Unit vector pointing out of the board through this edge.
    pub fn facing(self) -> P2 {
        match self {
            Edge::North => [0.0, 1.0],
            Edge::South => [0.0, -1.0],
            Edge::East => [1.0, 0.0],
            Edge::West => [-1.0, 0.0],
        }
    }
    /// Whether `position` runs along x (north and south walls) or y.
    pub fn along_x(self) -> bool {
        matches!(self, Edge::North | Edge::South)
    }
    /// The point of the line through `position`, `back` mm inward of nothing: `position` along the edge and `across` the other way.
    pub fn point(self, position: f64, across: f64) -> P2 {
        if self.along_x() {
            [position, across]
        } else {
            [across, position]
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Hole {
    pub x: f64,
    pub y: f64,
    pub diameter: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Connector {
    pub id: String,
    pub name: String,
    pub edge: Edge,
    pub position: f64,
    pub width: f64,
    pub height: f64,
    pub z: f64,
    pub depth: f64,
    pub overhang: f64,
    pub kind: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Component {
    pub name: String,
    pub at: P2,
    pub size: P2,
    pub rotation: f64,
    pub height: f64,
}

/// A validated board, in millimetres.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Board {
    pub name: String,
    pub thickness: f64,
    pub bottom_z: f64,
    /// Counter-clockwise.
    pub outline: Vec<P2>,
    pub holes: Vec<Hole>,
    pub connectors: Vec<Connector>,
    pub components: Vec<Component>,
    /// Things worth knowing that did not stop the import.
    #[serde(default)]
    pub warnings: Vec<String>,
}

impl Board {
    pub fn top_z(&self) -> f64 {
        self.bottom_z + self.thickness
    }

    /// Tallest thing above the board's top surface (connectors and components).
    pub fn max_height(&self) -> f64 {
        let c = self.connectors.iter().map(|c| c.z + c.height);
        let k = self.components.iter().map(|c| c.height);
        c.chain(k).fold(0.0, f64::max)
    }

    pub fn bbox(&self) -> (P2, P2) {
        geom::bbox(&self.outline)
    }

    /// Footprint of a connector's body: from its edge point `depth` into the board and `overhang` out of it.
    pub fn connector_footprint(&self, c: &Connector) -> Vec<P2> {
        let d = c.edge.facing();
        let edge_pt = self.edge_point(c).unwrap_or_else(|| {
            let (lo, hi) = self.bbox();
            let across = match c.edge {
                Edge::North => hi[1],
                Edge::South => lo[1],
                Edge::East => hi[0],
                Edge::West => lo[0],
            };
            c.edge.point(c.position, across)
        });
        let a = [edge_pt[0] - d[0] * c.depth, edge_pt[1] - d[1] * c.depth];
        let b = [
            edge_pt[0] + d[0] * c.overhang,
            edge_pt[1] + d[1] * c.overhang,
        ];
        let h = c.width / 2.0;
        let n = [-d[1] * h, d[0] * h];
        vec![
            [a[0] - n[0], a[1] - n[1]],
            [b[0] - n[0], b[1] - n[1]],
            [b[0] + n[0], b[1] + n[1]],
            [a[0] + n[0], a[1] + n[1]],
        ]
    }

    /// Where the line through the connector, perpendicular to its edge, leaves the board: the last crossing of the outline in the facing direction.
    pub fn edge_point(&self, c: &Connector) -> Option<P2> {
        let (lo, hi) = self.bbox();
        let far = 1e4;
        let d = c.edge.facing();
        // Start outside, on the far side, and walk toward the board: the first hit is the outermost edge in the facing direction.
        let start = match c.edge {
            Edge::North => [c.position, hi[1] + far],
            Edge::South => [c.position, lo[1] - far],
            Edge::East => [hi[0] + far, c.position],
            Edge::West => [lo[0] - far, c.position],
        };
        let hits = geom::ray_hits(&self.outline, start, [-d[0], -d[1]]);
        hits.first()
            .map(|(t, _)| [start[0] - d[0] * t, start[1] - d[1] * t])
    }
}

fn scale_of(units: Option<&str>) -> Result<f64, String> {
    match units.map(|u| u.trim().to_ascii_lowercase()).as_deref() {
        None | Some("") | Some("mm") => Ok(1.0),
        Some("in") | Some("inch") | Some("inches") => Ok(25.4),
        Some("mil") | Some("mils") | Some("thou") => Ok(0.0254),
        Some(u) => Err(format!("units: `{u}` is not mm, in or mil")),
    }
}

/// Whether any two non-adjacent edges of the loop cross.
fn self_intersects(l: &[P2]) -> bool {
    let n = l.len();
    let on = |a: P2, b: P2, c: P2| geom::cross(geom::sub(b, a), geom::sub(c, a));
    for i in 0..n {
        let (a, b) = (l[i], l[(i + 1) % n]);
        for j in i + 1..n {
            if j == i + 1 || (i == 0 && j == n - 1) {
                continue;
            }
            let (c, d) = (l[j], l[(j + 1) % n]);
            let (d1, d2, d3, d4) = (on(a, b, c), on(a, b, d), on(c, d, a), on(c, d, b));
            if ((d1 > 1e-9 && d2 < -1e-9) || (d1 < -1e-9 && d2 > 1e-9))
                && ((d3 > 1e-9 && d4 < -1e-9) || (d3 < -1e-9 && d4 > 1e-9))
            {
                return true;
            }
        }
    }
    false
}

impl Board {
    /// Validate a sidecar, with the outline DXF when there is one, into a board in millimetres.
    pub fn from_sidecar(sc: &Sidecar, dxf: Option<&DxfOutline>) -> Result<Board, BoardError> {
        let mut bad: Vec<String> = Vec::new();
        let mut warnings: Vec<String> = Vec::new();
        if let Some(f) = &sc.format {
            if f != FORMAT {
                bad.push(format!("format: `{f}` is not {FORMAT}"));
            }
        }
        let k = scale_of(sc.units.as_deref()).unwrap_or_else(|e| {
            bad.push(e);
            1.0
        });
        let sp = |p: P2| [p[0] * k, p[1] * k];
        let finite = |v: f64| v.is_finite();

        let thickness = sc.thickness.map(|t| t * k).unwrap_or(1.6);
        if !(thickness.is_finite() && thickness > 0.0 && thickness <= 10.0) {
            bad.push(format!(
                "thickness: {thickness} mm is not between 0 and 10 mm"
            ));
        }
        let bottom_z = sc.bottom_z.map(|z| z * k).unwrap_or(0.0);

        // Outline: the sidecar's own, a rectangle from size, or the DXF's.
        let mut outline: Vec<P2> = if let Some(o) = &sc.outline {
            o.iter().map(|p| sp(*p)).collect()
        } else if let Some(s) = sc.size {
            let o = sc.origin.map(sp).unwrap_or([0.0, 0.0]);
            geom::rect(o[0], o[1], o[0] + s[0] * k, o[1] + s[1] * k)
        } else if let Some(d) = dxf {
            d.outline.iter().map(|p| sp(*p)).collect()
        } else {
            bad.push("outline: give an outline DXF, or `outline` (a list of [x, y]) or `size` in the sidecar".into());
            Vec::new()
        };
        outline = geom::normalized(outline);
        if !outline.is_empty() {
            if outline.len() < 3 || outline.iter().any(|p| !finite(p[0]) || !finite(p[1])) {
                bad.push("outline: needs at least 3 distinct points".into());
            } else if geom::signed_area(&outline) < 1.0 {
                bad.push("outline: encloses no area".into());
            } else if self_intersects(&outline) {
                bad.push("outline: the outline crosses itself".into());
            }
        }
        let outline_ok = outline.len() >= 3 && bad.iter().all(|m| !m.starts_with("outline"));

        // Mounting holes: the sidecar's list, else the DXF's small circles.
        let mut holes = Vec::new();
        match &sc.mounting_holes {
            Some(list) => {
                for (i, h) in list.iter().enumerate() {
                    let (x, y, d) = (h.x * k, h.y * k, h.diameter * k);
                    if !(finite(x) && finite(y) && d.is_finite() && d > 0.0 && d <= 20.0) {
                        bad.push(format!(
                            "mounting_holes[{i}]: diameter {d} mm must be between 0 and 20 mm"
                        ));
                    } else if outline_ok && !geom::contains(&outline, [x, y]) {
                        bad.push(format!(
                            "mounting_holes[{i}]: ({x:.2}, {y:.2}) is outside the board outline"
                        ));
                    } else {
                        holes.push(Hole { x, y, diameter: d });
                    }
                }
            }
            None => {
                if let Some(d) = dxf {
                    for c in &d.circles {
                        let (cx, cy, dia) = (c.0[0] * k, c.0[1] * k, c.1 * 2.0 * k);
                        if (1.5..=8.0).contains(&dia)
                            && outline_ok
                            && geom::contains(&outline, [cx, cy])
                        {
                            holes.push(Hole {
                                x: cx,
                                y: cy,
                                diameter: dia,
                            });
                        }
                    }
                    if !holes.is_empty() {
                        warnings.push(format!("mounting_holes: none in the sidecar, so the {} small circle(s) of the outline DXF are used", holes.len()));
                    }
                }
            }
        }
        holes.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));

        // Connectors.
        let mut connectors: Vec<Connector> = Vec::new();
        for (i, c) in sc.connectors.iter().enumerate() {
            let at = |m: &str| format!("connectors[{i}] ({}): {m}", c.id);
            if c.id.trim().is_empty() {
                bad.push(format!("connectors[{i}]: id is empty"));
                continue;
            }
            if connectors.iter().any(|o| o.id == c.id) {
                bad.push(at("duplicate id"));
                continue;
            }
            let Some(edge) = Edge::parse(&c.edge) else {
                bad.push(at(&format!(
                    "edge `{}` is not north, south, east or west",
                    c.edge
                )));
                continue;
            };
            let (w, h) = (c.width * k, c.height * k);
            if !(w.is_finite() && w > 0.0 && h.is_finite() && h > 0.0) {
                bad.push(at("width and height must be positive"));
                continue;
            }
            if !finite(c.position) {
                bad.push(at("position is not a number"));
                continue;
            }
            let depth = c.depth.map(|v| v * k).unwrap_or(8.0);
            let overhang = c.overhang.map(|v| v * k).unwrap_or(0.0);
            if depth <= 0.0 || overhang < 0.0 {
                bad.push(at("depth must be positive and overhang not negative"));
                continue;
            }
            connectors.push(Connector {
                id: c.id.clone(),
                name: c.name.clone().unwrap_or_else(|| c.id.clone()),
                edge,
                position: c.position * k,
                width: w,
                height: h,
                z: c.z.map(|v| v * k).unwrap_or(0.0),
                depth,
                overhang,
                kind: c.kind.clone().unwrap_or_default(),
            });
        }

        // Components.
        let mut components: Vec<Component> = Vec::new();
        for (i, c) in sc.components.iter().enumerate() {
            let (w, d, h) = (c.size[0] * k, c.size[1] * k, c.height * k);
            if !(w > 0.0 && d > 0.0 && h > 0.0 && w.is_finite() && d.is_finite() && h.is_finite()) {
                bad.push(format!(
                    "components[{i}] ({}): size and height must be positive",
                    c.name
                ));
                continue;
            }
            components.push(Component {
                name: c.name.clone(),
                at: sp([c.x, c.y]),
                size: [w, d],
                rotation: c.rotation.unwrap_or(0.0),
                height: h,
            });
        }

        if !bad.is_empty() {
            return Err(BoardError::Invalid(bad));
        }
        Ok(Board {
            name: sc
                .name
                .clone()
                .filter(|n| !n.trim().is_empty())
                .unwrap_or_else(|| "Board".into()),
            thickness,
            bottom_z,
            outline,
            holes,
            connectors,
            components,
            warnings,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    pub(crate) fn synthetic() -> Sidecar {
        serde_json::from_str(include_str!("../tests/synthetic-board.json")).unwrap()
    }

    #[test]
    fn the_synthetic_sidecar_validates() {
        let b = Board::from_sidecar(&synthetic(), None).unwrap();
        assert_eq!(b.holes.len(), 4);
        assert_eq!(b.connectors.len(), 4);
        assert!((b.thickness - 1.6).abs() < 1e-12);
        assert!((b.max_height() - 13.5).abs() < 1e-9, "{}", b.max_height());
    }

    #[test]
    fn problems_come_back_together() {
        let sc: Sidecar = serde_json::from_str(
            r#"{"size":[50,30],"connectors":[
                {"id":"a","edge":"up","position":5,"width":3,"height":3},
                {"id":"a","edge":"west","position":5,"width":-1,"height":3}],
              "mounting_holes":[{"x":99,"y":1,"diameter":3}]}"#,
        )
        .unwrap();
        let BoardError::Invalid(m) = Board::from_sidecar(&sc, None).unwrap_err();
        assert!(m.iter().any(|s| s.contains("edge `up`")), "{m:?}");
        assert!(m.iter().any(|s| s.contains("width and height")), "{m:?}");
        assert!(
            m.iter().any(|s| s.contains("outside the board outline")),
            "{m:?}"
        );
    }

    #[test]
    fn unknown_keys_are_refused() {
        let e = serde_json::from_str::<Sidecar>(r#"{"size":[1,1],"heigth":3}"#)
            .unwrap_err()
            .to_string();
        assert!(e.contains("heigth"), "{e}");
    }

    #[test]
    fn inches_scale_everything() {
        let sc: Sidecar =
            serde_json::from_str(r#"{"units":"in","size":[2,1],"thickness":0.0625}"#).unwrap();
        let b = Board::from_sidecar(&sc, None).unwrap();
        assert!((geom::signed_area(&b.outline) - 2.0 * 25.4 * 25.4).abs() < 1e-6);
        assert!((b.thickness - 1.5875).abs() < 1e-9);
    }

    #[test]
    fn a_crossing_outline_is_refused() {
        let sc: Sidecar =
            serde_json::from_str(r#"{"outline":[[0,0],[10,10],[10,0],[0,10]]}"#).unwrap();
        assert!(Board::from_sidecar(&sc, None).is_err());
    }
}
