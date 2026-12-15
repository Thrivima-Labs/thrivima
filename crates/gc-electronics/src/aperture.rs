//! Openings in the enclosure's walls: one per connector and cable pass-through.
//!
//! A connector faces one of the four edges. Its opening is projected onto the
//! wall in front of it: the wall is found by walking from the connector's
//! edge point, outward, through the cavity outline (the inside of the wall)
//! and the outer outline. The opening is the connector's width and height
//! plus the clearance on every side, centred on its position along the wall.

use crate::board::{Board, Connector, Edge};
use crate::geom::{self, P2};
use crate::params::{CablePass, EnclosureParams, Shell};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Status {
    Ok,
    /// Cut anyway, but the wall around it is not what the connector expects.
    Blocked,
    /// The connector is not on the board: nothing is cut.
    Outside,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Shape {
    Rect,
    Circle,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Aperture {
    /// The connector's or the pass-through's id.
    pub id: String,
    pub name: String,
    /// `connector` or `cable`.
    pub source: String,
    pub shape: Shape,
    pub edge: Edge,
    /// Centre along the wall (board-frame coordinate).
    pub u: f64,
    /// Centre height (board-frame z).
    pub v: f64,
    /// Opening size along the wall and in z, clearance included. A circle has w = h = diameter.
    pub w: f64,
    pub h: f64,
    /// Wall faces, board-frame coordinate across the wall (x for east and west walls, y for north and south).
    pub inner: f64,
    pub outer: f64,
    pub status: Status,
    pub issues: Vec<String>,
}

impl Aperture {
    pub fn v0(&self) -> f64 {
        self.v - self.h / 2.0
    }
    pub fn v1(&self) -> f64 {
        self.v + self.h / 2.0
    }
    pub fn mid(&self) -> f64 {
        (self.inner + self.outer) / 2.0
    }
    pub fn wall_name(&self) -> String {
        format!("{} wall", self.edge.name())
    }
}

/// A wall seen from a point: where its inside and outside faces are, and whether it is square to the way out.
struct WallHit {
    inner: f64,
    outer: f64,
    /// Straight extent of the inside face along the wall.
    span: (f64, f64),
    square: bool,
}

fn across(edge: Edge, p: P2) -> f64 {
    if edge.along_x() {
        p[1]
    } else {
        p[0]
    }
}
fn along(edge: Edge, p: P2) -> f64 {
    if edge.along_x() {
        p[0]
    } else {
        p[1]
    }
}

fn wall_at(shell: &Shell, edge: Edge, position: f64, from: P2) -> Option<WallHit> {
    let d = edge.facing();
    let hits_i = geom::ray_hits(&shell.inner, from, d);
    let hits_o = geom::ray_hits(&shell.outer, from, d);
    let (ti, ni) = *hits_i.first()?;
    let (to, _) = *hits_o.first()?;
    let at = |t: f64| [from[0] + d[0] * t, from[1] + d[1] * t];
    // The edge of the inner outline that was hit: its extent along the wall.
    let p = at(ti);
    let n = shell.inner.len();
    let mut span = (position, position);
    for i in 0..n {
        let (a, b) = (shell.inner[i], shell.inner[(i + 1) % n]);
        if geom::seg_dist(p, a, b) < 1e-6 {
            span = (
                along(edge, a).min(along(edge, b)),
                along(edge, a).max(along(edge, b)),
            );
            break;
        }
    }
    Some(WallHit {
        inner: across(edge, p),
        outer: across(edge, at(to)),
        span,
        // Within about 20 degrees of square.
        square: ni[0] * d[0] + ni[1] * d[1] > 0.94,
    })
}

/// A circle (hole boss or standoff) the plan view must keep clear: centre, radius, label.
pub type Keepout = (P2, f64, String);

fn rect_hits_circle(u0: f64, u1: f64, a0: f64, a1: f64, edge: Edge, c: P2, r: f64) -> bool {
    let (cu, ca) = if edge.along_x() {
        (c[0], c[1])
    } else {
        (c[1], c[0])
    };
    let du = (u0 - cu).max(0.0).max(cu - u1);
    let da = (a0 - ca).max(0.0).max(ca - a1);
    du * du + da * da < r * r
}

/// The openings for the connectors and the pass-throughs, with what is wrong with each.
pub fn apertures(
    board: &Board,
    shell: &Shell,
    p: &EnclosureParams,
    keepouts: &[Keepout],
) -> Vec<Aperture> {
    let mut out = Vec::new();
    let clr = p.aperture_clearance;
    for c in &board.connectors {
        out.push(connector_aperture(board, shell, c, clr, keepouts));
    }
    for cp in &p.cable_passes {
        let edge = crate::board::Edge::parse(&cp.edge).unwrap_or(Edge::North);
        out.push(cable_aperture(board, shell, cp, edge, clr, keepouts));
    }
    out
}

fn vertical_issues(a: &mut Aperture, shell: &Shell) {
    if a.v0() < shell.z_floor_top - 1e-9 {
        a.issues.push(format!(
            "the opening reaches {:.1} mm below the floor level ({:.1} mm): it would cut the floor",
            shell.z_floor_top - a.v0(),
            shell.z_floor_top
        ));
        a.status = Status::Blocked;
    }
    if a.v1() > shell.z_lid_under + 1e-9 {
        a.issues.push(format!(
            "the opening reaches {:.1} mm above the top of the wall: it would meet the lid",
            a.v1() - shell.z_lid_under
        ));
        a.status = Status::Blocked;
    }
}

fn plan_issues(a: &mut Aperture, hit: &WallHit, edge: Edge, keepouts: &[Keepout]) {
    if !hit.square {
        a.issues.push(format!(
            "the {} wall in front of it is angled or a corner, not square to the connector",
            edge.name()
        ));
        a.status = Status::Blocked;
    }
    if a.u - a.w / 2.0 < hit.span.0 - 1e-6 || a.u + a.w / 2.0 > hit.span.1 + 1e-6 {
        a.issues.push(format!(
            "the opening runs {:.1} mm past the straight part of the wall into a corner",
            (hit.span.0 - (a.u - a.w / 2.0)).max(a.u + a.w / 2.0 - hit.span.1)
        ));
        a.status = Status::Blocked;
    }
    for (c, r, label) in keepouts {
        if rect_hits_circle(
            a.u - a.w / 2.0,
            a.u + a.w / 2.0,
            hit.inner.min(hit.outer) - 0.5,
            hit.inner.max(hit.outer) + 0.5,
            edge,
            *c,
            *r,
        ) {
            a.issues.push(format!("the opening would cut into {label}"));
            a.status = Status::Blocked;
        }
    }
}

fn connector_aperture(
    board: &Board,
    shell: &Shell,
    c: &Connector,
    clr: f64,
    keepouts: &[Keepout],
) -> Aperture {
    let mut a = Aperture {
        id: c.id.clone(),
        name: c.name.clone(),
        source: "connector".into(),
        shape: Shape::Rect,
        edge: c.edge,
        u: c.position,
        v: board.top_z() + c.z + c.height / 2.0,
        w: c.width + 2.0 * clr,
        h: c.height + 2.0 * clr,
        inner: 0.0,
        outer: 0.0,
        status: Status::Ok,
        issues: Vec::new(),
    };
    let Some(e) = board.edge_point(c) else {
        a.status = Status::Outside;
        a.issues.push(format!(
            "position {:.2} is outside the board outline: no part of the board is there",
            c.position
        ));
        return a;
    };
    // The body must sit on the board: the four corners of its footprint (nudged inward by half a millimetre, the rounding
    // tolerance) inside the outline. A corner off the board means it hangs over the end of the edge.
    let d = c.edge.facing();
    let half = c.width / 2.0;
    let n = [-d[1] * half, d[0] * half];
    let back = [e[0] - d[0] * c.depth, e[1] - d[1] * c.depth];
    let corners = [
        [e[0] - n[0], e[1] - n[1]],
        [e[0] + n[0], e[1] + n[1]],
        [back[0] - n[0], back[1] - n[1]],
        [back[0] + n[0], back[1] + n[1]],
    ];
    if corners
        .iter()
        .any(|p| !geom::contains(&board.outline, [p[0] - d[0] * 0.5, p[1] - d[1] * 0.5]))
    {
        a.status = Status::Outside;
        a.issues.push("the connector's body hangs off the board outline (its position and width reach past the end of the edge)".into());
    }
    // Another part of the board in front of it, beyond the first edge.
    let probe = [e[0] - d[0] * 0.05, e[1] - d[1] * 0.05];
    let beyond: Vec<_> = geom::ray_hits(&board.outline, probe, d)
        .into_iter()
        .filter(|(t, _)| *t > 0.2)
        .collect();
    if let Some((t, _)) = beyond.first() {
        a.issues.push(format!("another part of the board lies {t:.1} mm in front of the connector: the opening would face it"));
        a.status = if a.status == Status::Outside {
            Status::Outside
        } else {
            Status::Blocked
        };
    }
    if a.status == Status::Outside {
        return a;
    }
    let from = [e[0] - d[0] * 0.05, e[1] - d[1] * 0.05];
    match wall_at(shell, c.edge, c.position, from) {
        Some(hit) => {
            a.inner = hit.inner;
            a.outer = hit.outer;
            plan_issues(&mut a, &hit, c.edge, keepouts);
        }
        None => {
            a.status = Status::Outside;
            a.issues.push("no wall in front of the connector".into());
            return a;
        }
    }
    vertical_issues(&mut a, shell);
    a
}

fn cable_aperture(
    board: &Board,
    shell: &Shell,
    cp: &CablePass,
    edge: Edge,
    clr: f64,
    keepouts: &[Keepout],
) -> Aperture {
    let dia = cp.diameter + 2.0 * clr;
    let mut a = Aperture {
        id: cp.id.clone(),
        name: format!("Cable {}", cp.id),
        source: "cable".into(),
        shape: Shape::Circle,
        edge,
        u: cp.position,
        v: board.top_z() + cp.z.unwrap_or(3.0),
        w: dia,
        h: dia,
        inner: 0.0,
        outer: 0.0,
        status: Status::Ok,
        issues: Vec::new(),
    };
    // Walk in from outside the shell along the wall, as for a connector, but from the cavity's middle line.
    let (lo, hi) = shell.outer_bbox();
    let d = edge.facing();
    let from = match edge {
        Edge::North => [cp.position, hi[1] + 1.0],
        Edge::South => [cp.position, lo[1] - 1.0],
        Edge::East => [hi[0] + 1.0, cp.position],
        Edge::West => [lo[0] - 1.0, cp.position],
    };
    let back = [-d[0], -d[1]];
    // The wall is the first crossing of the outer outline coming in, and of the inner outline after it.
    let o = geom::ray_hits(&shell.outer, from, back);
    let i = geom::ray_hits(&shell.inner, from, back);
    match (o.first(), i.first()) {
        (Some((to, _)), Some((ti, ni))) => {
            let at = |t: f64| [from[0] + back[0] * t, from[1] + back[1] * t];
            let hit = WallHit {
                inner: across(edge, at(*ti)),
                outer: across(edge, at(*to)),
                span: (f64::NEG_INFINITY, f64::INFINITY),
                square: -(ni[0] * d[0] + ni[1] * d[1]) > 0.94 || ni[0] * d[0] + ni[1] * d[1] > 0.94,
            };
            a.inner = hit.inner;
            a.outer = hit.outer;
            // Inside corners limit a round hole as they do a rectangle.
            let wall_span = wall_span_at(shell, edge, at(*ti));
            let hit = WallHit {
                span: wall_span,
                ..hit
            };
            plan_issues(&mut a, &hit, edge, keepouts);
        }
        _ => {
            a.status = Status::Outside;
            a.issues.push(format!(
                "position {:.2} is not within the enclosure's {} wall",
                cp.position,
                edge.name()
            ));
            return a;
        }
    }
    vertical_issues(&mut a, shell);
    a
}

fn wall_span_at(shell: &Shell, edge: Edge, p: P2) -> (f64, f64) {
    let n = shell.inner.len();
    for i in 0..n {
        let (a, b) = (shell.inner[i], shell.inner[(i + 1) % n]);
        if geom::seg_dist(p, a, b) < 1e-6 {
            return (
                along(edge, a).min(along(edge, b)),
                along(edge, a).max(along(edge, b)),
            );
        }
    }
    (f64::NEG_INFINITY, f64::INFINITY)
}
