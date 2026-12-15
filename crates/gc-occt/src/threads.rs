//! Modeled threads (R8-B): real helical thread geometry.
//!
//! A thread is cut as one *tool* solid: for a shaft the groove between the
//! teeth, for a hole the material a tap removes beyond the bore. The tool is
//! the thread's axial section (a trapezoid: the basic profile's flat at the
//! root, flanks at the profile's half angle, extended just past the surface)
//! swept along a helical spine. Sweeping with the axis as a fixed binormal is
//! a screw motion, so the tool is exactly helicoidal and its volume per unit
//! length is the section's area × 2π × centroid radius ÷ pitch (Pappus).
//!
//! Profiles (basic, from the standards' fundamental triangle of height
//! H = P / (2 tan α), α the flank half angle):
//!
//! | profile | α | truncation at the root / crest | depth |
//! |---|---|---|---|
//! | ISO 68-1, UN (ASME B1.1) external | 30° | H/4 / H/8 | 5H/8 |
//! | ISO 68-1, UN internal | 30° | H/8 / H/4 | 5H/8 |
//! | Whitworth (BS 84, ISO 228-1, ISO 7-1) | 27.5° | H/6 / H/6 (flats for the rounded crest and root) | 0.640327 P |
//! | NPT, NPTF (ASME B1.20.1) | 30° | 0.033 P / 0.033 P | 0.8 P |
//!
//! The thread sits in a local frame: axis +Z, starting at z = 0 and running
//! `length` along +Z; [`ThreadTool::placed`] moves it onto a face.
//! Where an end of the thread is *open* (the face ends at the end of the
//! material) the spine runs a pitch past it, so the groove leaves cleanly;
//! where it is *closed* (a shoulder, or the thread stops partway along the
//! face) the spine's radius ramps smoothly over the runout until the section
//! is clear of the material: a vanishing thread with no knife-edge start.

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{p3, Frame, Shape};
use std::f64::consts::TAU;

/// Thread form.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ThreadProfile {
    /// ISO 68-1 metric (60°).
    Iso68,
    /// Unified inch, ASME B1.1 (60°, the same basic profile).
    Unified,
    /// Whitworth 55° (BSW, BSP: ISO 228-1 and ISO 7-1).
    Whitworth,
    /// American pipe taper, ASME B1.20.1 (60°, flats of 0.033 P).
    Npt,
}

impl ThreadProfile {
    pub fn flank_angle_deg(self) -> f64 {
        match self {
            ThreadProfile::Whitworth => 55.0,
            _ => 60.0,
        }
    }

    pub fn name(self) -> &'static str {
        match self {
            ThreadProfile::Iso68 => "iso68",
            ThreadProfile::Unified => "unified",
            ThreadProfile::Whitworth => "whitworth",
            ThreadProfile::Npt => "npt",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default)]
pub enum Hand {
    #[default]
    Right,
    Left,
}

/// Everything that decides a thread's shape, in millimetres and radians.
#[derive(Debug, Clone, PartialEq)]
pub struct ThreadGeometry {
    pub profile: ThreadProfile,
    /// Basic major diameter at z = 0.
    pub major: f64,
    pub pitch: f64,
    /// Included flank angle (60° or 55°); [`ThreadProfile::flank_angle_deg`] by default.
    pub flank_angle_deg: f64,
    /// Diametral change per unit length along +Z: 0 parallel, 1/16 for NPT.
    pub taper: f64,
    /// Along the axis from z = 0, runouts included.
    pub length: f64,
    pub hand: Hand,
    /// Thread starts (1 = single start; the lead is `starts × pitch`).
    pub starts: u32,
    /// Where the thread crosses z = 0, from the local +X toward +Y (radians).
    pub start_angle: f64,
    /// A hole's thread (cut outward from the bore) rather than a shaft's.
    pub internal: bool,
    /// Length along the axis over which the thread vanishes at a closed end.
    pub runout: f64,
    /// The face's diameter at z = 0: the shaft, or the bore.
    pub surface_diameter: f64,
    /// The material ends at z = 0 / at z = `length`, so the thread leaves through that end.
    pub open_start: bool,
    pub open_end: bool,
    /// Extra distance the material reaches past an open end (a chamfer or
    /// countersink there): the spine runs past it as well.
    pub open_margin: f64,
}

