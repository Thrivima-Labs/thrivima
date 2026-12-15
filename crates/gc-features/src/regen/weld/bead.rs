//! Weld beads (R7-C): fillet welds along the lines where two parts touch,
//! as SolidWorks' Weld Bead (a light solid, or cosmetic) with a weld table.
//!
//! A seam is an edge of one part lying on the other. Where the two make a
//! concave corner (a member's end on another's side, a cap or a gusset on a
//! member) the bead is a right triangle of the fillet size swept along the
//! seam: a prism on straight seams, a ring piece on round ones. Seams with no
//! corner to fill (mitres, flush faces) are listed as butt seams and drawn as
//! lines.

use super::super::r6::NamedCurve;
use super::super::{add, cross, dot, norm, occ, scale, sub, Body, BodyKind, Params, Regen, R};
use gc_core::Feature;
use gc_occt::{CurveType, EdgeDescriptor, Profile, Shape, SurfaceType, TopoKind};
use serde_json::json;
use std::collections::HashSet;

const TOL: f64 = 1e-4;

/// Outward normal of face `fi` of `shape` at point `x` (planes and cylinders).
fn normal_at(
    shape: &Shape,
    faces: &[gc_occt::FaceDescriptor],
    fi: u32,
    x: [f64; 3],
) -> Option<[f64; 3]> {
    let fd = faces.get(fi as usize)?;
    match fd.surface {
        SurfaceType::Plane => fd.normal,
        SurfaceType::Cylinder => {
            let ax = fd.axis.as_ref()?;
            let v = sub(x, ax.origin);
            let radial = norm(sub(v, scale(ax.dir, dot(v, ax.dir))));
            // Outward is where the material is not: a bore looks at its axis.
            let out = material(shape, add(x, scale(radial, 0.05)))
                < material(shape, sub(x, scale(radial, 0.05)));
            Some(if out { radial } else { scale(radial, -1.0) })
        }
        _ => fd.normal,
    }
}

/// How much of a tiny cube at `p` is material of `shape` (0..1). Distances
/// can't tell inside from outside: they measure to the boundary either way.
fn material(shape: &Shape, p: [f64; 3]) -> f64 {
    const H: f64 = 0.01;
    let Ok(cube) = Shape::cuboid(sub(p, [H, H, H]), [2.0 * H; 3]) else {
        return 0.0;
    };
    shape
        .common(&[cube])
        .and_then(|r| r.shape.volume())
        .map(|v| v / (2.0 * H).powi(3))
        .unwrap_or(0.0)
}

fn inside(shape: &Shape, p: [f64; 3]) -> bool {
    material(shape, p) > 0.5
}

/// Outward normals of the faces of `shape` that contain `x` (a point on an
/// edge lies on two or more).
fn normals_at(shape: &Shape, faces: &[gc_occt::FaceDescriptor], x: [f64; 3]) -> R<Vec<[f64; 3]>> {
    let mut out = Vec::new();
    for fd in faces {
        if occ(shape.face_distance_to_point(fd.index, x))?.distance < TOL {
            out.extend(normal_at(shape, faces, fd.index, x));
        }
    }
    Ok(out)
}

/// Unit tangent of an edge at its middle.
fn tangent(e: &EdgeDescriptor) -> Option<[f64; 3]> {
    if let Some(d) = e.direction {
        return Some(d);
    }
    let c = e.circle?;
    let r = sub(e.mid, c.center);
    Some(norm(cross(c.axis, r)))
}

struct Seam {
    edge: EdgeDescriptor,
    /// Leg directions: along the base part away from the seam, and up the welded part.
    legs: Option<([f64; 3], [f64; 3])>,
    shape: Shape,
}

