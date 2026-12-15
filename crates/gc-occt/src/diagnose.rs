//! Why a shell or a fillet failed, and the largest size that works.
//!
//! These run after the operation has failed, so they may take a few more
//! kernel calls: OCCT's own findings (its offset pre-check, the fillet's
//! faulty contours), a scan of the faces' curvature, edges tried one by one,
//! and a short bisection on the size. Stable indices throughout; the caller
//! turns them into names.

use std::time::{Duration, Instant};

use crate::error::Result;
use crate::ffi;
use crate::shape::{v3, Shape, Vec3};

/// Bisection stops after this many probes…
const MAX_PROBES: usize = 8;
/// …or when the bracket is within this fraction of the size found…
const REL_TOL: f64 = 0.02;
/// …or after this long (each probe is a whole kernel operation).
const BUDGET: Duration = Duration::from_secs(8);
/// At most this many edges are tried one by one.
const MAX_SINGLE_EDGES: usize = 24;

/// A point of a face that curves tighter than the wall is thick.
#[derive(Debug, Clone, PartialEq)]
pub struct TightSpot {
    /// Stable face index.
    pub face: u32,
    /// Radius of curvature there, towards the side the wall grows into.
    pub radius: f64,
    pub at: Vec3,
}

/// What can be determined about a failed [`Shape::shell`].
#[derive(Debug, Clone, PartialEq, Default)]
pub struct ShellDiagnosis {
    /// OCCT's offset pre-check finding, if it objected to the input.
    pub input_error: Option<String>,
    /// The face, edge or vertex the pre-check names.
    pub bad_face: Option<u32>,
    pub bad_edge: Option<u32>,
    pub bad_vertex: Option<Vec3>,
    /// The kept face that curves tightest towards the wall (planes never do).
    pub tightest: Option<TightSpot>,
    /// Points of kept faces where the normal is undefined (apexes, poles):
    /// an offset cannot be built through them.
    pub singular: Vec<Vec3>,
    /// The sharpest crease between two kept faces that are not tangent
    /// (edge index, angle between their normals in radians, under 45°):
    /// OCCT's join offset has to intersect the two offset surfaces there,
    /// which often fails between freeform faces.
    pub crease: Option<(u32, f64)>,
    /// The largest thickness (same sign as asked) for which the shell
    /// succeeds, found by bisection; `None` when none of the probes did or
    /// it was not asked for.
    pub max_thickness: Option<f64>,
    /// The thinnest thickness probed (absolute), when none worked.
    pub thinnest_tried: Option<f64>,
    /// A thickness that worked in the bisection while the size it would be
    /// shown as (rounded down) and a little below did not: OCCT is erratic
    /// here, so no thickness is offered.
    pub erratic_near: Option<f64>,
}

impl ShellDiagnosis {
    /// The tight spot when it explains the failure: the wall is thicker than
    /// the radius there.
    pub fn too_thick_at(&self, thickness: f64) -> Option<&TightSpot> {
        self.tightest
            .as_ref()
            .filter(|t| thickness.abs() >= t.radius * (1.0 - 1e-6))
    }
}

/// Why a fillet blend failed (OCCT's `ChFiDS_ErrorStatus`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BlendFailure {
    /// OCCT gave no specific status.
    Error,
    /// The blend could not be carried along the edge.
    Walking,
    /// The blend could not start: the radius does not fit between the faces.
    Start,
    /// The blend surface would twist over itself.
    Twisted,
}

impl BlendFailure {
    fn from_status(s: u8) -> Option<Self> {
        match s {
            0 => None,
            2 => Some(Self::Walking),
            3 => Some(Self::Start),
            4 => Some(Self::Twisted),
            _ => Some(Self::Error),
        }
    }

    pub fn describe(self) -> &'static str {
        match self {
            Self::Error => "OCCT could not compute the blend",
            Self::Walking => {
                "the blend could not be carried along the edge (the radius is too large for an adjacent face, or the faces turn too sharply)"
            }
            Self::Start => "the blend could not start: the radius does not fit between the adjacent faces",
            Self::Twisted => {
                "the blend surface would twist over itself (the radius is larger than the edge's curvature allows)"
            }
        }
    }
}