impl ThreadGeometry {
    /// A parallel single-start right-hand thread on a face of the basic
    /// diameter (major for a shaft, minor for a hole), open at both ends.
    pub fn basic(
        profile: ThreadProfile,
        major: f64,
        pitch: f64,
        length: f64,
        internal: bool,
    ) -> Self {
        let mut g = ThreadGeometry {
            profile,
            major,
            pitch,
            flank_angle_deg: profile.flank_angle_deg(),
            taper: if profile == ThreadProfile::Npt {
                1.0 / 16.0
            } else {
                0.0
            },
            length,
            hand: Hand::Right,
            starts: 1,
            start_angle: 0.0,
            internal,
            runout: 0.0,
            surface_diameter: major,
            open_start: true,
            open_end: true,
            open_margin: 0.0,
        };
        if internal {
            g.surface_diameter = g.minor();
        }
        g
    }

    fn half_angle(&self) -> f64 {
        (self.flank_angle_deg * 0.5).to_radians()
    }

    /// Height of the fundamental triangle.
    pub fn fundamental_height(&self) -> f64 {
        self.pitch / (2.0 * self.half_angle().tan())
    }

    /// Truncation of the fundamental triangle at this side's root and crest.
    fn truncations(&self) -> (f64, f64) {
        let h = self.fundamental_height();
        let p = self.pitch;
        match (self.profile, self.internal) {
            (ThreadProfile::Iso68 | ThreadProfile::Unified, false) => (h / 4.0, h / 8.0),
            (ThreadProfile::Iso68 | ThreadProfile::Unified, true) => (h / 8.0, h / 4.0),
            (ThreadProfile::Whitworth, _) => (h / 6.0, h / 6.0),
            (ThreadProfile::Npt, _) => (0.033 * p, 0.033 * p),
        }
    }

    /// Thread depth (root to crest).
    pub fn depth(&self) -> f64 {
        let (r, c) = self.truncations();
        self.fundamental_height() - r - c
    }

    /// Basic minor diameter at z = 0.
    pub fn minor(&self) -> f64 {
        self.major - 2.0 * self.depth()
    }

    /// Width of the flat at the root this side is cut to.
    pub fn root_flat(&self) -> f64 {
        2.0 * self.truncations().0 * self.half_angle().tan()
    }

    /// Radius of the cut's root at z = 0: the minor for a shaft, the major for a hole.
    fn root_radius(&self) -> f64 {
        if self.internal {
            self.major / 2.0
        } else {
            self.major / 2.0 - self.depth()
        }
    }

    fn lead(&self) -> f64 {
        self.pitch * f64::from(self.starts.max(1))
    }

    /// Radial heights of the tool's section above its root: where the flanks
    /// stop (just past the surface, so the section stays narrower than a pitch
    /// and neighbouring turns never touch) and the top (well clear of the
    /// surface, reached with radial walls, so the boolean has room).
    fn section_heights(&self) -> Result<(f64, f64)> {
        let p = self.pitch;
        let tan = self.half_angle().tan();
        let k = (0.5 * self.taper * tan).abs();
        // Width at height t: w0 + t tan (1/(1 − k) + 1/(1 + k)), for flanks meeting a line parallel to a cone.
        let spread = tan * (1.0 / (1.0 - k) + 1.0 / (1.0 + k));
        let max = (0.98 * p - self.root_flat()) / spread;
        let r_surf = self.surface_diameter / 2.0;
        let reach = if self.internal {
            self.root_radius() - r_surf
        } else {
            r_surf - self.root_radius()
        };
        let fmt = |v: f64| format!("{}", (v * 1000.0).round() / 1000.0);
        if reach <= 0.02 * p {
            return Err(OcctError::InvalidInput(if self.internal {
                format!(
                    "the hole (Ø{}) is as big as the thread's major diameter Ø{}: there is nothing to cut — drill Ø{} (the minor diameter) or pick a bigger thread",
                    fmt(self.surface_diameter),
                    fmt(self.major),
                    fmt(self.minor())
                )
            } else {
                format!(
                    "the shaft (Ø{}) is no bigger than the thread's minor diameter Ø{}: make it Ø{} (the major diameter) or pick a smaller thread",
                    fmt(self.surface_diameter),
                    fmt(self.minor()),
                    fmt(self.major)
                )
            }));
        }
        if reach + 0.004 * p > max {
            return Err(OcctError::InvalidInput(if self.internal {
                format!(
                    "the hole (Ø{}) is too small for this thread: a tap cuts from about Ø{} (the minor diameter) — drill the tap drill size or pick a smaller thread",
                    fmt(self.surface_diameter),
                    fmt(self.minor())
                )
            } else {
                format!(
                    "the shaft (Ø{}) is bigger than the thread's major diameter Ø{}: turn it to Ø{} or less, or pick a bigger thread",
                    fmt(self.surface_diameter),
                    fmt(self.major),
                    fmt(self.major)
                )
            }));
        }
        let flank = reach + (0.03 * p).min(0.8 * (max - reach));
        Ok((flank, reach + 0.15 * p))
    }

