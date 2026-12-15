//! Trim / extend (R7-C): end-trim members square to a plane, a planar face,
//! or the face of another member they run into; or cope them to other
//! members' outside shape (SolidWorks' Trim/Extend with "face/plane" or
//! "bodies"). The end nearer the boundary is the one
//! trimmed or extended; a weld gap leaves space at the boundary.

use super::super::frame::{member_face_names, member_solid};
use super::super::{add, dot, occ, scale, sub, Params, Regen, R};
use super::{half_space, Cut, MemberGeo};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::{Shape, TopoKind};

/// The axis parameter range a shape covers along `d` from `a` (samples its edges).
fn span(shape: &Shape, a: [f64; 3], d: [f64; 3]) -> R<(f64, f64)> {
    let mut lo = f64::MAX;
    let mut hi = f64::MIN;
    for e in occ(shape.edge_samples(0.05))? {
        for q in e {
            let t = dot(sub(q, a), d);
            lo = lo.min(t);
            hi = hi.max(t);
        }
    }
    for q in occ(shape.vertices())? {
        let t = dot(sub(q, a), d);
        lo = lo.min(t);
        hi = hi.max(t);
    }
    if lo > hi {
        return Err("the boundary has no geometry".into());
    }
    Ok((lo, hi))
}

/// The direction from the axis toward end `e`.
fn toward(g: &MemberGeo, e: usize) -> [f64; 3] {
    if e == 1 {
        g.d
    } else {
        scale(g.d, -1.0)
    }
}

/// Grow end `e` of a member's solid out to `to` (axis parameter), square.
fn extend_to(body: &Shape, g: &mut MemberGeo, e: usize, to: f64) -> R<Shape> {
    let (from, len) = if e == 1 {
        (g.heel(1), to - g.heel(1))
    } else {
        (to, g.heel(0) - to)
    };
    if len <= 1e-9 {
        return Ok(body.clone());
    }
    let prism = occ(g.face_at(from, false)?.extrude(scale(g.d, len)))?.shape;
    let joined = occ(body.fuse(&[prism]))?.shape;
    g.cuts[e] = Cut {
        p: add(g.a, scale(g.d, to)),
        n: toward(g, e),
    };
    occ(joined.unify())
}

enum Boundary {
    Plane {
        o: [f64; 3],
        n: [f64; 3],
    },
    /// Boundary parts: (body id, shape, envelope to cope to).
    Bodies(Vec<(String, Shape, Shape)>),
}

