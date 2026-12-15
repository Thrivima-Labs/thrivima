//! Cosmetic threads (ISO 6410 simplified representation).
//!
//! A cosmetic thread does not change the solid: the B-rep, volume and mass stay
//! as they were. Drawings get thin lines (minor diameter on an external thread,
//! major diameter on an internal one, and a three-quarter circle in the end
//! view). The Component draws a helix just clear of the face, because a curve
//! at the true minor diameter would sit inside the shaded solid and disappear.

use gc_drawing::geom::Polyline;
use gc_drawing::projection::{SectionCut, ViewFrame};

/// ISO 68 external minor diameter: `d3 = d - EXTERNAL_MINOR * pitch`.
const EXTERNAL_MINOR: f64 = gc_core::standards::thread::EXTERNAL_MINOR;

/// A designation resolved against the standards tables (the pre-R8 shape).
/// Regeneration reads gc-core's `ThreadSpec` directly (modeled threads take
/// their profile from its family); the tests below pin the parser through it.
#[cfg(test)]
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct ParsedThread {
    pub designation: String,
    pub nominal: f64,
    pub pitch: f64,
    pub class_internal: &'static str,
    pub class_external: &'static str,
}

/// Any designation gc-core's parser takes (`M6`, `M6x1`, `1/4-20 UNC`,
/// `G1/4`, `1/8-27 NPT`); sizes outside the standards are refused.
#[cfg(test)]
pub(crate) fn parse_designation(raw: &str) -> Result<ParsedThread, String> {
    let t = gc_core::standards::parse_thread(raw).map_err(|e| e.message)?;
    Ok(ParsedThread {
        designation: t.designation,
        nominal: t.major,
        pitch: t.pitch,
        class_internal: t.internal_class,
        class_external: t.external_class,
    })
}

/// A partial cylindrical face: the thread covers `sweep` radians, right-handed
/// about the face axis, starting at `u` and turning toward `v`.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ThreadArc {
    pub u: [f64; 3],
    pub v: [f64; 3],
    pub sweep: f64,
}

/// One cosmetic thread, in the body's current coordinates.
#[derive(Debug, Clone, serde::Serialize)]
pub struct ThreadInfo {
    pub feature: String,
    pub body: String,
    pub face: String,
    pub designation: String,
    pub class: String,
    pub internal: bool,
    pub major: f64,
    pub minor: f64,
    pub pitch: f64,
    pub face_radius: f64,
    /// Radius of the curves drawn in the Component (just off the face).
    pub draw_radius: f64,
    /// Radius of the thin lines on a drawing.
    pub cosmetic_radius: f64,
    pub axis_origin: [f64; 3],
    pub axis_dir: [f64; 3],
    pub start: [f64; 3],
    pub end: [f64; 3],
    pub length: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arc: Option<ThreadArc>,
    /// R8-A: the drawing note (`M6x1-6H ↧ 10`), hand and family.
    pub note: String,
    pub hand: String,
    pub family: String,
}

pub(crate) fn minor_diameter(nominal: f64, pitch: f64) -> f64 {
    nominal - EXTERNAL_MINOR * pitch
}

/// The note a drawing writes for a thread: `M6x1-6H ↧ 10`, `G1/4 ↧ 12`,
/// `1/4-20 UNC-2B-LH THRU`.
pub(crate) fn note(
    family: &str,
    designation: &str,
    class: &str,
    hand: &str,
    length: f64,
    through: bool,
) -> String {
    let mut d = designation.to_string();
    if !class.is_empty() {
        if family != "bspp" {
            d.push('-');
        }
        d.push_str(class);
    }
    if hand == "left" {
        d.push_str("-LH");
    }
    gc_core::standards::hole::thread_note(&d, Some(length), through)
}

/// A cosmetic thread's class, checked against the side of the face it is on
/// (gc-core's ISO 965 / ASME B1.1 rules): the class to print and a warning.
/// A class for the other side is a warning, not an error: before R8 the class
/// was not checked, and older documents keep building.
pub(crate) fn checked_class(
    spec: &gc_core::standards::ThreadSpec,
    class: &str,
    internal: bool,
) -> Result<(String, Option<String>), String> {
    match spec.resolve_class(class, internal) {
        Ok(c) => Ok((c, None)),
        Err(e) if e.message.contains(" class; ") => {
            let c = spec.default_class(internal).to_string();
            let shown = if c.is_empty() {
                "no class".to_string()
            } else {
                c.clone()
            };
            Ok((
                c,
                Some(format!("{} — the thread prints {shown}", e.message)),
            ))
        }
        Err(e) => Err(e.message),
    }
}