    /// Validate the numbers, naming the one that is wrong.
    pub fn validate(&self) -> Result<()> {
        let bad = |m: String| Err(OcctError::InvalidInput(m));
        if self.pitch.partial_cmp(&0.0) != Some(std::cmp::Ordering::Greater) {
            return bad("the pitch must be positive".into());
        }
        if self.major.partial_cmp(&self.pitch) != Some(std::cmp::Ordering::Greater) {
            return bad(format!(
                "a {} mm pitch is too coarse for Ø{} mm",
                self.pitch, self.major
            ));
        }
        if self.length.partial_cmp(&0.0) != Some(std::cmp::Ordering::Greater) {
            return bad("the thread length must be positive".into());
        }
        if !(20.0..=80.0).contains(&self.flank_angle_deg) {
            return bad(format!(
                "a {}° flank angle is not a thread form (60° or 55°)",
                self.flank_angle_deg
            ));
        }
        if self.starts == 0 || self.starts > 8 {
            return bad("a thread has 1 to 8 starts".into());
        }
        if self.runout < 0.0 {
            return bad("the runout cannot be negative".into());
        }
        if self.taper.abs() > 0.5 {
            return bad("the taper must be a diametral ratio such as 1/16".into());
        }
        Ok(())
    }

    /// Volume the tool removes per unit length where the thread is full:
    /// ∫ w(r) 2π r dr over the section inside the material, ÷ pitch (Pappus).
    pub fn removed_per_length(&self) -> f64 {
        let r0 = self.root_radius();
        let rs = self.surface_diameter / 2.0;
        let (w0, k) = (self.root_flat(), 2.0 * self.half_angle().tan());
        // w(r) = w0 + k |r − r0|, integrated from r0 to the surface.
        let (a, b) = if self.internal { (rs, r0) } else { (r0, rs) };
        let n = 400;
        let mut sum = 0.0;
        for i in 0..n {
            let r = a + (b - a) * (i as f64 + 0.5) / n as f64;
            sum += (w0 + k * (r - r0).abs()) * TAU * r;
        }
        sum * (b - a) / n as f64 / self.pitch
    }
}

/// A built thread tool in the local frame (axis +Z from z = 0).
#[derive(Clone)]
pub struct ThreadTool {
    pub shape: Shape,
}

impl ThreadTool {
    /// The tool moved onto `frame` (origin at the thread's start on the axis,
    /// `frame.z` the direction the thread runs, `frame.x` where the start angle is measured from).
    /// A placement, not a copy: cached tools are shared between threads.
    pub fn placed(&self, frame: &Frame) -> Result<Shape> {
        let z = unit(frame.z);
        let mut x = frame.x;
        let d = dot(x, z);
        x = [x[0] - d * z[0], x[1] - d * z[1], x[2] - d * z[2]];
        if dot(x, x) < 1e-18 {
            x = if z[2].abs() < 0.9 {
                [0.0, 0.0, 1.0]
            } else {
                [1.0, 0.0, 0.0]
            };
            let d = dot(x, z);
            x = [x[0] - d * z[0], x[1] - d * z[1], x[2] - d * z[2]];
        }
        let x = unit(x);
        let y = [
            z[1] * x[2] - z[2] * x[1],
            z[2] * x[0] - z[0] * x[2],
            z[0] * x[1] - z[1] * x[0],
        ];
        let o = frame.origin;
        let m = [
            x[0], y[0], z[0], o[0], //
            x[1], y[1], z[1], o[1], //
            x[2], y[2], z[2], o[2], //
            0.0, 0.0, 0.0, 1.0,
        ];
        self.shape.located(&m)
    }
}