impl Regen {
    pub(in super::super) fn trim_extend(
        &mut self,
        f: &Feature,
        p: &Params<'_>,
    ) -> R<Option<String>> {
        let fid = f.id.as_str();
        let cope = p.choice("type") == "cope";
        let gap = p.length("gap").map_err(super::super::perr)?;
        if gap < 0.0 {
            return Err("the weld gap can't be negative".into());
        }
        let extend = p.bool("extend");
        let boundary = if p.choice("bound") == "plane" {
            if cope {
                return Err("a coped trim follows other members' shape: set Trim to Members or parts, and pick them".into());
            }
            let fr = self.plane_frame(Self::first_ref(p, "plane")?)?;
            Boundary::Plane {
                o: fr.origin,
                n: fr.n,
            }
        } else {
            let mut list = Vec::new();
            for r in p.required_refs("bodies").map_err(super::super::perr)? {
                let Ref::Body(b) = parse_ref(r) else {
                    return Err(format!("`{r}` is not a part"));
                };
                let bi = self
                    .body_index(b)
                    .ok_or_else(|| format!("boundary part `{b}` no longer exists"))?;
                // A member is trimmed to its outside (convex hull) faces, not to
                // the floor of a T-slot its axis happens to run into.
                let (shape, env) = match self.r6.weld.geo.get(b) {
                    Some(g) => (hull_prism(g)?, envelope(g, gap)?),
                    None => (self.bodies[bi].shape.clone(), self.bodies[bi].shape.clone()),
                };
                list.push((b.to_string(), shape, env));
            }
            Boundary::Bodies(list)
        };
        let mut warnings = Vec::new();
        for r in p.required_refs("members").map_err(super::super::perr)? {
            let (id, mut g) = self.member_of(r)?;
            let bi = self
                .body_index(&id)
                .ok_or_else(|| format!("member `{id}` no longer exists"))?;
            let name = self.bodies[bi].name.clone();
            if let Boundary::Bodies(list) = &boundary {
                if list.iter().any(|(b, _, _)| *b == id) {
                    return Err(format!(
                        "{name} is both trimmed and a boundary; take it out of one list"
                    ));
                }
            }
            let mut shape = self.bodies[bi].shape.clone();
            match &boundary {
                Boundary::Plane { o, n } => match end_trim(&shape, &mut g, *o, *n, gap, extend, &name)? {
                    Some(s) => shape = s,
                    None => warnings.push(format!("{name} stops short of the boundary and extension is off; it was left as it is")),
                },
                // Each boundary part trims the end of the member nearer to it.
                Boundary::Bodies(list) if cope => {
                    for b in list {
                        shape = cope_one(&shape, &mut g, std::slice::from_ref(b), extend, &name)?;
                    }
                }
                Boundary::Bodies(list) => {
                    let mut hits = 0;
                    for b in list {
                        let Ok((o, n)) = face_hit(&g, std::slice::from_ref(b), &name) else { continue };
                        hits += 1;
                        match end_trim(&shape, &mut g, o, n, gap, extend, &name)? {
                            Some(s) => shape = s,
                            None => warnings.push(format!("{name} stops short of {} and extension is off; that end was left as it is", b.0)),
                        }
                    }
                    if hits == 0 {
                        return Err(format!("{name}'s axis misses every planar face of the boundary parts; pick a plane instead, or Coped"));
                    }
                }
            }
            if shape.count(TopoKind::Solid) == 0 {
                return Err(format!(
                    "trimming removed all of {name}; check which side of the boundary it is on"
                ));
            }
            let faces = member_face_names(&shape, &g, &id)?;
            let b = &mut self.bodies[bi];
            b.shape = shape;
            b.faces = faces;
            b.pre = None;
            self.member_changed(&id, g, fid);
        }
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }
}