/// Polylines (flat xyz) drawn on the body. Not part of the solid.
pub(crate) fn display_curves(t: &ThreadInfo) -> Vec<Vec<f32>> {
    let full = t.arc.is_none();
    let (u, v) = match &t.arc {
        Some(a) => (a.u, a.v),
        None => basis(t.axis_dir),
    };
    let sweep = t
        .arc
        .as_ref()
        .map(|a| a.sweep)
        .unwrap_or(std::f64::consts::TAU);
    let mut out = Vec::new();
    if full {
        // Cap the turns so a long fine thread stays a readable helix.
        let turns = (t.length / t.pitch.max(1e-6)).clamp(0.75, 32.0);
        let n = (turns * 16.0).round().max(8.0) as usize;
        out.push(helix(t, u, v, turns * std::f64::consts::TAU, n));
        out.push(ring(t, u, v, 0.0, 0.0, std::f64::consts::TAU, 48));
        out.push(ring(t, u, v, t.length, 0.0, std::f64::consts::TAU, 48));
    } else {
        let n = ((sweep / std::f64::consts::TAU) * 32.0)
            .round()
            .clamp(8.0, 64.0) as usize;
        out.push(helix(t, u, v, sweep, n));
        out.push(ring(t, u, v, 0.0, 0.0, sweep, n));
        out.push(ring(t, u, v, t.length, 0.0, sweep, n));
        out.push(segment(
            point_at(t, u, v, 0.0, 0.0),
            point_at(t, u, v, 0.0, t.length),
        ));
        out.push(segment(
            point_at(t, u, v, sweep, 0.0),
            point_at(t, u, v, sweep, t.length),
        ));
    }
    out
}

/// Thin thread lines in view-local millimetres. `clip` keeps only the part of
/// the thread that a section view did not cut away.
pub(crate) fn view_lines(
    threads: &[ThreadInfo],
    frame: &ViewFrame,
    origin: [f64; 3],
    clip: Option<&SectionCut>,
) -> Vec<Polyline> {
    let mut out = Vec::new();
    for t in threads {
        let Some((a, b)) = clip_ends(t.start, t.end, clip) else {
            continue;
        };
        if length(sub(b, a)) < 0.05 {
            continue;
        }
        if t.axis_dir_dot_view(frame) > 0.95 {
            let c = scale(add(a, b), 0.5);
            let (u, v, ang0, sweep) = match &t.arc {
                Some(arc) => (arc.u, arc.v, 0.0, arc.sweep),
                // The gap of the three-quarter circle sits in the upper right.
                None => (
                    frame.right(),
                    frame.up,
                    110_f64.to_radians(),
                    270_f64.to_radians(),
                ),
            };
            let arc = arc_points(c, u, v, t.cosmetic_radius, ang0, sweep);
            out.push(arc.into_iter().map(|p| frame.project(p, origin)).collect());
        } else {
            let Some(off_dir) = normalize(cross(t.axis_dir, frame.dir)) else {
                continue;
            };
            let offsets = side_offsets(t, off_dir);
            for off in offsets {
                let p0 = frame.project(add(a, off), origin);
                let p1 = frame.project(add(b, off), origin);
                if (p0[0] - p1[0]).hypot(p0[1] - p1[1]) > 0.05 {
                    out.push(vec![p0, p1]);
                }
            }
        }
    }
    out
}

impl ThreadInfo {
    fn axis_dir_dot_view(&self, frame: &ViewFrame) -> f64 {
        dot(self.axis_dir, frame.dir).abs()
    }
}

fn side_offsets(t: &ThreadInfo, off_dir: [f64; 3]) -> Vec<[f64; 3]> {
    let Some(arc) = &t.arc else {
        return vec![
            scale(off_dir, t.cosmetic_radius),
            scale(off_dir, -t.cosmetic_radius),
        ];
    };
    let mut got = Vec::new();
    for sign in [1.0, -1.0] {
        let dir = scale(off_dir, sign);
        if in_arc(arc, dir) {
            got.push(scale(dir, t.cosmetic_radius));
        }
    }
    if got.is_empty() {
        got.push(scale(arc.u, t.cosmetic_radius));
        let end = add(scale(arc.u, arc.sweep.cos()), scale(arc.v, arc.sweep.sin()));
        got.push(scale(end, t.cosmetic_radius));
    }
    got
}

fn in_arc(arc: &ThreadArc, dir: [f64; 3]) -> bool {
    let x = dot(dir, arc.u);
    let y = dot(dir, arc.v);
    if x * x + y * y < 1e-8 {
        return false;
    }
    let mut a = y.atan2(x);
    if a < -1e-6 {
        a += std::f64::consts::TAU;
    }
    a <= arc.sweep + 1e-3
}

