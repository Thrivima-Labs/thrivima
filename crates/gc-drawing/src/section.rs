//! Section views beyond the cutting line: per-body hatch patterns, the
//! material area of each body's cut face (a sanity check users can read),
//! and cutting planes defined on the model.
//!
//! Capping: the provider returns each body's cut face as closed loops (the
//! OCCT provider takes them from the B-rep section of each body, the mesh
//! provider chains the clipped triangle edges); the region is the even-odd
//! fill of those loops, so a hatched region is always a real polygon with
//! holes, never a fill that only looks hatched.

use crate::geom::{self, hatch_lines, inside_even_odd, polygon_area, Polyline, ViewGeometry, P2};
use crate::model::{CutPlane, HatchPattern, HatchStyle};
use crate::projection::{v3_dot, v3_norm, ViewFrame, V3};
use serde::{Deserialize, Serialize};

/// Material area of one body's cut face.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SectionArea {
    /// Body id (empty when the provider does not say).
    pub body: String,
    /// Model mm² (view-local coordinates are model mm at scale 1).
    pub area: f64,
    /// Outer boundaries and holes.
    pub outer: usize,
    pub holes: usize,
    /// Every loop has at least three distinct points and a non-zero area.
    pub closed: bool,
}

/// Areas per hatch region (even-odd: a loop inside an odd number of other
/// loops is a hole).
pub fn section_areas(g: &ViewGeometry) -> Vec<SectionArea> {
    g.hatch
        .iter()
        .enumerate()
        .map(|(i, loops)| {
            let mut area = 0.0;
            let (mut outer, mut holes) = (0, 0);
            let mut closed = true;
            for (k, l) in loops.iter().enumerate() {
                let a = polygon_area(l).abs();
                if l.len() < 3 || a < 1e-12 {
                    closed = false;
                    continue;
                }
                let others: Vec<Polyline> = loops
                    .iter()
                    .enumerate()
                    .filter(|(j, _)| *j != k)
                    .map(|(_, o)| o.clone())
                    .collect();
                // A point just inside this loop's first edge decides the depth.
                let probe = interior_probe(l);
                if inside_even_odd(probe, &others) {
                    area -= a;
                    holes += 1;
                } else {
                    area += a;
                    outer += 1;
                }
            }
            SectionArea {
                body: g.hatch_bodies.get(i).cloned().unwrap_or_default(),
                area,
                outer,
                holes,
                closed,
            }
        })
        .collect()
}

/// A point on the inner side of the loop near its longest edge's midpoint.
fn interior_probe(l: &[P2]) -> P2 {
    let n = l.len();
    let i = (0..n)
        .max_by(|&a, &b| {
            geom::dist(l[a], l[(a + 1) % n]).total_cmp(&geom::dist(l[b], l[(b + 1) % n]))
        })
        .unwrap_or(0);
    let (a, b) = (l[i], l[(i + 1) % n]);
    let e = geom::norm_or(geom::sub(b, a), [1.0, 0.0]);
    let inward = if polygon_area(l) >= 0.0 {
        geom::perp(e)
    } else {
        geom::mul(geom::perp(e), -1.0)
    };
    let eps = (geom::dist(a, b) * 1e-4).max(1e-7);
    geom::add(geom::mid(a, b), geom::mul(inward, eps))
}

/// Standard ISO 128 / ASME Y14.3 auto-alternating hatch angles for multi-body
/// assembly section views (degrees from the sheet x-axis).
pub const AUTO_HATCH_ANGLES: [f64; 6] = [45.0, -45.0, 60.0, -60.0, 30.0, -30.0];

/// Subtle spacing multipliers paired with [`AUTO_HATCH_ANGLES`] so 3+ mutually
/// touching bodies remain unmistakably distinct.
pub const AUTO_HATCH_SPACINGS: [f64; 6] = [1.0, 1.0, 0.85, 0.85, 1.15, 1.15];

/// Angle deltas relative to a non-45° base angle; when `base.angle == 45.0`,
/// `45 + delta` reproduces [`AUTO_HATCH_ANGLES`] exactly.
const AUTO_ANGLE_DELTAS: [f64; 6] = [0.0, -90.0, 15.0, -105.0, -15.0, -75.0];