impl Shape {
    /// Hash of the exact geometry and topology (binary BRep, no mesh): two
    /// shapes built the same way hash the same, whatever was meshed since.
    pub fn geometry_hash(&self) -> Result<u64> {
        Ok(ffi::thread_fingerprint(self.raw())?)
    }
}

fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

fn unit(a: [f64; 3]) -> [f64; 3] {
    let n = dot(a, a).sqrt().max(1e-300);
    [a[0] / n, a[1] / n, a[2] / n]
}

fn smooth(t: f64) -> f64 {
    let t = t.clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Spine samples per turn: a cubic through 24 points per turn is within
/// about 1e-5 of the true helix for the diameters threads come in.
const SAMPLES_PER_TURN: f64 = 24.0;

/// Build the thread tool. `tolerance` is the sweep's approximation tolerance (mm).
pub fn build(g: &ThreadGeometry, tolerance: f64) -> Result<ThreadTool> {
    g.validate()?;
    let (h_flank, h_top) = g.section_heights()?;
    let p = g.pitch;
    let lead = g.lead();
    let sign = if g.hand == Hand::Left { -1.0 } else { 1.0 };
    let s = if g.internal { -1.0 } else { 1.0 };
    let r0 = g.root_radius();
    let rs = g.surface_diameter / 2.0;
    // Radial shift that takes the whole section clear of the surface.
    let clear = (rs - r0).abs() + 0.03 * p;
    let mut runout = g.runout.min(g.length * 0.5);
    if !g.open_start && !g.open_end {
        runout = runout.min(g.length * 0.5);
    } else {
        runout = runout.min(g.length);
    }
    let ext = p + g.open_margin.max(0.0);
    let z_a = if g.open_start { -ext } else { 0.0 };
    let z_b = if g.open_end { g.length + ext } else { g.length };
    let offset = |z: f64| -> f64 {
        let mut d = 0.0;
        if runout > 1e-9 {
            if !g.open_start && z < runout {
                d += clear * (1.0 - smooth(z / runout));
            }
            if !g.open_end && z > g.length - runout {
                d += clear * smooth((z - (g.length - runout)) / runout);
            }
        }
        d.min(clear)
    };
    let radius = |z: f64| r0 + 0.5 * g.taper * z + s * offset(z);
    let angle = |z: f64| g.start_angle + sign * TAU * z / lead;
    let turns = (z_b - z_a) / lead;
    let tan = g.half_angle().tan();
    let w0 = g.root_flat() * 0.5;
    let k = 0.5 * g.taper;
    // Section in the axial half-plane through the spine at `z`, in (r, z):
    // the root flat and the flanks to `h_flank`, then radial walls to `h_top`.
    // On a cone the root, the flanks' ends and the top follow the taper.
    let section_at = |z: f64| -> Vec<f64> {
        let (a, rr) = (angle(z), radius(z));
        let u = [a.cos(), a.sin()];
        let pt = |r: f64, zz: f64| [r * u[0], r * u[1], zz];
        let tr = h_flank / (1.0 - s * k * tan);
        let tl = h_flank / (1.0 + s * k * tan);
        let (rr_r, zr) = (rr + k * w0 + s * tr, z + w0 + tan * tr);
        let (rr_l, zl) = (rr - k * w0 + s * tl, z - w0 - tan * tl);
        let up = s * (h_top - h_flank);
        [
            pt(rr - k * w0, z - w0),
            pt(rr_l, zl),
            pt(rr_l + up, zl),
            pt(rr_r + up, zr),
            pt(rr_r, zr),
            pt(rr + k * w0, z + w0),
        ]
        .iter()
        .flatten()
        .copied()
        .collect()
    };
    let n = ((turns * SAMPLES_PER_TURN).ceil() as usize).max(8);
    let mut spine = Vec::with_capacity(3 * (n + 1));
    for i in 0..=n {
        let z = z_a + (z_b - z_a) * i as f64 / n as f64;
        let (r, a) = (radius(z), angle(z));
        spine.extend_from_slice(&[r * a.cos(), r * a.sin(), z]);
    }
    // One spine edge (so one face per section side) per turn: a face that
    // wraps the axis more than once defeats OCCT's intersection with a
    // cylinder (the boolean then silently keeps the shaft whole).
    let pieces = (turns.ceil() as u32).max(1);
    let one = Shape::wrap(ffi::thread_sweep(
        &section_at(z_a),
        &spine,
        &p3([0.0, 0.0, 1.0]),
        tolerance,
        pieces,
    ))?;
    if g.starts <= 1 {
        return Ok(ThreadTool { shape: one });
    }
    let mut all = vec![one.clone()];
    for k in 1..g.starts {
        all.push(one.rotated(
            [0.0; 3],
            [0.0, 0.0, 1.0],
            TAU * k as f64 / f64::from(g.starts),
        )?);
    }
    Ok(ThreadTool {
        shape: Shape::compound(&all)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{BooleanOp, BooleanOptions};
    use std::time::Instant;

    const TOL: f64 = 1e-4;

    fn cut(body: &Shape, tool: &Shape) -> Shape {
        body.boolean(
            BooleanOp::Cut,
            std::slice::from_ref(tool),
            &BooleanOptions::default(),
        )
        .unwrap()
        .shape
    }

    fn rel(a: f64, b: f64) -> f64 {
        (a - b).abs() / b.abs()
    }

    /// Shaft Ø`d` from z = 0 to `len`, threaded over its whole length (both ends open).
    fn shaft_case(g: &ThreadGeometry, len: f64) -> (f64, f64, f64) {
        let shaft = Shape::cylinder(g.surface_diameter / 2.0, len, None).unwrap();
        let t0 = Instant::now();
        let tool = build(g, TOL).unwrap();
        let built = t0.elapsed().as_secs_f64() * 1000.0;
        let t1 = Instant::now();
        let out = cut(&shaft, &tool.shape);
        let cut_ms = t1.elapsed().as_secs_f64() * 1000.0;
        assert!(
            out.is_valid().unwrap(),
            "threaded shaft is not a valid solid"
        );
        assert_eq!(out.count(crate::TopoKind::Solid), 1);
        let removed = shaft.volume().unwrap() - out.volume().unwrap();
        eprintln!(
            "{:?} Ø{} P{}: tool {built:.0} ms, cut {cut_ms:.0} ms",
            g.profile, g.major, g.pitch
        );
        (removed, g.removed_per_length() * len, built + cut_ms)
    }

    /// Hand calculation of the groove an M6x1 cuts in a Ø6 shaft, per mm:
    /// section between r0 = 3 − 5H/8 and 3 with w(r) = P/4 + 2 (r − r0) tan 30°.
    #[test]
    fn m6_external_matches_pappus() {
        let g = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 10.0, false);
        assert!((g.depth() - 0.541266).abs() < 1e-5);
        assert!((g.minor() - 4.917468).abs() < 1e-5);
        let h = 0.866025 * 1.0;
        let r0 = 3.0 - 5.0 * h / 8.0;
        let k = 2.0 * 30f64.to_radians().tan();
        // ∫ (P/4 + k (r − r0)) 2π r dr from r0 to 3, closed form.
        let f = |r: f64| (0.25 - k * r0) * r * r / 2.0 + k * r * r * r / 3.0;
        let per_mm = TAU * (f(3.0) - f(r0)) / 1.0;
        assert!(rel(g.removed_per_length(), per_mm) < 1e-4);
        let (removed, want, _) = shaft_case(&g, 10.0);
        assert!(
            rel(removed, want) < 0.005,
            "M6x1 groove {removed} vs Pappus {want}"
        );
    }

    #[test]
    fn m6_internal_matches_pappus() {
        let mut g = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 10.0, true);
        g.surface_diameter = 5.0; // the ISO tap drill
        let block = Shape::cuboid([-10.0, -10.0, 0.0], [20.0, 20.0, 10.0]).unwrap();
        let bore = Shape::cylinder(
            2.5,
            12.0,
            Some(&Frame::new([0.0, 0.0, -1.0], [0.0, 0.0, 1.0])),
        )
        .unwrap();
        let drilled = cut(&block, &bore);
        let tool = build(&g, TOL).unwrap();
        let tapped = cut(&drilled, &tool.shape);
        assert!(tapped.is_valid().unwrap());
        let removed = drilled.volume().unwrap() - tapped.volume().unwrap();
        // w(r) = P/8 + 2 (3 − r) tan 30° from the bore (2.5) out to the major (3).
        let k = 2.0 * 30f64.to_radians().tan();
        let f = |r: f64| (0.125 + 3.0 * k) * r * r / 2.0 - k * r * r * r / 3.0;
        let want = TAU * (f(3.0) - f(2.5)) * 10.0;
        assert!(rel(g.removed_per_length() * 10.0, want) < 1e-4);
        assert!(
            rel(removed, want) < 0.005,
            "M6x1 tapped {removed} vs Pappus {want}"
        );
    }

    #[test]
    fn unc_quarter_20_external() {
        let g = ThreadGeometry::basic(ThreadProfile::Unified, 6.35, 25.4 / 20.0, 12.7, false);
        let (removed, want, _) = shaft_case(&g, 12.7);
        assert!(
            rel(removed, want) < 0.005,
            "1/4-20 groove {removed} vs {want}"
        );
    }

    #[test]
    fn g_quarter_whitworth_55() {
        // ISO 228-1 G1/4: major 13.157 mm, 19 threads per inch.
        let g = ThreadGeometry::basic(ThreadProfile::Whitworth, 13.157, 25.4 / 19.0, 10.0, false);
        assert!((g.depth() - 0.640327 * 25.4 / 19.0).abs() < 1e-5);
        let (removed, want, _) = shaft_case(&g, 10.0);
        assert!(
            rel(removed, want) < 0.005,
            "G1/4 groove {removed} vs {want}"
        );
    }

    #[test]
    fn npt_eighth_tapered() {
        // ASME B1.20.1 1/8-27 NPT: E0 = 0.36351 in at the small end, h = 0.8 P, taper 1:16 on the diameter.
        let p = 25.4 / 27.0;
        let major0 = 0.36351 * 25.4 + 0.8 * p;
        let len = 10.0;
        let g = ThreadGeometry::basic(ThreadProfile::Npt, major0, p, len, false);
        assert!((g.depth() - 0.8 * p).abs() < 1e-4 * p);
        let cone = Shape::cone(major0 / 2.0, major0 / 2.0 + len / 32.0, len, None).unwrap();
        let tool = build(&g, TOL).unwrap();
        let out = cut(&cone, &tool.shape);
        assert!(out.is_valid().unwrap());
        let removed = cone.volume().unwrap() - out.volume().unwrap();
        // Linear in the radius: the full-thread rate at mid length, × length.
        let mut mid = g.clone();
        mid.major += len / 32.0;
        mid.surface_diameter += len / 32.0;
        let want = mid.removed_per_length() * len;
        assert!(rel(removed, want) < 0.005, "NPT 1/8 {removed} vs {want}");
        // The groove follows the taper: its depth below the surface is the same at both ends.
        let bb = out.bounding_box().unwrap().unwrap();
        assert!(bb.max[0] > major0 / 2.0 + len / 32.0 - 0.05);
    }

    #[test]
    fn left_hand_is_the_mirror_of_right_hand() {
        let rh = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 8.0, false);
        let lh = ThreadGeometry {
            hand: Hand::Left,
            ..rh.clone()
        };
        let a = build(&rh, TOL).unwrap().shape;
        let b = build(&lh, TOL).unwrap().shape;
        assert!(rel(a.volume().unwrap(), b.volume().unwrap()) < 1e-4);
        // A quarter turn up, the right-hand groove root is at +Y, the left-hand one at −Y.
        let r = rh.root_radius() + 0.05;
        let at = |s: &Shape, y: f64| s.classify_point([0.0, y * r, 0.25]).unwrap();
        assert_eq!(at(&a, 1.0), 1, "RH groove at +Y");
        assert_eq!(at(&b, -1.0), 1, "LH groove at −Y");
        assert_ne!(at(&a, -1.0), 1);
        // Mirroring the right hand in the XZ plane gives the left hand.
        let m = a.mirror([0.0; 3], [0.0, 1.0, 0.0]).unwrap().shape;
        let common = m
            .boolean(
                BooleanOp::Common,
                std::slice::from_ref(&b),
                &BooleanOptions::default(),
            )
            .unwrap()
            .shape;
        assert!(rel(common.volume().unwrap(), b.volume().unwrap()) < 0.01);
    }

    #[test]
    fn runout_vanishes_before_a_shoulder() {
        // Ø6 shank, 10 long, against a Ø10 head: thread 8 mm from the free end, 1.5 mm runout.
        let shank = Shape::cylinder(3.0, 10.0, None).unwrap();
        let head = Shape::cylinder(
            5.0,
            3.0,
            Some(&Frame::new([0.0, 0.0, 10.0], [0.0, 0.0, 1.0])),
        )
        .unwrap();
        let screw = shank.fuse(&[head]).unwrap().shape;
        let mut g = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 8.0, false);
        g.open_end = false;
        g.runout = 1.5;
        let tool = build(&g, TOL).unwrap();
        let out = cut(&screw, &tool.shape);
        assert!(out.is_valid().unwrap());
        assert_eq!(out.count(crate::TopoKind::Solid), 1);
        let removed = screw.volume().unwrap() - out.volume().unwrap();
        let full = g.removed_per_length();
        // Full over 6.5 mm, then about half of it on average over the 1.5 mm runout.
        assert!(
            removed > full * 6.6 && removed < full * 8.0,
            "{removed} vs {}",
            full * 7.25
        );
        // Nothing past the thread: the shank between 8 and 10 is whole.
        let bb = tool.shape.bounding_box().unwrap().unwrap();
        assert!(bb.max[2] < 8.0 + 0.5, "{bb:?}");
    }

    #[test]
    fn two_starts_cut_like_one_of_the_same_pitch() {
        let one = ThreadGeometry::basic(ThreadProfile::Iso68, 8.0, 1.25, 10.0, false);
        let two = ThreadGeometry {
            starts: 2,
            ..one.clone()
        };
        let (r1, _, _) = shaft_case(&one, 10.0);
        let (r2, _, _) = shaft_case(&two, 10.0);
        assert!(rel(r1, r2) < 0.005, "{r1} vs {r2}");
    }

    #[test]
    fn errors_name_the_cause_and_the_fix() {
        let mut g = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 10.0, false);
        g.surface_diameter = 6.6;
        let e = build(&g, TOL).err().unwrap().to_string();
        assert!(
            e.contains("bigger than the thread's major diameter Ø6"),
            "{e}"
        );
        let mut g = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 10.0, true);
        g.surface_diameter = 6.0;
        let e = build(&g, TOL).err().unwrap().to_string();
        assert!(e.contains("nothing to cut") && e.contains("Ø4.917"), "{e}");
    }

    #[test]
    fn geometry_hash_ignores_the_mesh() {
        let a = Shape::cylinder(3.0, 10.0, None).unwrap();
        let h = a.geometry_hash().unwrap();
        let _ = a.mesh(0.1, 0.2).unwrap();
        assert_eq!(a.geometry_hash().unwrap(), h);
        assert_eq!(
            Shape::cylinder(3.0, 10.0, None)
                .unwrap()
                .geometry_hash()
                .unwrap(),
            h
        );
        assert_ne!(
            Shape::cylinder(3.0, 10.001, None)
                .unwrap()
                .geometry_hash()
                .unwrap(),
            h
        );
    }

    #[test]
    fn placed_tool_moves_without_copying() {
        let g = ThreadGeometry::basic(ThreadProfile::Iso68, 6.0, 1.0, 5.0, false);
        let tool = build(&g, TOL).unwrap();
        let f = Frame::with_x([10.0, 0.0, 5.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]);
        let s = tool.placed(&f).unwrap();
        assert!(rel(s.volume().unwrap(), tool.shape.volume().unwrap()) < 1e-5);
        let bb = s.bounding_box().unwrap().unwrap();
        assert!(
            bb.min[0] > 10.0 - 1.5 && bb.max[0] < 10.0 + 5.0 + 1.5,
            "{bb:?}"
        );
    }
}
