//! End caps and gussets (R7-C), as SolidWorks' weldment End cap and Gusset:
//! plates sized from the members they sit on, each its own part, listed in
//! the cut list as plates.

use super::super::r6::Member;
use super::super::{add, cross, dot, norm, occ, scale, sub, Body, BodyKind, Params, Regen, R};
use super::profiles::{loop_points, signed_area};
use super::MemberGeo;
use gc_core::Feature;
use gc_occt::{Profile, Segment, Shape, TopoKind};

/// Convex hull, counter-clockwise (monotone chain).
pub(super) fn convex_hull(mut p: Vec<[f64; 2]>) -> Vec<[f64; 2]> {
    p.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    p.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-9 && (a[1] - b[1]).abs() < 1e-9);
    if p.len() < 3 {
        return p;
    }
    let turn = |o: [f64; 2], a: [f64; 2], b: [f64; 2]| {
        (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
    };
    let mut lower: Vec<[f64; 2]> = Vec::new();
    for &q in &p {
        while lower.len() >= 2 && turn(lower[lower.len() - 2], lower[lower.len() - 1], q) <= 1e-12 {
            lower.pop();
        }
        lower.push(q);
    }
    let mut upper: Vec<[f64; 2]> = Vec::new();
    for &q in p.iter().rev() {
        while upper.len() >= 2 && turn(upper[upper.len() - 2], upper[upper.len() - 1], q) <= 1e-12 {
            upper.pop();
        }
        upper.push(q);
    }
    lower.pop();
    upper.pop();
    lower.extend(upper);
    lower
}

/// Each corner of a convex CCW polygon cut back by `c` along both edges.
pub(super) fn chamfer(p: &[[f64; 2]], c: f64) -> Vec<[f64; 2]> {
    if c <= 0.0 {
        return p.to_vec();
    }
    let n = p.len();
    let mut out = Vec::with_capacity(2 * n);
    for i in 0..n {
        let (prev, q, next) = (p[(i + n - 1) % n], p[i], p[(i + 1) % n]);
        let along = |to: [f64; 2]| {
            let (dx, dy) = (to[0] - q[0], to[1] - q[1]);
            let l = dx.hypot(dy);
            let k = (c / l).min(0.45);
            [q[0] + dx * k, q[1] + dy * k]
        };
        out.push(along(prev));
        out.push(along(next));
    }
    out
}

/// A convex CCW polygon moved inward by `d` (edges offset, corners met).
pub(super) fn inset(p: &[[f64; 2]], d: f64) -> R<Vec<[f64; 2]>> {
    if d <= 0.0 {
        return Ok(p.to_vec());
    }
    let n = p.len();
    let lines: Vec<([f64; 2], [f64; 2])> = (0..n)
        .map(|i| {
            let (a, b) = (p[i], p[(i + 1) % n]);
            let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
            let l = dx.hypot(dy);
            let inward = [-dy / l, dx / l];
            (
                [a[0] + inward[0] * d, a[1] + inward[1] * d],
                [dx / l, dy / l],
            )
        })
        .collect();
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let (p0, d0) = lines[(i + n - 1) % n];
        let (p1, d1) = lines[i];
        let den = d0[0] * d1[1] - d0[1] * d1[0];
        if den.abs() < 1e-12 {
            out.push(p1);
            continue;
        }
        let t = ((p1[0] - p0[0]) * d1[1] - (p1[1] - p0[1]) * d1[0]) / den;
        out.push([p0[0] + d0[0] * t, p0[1] + d0[1] * t]);
    }
    // Past the inradius an edge turns round: nothing is left.
    let flipped = (0..n).any(|i| {
        let (a, b) = (out[i], out[(i + 1) % n]);
        let (c, d) = (p[i], p[(i + 1) % n]);
        (b[0] - a[0]) * (d[0] - c[0]) + (b[1] - a[1]) * (d[1] - c[1]) <= 0.0
    });
    if flipped || signed_area(&out) <= 1e-9 {
        return Err(format!("an inset of {d} mm leaves nothing of the plate"));
    }
    Ok(out)
}

/// A loop is convex with its arcs bulging out (a hollow section's outline).
fn convex_loop(l: &[Segment]) -> bool {
    let arcs_out = l.iter().all(|s| match s {
        Segment::Line { .. } | Segment::Circle { .. } => true,
        Segment::ArcCenter { ccw, .. } => *ccw,
        _ => false,
    });
    let pts = loop_points(l);
    arcs_out
        && convex_hull(pts.clone()).len() == {
            let mut q = pts;
            q.dedup_by(|a, b| (a[0] - b[0]).abs() < 1e-9 && (a[1] - b[1]).abs() < 1e-9);
            q.len()
        }
}

