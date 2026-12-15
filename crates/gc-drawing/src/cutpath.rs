//! Stepped (offset) and aligned cutting lines for section views.
//!
//! A straight section keeps the material behind one plane. A stepped line
//! (SolidWorks' offset section) cuts with
//! several parallel planes joined by jogs: each cut keeps the material behind
//! its own plane over its stretch of the line, between the jogs. An aligned
//! line has two arms through a centre; the second arm's material is revolved
//! about the centre into the plane of the first, so a bolt-circle hole off
//! the first plane shows true size (ASME Y14.3 / ISO 128-40 aligned section).
//!
//! The geometry is described to the provider as [`CutPiece`]s: a piece is the
//! model inside a few half-spaces, cut by one plane, then optionally revolved.
//! Jogs and the aligned centre are [`Seam`]s: planes along the line of sight,
//! whose edges the section view does not draw (no line at a jog, by
//! convention).

use crate::geom::{self, Polyline, ViewGeometry, P2};
use crate::projection::{
    section_view_dir_2d, v3_add, v3_cross, v3_dot, v3_mul, v3_sub, ViewFrame, V3,
};

/// Segments within this angle of the first cut are cuts; others are jogs.
const PARALLEL_SIN: f64 = 0.0872; // sin 5°

/// A plane through `point`; `normal` points into the material kept.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct HalfSpace {
    pub point: V3,
    pub normal: V3,
}

/// Rigid rotation about the axis through `pivot` along `axis` (unit),
/// counter-clockwise by `angle` radians seen from the tip of `axis`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Revolve {
    pub pivot: V3,
    pub axis: V3,
    pub angle: f64,
}

impl Revolve {
    pub fn apply(&self, p: V3) -> V3 {
        v3_add(
            self.pivot,
            rotate(v3_sub(p, self.pivot), self.axis, self.angle),
        )
    }
    pub fn inverse(&self) -> Revolve {
        Revolve {
            angle: -self.angle,
            ..*self
        }
    }
}

/// Rodrigues' rotation of `v` about unit `k`.
pub fn rotate(v: V3, k: V3, angle: f64) -> V3 {
    let (s, c) = angle.sin_cos();
    v3_add(
        v3_add(v3_mul(v, c), v3_mul(v3_cross(k, v), s)),
        v3_mul(k, v3_dot(k, v) * (1.0 - c)),
    )
}

/// One cutting plane of a stepped or aligned section and the material it
/// keeps.
#[derive(Debug, Clone, PartialEq)]
pub struct CutPiece {
    /// The cutting plane (normal away from the observer); its cut face is
    /// hatched.
    pub plane: HalfSpace,
    /// Bounds of this piece's stretch of the line (jogs, the aligned centre).
    /// The cut face is the model inside these, on `plane`.
    pub bounds: Vec<HalfSpace>,
    /// Applied after cutting (aligned sections' second arm).
    pub revolve: Option<Revolve>,
}

impl CutPiece {
    /// Every half-space the kept material lies in: behind the plane, inside
    /// the bounds, within `depth` of the plane.
    pub fn keep(&self, depth: Option<f64>) -> Vec<HalfSpace> {
        let mut k = vec![self.plane];
        k.extend(&self.bounds);
        if let Some(d) = depth.filter(|d| *d > 0.0) {
            k.push(HalfSpace {
                point: v3_add(self.plane.point, v3_mul(self.plane.normal, d)),
                normal: v3_mul(self.plane.normal, -1.0),
            });
        }
        k
    }

    /// The camera and origin that draw this piece *before* its revolve as
    /// `frame`/`origin` draw it after: projecting R(x) with `frame` equals
    /// projecting x with the inversely rotated frame.
    pub fn projection(&self, frame: &ViewFrame, origin: V3) -> (ViewFrame, V3) {
        match self.revolve {
            None => (*frame, origin),
            Some(r) => {
                let inv = r.inverse();
                let f = ViewFrame::new(
                    rotate(frame.dir, r.axis, -r.angle),
                    rotate(frame.up, r.axis, -r.angle),
                );
                (f, inv.apply(origin))
            }
        }
    }
}