fn arc_points(
    center: [f64; 3],
    u: [f64; 3],
    v: [f64; 3],
    radius: f64,
    ang0: f64,
    sweep: f64,
) -> Vec<[f64; 3]> {
    let n = ((sweep.to_degrees() / 6.0).round() as usize).clamp(12, 64);
    (0..=n)
        .map(|i| {
            let ang = ang0 + sweep * (i as f64 / n as f64);
            add(
                center,
                add(scale(u, radius * ang.cos()), scale(v, radius * ang.sin())),
            )
        })
        .collect()
}

fn clip_ends(
    start: [f64; 3],
    end: [f64; 3],
    clip: Option<&SectionCut>,
) -> Option<([f64; 3], [f64; 3])> {
    let Some(cut) = clip else {
        return Some((start, end));
    };
    // Material on the positive side of the plane is what the section keeps.
    let (a, b) = clip_plane(start, end, cut.point, cut.normal, true)?;
    match cut.depth {
        Some(depth) if depth > 0.0 => {
            let far = add(cut.point, scale(cut.normal, depth));
            clip_plane(a, b, far, cut.normal, false)
        }
        _ => Some((a, b)),
    }
}

/// Keep the part of `a`–`b` where `sign * dot(p - point, normal) >= 0`.
fn clip_plane(
    a: [f64; 3],
    b: [f64; 3],
    point: [f64; 3],
    normal: [f64; 3],
    keep_positive: bool,
) -> Option<([f64; 3], [f64; 3])> {
    let sign = if keep_positive { 1.0 } else { -1.0 };
    let da = sign * dot(sub(a, point), normal);
    let db = sign * dot(sub(b, point), normal);
    if da < -1e-7 && db < -1e-7 {
        return None;
    }
    if da >= -1e-7 && db >= -1e-7 {
        return Some((a, b));
    }
    let t = da / (da - db);
    let p = add(a, scale(sub(b, a), t));
    if da < 0.0 {
        Some((p, b))
    } else {
        Some((a, p))
    }
}

fn basis(dir: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let tmp = if dir[2].abs() < 0.9 {
        [0.0, 0.0, 1.0]
    } else {
        [1.0, 0.0, 0.0]
    };
    let u = normalize(cross(dir, tmp)).unwrap_or([1.0, 0.0, 0.0]);
    (u, cross(dir, u))
}

fn point_at(t: &ThreadInfo, u: [f64; 3], v: [f64; 3], ang: f64, along: f64) -> [f64; 3] {
    add(
        add(t.start, scale(t.axis_dir, along)),
        add(
            scale(u, t.draw_radius * ang.cos()),
            scale(v, t.draw_radius * ang.sin()),
        ),
    )
}

fn helix(t: &ThreadInfo, u: [f64; 3], v: [f64; 3], angle_span: f64, n: usize) -> Vec<f32> {
    let mut pts = Vec::with_capacity((n + 1) * 3);
    let n = n.max(1);
    for i in 0..=n {
        let f = i as f64 / n as f64;
        push(&mut pts, point_at(t, u, v, angle_span * f, t.length * f));
    }
    pts
}

fn ring(
    t: &ThreadInfo,
    u: [f64; 3],
    v: [f64; 3],
    along: f64,
    ang0: f64,
    sweep: f64,
    steps: usize,
) -> Vec<f32> {
    let n = steps.max(2);
    let mut pts = Vec::with_capacity((n + 1) * 3);
    for i in 0..=n {
        let ang = ang0 + sweep * (i as f64 / n as f64);
        push(&mut pts, point_at(t, u, v, ang, along));
    }
    pts
}

fn segment(a: [f64; 3], b: [f64; 3]) -> Vec<f32> {
    let mut pts = Vec::with_capacity(6);
    push(&mut pts, a);
    push(&mut pts, b);
    pts
}

fn push(out: &mut Vec<f32>, p: [f64; 3]) {
    out.extend([p[0] as f32, p[1] as f32, p[2] as f32]);
}