/// Resolves the hatch style for distinct body index `body_index`. Single-body
/// part sections (`!multi_body`) keep `base` unchanged; multi-body assembly
/// sections cycle standard ISO 128 / ASME Y14.3 angles and subtle spacing
/// variations while preserving `base.pattern`.
pub fn auto_hatch_style(base: &HatchStyle, body_index: usize, multi_body: bool) -> HatchStyle {
    let base_spacing = if base.spacing > 0.0 {
        base.spacing
    } else {
        2.5
    };
    if !multi_body {
        return HatchStyle {
            spacing: base_spacing,
            ..*base
        };
    }
    let slot = body_index % AUTO_HATCH_ANGLES.len();
    let cycle = body_index / AUTO_HATCH_ANGLES.len();
    let angle = if (base.angle - 45.0).abs() < 1e-6 {
        AUTO_HATCH_ANGLES[slot]
    } else {
        base.angle + AUTO_ANGLE_DELTAS[slot]
    };
    let cycle_mult = match cycle % 3 {
        0 => 1.0,
        1 => 0.72,
        _ => 1.32,
    };
    HatchStyle {
        pattern: base.pattern,
        angle,
        spacing: base_spacing * AUTO_HATCH_SPACINGS[slot] * cycle_mult,
    }
}

/// Hatch segments for one region in sheet coordinates.
pub fn hatch_segments(loops: &[Polyline], style: &HatchStyle) -> Vec<(P2, P2)> {
    let s = if style.spacing > 0.0 {
        style.spacing
    } else {
        2.5
    };
    match style.pattern {
        HatchPattern::General => hatch_lines(loops, style.angle, s),
        HatchPattern::Cross => {
            let mut v = hatch_lines(loops, style.angle, s);
            v.extend(hatch_lines(loops, style.angle + 90.0, s));
            v
        }
        HatchPattern::Steel => {
            // Pairs: a line every `s`, each with a partner 0.3·s away.
            let mut v = hatch_lines(loops, style.angle, s);
            let n = geom::perp(geom::dir_deg(style.angle));
            let shift = geom::mul(n, s * 0.3);
            let moved: Vec<Polyline> = loops
                .iter()
                .map(|l| l.iter().map(|p| geom::sub(*p, shift)).collect())
                .collect();
            v.extend(
                hatch_lines(&moved, style.angle, s)
                    .into_iter()
                    .map(|(a, b)| (geom::add(a, shift), geom::add(b, shift))),
            );
            v
        }
        HatchPattern::Bronze => {
            // Solid lines at 2s, dashed lines halfway between.
            let mut v = hatch_lines(loops, style.angle, 2.0 * s);
            let n = geom::perp(geom::dir_deg(style.angle));
            let shift = geom::mul(n, s);
            let moved: Vec<Polyline> = loops
                .iter()
                .map(|l| l.iter().map(|p| geom::sub(*p, shift)).collect())
                .collect();
            for (a, b) in hatch_lines(&moved, style.angle, 2.0 * s) {
                let (a, b) = (geom::add(a, shift), geom::add(b, shift));
                let len = geom::dist(a, b);
                let (dash, gap) = (2.0, 1.0);
                let mut t = 0.0;
                while t < len {
                    let e = (t + dash).min(len);
                    v.push((geom::lerp(a, b, t / len), geom::lerp(a, b, e / len)));
                    t = e + gap;
                }
            }
            v
        }
    }
}

/// A resolved cutting plane: point, and the normal the observer looks along.
pub fn plane_of(p: &CutPlane, resolved: Option<(V3, V3)>) -> Option<(V3, V3)> {
    let (point, normal) = match (p.point, p.normal) {
        (Some(pt), Some(n)) => (pt, n),
        _ => resolved?,
    };
    let n = v3_norm(normal)?;
    Some((point, if p.flip { [-n[0], -n[1], -n[2]] } else { n }))
}