/// A plane along the line of sight where two pieces meet.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Seam {
    pub point: V3,
    pub normal: V3,
}

/// The cutting line as drawn: every corner, in parent view-local mm.
pub fn section_path(line: &[P2; 2], path: &[P2]) -> Vec<P2> {
    if path.len() >= 3 {
        path.to_vec()
    } else {
        line.to_vec()
    }
}

/// How each segment of a stepped path takes part: `true` cuts, `false` jogs.
pub fn stepped_roles(path: &[P2]) -> Vec<bool> {
    let e = geom::norm_or(geom::sub(path[1], path[0]), [1.0, 0.0]);
    path.windows(2)
        .map(|w| {
            let d = geom::sub(w[1], w[0]);
            let l = geom::len(d);
            l > 1e-9 && geom::cross(d, e).abs() <= PARALLEL_SIN * l
        })
        .collect()
}

/// Pieces and seams of a stepped or aligned cutting `path` (parent
/// view-local, at least three points) drawn in the parent view with frame
/// `parent` and origin `origin`.
pub fn cut_pieces(
    parent: &ViewFrame,
    origin: V3,
    path: &[P2],
    aligned: bool,
) -> (Vec<CutPiece>, Vec<Seam>) {
    let model = |p: P2| parent.unproject(p, origin);
    let dir = |p: P2| parent.sheet_to_model(p);
    if path.len() < 3 {
        return (Vec::new(), Vec::new());
    }
    if aligned {
        let (p0, c, p2) = (path[0], path[1], path[2]);
        let da = geom::norm_or(geom::sub(c, p0), [1.0, 0.0]);
        let db = geom::norm_or(geom::sub(p2, c), [1.0, 0.0]);
        let na = section_view_dir_2d(&[p0, c]);
        let nb = section_view_dir_2d(&[c, p2]);
        let pivot = model(c);
        let a = CutPiece {
            plane: HalfSpace {
                point: pivot,
                normal: dir(na),
            },
            bounds: vec![HalfSpace {
                point: pivot,
                normal: dir(geom::mul(da, -1.0)),
            }],
            revolve: None,
        };
        // Sheet-CCW turn that lays the second arm along the first's direction.
        let angle = geom::cross(db, da).atan2(geom::dot(db, da));
        let b = CutPiece {
            plane: HalfSpace {
                point: pivot,
                normal: dir(nb),
            },
            bounds: vec![HalfSpace {
                point: pivot,
                normal: dir(db),
            }],
            revolve: (angle.abs() > 1e-9).then_some(Revolve {
                pivot,
                axis: parent.toward(),
                angle,
            }),
        };
        let seam = Seam {
            point: pivot,
            normal: dir(da),
        };
        return (vec![a, b], vec![seam]);
    }
    let roles = stepped_roles(path);
    let e = geom::norm_or(geom::sub(path[1], path[0]), [1.0, 0.0]);
    let n = section_view_dir_2d(&[path[0], path[1]]);
    let u = |p: P2| geom::dot(geom::sub(p, path[0]), e);
    // Where each jog sits along the line.
    let mut jogs: Vec<(usize, P2)> = Vec::new();
    let mut cuts: Vec<usize> = Vec::new();
    for (i, cut) in roles.iter().enumerate() {
        if *cut {
            cuts.push(i);
        } else {
            jogs.push((i, geom::mid(path[i], path[i + 1])));
        }
    }
    let mut pieces = Vec::new();
    for &i in &cuts {
        let mid = u(geom::mid(path[i], path[i + 1]));
        let mut bounds = Vec::new();
        // The nearest jog before and after this cut along the path.
        let before = jogs.iter().rev().find(|(j, _)| *j < i);
        let after = jogs.iter().find(|(j, _)| *j > i);
        for (_, at) in before.into_iter().chain(after) {
            let toward = if mid >= u(*at) { e } else { geom::mul(e, -1.0) };
            bounds.push(HalfSpace {
                point: model(*at),
                normal: dir(toward),
            });
        }
        pieces.push(CutPiece {
            plane: HalfSpace {
                point: model(path[i]),
                normal: dir(n),
            },
            bounds,
            revolve: None,
        });
    }
    let seams = jogs
        .iter()
        .map(|(_, at)| Seam {
            point: model(*at),
            normal: dir(e),
        })
        .collect();
    (pieces, seams)
}