fn cross(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn scale(v: [f64; 3], s: f64) -> [f64; 3] {
    [v[0] * s, v[1] * s, v[2] * s]
}
fn add(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn sub(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn length(v: [f64; 3]) -> f64 {
    dot(v, v).sqrt()
}
fn normalize(v: [f64; 3]) -> Option<[f64; 3]> {
    let l = length(v);
    (l > 1e-12).then(|| scale(v, 1.0 / l))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn shaft() -> ThreadInfo {
        ThreadInfo {
            feature: "th".into(),
            body: "ex".into(),
            face: "ex.side.c1".into(),
            designation: "M6x1".into(),
            class: "6g".into(),
            internal: false,
            major: 6.0,
            minor: minor_diameter(6.0, 1.0),
            pitch: 1.0,
            face_radius: 3.0,
            draw_radius: 3.15,
            cosmetic_radius: minor_diameter(6.0, 1.0) / 2.0,
            axis_origin: [0.0; 3],
            axis_dir: [0.0, 0.0, 1.0],
            start: [0.0; 3],
            end: [0.0, 0.0, 10.0],
            length: 10.0,
            arc: None,
            note: "M6x1-6g ↧ 10".into(),
            hand: "right".into(),
            family: "iso_metric".into(),
        }
    }

    #[test]
    fn parses_metric_and_unc_designations() {
        let m6 = parse_designation("M6x1").unwrap();
        assert_eq!(m6.designation, "M6x1");
        assert!((m6.nominal - 6.0).abs() < 1e-9);
        assert!((m6.pitch - 1.0).abs() < 1e-9);
        assert_eq!(m6.class_external, "6g");

        let coarse = parse_designation("M8").unwrap();
        assert_eq!(coarse.designation, "M8x1.25");
        assert!((coarse.pitch - 1.25).abs() < 1e-9);

        let fine = parse_designation("M6×0.75").unwrap();
        assert_eq!(fine.designation, "M6x0.75");
        assert!((fine.pitch - 0.75).abs() < 1e-9);

        let unc = parse_designation("1/4-20").unwrap();
        assert_eq!(unc.designation, "1/4-20 UNC");
        assert!((unc.nominal - 6.35).abs() < 1e-6);
        assert_eq!(unc.class_external, "2A");

        let custom = parse_designation("M30x1.5").unwrap();
        assert_eq!(custom.designation, "M30x1.5");

        assert!(parse_designation("nope").is_err());
        assert!(parse_designation("M6x0").is_err());
        // R8: pitches outside ISO 261 are refused, naming the nearest.
        assert!(parse_designation("M7x0.3")
            .unwrap_err()
            .contains("nearest: M7x1, M7x0.75"));
        assert!(parse_designation("").is_err());
    }

    #[test]
    fn display_helix_sits_on_the_draw_radius() {
        let curves = display_curves(&shaft());
        assert_eq!(curves.len(), 3, "helix and two end circles");
        let helix = &curves[0];
        assert!(helix.len() > 16 * 3);
        for p in helix.chunks(3) {
            let r = (f64::from(p[0]).hypot(f64::from(p[1])) - 3.15).abs();
            assert!(r < 1e-3, "{p:?}");
        }
        assert!((f64::from(helix[2])).abs() < 1e-3);
        let last = helix.len() - 3;
        assert!((f64::from(helix[last + 2]) - 10.0).abs() < 1e-3);
    }

    #[test]
    fn side_view_lines_follow_the_minor_diameter() {
        let frame = ViewFrame::new([0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
        let lines = view_lines(
            std::slice::from_ref(&shaft()),
            &frame,
            [0.0, 0.0, 5.0],
            None,
        );
        assert_eq!(lines.len(), 2);
        let sep = (lines[0][0][0] - lines[1][0][0]).abs();
        assert!((sep - minor_diameter(6.0, 1.0)).abs() < 1e-6, "{sep}");
        let len = (lines[0][0][1] - lines[0][1][1]).abs();
        assert!((len - 10.0).abs() < 1e-6, "{len}");
    }

    #[test]
    fn end_view_is_a_three_quarter_circle() {
        let frame = ViewFrame::new([0.0, 0.0, -1.0], [0.0, 1.0, 0.0]);
        let lines = view_lines(
            std::slice::from_ref(&shaft()),
            &frame,
            [0.0, 0.0, 5.0],
            None,
        );
        assert_eq!(lines.len(), 1);
        let r = minor_diameter(6.0, 1.0) / 2.0;
        for p in &lines[0] {
            assert!((p[0].hypot(p[1]) - r).abs() < 1e-6, "{p:?}");
        }
        assert!(lines[0].len() > 20);
        // 270°, not a closed circle: the first and last points stay apart.
        let a = lines[0][0];
        let b = lines[0][lines[0].len() - 1];
        assert!((a[0] - b[0]).hypot(a[1] - b[1]) > r);
    }

    #[test]
    fn a_section_drops_the_thread_it_cuts_away() {
        let frame = ViewFrame::new([0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
        let gone = SectionCut::plane([0.0; 3], [0.0, 0.0, -1.0], None, false);
        assert!(view_lines(
            std::slice::from_ref(&shaft()),
            &frame,
            [0.0; 3],
            Some(&gone)
        )
        .is_empty());

        let kept = SectionCut::plane([0.0, 0.0, 4.0], [0.0, 0.0, 1.0], None, false);
        let lines = view_lines(
            std::slice::from_ref(&shaft()),
            &frame,
            [0.0, 0.0, 5.0],
            Some(&kept),
        );
        assert_eq!(lines.len(), 2);
        let len = (lines[0][0][1] - lines[0][1][1]).abs();
        assert!((len - 6.0).abs() < 1e-6, "{len}");
    }
}