/// Seams of part `y` lying on part `x`.
/// Seams of part `y` lying on part `x`. `xo`/`yo` are the parts' outsides
/// (a tube's envelope), so a corner inside a tube's bore is not welded.
fn seams(x: &Shape, y: &Shape, xo: &Shape, yo: &Shape) -> R<Vec<Seam>> {
    let xf = occ(x.faces())?;
    let yf = occ(y.faces())?;
    let mut out = Vec::new();
    for e in occ(y.edges())? {
        if e.degenerated {
            continue;
        }
        let mut on = true;
        for q in [e.start, e.mid, e.end] {
            if occ(x.distance_to_point(q))?.distance > TOL {
                on = false;
                break;
            }
        }
        if !on {
            continue;
        }
        let Some(t) = tangent(&e) else { continue };
        let xn = normals_at(x, &xf, e.mid)?;
        if xn.is_empty() {
            continue;
        }
        // The welded part's face at this seam that is not lying on x.
        let mut free = None;
        let mut into = [0.0; 3];
        for fi in occ(y.faces_of_edge(e.index))? {
            let Some(nf) = normal_at(y, &yf, fi, e.mid) else {
                continue;
            };
            // A step into this face, perpendicular to the seam.
            let mut v = norm(cross(nf, t));
            let probe = |v: [f64; 3]| add(e.mid, scale(v, 0.05));
            if occ(y.face_distance_to_point(fi, probe(v)))?.distance > 1e-3 {
                v = scale(v, -1.0);
            }
            if occ(x.distance_to_point(probe(v)))?.distance > TOL {
                free = Some(nf);
                into = v;
            }
        }
        // A seam on a tube's bore (its free face looks into the envelope) is
        // inside the part: nothing to weld or list.
        if let Some(nf) = free {
            // (Twice as far along the face as off it, so the probe clears a mitre plane.)
            if inside(yo, add(e.mid, add(scale(nf, 0.05), scale(into, 0.1)))) {
                continue;
            }
        }
        let shape = occ(y.edge(e.index))?;
        let legs = free.and_then(|nf| {
            // The base face is the one the welded face stands up from (most
            // nearly square to it), not a mitre face the seam also touches.
            let nx = *xn
                .iter()
                .min_by(|a, b| dot(**a, nf).abs().total_cmp(&dot(**b, nf).abs()))?;
            // A concave corner: the air between the two faces is outside both parts.
            let leg1 = norm(sub(nf, scale(nx, dot(nf, nx))));
            let leg2 = norm(sub(nx, scale(nf, dot(nx, nf))));
            let air = add(e.mid, scale(add(leg1, leg2), 0.05));
            let outside = |s: &Shape| !inside(s, air);
            // ... and each leg runs along its part's surface (not off a flush face).
            let along = |s: &Shape, v: [f64; 3]| {
                s.distance_to_point(add(e.mid, scale(v, 0.05)))
                    .map(|d| d.distance < 1e-3)
                    .unwrap_or(false)
            };
            (dot(leg1, leg1) > 0.5
                && dot(leg2, leg2) > 0.5
                && outside(xo)
                && outside(yo)
                && along(x, leg1)
                && along(y, leg2))
            .then_some((leg1, leg2))
        });
        out.push(Seam {
            edge: e,
            legs,
            shape,
        });
    }
    Ok(out)
}

/// Bead pieces on one seam: (from, to) as fractions of its length.
fn pieces(len: f64, intermittent: Option<(f64, f64)>) -> Vec<(f64, f64)> {
    match intermittent {
        None => vec![(0.0, 1.0)],
        Some((l, pitch)) if l >= len => {
            let _ = pitch;
            vec![(0.0, 1.0)]
        }
        Some((l, pitch)) => {
            let n = ((len - l) / pitch).floor() as usize + 1;
            let used = l + (n - 1) as f64 * pitch;
            let start = (len - used) / 2.0;
            (0..n)
                .map(|k| {
                    (
                        (start + k as f64 * pitch) / len,
                        (start + k as f64 * pitch + l) / len,
                    )
                })
                .collect()
        }
    }
}