/// The boundary face a member's axis runs into first, as a plane.
fn face_hit(g: &MemberGeo, list: &[(String, Shape, Shape)], name: &str) -> R<([f64; 3], [f64; 3])> {
    let (lo, hi) = g.section.bbox();
    let a = add(g.a, g.world([(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0]));
    let mut best: Option<(f64, [f64; 3], [f64; 3])> = None;
    for (_, shape, _) in list {
        let bb = occ(shape.bounding_box_fast())?.ok_or("the boundary is empty")?;
        let e = usize::from(dot(sub(bb.center(), a), g.d) > g.len / 2.0);
        for fd in occ(shape.faces())? {
            let (Some(n), gc_occt::SurfaceType::Plane) = (fd.normal, fd.surface) else {
                continue;
            };
            let dn = dot(g.d, n);
            if dn.abs() < 1e-6 {
                continue;
            }
            let t = dot(sub(fd.centroid, a), n) / dn;
            let x = add(a, scale(g.d, t));
            if occ(shape.face_distance_to_point(fd.index, x))?.distance > 1e-4 {
                continue;
            }
            // From the far end: the first face met going toward the trimmed end.
            let key = if e == 1 { t } else { -t };
            if best.is_none_or(|(k, _, _)| key < k) {
                best = Some((key, fd.centroid, n));
            }
        }
    }
    best.map(|(_, o, n)| (o, n)).ok_or_else(|| format!("{name}'s axis misses every planar face of the boundary; pick a plane instead, or Coped"))
}

fn cope_one(
    body: &Shape,
    g: &mut MemberGeo,
    list: &[(String, Shape, Shape)],
    extend: bool,
    name: &str,
) -> R<Shape> {
    let envs: Vec<Shape> = list.iter().map(|(_, _, e)| e.clone()).collect();
    let all = occ(Shape::compound(&envs))?;
    let (blo, bhi) = span(&all, g.a, g.d)?;
    let e = usize::from((blo + bhi) / 2.0 > g.len / 2.0);
    let mut shape = body.clone();
    if extend {
        let far = if e == 1 { bhi + 1.0 } else { blo - 1.0 };
        if (e == 1 && far > g.tip(1)) || (e == 0 && far < g.tip(0)) {
            shape = extend_to(&shape, g, e, far)?;
        }
    }
    let cut = occ(shape.cut(&envs))?.shape;
    // Keep the piece toward the far end.
    let n = cut.count(TopoKind::Solid);
    let kept = if n > 1 {
        let mut pieces = Vec::new();
        for s in 0..n as u32 {
            let solid = occ(cut.sub_shape(TopoKind::Solid, s))?;
            let c = occ(solid.center_of_mass())?;
            pieces.push((dot(sub(c, g.a), toward(g, e)), solid));
        }
        pieces.sort_by(|a, b| a.0.total_cmp(&b.0));
        pieces.swap_remove(0).1
    } else if n == 1 {
        occ(cut.sub_shape(TopoKind::Solid, 0))?
    } else {
        return Err(format!("coping removed all of {name}"));
    };
    // The cut list gives a coped member the stock length it is cut from.
    let (lo, hi) = span(&kept, g.a, g.d)?;
    let t = if e == 1 { hi } else { lo };
    g.cuts[e] = Cut {
        p: add(g.a, scale(g.d, t)),
        n: toward(g, e),
    };
    Ok(kept)
}

/// Trim (or extend) end `e` of a member square to the plane (o, n), less the gap.
/// None when the member stops short and may not be extended.
fn end_trim(
    body: &Shape,
    g: &mut MemberGeo,
    o: [f64; 3],
    n: [f64; 3],
    gap: f64,
    extend: bool,
    name: &str,
) -> R<Option<Shape>> {
    let dn = dot(g.d, n);
    if dn.abs() < 1e-6 {
        return Err(format!(
            "{name} runs parallel to the boundary, so it never meets it"
        ));
    }
    let t_plane = dot(sub(o, g.a), n) / dn;
    let e = usize::from(t_plane > g.len / 2.0);
    let out = toward(g, e);
    let n = if dot(n, out) > 0.0 { n } else { scale(n, -1.0) };
    let cut = Cut {
        p: sub(o, scale(n, gap)),
        n,
    };
    let mut next = g.clone();
    next.cuts[e] = cut;
    let beyond = if e == 1 {
        next.tip(1) > g.heel(1) + 1e-9
    } else {
        next.tip(0) < g.heel(0) - 1e-9
    };
    let mut shape = body.clone();
    if beyond {
        if !extend {
            return Ok(None);
        }
        let far = if e == 1 {
            next.tip(1) + 1.0
        } else {
            next.tip(0) - 1.0
        };
        // Grow from the old end (its heel), then cut back to the new plane.
        let mut old = g.clone();
        shape = extend_to(&shape, &mut old, e, far)?;
    }
    let size = g.radius() + dot(sub(o, g.a), sub(o, g.a)).sqrt();
    let trimmed = occ(shape.cut(&[half_space(&cut, size)?]))?.shape;
    *g = next;
    Ok(Some(trimmed))
}

/// A member's outside shape, grown by the weld gap: what others are coped to.
fn envelope(g: &MemberGeo, gap: f64) -> R<Shape> {
    let solid = member_solid(g, true)?;
    if gap <= 0.0 {
        return Ok(solid);
    }
    let t0 = g.tip(0) - gap;
    let face = occ(g.face_at(t0, true)?.offset_2d(gap, false))?;
    occ(face.extrude(scale(g.d, g.tip(1) - g.tip(0) + 2.0 * gap))).map(|r| r.shape)
}

/// The convex hull of a member's section along its length (ends square).
fn hull_prism(g: &MemberGeo) -> R<Shape> {
    let hull = super::plates::convex_hull(g.section.outline());
    let (t0, t1) = (g.tip(0), g.tip(1));
    let origin = add(g.a, scale(g.d, t0));
    let face = occ(
        gc_occt::Profile::new(gc_occt::Frame::with_x(origin, g.d, g.x))
            .with_polygon(&hull)
            .face(),
    )?;
    occ(face.extrude(scale(g.d, t1 - t0))).map(|r| r.shape)
}