/// Drops the lines a section view draws along a seam (a jog's step faces,
/// the aligned centre): they lie on a straight line of the view.
pub fn drop_seam_lines(g: &mut ViewGeometry, frame: &ViewFrame, origin: V3, seams: &[Seam]) {
    if seams.is_empty() {
        return;
    }
    let lines: Vec<(P2, P2)> = seams
        .iter()
        .filter_map(|s| {
            let n2 = [v3_dot(s.normal, frame.right()), v3_dot(s.normal, frame.up)];
            (geom::len(n2) > 0.5).then(|| (frame.project(s.point, origin), geom::norm_or(n2, n2)))
        })
        .collect();
    let b = g.bounds();
    let tol = 1e-4 * geom::dist(b[0], b[1]).max(1.0);
    let on_seam = |pl: &Polyline| {
        pl.len() >= 2
            && lines.iter().any(|(p, n)| {
                pl.iter()
                    .all(|q| geom::dot(geom::sub(*q, *p), *n).abs() < tol)
            })
    };
    g.visible.retain(|pl| !on_seam(pl));
    g.outlines.retain(|pl| !on_seam(pl));
    g.smooth.retain(|pl| !on_seam(pl));
    g.edges.retain(|(_, pl)| !on_seam(pl));
}

/// Clips a closed polygon (view-local) to the half-planes the view sees
/// edge-on: half-spaces whose normal is across the line of sight.
pub fn clip_to_bounds(
    poly: &[P2],
    frame: &ViewFrame,
    origin: V3,
    bounds: &[HalfSpace],
) -> Polyline {
    let mut out: Polyline = poly.to_vec();
    for h in bounds {
        let n2 = [v3_dot(h.normal, frame.right()), v3_dot(h.normal, frame.up)];
        if geom::len(n2) < 0.5 || out.is_empty() {
            continue;
        }
        let p = frame.project(h.point, origin);
        let side = |q: P2| geom::dot(geom::sub(q, p), n2);
        let input = std::mem::take(&mut out);
        for j in 0..input.len() {
            let a = input[j];
            let b = input[(j + 1) % input.len()];
            let (sa, sb) = (side(a), side(b));
            if sa >= 0.0 {
                out.push(a);
            }
            if (sa >= 0.0) != (sb >= 0.0) {
                out.push(geom::lerp(a, b, sa / (sa - sb)));
            }
        }
    }
    out
}

/// The cutting line's markup on the parent: where the thick strokes go (the
/// ends and every change of direction, ISO 128-40) and, per end, the
/// direction its arrow points (the right-hand normal of its own segment).
pub struct CutMarkup {
    pub corners: Vec<P2>,
    pub arrows: [(P2, P2); 2],
}