/// What can be determined about a failed [`Shape::fillet`].
#[derive(Debug, Clone, PartialEq, Default)]
pub struct FilletDiagnosis {
    /// The requested edges that fail: those in a contour OCCT could not
    /// blend, or else those that fail on their own. Empty when every edge
    /// works alone and they only fail together.
    pub failing_edges: Vec<u32>,
    /// OCCT's status for the failing contours, when it gave one.
    pub blend: Option<BlendFailure>,
    /// The exception OCCT raised, when it raised one (class and message).
    pub exception: Option<String>,
    /// Built, but not a valid solid.
    pub invalid_result: bool,
    /// Vertices where OCCT could not join the blends that meet there.
    pub vertices: Vec<Vec3>,
    /// Edges were tried one by one (OCCT's contour data named none).
    pub tried_singly: bool,
    /// The largest radius that works on all the requested edges, found by
    /// bisection; `None` when none of the probes did or it was not asked for.
    pub max_radius: Option<f64>,
    /// A radius that worked in the bisection while the size it would be shown
    /// as (rounded down) and a little below did not: no radius is offered.
    pub erratic_near: Option<f64>,
}

/// A size as messages show it: rounded down to 0.1 mm from 10 mm, to 0.01 mm
/// from 1 mm, else to 0.001 mm (gc-features `mm_down`). Keeps the sign.
pub fn shown_size(v: f64) -> f64 {
    let a = v.abs();
    let step = if a >= 10.0 {
        0.1
    } else if a >= 1.0 {
        0.01
    } else {
        0.001
    };
    v.signum() * (a / step).floor() * step
}

/// The size to offer after a bisection found `found` working: the size as
/// shown, tried itself, then a little lower twice. OCCT's success is not
/// always monotonic near a limit (7.9 shells a creased loft at 0.8148 mm but
/// not at 0.814), so a size is offered only once the printed value worked.
fn verified(found: f64, mut ok: impl FnMut(f64) -> bool) -> Option<f64> {
    let mut t = shown_size(found);
    for _ in 0..3 {
        if t <= 0.0 {
            return None;
        }
        if ok(t) {
            return Some(t);
        }
        t = shown_size(t * 0.9);
    }
    None
}

/// Largest `x` in (0, `hi`) with `ok(x)`, assuming it holds below a limit and
/// not above; `Err(smallest probed)` when no probe held.
fn largest_ok(hi: f64, probes: usize, ok: impl FnMut(f64) -> bool) -> Result<f64, f64> {
    largest_ok_budget(hi, probes, Instant::now() + BUDGET, ok)
}

fn largest_ok_budget(
    hi: f64,
    probes: usize,
    deadline: Instant,
    mut ok: impl FnMut(f64) -> bool,
) -> Result<f64, f64> {
    let (mut lo, mut hi) = (0.0f64, hi);
    let mut found = None;
    let mut probe = hi / 2.0;
    for _ in 0..probes {
        if Instant::now() >= deadline {
            break;
        }
        if ok(probe) {
            lo = probe;
            found = Some(probe);
        } else {
            hi = probe;
        }
        if (found.is_some() && hi - lo <= REL_TOL * lo) || Instant::now() >= deadline {
            break;
        }
        probe = 0.5 * (lo + hi);
    }
    found.ok_or(hi)
}

impl Shape {
    /// The largest draft (degrees, at most `angle_deg`, same sign) that
    /// [`Shape::draft`] takes on all of `faces` together, by bisection, as
    /// shown and verified; `None` when no smaller angle works either.
    pub fn draft_max_deg(
        &self,
        faces: &[u32],
        origin: Vec3,
        normal: Vec3,
        angle_deg: f64,
    ) -> Option<f64> {
        let sign = angle_deg.signum();
        let ok = |a: f64| {
            self.draft(faces, origin, normal, (sign * a).to_radians())
                .is_ok()
        };
        let found = largest_ok(angle_deg.abs(), MAX_PROBES + 4, ok).ok()?;
        verified(found, ok).map(|a| sign * a)
    }