/// The cutting line of a model plane in the parent view (view-local
/// coordinates about `origin`), spanning the parent's geometry `bounds`
/// plus a margin, drawn so the section arrows point along `normal`.
/// `None` when the plane is not seen edge-on in the parent.
pub fn plane_line(
    parent: &ViewFrame,
    origin: V3,
    point: V3,
    normal: V3,
    bounds: geom::Bbox,
) -> Option<[P2; 2]> {
    if v3_dot(normal, parent.dir).abs() > 1e-3 {
        return None;
    }
    let n2 = [v3_dot(normal, parent.right()), v3_dot(normal, parent.up)];
    let n2 = geom::norm_or(n2, [0.0, -1.0]);
    // Right-hand normal of the line = n2.
    let d = [-n2[1], n2[0]];
    let p = parent.project(point, origin);
    let corners = [
        bounds[0],
        [bounds[1][0], bounds[0][1]],
        bounds[1],
        [bounds[0][0], bounds[1][1]],
    ];
    let ts: Vec<f64> = corners
        .iter()
        .map(|c| geom::dot(geom::sub(*c, p), d))
        .collect();
    let (t0, t1) = ts
        .iter()
        .fold((f64::MAX, f64::MIN), |(a, b), t| (a.min(*t), b.max(*t)));
    let size = geom::dist(bounds[0], bounds[1]);
    let margin = 0.06 * size + 4.0;
    Some([
        geom::add(p, geom::mul(d, t0 - margin)),
        geom::add(p, geom::mul(d, t1 + margin)),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Orientation;
    use crate::projection::{orientation_frame, section_frame};

    fn square(c: P2, h: f64, ccw: bool) -> Polyline {
        let mut v = vec![
            [c[0] - h, c[1] - h],
            [c[0] + h, c[1] - h],
            [c[0] + h, c[1] + h],
            [c[0] - h, c[1] + h],
        ];
        if !ccw {
            v.reverse();
        }
        v
    }

    #[test]
    fn area_subtracts_holes_whatever_the_winding() {
        let g = ViewGeometry {
            hatch: vec![
                vec![
                    square([0.0, 0.0], 10.0, true),
                    square([0.0, 0.0], 3.0, true),
                ],
                vec![square([50.0, 0.0], 5.0, false)],
            ],
            hatch_bodies: vec!["a".into(), "b".into()],
            ..ViewGeometry::default()
        };
        let a = section_areas(&g);
        assert_eq!(a.len(), 2);
        assert!((a[0].area - (400.0 - 36.0)).abs() < 1e-9);
        assert_eq!((a[0].outer, a[0].holes, a[0].closed), (1, 1, true));
        assert_eq!(a[1].body, "b");
        assert!((a[1].area - 100.0).abs() < 1e-9);
    }

    #[test]
    fn patterns_fill_only_the_region() {
        let loops = vec![
            square([0.0, 0.0], 10.0, true),
            square([0.0, 0.0], 4.0, true),
        ];
        for pattern in [
            HatchPattern::General,
            HatchPattern::Steel,
            HatchPattern::Bronze,
            HatchPattern::Cross,
        ] {
            let st = HatchStyle {
                pattern,
                ..HatchStyle::default()
            };
            let segs = hatch_segments(&loops, &st);
            assert!(!segs.is_empty(), "{pattern:?}");
            for (a, b) in segs {
                let m = geom::mid(a, b);
                assert!(inside_even_odd(m, &loops), "{pattern:?} {m:?}");
            }
        }
    }

    #[test]
    fn a_model_plane_gives_the_line_and_the_viewing_direction() {
        let front = orientation_frame(&Orientation::Front);
        // Plane x = 5 looking toward +X, seen edge-on from the front.
        let l = plane_line(
            &front,
            [0.0; 3],
            [5.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [[-20.0, -10.0], [20.0, 10.0]],
        )
        .unwrap();
        assert!((l[0][0] - 5.0).abs() < 1e-9 && (l[1][0] - 5.0).abs() < 1e-9);
        let f = section_frame(&front, &l);
        assert!((f.dir[0] - 1.0).abs() < 1e-9);
        // Not edge-on: no line.
        assert!(plane_line(&front, [0.0; 3], [0.0; 3], [0.0, 1.0, 0.0], [[0.0; 2]; 2]).is_none());
    }

    #[test]
    fn auto_hatch_alternates_multi_body_and_keeps_single_body() {
        let base = HatchStyle::default();
        // Single-body keeps 45° unchanged.
        let single = auto_hatch_style(&base, 0, false);
        assert_eq!(single.angle, 45.0);
        assert_eq!(single.spacing, 2.5);
        // Multi-body cycles standard angles and subtle spacing multipliers.
        let angles: Vec<f64> = (0..6)
            .map(|i| auto_hatch_style(&base, i, true).angle)
            .collect();
        assert_eq!(angles, vec![45.0, -45.0, 60.0, -60.0, 30.0, -30.0]);
        assert!((auto_hatch_style(&base, 2, true).spacing - 2.5 * 0.85).abs() < 1e-9);
        assert!((auto_hatch_style(&base, 4, true).spacing - 2.5 * 1.15).abs() < 1e-9);
        // Second cycle varies spacing so body 6 stays distinct from body 0.
        assert!(
            (auto_hatch_style(&base, 6, true).spacing - auto_hatch_style(&base, 0, true).spacing)
                .abs()
                > 0.2
        );
        // Pattern from wildcard base is preserved.
        let steel = HatchStyle {
            pattern: HatchPattern::Steel,
            ..base
        };
        let b1 = auto_hatch_style(&steel, 1, true);
        assert_eq!(b1.pattern, HatchPattern::Steel);
        assert_eq!(b1.angle, -45.0);
    }
}