impl Regen {
    pub(in super::super) fn end_cap(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let e = super::super::perr;
        let thk = p.length("thickness").map_err(e)?;
        let ins = p.length("inset").map_err(e)?;
        let ch = p.length("chamfer").map_err(e)?;
        if thk <= 0.0 {
            return Err("the cap thickness must be positive".into());
        }
        if ins < 0.0 || ch < 0.0 {
            return Err("inset and chamfer can't be negative".into());
        }
        let inward = p.choice("direction") == "inward";
        let mut warnings = Vec::new();
        for (i, r) in p.required_refs("faces").map_err(e)?.iter().enumerate() {
            let name = r.strip_prefix("face:").unwrap_or(r);
            let (bi, fi) = self
                .find_face(name)
                .ok_or_else(|| format!("face `{name}` no longer exists"))?;
            let (id, g) = self.member_of(&format!("body:{}", self.bodies[bi].id))?;
            let member = self.bodies[bi].name.clone();
            let actual = self.bodies[bi]
                .faces
                .get(fi as usize)
                .cloned()
                .unwrap_or_default();
            let end = if actual.ends_with(".start") {
                0
            } else if actual.ends_with(".end") {
                1
            } else {
                return Err(format!("`{name}` is a side of {member}, not an end; pick face:{id}.start or face:{id}.end"));
            };
            if g.angle(end) > 0.01 {
                return Err(format!(
                    "{member}'s {} is cut at {}°; end caps go on square ends",
                    ["start", "end"][end],
                    g.angle(end)
                ));
            }
            let (face, warn) = cap_face(&g, end, inward, ins, ch, &member)?;
            warnings.extend(warn);
            let out = if end == 1 { g.d } else { scale(g.d, -1.0) };
            let solid = if inward {
                occ(occ(face.translated(scale(out, -thk)))?.extrude(scale(out, thk)))?.shape
            } else {
                occ(face.extrude(scale(out, thk)))?.shape
            };
            let bid = format!("{fid}.c{i}");
            let (lo, hi) = g.section.bbox();
            let n = solid.count(TopoKind::Face);
            self.bodies.push(Body {
                id: bid.clone(),
                name: format!("{} {}", f.name, i + 1),
                faces: (0..n).map(|k| format!("{bid}.f{k}")).collect(),
                shape: solid,
                kind: BodyKind::Solid,
                sheet: None,
                color: None,
                pre: None,
            });
            self.r6.members.insert(
                bid,
                plate_member(
                    fid,
                    "end_cap",
                    "End cap",
                    thk,
                    (hi[0] - lo[0] - 2.0 * ins).max(hi[1] - lo[1] - 2.0 * ins),
                    &id,
                ),
            );
        }
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }

    pub(in super::super) fn gusset(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let e = super::super::perr;
        let refs = p.required_refs("members").map_err(e)?;
        if refs.len() != 2 {
            return Err("a gusset joins exactly two members".into());
        }
        let (id1, g1) = self.member_of(&refs[0])?;
        let (id2, g2) = self.member_of(&refs[1])?;
        let (d1, d2, d3) = (
            p.length("d1").map_err(e)?,
            p.length("d2").map_err(e)?,
            p.length("d3").map_err(e)?,
        );
        let thk = p.length("thickness").map_err(e)?;
        let ch = p.length("chamfer").map_err(e)?;
        if d1 <= 0.0 || d2 <= 0.0 || thk <= 0.0 {
            return Err("gusset lengths and thickness must be positive".into());
        }
        if ch < 0.0 || ch >= d1.min(d2) {
            return Err(format!(
                "the corner chamfer must be between 0 and the shorter length ({} mm)",
                d1.min(d2)
            ));
        }
        let (j, u, w) = corner(&g1, &g2)?;
        let nz = norm(cross(u, w));
        // The inner corner: on each member's face toward the other.
        let h1 = g1.extent(w).1;
        let h2 = g2.extent(u).1;
        let c = add(add(j, scale(u, h2)), scale(w, h1));
        let (lo1, hi1) = g1.extent(nz);
        let (lo2, hi2) = g2.extent(nz);
        let (lo, hi) = (lo1.max(lo2), hi1.min(hi2));
        let z0 = match p.choice("location") {
            "side1" => lo,
            "side2" => hi - thk,
            _ => (lo + hi) / 2.0 - thk / 2.0,
        };
        // Outline in (along u, along w).
        let mut st: Vec<[f64; 2]> = if ch > 0.0 {
            vec![[ch, 0.0], [d1, 0.0]]
        } else {
            vec![[0.0, 0.0], [d1, 0.0]]
        };
        if p.choice("shape") == "polygonal" {
            if d3 <= 0.0 || d3 >= d1.min(d2) {
                return Err(format!(
                    "the end length must be between 0 and {} mm",
                    d1.min(d2)
                ));
            }
            st.extend([[d1, d3], [d3, d2]]);
        }
        st.push([0.0, d2]);
        if ch > 0.0 {
            st.push([0.0, ch]);
        }
        let (cos, sin) = (dot(u, w), dot(cross(u, w), nz));
        let pts: Vec<[f64; 2]> = st.iter().map(|q| [q[0] + q[1] * cos, q[1] * sin]).collect();
        let origin = add(c, scale(nz, z0));
        let face = occ(Profile::new(gc_occt::Frame::with_x(origin, nz, u))
            .with_polygon(&pts)
            .face())?;
        let solid = occ(face.extrude(scale(nz, thk)))?.shape;
        let bid = format!("{fid}.g");
        let n = solid.count(TopoKind::Face);
        self.bodies.push(Body {
            id: bid.clone(),
            name: f.name.clone(),
            faces: (0..n).map(|k| format!("{bid}.f{k}")).collect(),
            shape: solid,
            kind: BodyKind::Solid,
            sheet: None,
            color: None,
            pre: None,
        });
        self.r6.members.insert(
            bid,
            plate_member(
                fid,
                "gusset",
                "Gusset",
                thk,
                d1.max(d2),
                &format!("{id1}+{id2}"),
            ),
        );
        Ok(None)
    }
}