pub fn markup(path: &[P2]) -> CutMarkup {
    let n = path.len();
    let first = section_view_dir_2d(&[path[0], path[1]]);
    let last = section_view_dir_2d(&[path[n - 2], path[n - 1]]);
    CutMarkup {
        corners: path[1..n - 1].to_vec(),
        arrows: [(path[0], first), (path[n - 1], last)],
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::Orientation;
    use crate::projection::{orientation_frame, section_frame};

    fn close3(a: V3, b: V3) -> bool {
        (0..3).all(|i| (a[i] - b[i]).abs() < 1e-9)
    }

    #[test]
    fn stepped_path_has_one_piece_per_cut_and_a_seam_per_jog() {
        // In the top view: cut along y = -10 from x = -50 to 0, jog to y = 10, cut on to x = 50.
        let top = orientation_frame(&Orientation::Top);
        let path = [[-50.0, -10.0], [0.0, -10.0], [0.0, 10.0], [50.0, 10.0]];
        assert_eq!(stepped_roles(&path), vec![true, false, true]);
        let (pieces, seams) = cut_pieces(&top, [0.0; 3], &path, false);
        assert_eq!(pieces.len(), 2);
        assert_eq!(seams.len(), 1);
        // Line drawn left to right: the view looks toward -y (the right-hand side).
        let n = pieces[0].plane.normal;
        assert!(close3(n, [0.0, -1.0, 0.0]), "{n:?}");
        assert!(close3(pieces[1].plane.normal, n));
        assert!((pieces[0].plane.point[1] + 10.0).abs() < 1e-9);
        assert!((pieces[1].plane.point[1] - 10.0).abs() < 1e-9);
        // The first piece keeps x <= 0, the second x >= 0.
        assert!(close3(pieces[0].bounds[0].normal, [-1.0, 0.0, 0.0]));
        assert!(close3(pieces[1].bounds[0].normal, [1.0, 0.0, 0.0]));
        assert!(close3(seams[0].normal, [1.0, 0.0, 0.0]));
        assert!(pieces.iter().all(|p| p.revolve.is_none()));
    }

    #[test]
    fn aligned_arm_revolves_into_the_first_plane() {
        // Top view: first arm from the left to the centre, second arm up-right at 45°.
        let top = orientation_frame(&Orientation::Top);
        let path = [[-40.0, 0.0], [0.0, 0.0], [30.0, 30.0]];
        let (pieces, seams) = cut_pieces(&top, [0.0; 3], &path, true);
        assert_eq!((pieces.len(), seams.len()), (2, 1));
        let r = pieces[1].revolve.expect("second arm revolves");
        // The second arm's direction lands on the first arm's (+x).
        let d = r.apply([30.0, 30.0, 0.0]);
        assert!((d[1]).abs() < 1e-9 && d[0] > 0.0, "{d:?}");
        // And its cutting plane's normal lands on the first plane's.
        let nb = rotate(pieces[1].plane.normal, r.axis, r.angle);
        assert!(close3(nb, pieces[0].plane.normal), "{nb:?}");
        // The view of the revolved piece: projecting R(x) = projecting x with the inverse frame.
        let frame = section_frame(&top, &[path[0], path[1]]);
        let (f2, o2) = pieces[1].projection(&frame, [1.0, 2.0, 3.0]);
        let x = [12.0, 7.0, 4.0];
        let a = frame.project(r.apply(x), [1.0, 2.0, 3.0]);
        let b = f2.project(x, o2);
        assert!((a[0] - b[0]).abs() < 1e-9 && (a[1] - b[1]).abs() < 1e-9);
    }

    #[test]
    fn seam_lines_are_dropped_and_others_kept() {
        let mut g = ViewGeometry {
            visible: vec![
                vec![[0.0, -5.0], [0.0, 5.0]],
                vec![[-10.0, 5.0], [10.0, 5.0]],
            ],
            ..ViewGeometry::default()
        };
        let front = orientation_frame(&Orientation::Front);
        drop_seam_lines(
            &mut g,
            &front,
            [0.0; 3],
            &[Seam {
                point: [0.0; 3],
                normal: [1.0, 0.0, 0.0],
            }],
        );
        assert_eq!(g.visible.len(), 1);
        assert_eq!(g.visible[0][0], [-10.0, 5.0]);
    }

    #[test]
    fn clip_keeps_the_piece_side() {
        let front = orientation_frame(&Orientation::Front);
        let sq = vec![[-5.0, -5.0], [5.0, -5.0], [5.0, 5.0], [-5.0, 5.0]];
        let half = clip_to_bounds(
            &sq,
            &front,
            [0.0; 3],
            &[HalfSpace {
                point: [0.0; 3],
                normal: [1.0, 0.0, 0.0],
            }],
        );
        let b = geom::bbox_of(&half).unwrap();
        assert!(
            (b[0][0]).abs() < 1e-9 && (b[1][0] - 5.0).abs() < 1e-9,
            "{b:?}"
        );
    }
}