    /// Why [`Shape::shell`] with these arguments fails: OCCT's pre-check
    /// finding, the face that curves tighter than the wall, apexes; with
    /// `find_max`, also the largest thickness that works (a few more shells).
    pub fn shell_diagnosis(
        &self,
        faces: &[u32],
        thickness: f64,
        find_max: bool,
    ) -> Result<ShellDiagnosis> {
        let c = ffi::shell_check(self.raw(), faces, thickness)?;
        let mut d = ShellDiagnosis {
            input_error: (!c.input_error.is_empty()).then(|| c.input_error.to_string()),
            singular: c.singular.iter().map(|p| v3(*p)).collect(),
            ..Default::default()
        };
        match c.bad_kind {
            1 => d.bad_face = Some(c.bad_index),
            2 => d.bad_edge = Some(c.bad_index),
            3 => d.bad_vertex = Some(v3(c.bad_point)),
            _ => {}
        }
        if c.has_crease {
            d.crease = Some((c.crease_edge, c.crease_angle));
        }
        if c.has_tight {
            d.tightest = Some(TightSpot {
                face: c.tight_face,
                radius: c.tight_radius,
                at: v3(c.tight_at),
            });
        }
        if find_max {
            let sign = thickness.signum();
            let ok = |t: f64| self.shell(faces, sign * t).is_ok();
            // A wall thicker than a face's radius folds over itself, so just inside
            // that radius is the limit when it works: no need to bisect (each probe
            // is a whole shell, seconds on a freeform part).
            let hint = d.too_thick_at(thickness).map(|t| t.radius * 0.98);
            let found = match hint {
                Some(h) if ok(h) => Ok(h),
                Some(h) => largest_ok(h, MAX_PROBES, ok),
                // A crease fails the offset whatever the thickness: one probe shows it.
                None if d.crease.is_some() => largest_ok(thickness.abs() / 2.0, 1, ok),
                None => largest_ok(thickness.abs(), MAX_PROBES, ok),
            };
            match found {
                Ok(t) => match verified(t, ok) {
                    Some(v) => d.max_thickness = Some(sign * v),
                    None => d.erratic_near = Some(t),
                },
                Err(t) => d.thinnest_tried = Some(t),
            }
        }
        Ok(d)
    }

    /// Why [`Shape::fillet`] with these arguments fails: the edges OCCT
    /// could not blend and why, or else the edges that fail on their own;
    /// with `find_max`, also the largest radius that works on all of them.
    pub fn fillet_diagnosis(
        &self,
        edges: &[u32],
        radius: f64,
        find_max: bool,
    ) -> Result<FilletDiagnosis> {
        let c = ffi::fillet_check(self.raw(), edges, radius)?;
        let mut d = FilletDiagnosis {
            failing_edges: edges
                .iter()
                .copied()
                .filter(|e| c.faulty_edges.contains(e))
                .collect(),
            blend: c
                .faulty_status
                .iter()
                .find_map(|s| BlendFailure::from_status(*s)),
            exception: (!c.exception.is_empty()).then(|| c.exception.to_string()),
            invalid_result: c.done && !c.valid,
            vertices: c.faulty_vertices.iter().map(|p| v3(*p)).collect(),
            ..Default::default()
        };
        if d.failing_edges.is_empty() {
            if edges.len() == 1 {
                d.failing_edges = edges.to_vec();
            } else {
                d.tried_singly = true;
                let start = Instant::now();
                for &e in edges.iter().take(MAX_SINGLE_EDGES) {
                    if start.elapsed() > BUDGET {
                        break;
                    }
                    if self.fillet(&[e], radius).is_err() {
                        d.failing_edges.push(e);
                    }
                }
            }
        }
        if find_max {
            let ok = |r: f64| self.fillet(edges, r).is_ok();
            if let Ok(r) = largest_ok(radius, MAX_PROBES, ok) {
                match verified(r, ok) {
                    Some(v) => d.max_radius = Some(v),
                    None => d.erratic_near = Some(r),
                }
            }
        }
        Ok(d)
    }

    /// Largest verified fillet radius in (0, `radius`) on `edges`, stopping at
    /// `budget`. Unlike [`Shape::fillet_diagnosis`], skips the initial
    /// `fillet_check` when the caller already knows `edges` fail at `radius`.
    pub fn fillet_max_radius(&self, edges: &[u32], radius: f64, budget: Duration) -> Option<f64> {
        let deadline = Instant::now() + budget;
        let ok = |r: f64| self.fillet(edges, r).is_ok();
        let found = largest_ok_budget(radius, 6, deadline, ok).ok()?;
        if Instant::now() >= deadline {
            return None;
        }
        verified(found, ok)
    }
}