fn bead_solid(s: &Seam, size: f64, from: f64, to: f64) -> R<Option<Shape>> {
    let Some((l1, l2)) = s.legs else {
        return Ok(None);
    };
    let e = &s.edge;
    match e.curve {
        CurveType::Line => {
            let d = e.direction.ok_or("a straight seam has no direction")?;
            let p0 = add(e.start, scale(d, e.length * from));
            // Triangle in the plane ⟂ d: legs l1, l2 of `size`.
            let x = l1;
            let y = cross(d, x);
            let q = |v: [f64; 3]| [dot(v, x) * size, dot(v, y) * size];
            let tri = [[0.0, 0.0], q(l1), q(l2)];
            let face = occ(Profile::new(gc_occt::Frame::with_x(p0, d, x))
                .with_polygon(&tri)
                .face())?;
            Ok(Some(
                occ(face.extrude(scale(d, e.length * (to - from))))?.shape,
            ))
        }
        CurveType::Circle => {
            let c = e.circle.ok_or("a round seam has no circle")?;
            // The legs were found at the seam's middle; carry them to its
            // start in the circle's own (radial, axial) terms.
            let r0 = sub(e.start, c.center);
            let radial = norm(r0);
            let rm = norm(sub(e.mid, c.center));
            let carry = |v: [f64; 3]| {
                add(
                    scale(radial, dot(v, rm) * size),
                    scale(c.axis, dot(v, c.axis) * size),
                )
            };
            let at = add(c.center, r0);
            let wire = occ(Shape::polyline(
                &[at, add(at, carry(l1)), add(at, carry(l2))],
                true,
            ))?;
            let face = occ(Shape::faces_from_wires(&wire))?;
            // Edge parameter runs about the circle's axis; a closed circle is a full turn.
            let sweep = if e.closed {
                std::f64::consts::TAU
            } else {
                e.length / c.radius
            };
            let start = sweep * from;
            let face = if start > 0.0 {
                occ(face.rotated(c.center, c.axis, start))?
            } else {
                face
            };
            Ok(Some(
                occ(face.revolve(c.center, c.axis, sweep * (to - from)))?.shape,
            ))
        }
        _ => Ok(None),
    }
}