fn plate_member(
    fid: &str,
    kind: &'static str,
    label: &str,
    thk: f64,
    size: f64,
    on: &str,
) -> Member {
    Member {
        feature: fid.to_string(),
        profile: "plate".into(),
        label: label.into(),
        length: (size * 1e4).round() / 1e4,
        angles: [0.0, 0.0],
        kind,
        designation: format!("PL {} mm", (thk * 1e3).round() / 1e3),
        segment: on.to_string(),
        index: None,
        ends: None,
        trimmed_by: Vec::new(),
    }
}

/// Where two member axes meet: the joint point and each member's direction away from it.
fn corner(g1: &MemberGeo, g2: &MemberGeo) -> R<([f64; 3], [f64; 3], [f64; 3])> {
    let r = sub(g1.a, g2.a);
    let b = dot(g1.d, g2.d);
    let den = 1.0 - b * b;
    if den < 1e-9 {
        return Err("the two members are parallel; a gusset joins members at a corner".into());
    }
    let (dd, ee) = (dot(g1.d, r), dot(g2.d, r));
    let s = (b * ee - dd) / den;
    let t = (ee - b * dd) / den;
    let p1 = add(g1.a, scale(g1.d, s));
    let p2 = add(g2.a, scale(g2.d, t));
    let gap = sub(p1, p2);
    if dot(gap, gap).sqrt() > g1.radius() + g2.radius() {
        return Err("the two members don't meet; pick members that share a corner".into());
    }
    let j = scale(add(p1, p2), 0.5);
    let away = |g: &MemberGeo| {
        let mid = add(g.a, scale(g.d, g.len / 2.0));
        if dot(sub(mid, j), g.d) >= 0.0 {
            g.d
        } else {
            scale(g.d, -1.0)
        }
    };
    Ok((j, away(g1), away(g2)))
}

/// The cap's face on the member's end plane; warnings for what was ignored.
fn cap_face(
    g: &MemberGeo,
    end: usize,
    inward: bool,
    ins: f64,
    ch: f64,
    member: &str,
) -> R<(Shape, Vec<String>)> {
    let t = g.tip(end);
    let origin = add(g.a, scale(g.d, t));
    let frame = gc_occt::Frame::with_x(origin, g.d, g.x);
    let lp = if inward {
        g.section.loops.get(1).ok_or_else(|| {
            format!("{member} is solid, so an inward cap has nowhere to go; use outward")
        })?
    } else {
        &g.section.loops[0]
    };
    let mut warn = Vec::new();
    if let [Segment::Circle { center, radius }] = lp.as_slice() {
        if ins >= *radius {
            return Err(format!("an inset of {ins} mm leaves nothing of the cap"));
        }
        if ch > 0.0 {
            warn.push("a round cap has no corners to chamfer".to_string());
        }
        return Ok((
            occ(Profile::new(frame)
                .with_circle(*center, radius - ins)
                .face())?,
            warn,
        ));
    }
    let has_arcs = lp.iter().any(|s| matches!(s, Segment::ArcCenter { .. }));
    if has_arcs && convex_loop(lp) {
        // Follow the rounded outline exactly; the offset keeps its arcs.
        let face = occ(Profile::new(frame).with_loop(lp.clone()).face())?;
        if ch > 0.0 {
            warn.push(format!(
                "{member}'s corners are rounded; the chamfer applies to sharp corners only"
            ));
        }
        let face = if ins > 0.0 {
            occ(face.offset_2d(-ins, true))?
        } else {
            face
        };
        return Ok((face, warn));
    }
    let hull = convex_hull(loop_points(lp));
    let pts = inset(&chamfer(&hull, ch), ins)?;
    Ok((occ(Profile::new(frame).with_polygon(&pts).face())?, warn))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hull_chamfer_inset() {
        let sq = vec![
            [0.0, 0.0],
            [10.0, 0.0],
            [5.0, 5.0],
            [10.0, 10.0],
            [0.0, 10.0],
        ];
        let h = convex_hull(sq);
        assert_eq!(h.len(), 4);
        assert!((signed_area(&h) - 100.0).abs() < 1e-9);
        let c = chamfer(&h, 2.0);
        assert!((signed_area(&c) - (100.0 - 4.0 * 2.0)).abs() < 1e-9);
        let i = inset(&h, 1.0).unwrap();
        assert!((signed_area(&i) - 64.0).abs() < 1e-9);
        assert!(inset(&h, 6.0).is_err());
    }
}
