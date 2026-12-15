//! Holes on a pitch circle (bolt circles), found from a view's hole centres,
//! and their angular locations.
//!
//! A drafter locates holes on a bolt circle by the pitch diameter and angles
//! from the circle's centre, not by X/Y ordinates (ISO 129-1 §9.3, ASME
//! Y14.5 polar dimensioning), the way SolidWorks' auto-dimension does for
//! circular patterns. A rectangular grid of holes that
//! happens to lie on a circle (the four corners of a plate) stays a grid.

use crate::geom::{self, P2};

/// Holes `members` (view-local centres, counter-clockwise from the first
/// one past the +X axis) on a circle of `radius` about `center`.
#[derive(Debug, Clone, PartialEq)]
pub struct PitchCircle {
    pub center: P2,
    pub radius: f64,
    pub members: Vec<P2>,
    /// All gaps between neighbours equal (a full or partial circular pattern).
    pub equal: bool,
    /// Equal gaps all the way round (the last hole is one gap from the first).
    pub full: bool,
}

impl PitchCircle {
    /// Angle (degrees, 0..360) of a member about the centre.
    pub fn angle_of(&self, p: P2) -> f64 {
        geom::angle_deg(geom::sub(p, self.center)).rem_euclid(360.0)
    }
    /// Degrees from each member to the next, counter-clockwise (the last
    /// gap wraps to the first member).
    pub fn gaps(&self) -> Vec<f64> {
        let a: Vec<f64> = self.members.iter().map(|p| self.angle_of(*p)).collect();
        (0..a.len())
            .map(|i| (a[(i + 1) % a.len()] - a[i]).rem_euclid(360.0))
            .collect()
    }
}

/// Gap equality, in degrees.
const ANGLE_TOL: f64 = 0.05;

fn on_circle(c: P2, r: f64, p: P2) -> bool {
    (geom::dist(c, p) - r).abs() <= 1e-4 * r + 1e-3
}

/// Every centre shares its X with another centre and its Y with another: a
/// grid, which ordinates locate better.
fn is_grid(pts: &[P2]) -> bool {
    let shares = |axis: usize, i: usize| {
        pts.iter()
            .enumerate()
            .any(|(j, q)| j != i && (q[axis] - pts[i][axis]).abs() < 1e-3)
    };
    (0..pts.len()).all(|i| shares(0, i) && shares(1, i))
}