impl Regen {
    pub(in super::super) fn weld_bead(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let e = super::super::perr;
        let size = p.length("size").map_err(e)?;
        if size <= 0.0 {
            return Err("the fillet size must be positive".into());
        }
        let intermittent = if p.bool("intermittent") {
            let (l, pitch) = (
                p.length("length").map_err(e)?,
                p.length("pitch").map_err(e)?,
            );
            if l <= 0.0 || pitch < l {
                return Err(
                    "an intermittent weld needs a bead length above 0 and a pitch at least as long"
                        .into(),
                );
            }
            Some((l, pitch))
        } else {
            None
        };
        let cosmetic = p.choice("display") == "cosmetic";
        let mut ids = Vec::new();
        for r in p.required_refs("members").map_err(e)? {
            let b = r
                .strip_prefix("body:")
                .ok_or_else(|| format!("`{r}` is not a part"))?;
            let bi = self
                .body_index(b)
                .ok_or_else(|| format!("part `{b}` no longer exists"))?;
            ids.push(bi);
        }
        let mut solids = Vec::new();
        let mut curves = Vec::new();
        let mut table = Vec::new();
        let mut seen: HashSet<(i64, i64, i64)> = HashSet::new();
        let (mut total_len, mut butt_len) = (0.0, 0.0);
        // Each part's seams on the others together, so a seam that runs
        // across two members (a leg under a mitred corner) is found whole.
        #[derive(Default)]
        struct Acc {
            fillet: f64,
            butt: f64,
            beads: usize,
            vol: f64,
        }
        let mut pairs: std::collections::BTreeMap<(usize, usize), Acc> = Default::default();
        let mut outsides: std::collections::HashMap<usize, Shape> = Default::default();
        for &i in &ids {
            let b = &self.bodies[i];
            let o = match self.r6.weld.geo.get(&b.id) {
                Some(g) => super::super::frame::member_solid(g, true)?,
                None => b.shape.clone(),
            };
            outsides.insert(i, o);
        }
        for &y in &ids {
            let others: Vec<usize> = ids
                .iter()
                .copied()
                .filter(|&x| {
                    x != y
                        && super::super::bbox_overlap(&self.bodies[x].shape, &self.bodies[y].shape)
                })
                .collect();
            if others.is_empty() {
                continue;
            }
            let one = |list: Vec<Shape>| -> R<Shape> {
                if list.len() == 1 {
                    Ok(list[0].clone())
                } else {
                    occ(Shape::compound(&list))
                }
            };
            let xs = one(others
                .iter()
                .map(|&x| self.bodies[x].shape.clone())
                .collect())?;
            let xo = one(others.iter().map(|&x| outsides[&x].clone()).collect())?;
            for s in seams(&xs, &self.bodies[y].shape, &xo, &outsides[&y])? {
                let key = (
                    (s.edge.mid[0] * 1e3).round() as i64,
                    (s.edge.mid[1] * 1e3).round() as i64,
                    (s.edge.mid[2] * 1e3).round() as i64,
                );
                if !seen.insert(key) {
                    continue;
                }
                let mut owner = others[0];
                for &x in &others {
                    if occ(self.bodies[x].shape.distance_to_point(s.edge.mid))?.distance < TOL {
                        owner = x;
                        break;
                    }
                }
                let acc = pairs.entry((y.min(owner), y.max(owner))).or_default();
                if s.legs.is_none() {
                    acc.butt += s.edge.length;
                    curves.push(NamedCurve {
                        name: format!("seam{}", curves.len()),
                        shape: s.shape.clone(),
                    });
                    continue;
                }
                for (from, to) in pieces(s.edge.length, intermittent) {
                    acc.fillet += s.edge.length * (to - from);
                    acc.beads += 1;
                    if cosmetic {
                        continue;
                    }
                    if let Some(solid) = bead_solid(&s, size, from, to)? {
                        acc.vol += occ(solid.volume())?;
                        solids.push(solid);
                    }
                }
                if cosmetic {
                    curves.push(NamedCurve {
                        name: format!("seam{}", curves.len()),
                        shape: s.shape.clone(),
                    });
                }
            }
        }
        for ((a, b), acc) in pairs {
            total_len += acc.fillet;
            butt_len += acc.butt;
            table.push(json!({
                "between": [self.bodies[a].name, self.bodies[b].name],
                "parts": [self.bodies[a].id, self.bodies[b].id],
                "type": "fillet",
                "size_mm": size,
                "length_mm": (acc.fillet * 1e3).round() / 1e3,
                "beads": acc.beads,
                "butt_seam_mm": (acc.butt * 1e3).round() / 1e3,
                "volume_mm3": (acc.vol * 1e3).round() / 1e3,
            }));
        }
        if table.is_empty() {
            return Err("none of these parts touch, so there is nothing to weld; pick parts that meet (a member and the member it butts into)".into());
        }
        let mut warnings = Vec::new();
        if total_len <= 0.0 {
            warnings.push("the parts only meet at mitres or flush faces: no fillet weld fits; the seams are shown as lines".to_string());
        }
        if !solids.is_empty() {
            let shape = occ(Shape::compound(&solids))?;
            let n = shape.count(TopoKind::Face);
            let bid = format!("{fid}.w");
            self.bodies.push(Body {
                id: bid.clone(),
                name: format!("{} weld beads", f.name),
                faces: (0..n).map(|k| format!("{bid}.f{k}")).collect(),
                shape,
                kind: BodyKind::Solid,
                sheet: None,
                color: Some([0.55, 0.42, 0.3]),
                pre: None,
            });
        }
        if !curves.is_empty() {
            self.r6.curves.insert(fid.to_string(), curves);
        }
        self.feature_data.insert(
            fid.to_string(),
            json!({
                "welds": table,
                "size_mm": size,
                "total_length_mm": (total_len * 1e3).round() / 1e3,
                "butt_seam_mm": (butt_len * 1e3).round() / 1e3,
                "intermittent": intermittent.map(|(l, pitch)| json!({ "length_mm": l, "pitch_mm": pitch })),
                "display": if cosmetic { "cosmetic" } else { "solid" },
            }),
        );
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }
}

#[cfg(test)]
mod tests {
    use super::pieces;

    #[test]
    fn intermittent_beads_are_centred() {
        assert_eq!(pieces(100.0, None), vec![(0.0, 1.0)]);
        let p = pieces(100.0, Some((20.0, 50.0)));
        assert_eq!(p.len(), 2);
        assert!(
            (p[0].0 - 0.15).abs() < 1e-12 && (p[1].1 - 0.85).abs() < 1e-12,
            "{p:?}"
        );
    }
}
