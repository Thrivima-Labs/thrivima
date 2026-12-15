//! Clearance checks from the sidecar's heights: components against the walls,
//! the lid and the lid's screw bosses. Board-against-enclosure interference is
//! not here: it is the assembly's own interference check, run on the board and
//! the enclosure instances (`check_interference`, the Interference panel).

use crate::board::Board;
use crate::geom::{self, P2};
use crate::params::{EnclosureParams, Shell};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Limits {
    /// Smallest gap, in plan, between a component and a wall.
    pub wall: f64,
    /// Smallest gap between a component's top and the underside of the lid.
    pub lid: f64,
}

impl Default for Limits {
    fn default() -> Self {
        Limits {
            wall: 0.5,
            lid: 0.5,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Violation {
    /// `wall`, `lid`, `boss` or `outside`.
    pub kind: String,
    pub item: String,
    pub message: String,
    /// What there is, and what is needed, mm.
    pub actual_mm: f64,
    pub required_mm: f64,
}

fn boss_polygon(c: P2, r: f64) -> Vec<P2> {
    (0..16)
        .map(|i| {
            let a = i as f64 / 16.0 * std::f64::consts::TAU;
            [c[0] + r * a.cos(), c[1] + r * a.sin()]
        })
        .collect()
}

/// Every component and connector that comes closer to the walls, the lid or a screw boss than `limits` allow.
pub fn clearances(
    board: &Board,
    shell: &Shell,
    p: &EnclosureParams,
    limits: Limits,
) -> Vec<Violation> {
    let mut out = Vec::new();
    let r2 = |x: f64| (x * 100.0).round() / 100.0;
    let top0 = board.top_z();
    let check_top = |name: &str, kind: &str, height_top: f64, out: &mut Vec<Violation>| {
        let gap = shell.z_lid_under - (top0 + height_top);
        if gap < limits.lid - 1e-9 {
            out.push(Violation {
                kind: "lid".into(),
                item: name.into(),
                message: format!(
                    "{kind} {name} is {:.2} mm below the lid; at least {:.2} mm is needed",
                    gap, limits.lid
                ),
                actual_mm: r2(gap),
                required_mm: limits.lid,
            });
        }
    };
    let bosses: Vec<(usize, Vec<P2>)> = board
        .holes
        .iter()
        .enumerate()
        .map(|(i, h)| (i + 1, boss_polygon([h.x, h.y], p.boss_diameter / 2.0)))
        .collect();

    for c in &board.components {
        let fp = geom::rotated_rect(c.at, c.size, c.rotation);
        if fp.iter().any(|q| !geom::contains(&shell.inner, *q)) {
            out.push(Violation {
                kind: "outside".into(),
                item: c.name.clone(),
                message: format!(
                    "component {} reaches outside the cavity (the inside of the wall)",
                    c.name
                ),
                actual_mm: 0.0,
                required_mm: limits.wall,
            });
        } else {
            let gap = fp
                .iter()
                .map(|q| geom::boundary_dist(&shell.inner, *q))
                .fold(f64::INFINITY, f64::min);
            if gap < limits.wall - 1e-9 {
                out.push(Violation {
                    kind: "wall".into(),
                    item: c.name.clone(),
                    message: format!(
                        "component {} is {:.2} mm from the wall; at least {:.2} mm is needed",
                        c.name, gap, limits.wall
                    ),
                    actual_mm: r2(gap),
                    required_mm: limits.wall,
                });
            }
        }
        for (n, b) in &bosses {
            let gap = geom::loop_gap(&fp, b);
            if gap < limits.wall - 1e-9 {
                out.push(Violation { kind: "boss".into(), item: c.name.clone(), message: format!("component {} is {:.2} mm from the lid's screw boss at mounting hole {n}; at least {:.2} mm is needed", c.name, gap, limits.wall), actual_mm: r2(gap), required_mm: limits.wall });
            }
        }
        check_top(&c.name, "component", c.height, &mut out);
    }
    for c in &board.connectors {
        // A connector passes through its opening, so only the lid and the screw bosses concern it.
        let fp = board.connector_footprint(c);
        for (n, b) in &bosses {
            let gap = geom::loop_gap(&fp, b);
            if gap < limits.wall - 1e-9 {
                out.push(Violation { kind: "boss".into(), item: c.name.clone(), message: format!("connector {} is {:.2} mm from the lid's screw boss at mounting hole {n}; at least {:.2} mm is needed", c.name, gap, limits.wall), actual_mm: r2(gap), required_mm: limits.wall });
            }
        }
        check_top(&c.name, "connector", c.z + c.height, &mut out);
        if c.overhang > p.clearance + p.wall {
            out.push(Violation { kind: "wall".into(), item: c.name.clone(), message: format!("connector {} sticks out {:.1} mm past the board, further than the wall's outside ({:.1} mm)", c.name, c.overhang, p.clearance + p.wall), actual_mm: r2(p.clearance + p.wall - c.overhang), required_mm: 0.0 });
        }
    }
    out.sort_by(|a, b| a.kind.cmp(&b.kind).then(a.item.cmp(&b.item)));
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Sidecar;

    fn setup(mutate: impl FnOnce(&mut Sidecar)) -> (Board, Shell, EnclosureParams) {
        let mut sc: Sidecar =
            serde_json::from_str(include_str!("../tests/synthetic-board.json")).unwrap();
        mutate(&mut sc);
        let b = Board::from_sidecar(&sc, None).unwrap();
        let p = EnclosureParams::default();
        let s = Shell::new(&b, &p).unwrap();
        (b, s, p)
    }

    #[test]
    fn the_synthetic_board_is_clear_by_default() {
        let (b, s, p) = setup(|_| {});
        let v = clearances(&b, &s, &p, Limits::default());
        assert!(v.is_empty(), "{v:?}");
    }

    #[test]
    fn a_tall_capacitor_near_the_wall_and_under_a_small_gap_are_listed() {
        // C1 moved to 0.3 mm from the inside of the west wall (inside face at x = -1): its edge at x = -0.7.
        let (b, s, p) = setup(|sc| {
            sc.components[1].x = 2.3;
            sc.components[1].y = 20.0;
        });
        let v = clearances(&b, &s, &p, Limits::default());
        let w = v
            .iter()
            .find(|x| x.kind == "wall" && x.item == "C1")
            .expect("wall violation");
        assert!((w.actual_mm - 0.3).abs() < 1e-6, "{w:?}");
        // With the lid pulled down to 0.2 mm above the tallest part, the lid limit trips for it (and the RJ45, the tallest connector).
        let tight = EnclosureParams {
            clearance_above: 0.2,
            ..EnclosureParams::default()
        };
        let s2 = Shell::new(&b, &tight).unwrap();
        let v = clearances(&b, &s2, &tight, Limits::default());
        assert!(
            v.iter().any(|x| x.kind == "lid" && x.item == "Ethernet"),
            "{v:?}"
        );
    }

    #[test]
    fn a_component_under_a_screw_boss_is_listed() {
        let (b, s, p) = setup(|sc| {
            sc.components[0].x = 8.0;
            sc.components[0].y = 3.5;
            sc.components[0].size = [6.0, 6.0];
        });
        let v = clearances(&b, &s, &p, Limits::default());
        assert!(
            v.iter().any(|x| x.kind == "boss" && x.item == "U1"),
            "{v:?}"
        );
    }
}