/// Bolt circles among `holes` (view-local centre and drill radius of each
/// distinct hole). `features`: centres of other round features (a bore, a
/// boss); `round`: the view's outline is a circle. Holes of one size on one
/// circle form a pattern when they are not a grid, or when they are equally
/// spaced round a round feature, a round part, or five or more of them.
pub fn find(holes: &[(P2, f64)], features: &[P2], round: bool) -> Vec<PitchCircle> {
    let mut out: Vec<PitchCircle> = Vec::new();
    let mut taken = vec![false; holes.len()];
    // Sizes, largest pattern first (deterministic: by radius, then order).
    let mut sizes: Vec<f64> = holes.iter().map(|h| h.1).collect();
    sizes.sort_by(f64::total_cmp);
    sizes.dedup_by(|a, b| (*a - *b).abs() < 1e-3);
    for size in sizes {
        loop {
            let idx: Vec<usize> = (0..holes.len())
                .filter(|&i| !taken[i] && (holes[i].1 - size).abs() < 1e-3)
                .take(48)
                .collect();
            if idx.len() < 3 {
                break;
            }
            let mut best: Option<(P2, f64, Vec<usize>)> = None;
            for a in 0..idx.len() {
                for b in a + 1..idx.len() {
                    for c in b + 1..idx.len() {
                        let (pa, pb, pc) = (holes[idx[a]].0, holes[idx[b]].0, holes[idx[c]].0);
                        let Some((ctr, r)) = geom::circle_3pt(pa, pb, pc) else {
                            continue;
                        };
                        if r < 2.0 * size || !r.is_finite() {
                            continue;
                        }
                        let on: Vec<usize> = idx
                            .iter()
                            .copied()
                            .filter(|&i| on_circle(ctr, r, holes[i].0))
                            .collect();
                        if best.as_ref().is_none_or(|b| on.len() > b.2.len()) {
                            best = Some((ctr, r, on));
                        }
                    }
                }
            }
            let Some((ctr, r, on)) = best else { break };
            if on.len() < 3 {
                break;
            }
            // Snap the centre onto a round feature there (exact pitch values).
            let ctr = features
                .iter()
                .copied()
                .find(|f| geom::dist(*f, ctr) < 1e-3)
                .unwrap_or(ctr);
            let mut members: Vec<P2> = on.iter().map(|&i| holes[i].0).collect();
            let ang = |p: &P2| geom::angle_deg(geom::sub(*p, ctr)).rem_euclid(360.0);
            members.sort_by(|a, b| ang(a).total_cmp(&ang(b)));
            let mut pc = PitchCircle {
                center: ctr,
                radius: r,
                members,
                equal: false,
                full: false,
            };
            let gaps = pc.gaps();
            let n = gaps.len();
            let step = gaps[..n - 1].iter().sum::<f64>() / (n - 1) as f64;
            pc.equal = gaps[..n - 1].iter().all(|g| (g - step).abs() < ANGLE_TOL);
            pc.full = pc.equal && (gaps[n - 1] - step).abs() < ANGLE_TOL;
            if !pc.full && pc.equal {
                // A partial pattern starts after its widest gap.
                let widest = (0..n)
                    .max_by(|a, b| gaps[*a].total_cmp(&gaps[*b]))
                    .unwrap_or(0);
                pc.members.rotate_left((widest + 1) % n);
            } else if !pc.equal {
                let widest = (0..n)
                    .max_by(|a, b| gaps[*a].total_cmp(&gaps[*b]))
                    .unwrap_or(0);
                pc.members.rotate_left((widest + 1) % n);
                // Unequal gaps may still be equal along the run that skips the widest one.
                let g = pc.gaps();
                let s = g[0];
                pc.equal = g[..n - 1].iter().all(|x| (x - s).abs() < ANGLE_TOL);
            }
            let centred = features.iter().any(|f| geom::dist(*f, ctr) < 1e-3);
            let pts: Vec<P2> = pc.members.clone();
            // Any three points lie on some circle: three holes need more
            // evidence (equal spacing, or a round feature at the centre).
            let evident = pts.len() >= 4 || pc.equal || centred;
            let pattern = evident
                && (!is_grid(&pts)
                    || ((pc.full || pc.equal) && (centred || round || pts.len() >= 5)));
            for &i in &on {
                taken[i] = true;
            }
            if pattern {
                out.push(pc);
            }
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ring(n: usize, r: f64, start_deg: f64, step_deg: f64) -> Vec<(P2, f64)> {
        (0..n)
            .map(|i| {
                let a = (start_deg + step_deg * i as f64).to_radians();
                ([r * a.cos(), r * a.sin()], 3.3)
            })
            .collect()
    }

    #[test]
    fn six_equal_holes_round_a_bore() {
        let holes = ring(6, 35.0, 30.0, 60.0);
        let found = find(&holes, &[[0.0, 0.0]], true);
        assert_eq!(found.len(), 1);
        let pc = &found[0];
        assert!((pc.radius - 35.0).abs() < 1e-9);
        assert_eq!(pc.center, [0.0, 0.0]);
        assert!(pc.equal && pc.full);
        assert_eq!(pc.members.len(), 6);
        assert!((pc.angle_of(pc.members[0]) - 30.0).abs() < 1e-6);
    }

    #[test]
    fn rectangle_corners_stay_a_grid() {
        let holes: Vec<(P2, f64)> = [[10.0, 10.0], [110.0, 10.0], [10.0, 70.0], [110.0, 70.0]]
            .iter()
            .map(|p| (*p, 3.25))
            .collect();
        assert!(find(&holes, &[[60.0, 40.0]], false).is_empty());
        // Holes clicked by eye are not on one circle either.
        let eye: Vec<(P2, f64)> = [[10.1, 9.8], [110.0, 10.3], [9.7, 70.1], [110.2, 69.9]]
            .iter()
            .map(|p| (*p, 3.25))
            .collect();
        assert!(find(&eye, &[[60.0, 40.0]], false).is_empty());
    }

    #[test]
    fn uneven_holes_on_a_circle_and_a_partial_pattern() {
        // Three holes at 0°, 50° and 130° round a boss: a circle but no grid.
        let mut holes = ring(1, 40.0, 0.0, 0.0);
        holes.extend(ring(1, 40.0, 50.0, 0.0));
        holes.extend(ring(1, 40.0, 130.0, 0.0));
        assert!(
            find(&holes, &[], false).is_empty(),
            "any three points are on a circle"
        );
        let f = find(&holes, &[[0.0, 0.0]], false);
        assert_eq!(f.len(), 1);
        assert!(!f[0].equal);
        let gaps = f[0].gaps();
        assert!(
            (gaps[0] - 50.0).abs() < 1e-6 && (gaps[1] - 80.0).abs() < 1e-6,
            "{gaps:?}"
        );
        // Four holes 30° apart on an arc: equal but not full, starting at the first of the run.
        let arc = ring(4, 50.0, 100.0, 30.0);
        let f = find(&arc, &[], false);
        assert_eq!(f.len(), 1);
        assert!(f[0].equal && !f[0].full);
        assert!((f[0].angle_of(f[0].members[0]) - 100.0).abs() < 1e-6);
    }
}
