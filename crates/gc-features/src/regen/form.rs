//! Form features (R7-E): Rib, Wrap (emboss, deboss, scribe) and Coil.
//! Springs are in `spring.rs`.
//!
//! - **Rib** (SolidWorks Rib). Each connected chain of open
//!   sketch lines and arcs is one rib. *Parallel* to the sketch plane, the
//!   chain is swept in the plane, square to its chord, and thickened out of
//!   the plane; *normal* to it, the chain is thickened in the plane and
//!   swept out of it. The sweep runs far past the part and the part is cut
//!   out of it: the pieces that touch the profile are the rib. A piece that
//!   reaches the far end of the sweep did not close against the part, which
//!   is an error naming where along the profile nothing stopped it.
//! - **Wrap** (Fusion Emboss, SolidWorks Wrap). Sketch regions, or text laid
//!   out with the OpenSCAD text engine (Liberation Sans, HarfBuzz kerning),
//!   are wrapped onto a planar, cylindrical or conical face keeping their
//!   lengths (gc-occt `wrap_onto`), then thickened out (emboss) or in
//!   (deboss), or used to split the face (scribe).
//! - **Coil** (Fusion Coil). A round, square or triangular section in the
//!   axial plane, swept along an exact helix with the axis as a fixed
//!   binormal, so the section stays square to the axis.

use super::r6::perpendicular;
use super::{
    add, bbox_overlap, cross, dot, norm, occ, perr, propagate, region_face, scale, sub, BodyKind,
    Params, Regen, R,
};
use crate::params::{parse_ref, Ref};
use crate::sketch::{EvaluatedSketch, Frame};
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, Curve3, Profile, Segment, Shape, TopoKind};

/// Distance below which a rib piece touches the profile (mm).
const TOUCH: f64 = 1e-4;

fn indexed_names(shape: &Shape, fid: &str, what: &str) -> Vec<String> {
    (0..shape.count(TopoKind::Face))
        .map(|i| format!("{fid}.{what}.{i}"))
        .collect()
}

fn fmt(v: f64) -> String {
    let r = (v * 100.0).round() / 100.0;
    if r == r.trunc() {
        format!("{}", r as i64)
    } else {
        format!("{r}")
    }
}

// ------------------------------------------------------------------ 2D profile pieces

/// One piece of a rib profile in sketch coordinates, in travel order.
#[derive(Debug, Clone)]
enum S2 {
    Line([f64; 2], [f64; 2]),
    /// Arc about `c`, radius `r`, from angle `a0` to `a1` (radians; a1 < a0 runs clockwise).
    Arc {
        c: [f64; 2],
        r: f64,
        a0: f64,
        a1: f64,
    },
}

fn v2(a: [f64; 2], b: [f64; 2]) -> [f64; 2] {
    [b[0] - a[0], b[1] - a[1]]
}
fn len2(v: [f64; 2]) -> f64 {
    v[0].hypot(v[1])
}
fn unit2(v: [f64; 2]) -> [f64; 2] {
    let l = len2(v).max(1e-300);
    [v[0] / l, v[1] / l]
}
fn left(v: [f64; 2]) -> [f64; 2] {
    [-v[1], v[0]]
}
fn at(p: [f64; 2], d: [f64; 2], s: f64) -> [f64; 2] {
    [p[0] + d[0] * s, p[1] + d[1] * s]
}

impl S2 {
    fn point(&self, t: f64) -> [f64; 2] {
        match self {
            S2::Line(a, b) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
            S2::Arc { c, r, a0, a1 } => {
                let a = a0 + (a1 - a0) * t;
                [c[0] + r * a.cos(), c[1] + r * a.sin()]
            }
        }
    }
    fn start(&self) -> [f64; 2] {
        self.point(0.0)
    }
    fn end(&self) -> [f64; 2] {
        self.point(1.0)
    }
    /// Unit direction of travel at `t`.
    fn tangent(&self, t: f64) -> [f64; 2] {
        match self {
            S2::Line(a, b) => unit2(v2(*a, *b)),
            S2::Arc { a0, a1, .. } => {
                let a = a0 + (a1 - a0) * t;
                let s = if a1 > a0 { 1.0 } else { -1.0 };
                [-a.sin() * s, a.cos() * s]
            }
        }
    }
    fn length(&self) -> f64 {
        match self {
            S2::Line(a, b) => len2(v2(*a, *b)),
            S2::Arc { r, a0, a1, .. } => r * (a1 - a0).abs(),
        }
    }
    fn reversed(&self) -> S2 {
        match self {
            S2::Line(a, b) => S2::Line(*b, *a),
            S2::Arc { c, r, a0, a1 } => S2::Arc {
                c: *c,
                r: *r,
                a0: *a1,
                a1: *a0,
            },
        }
    }
    fn moved(&self, d: [f64; 2]) -> S2 {
        match self {
            S2::Line(a, b) => S2::Line(at(*a, d, 1.0), at(*b, d, 1.0)),
            S2::Arc { c, r, a0, a1 } => S2::Arc {
                c: at(*c, d, 1.0),
                r: *r,
                a0: *a0,
                a1: *a1,
            },
        }
    }
    fn occ(&self) -> Segment {
        match self {
            S2::Line(a, b) => Segment::Line { from: *a, to: *b },
            S2::Arc { c, a0, a1, .. } => Segment::ArcCenter {
                center: *c,
                start: self.start(),
                end: self.end(),
                ccw: a1 > a0,
            },
        }
    }
    fn curve(&self, f: &Frame) -> Curve3 {
        match self {
            S2::Line(a, b) => Curve3::Line(f.to_world(*a), f.to_world(*b)),
            S2::Arc { .. } => Curve3::Arc3(
                f.to_world(self.start()),
                f.to_world(self.point(0.5)),
                f.to_world(self.end()),
            ),
        }
    }
}

/// A rib profile: connected pieces in order, plus where it came from (for messages).
#[derive(Debug)]
struct Chain {
    pieces: Vec<S2>,
    label: String,
}

impl Chain {
    fn start(&self) -> [f64; 2] {
        self.pieces[0].start()
    }
    fn end(&self) -> [f64; 2] {
        self.pieces[self.pieces.len() - 1].end()
    }
    fn length(&self) -> f64 {
        self.pieces.iter().map(S2::length).sum()
    }
    /// The point `s` mm along the chain.
    fn point_at(&self, mut s: f64) -> [f64; 2] {
        for p in &self.pieces {
            let l = p.length();
            if s <= l || std::ptr::eq(p, self.pieces.last().expect("non-empty")) {
                return p.point((s / l.max(1e-300)).clamp(0.0, 1.0));
            }
            s -= l;
        }
        self.end()
    }
    /// The chain with its open ends carried on straight by `e` (Extend to part).
    fn extended(&self, e: f64) -> Vec<S2> {
        let first = &self.pieces[0];
        let last = &self.pieces[self.pieces.len() - 1];
        let ts = first.tangent(0.0);
        let te = last.tangent(1.0);
        let mut out = vec![S2::Line(at(self.start(), ts, -e), self.start())];
        out.extend(self.pieces.iter().cloned());
        out.push(S2::Line(self.end(), at(self.end(), te, e)));
        out
    }
}

/// Lines and arcs of a sketch, by entity id, as 2D pieces.
fn sketch_piece(sk: &EvaluatedSketch, id: &str) -> R<S2> {
    let e = sk
        .sketch
        .entities
        .iter()
        .find(|e| e.id() == id)
        .ok_or_else(|| {
            format!("sketch curve `{id}` no longer exists — reselect the rib profile")
        })?;
    let pt = |p: &str| {
        sk.point(p)
            .ok_or_else(|| format!("point `{p}` of `{id}` is missing"))
    };
    match e {
        gc_sketch::Entity::Line { p1, p2, .. } => Ok(S2::Line(pt(p1)?, pt(p2)?)),
        gc_sketch::Entity::Arc {
            center, start, end, ..
        } => {
            let (c, a, b) = (pt(center)?, pt(start)?, pt(end)?);
            let r = len2(v2(c, a));
            let a0 = (a[1] - c[1]).atan2(a[0] - c[0]);
            let mut a1 = (b[1] - c[1]).atan2(b[0] - c[0]);
            while a1 <= a0 {
                a1 += std::f64::consts::TAU;
            }
            Ok(S2::Arc { c, r, a0, a1 })
        }
        _ => Err(format!(
            "`{id}` is not a line or arc: a rib profile is made of open lines and arcs"
        )),
    }
}

/// Connected chains of pieces; each is one rib.
fn chains(mut pieces: Vec<(String, S2)>) -> R<Vec<Chain>> {
    let near = |a: [f64; 2], b: [f64; 2]| len2(v2(a, b)) < 1e-6;
    let mut out = Vec::new();
    while !pieces.is_empty() {
        // Start from a piece with a free end, so the chain runs end to end.
        let degree = |p: [f64; 2], pieces: &[(String, S2)]| {
            pieces
                .iter()
                .filter(|(_, q)| near(q.start(), p) || near(q.end(), p))
                .count()
        };
        let si = (0..pieces.len())
            .find(|&i| degree(pieces[i].1.start(), &pieces) == 1 || degree(pieces[i].1.end(), &pieces) == 1)
            .ok_or_else(|| {
                format!(
                    "the profile {} is closed: a rib grows from an open profile (a line or open chain whose ends meet the part)",
                    pieces.iter().map(|(n, _)| n.as_str()).collect::<Vec<_>>().join(", ")
                )
            })?;
        let (n0, mut p0) = pieces.remove(si);
        if degree(p0.start(), &pieces) > 0 && degree(p0.end(), &pieces) == 0 {
            p0 = p0.reversed();
        }
        let mut names = vec![n0];
        let mut chain = vec![p0];
        loop {
            let end = chain.last().expect("one").end();
            let Some(k) = pieces
                .iter()
                .position(|(_, q)| near(q.start(), end) || near(q.end(), end))
            else {
                break;
            };
            let (n, q) = pieces.remove(k);
            names.push(n);
            chain.push(if near(q.start(), end) {
                q
            } else {
                q.reversed()
            });
        }
        out.push(Chain {
            pieces: chain,
            label: names.join("+"),
        });
    }
    Ok(out)
}

impl Regen {
    // ================================================================== Rib

    pub(super) fn rib(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let refs = p.required_refs("profiles").map_err(perr)?;
        let t = p.length("thickness").map_err(perr)?;
        if t <= 0.0 {
            return Err("the rib thickness must be more than 0".into());
        }
        let draft = p.angle("draft").map_err(perr)?.to_radians();
        if draft.abs() >= std::f64::consts::FRAC_PI_2 - 1e-6 {
            return Err("the draft angle must be under 90°".into());
        }
        // Group the picked curves by sketch: each sketch's chains share its plane.
        let mut by_sketch: Vec<(String, Vec<(String, S2)>)> = Vec::new();
        for r in refs {
            let (sketch, ids): (&str, Vec<String>) = match parse_ref(r) {
                Ref::SketchLine { sketch, entity } => (sketch, vec![entity.to_string()]),
                Ref::Feature(id) if self.sketches.contains_key(id) => {
                    let sk = &self.sketches[id];
                    let ids = sk
                        .sketch
                        .entities
                        .iter()
                        .filter(|e| {
                            matches!(
                                e,
                                gc_sketch::Entity::Line { .. } | gc_sketch::Entity::Arc { .. }
                            )
                        })
                        .map(|e| e.id().to_string())
                        .filter(|id| !sk.construction.contains(id))
                        .collect();
                    (id, ids)
                }
                _ => {
                    return Err(format!(
                    "`{r}` is not a sketch line or arc: pick the rib's open profile in a sketch"
                ))
                }
            };
            let sk = self
                .sketches
                .get(sketch)
                .ok_or("the rib's sketch is not built (is it suppressed or after the rib?)")?;
            let mut list = Vec::new();
            for id in ids {
                list.push((id.clone(), sketch_piece(sk, &id)?));
            }
            match by_sketch.iter_mut().find(|(s, _)| s == sketch) {
                Some((_, v)) => v.extend(list),
                None => by_sketch.push((sketch.to_string(), list)),
            }
        }
        let solids: Vec<usize> = (0..self.bodies.len())
            .filter(|&i| self.bodies[i].kind != BodyKind::Surface)
            .collect();
        if solids.is_empty() {
            return Err("there is no part for the rib to meet: model the part first".into());
        }
        let mut ribs: Vec<Shape> = Vec::new();
        let mut notes: Vec<String> = Vec::new();
        for (sketch, pieces) in by_sketch {
            let frame = self.sketches[&sketch].frame;
            for chain in chains(pieces)? {
                let (rib, note) = self.one_rib(p, &frame, &chain, t, draft, &solids)?;
                ribs.extend(rib);
                notes.extend(note);
            }
        }
        let tool = if ribs.len() == 1 {
            ribs.pop().expect("one")
        } else {
            occ(Shape::compound(&ribs))?
        };
        let names = indexed_names(&tool, fid, "rib");
        self.apply_op(fid, "add", tool, names, &p.refs("merge_scope").to_vec())?;
        Ok((!notes.is_empty()).then(|| notes.join("; ")))
    }

    /// The rib pieces of one chain: tries the preferred side, then the other
    /// (or the other when flipped), and keeps the first that closes against the part.
    fn one_rib(
        &self,
        p: &Params<'_>,
        frame: &Frame,
        chain: &Chain,
        t: f64,
        draft: f64,
        solids: &[usize],
    ) -> R<(Vec<Shape>, Option<String>)> {
        let parallel = p.choice("direction") != "normal";
        let extend = p.bool("extend");
        let big = self.through_length();
        let chord = v2(chain.start(), chain.end());
        if parallel && len2(chord) < 1e-6 {
            return Err(format!("rib profile {}: its ends meet, so it has no side to grow toward — use an open profile", chain.label));
        }
        // Without Extend, an end that stops short of the part is a gap, named here.
        let world = |q: [f64; 2]| frame.to_world(q);
        if parallel && !extend {
            for (which, q) in [("start", chain.start()), ("end", chain.end())] {
                let d = self.distance_to_parts(world(q), solids)?;
                if d > 1e-3 {
                    return Err(format!(
                        "rib profile {}: its {which} at ({}, {}) is {} mm from the part — draw it to the part's face, or turn on Extend to part",
                        chain.label,
                        fmt(q[0]),
                        fmt(q[1]),
                        fmt(d)
                    ));
                }
            }
        }
        // Growth directions, preferred first.
        let sides: [[f64; 3]; 2] = if parallel {
            let m = left(unit2(chord));
            [frame.dir_to_world(m), frame.dir_to_world([-m[0], -m[1]])]
        } else {
            [scale(frame.n, -1.0), frame.n]
        };
        let attempt = |g: [f64; 3]| {
            self.rib_side(p, frame, chain, t, draft, g, big, extend, parallel, solids)
        };
        let first = attempt(sides[0]);
        let (chosen, other) = match first {
            Ok(r) => (Ok(r), 1),
            Err(e) => match attempt(sides[1]) {
                Ok(r) => (Ok(r), 0),
                Err(_) => (Err(e), 1),
            },
        };
        if p.bool("flip") {
            return attempt(sides[other])
                .map(|r| (r, None))
                .map_err(|e| format!("{e} (Opposite direction is on)"));
        }
        chosen.map(|r| (r, None))
    }

    fn distance_to_parts(&self, w: [f64; 3], solids: &[usize]) -> R<f64> {
        let mut best = f64::INFINITY;
        for &i in solids {
            best = best.min(occ(self.bodies[i].shape.distance_to_point(w))?.distance);
        }
        Ok(best)
    }

    #[allow(clippy::too_many_arguments)]
    fn rib_side(
        &self,
        p: &Params<'_>,
        frame: &Frame,
        chain: &Chain,
        t: f64,
        draft: f64,
        g: [f64; 3],
        big: f64,
        extend: bool,
        parallel: bool,
        solids: &[usize],
    ) -> R<Vec<Shape>> {
        let path: Vec<S2> = if extend {
            chain.extended(big)
        } else {
            chain.pieces.clone()
        };
        let side = p.choice("sides");
        let n = frame.n;
        let occ_frame = gc_occt::Frame::with_x(frame.origin, frame.n, frame.x);
        let mut slab = if parallel {
            // The chain swept `big` in the plane toward `g`, thickened out of the plane.
            let g2 = [dot(g, frame.x), dot(g, frame.y)];
            let shift = [g2[0] * big, g2[1] * big];
            let first = path[0].start();
            let last = path[path.len() - 1].end();
            let mut segs: Vec<Segment> = path.iter().map(S2::occ).collect();
            segs.push(Segment::Line {
                from: last,
                to: at(last, shift, 1.0),
            });
            segs.extend(path.iter().rev().map(|s| s.moved(shift).reversed().occ()));
            segs.push(Segment::Line {
                from: at(first, shift, 1.0),
                to: first,
            });
            let face = occ(Profile::new(occ_frame).with_loop(segs).face()).map_err(|e| {
                format!("rib profile {}: it folds back on itself in the rib direction ({e}) — split it into separate ribs", chain.label)
            })?;
            let res = match side {
                "side1" => face.extrude(scale(n, t)),
                "side2" => face.extrude(scale(n, -t)),
                _ => face.extrude_symmetric(scale(n, t)),
            };
            let mut s = occ(res)?.shape;
            if draft.abs() > 1e-9 {
                s = self.rib_draft(s, frame, chain, g, t, side, draft, big)?;
            }
            s
        } else {
            // The chain thickened in the plane, swept `big` out of it toward `g`.
            let mut faces = Vec::new();
            let (o1, o2) = match side {
                "side1" => (0.0, t),
                "side2" => (-t, 0.0),
                _ => (-t / 2.0, t / 2.0),
            };
            for s in &path {
                faces.push(strip(s, o1, o2, occ_frame)?);
            }
            // Fill the outer corner between consecutive pieces.
            for w in path.windows(2) {
                let (u1, u2) = (w[0].tangent(1.0), w[1].tangent(0.0));
                let turn = u1[0] * u2[1] - u1[1] * u2[0];
                if turn.abs() < 1e-9 {
                    continue;
                }
                let v = w[0].end();
                let off = if turn > 0.0 { o1 } else { o2 };
                if off.abs() < 1e-12 {
                    continue;
                }
                let tri = [v, at(v, left(u1), off), at(v, left(u2), off)];
                faces.push(occ(Profile::new(occ_frame).with_polygon(&tri).face())?);
            }
            let dir_sign = if dot(g, n) >= 0.0 { 1.0 } else { -1.0 };
            let mut solids_out = Vec::new();
            for face in faces {
                let r = if draft.abs() > 1e-9 {
                    occ(face.extrude_draft(big * dir_sign, draft * dir_sign))?
                } else {
                    occ(face.extrude(scale(g, big)))?
                };
                solids_out.push(r.shape);
            }
            if solids_out.len() == 1 {
                solids_out.pop().expect("one")
            } else {
                let first = solids_out.remove(0);
                occ(first.boolean(BooleanOp::Fuse, &solids_out, &BooleanOptions::default()))?.shape
            }
        };
        // Cut the parts out of the sweep; the pieces touching the profile are the rib.
        let tools: Vec<Shape> = solids
            .iter()
            .filter(|&&i| bbox_overlap(&self.bodies[i].shape, &slab))
            .map(|&i| self.bodies[i].shape.clone())
            .collect();
        if tools.is_empty() {
            return Err(format!(
                "rib profile {}: the rib does not meet any part in this direction",
                chain.label
            ));
        }
        slab = occ(slab.boolean(BooleanOp::Cut, &tools, &BooleanOptions::default()))?.shape;
        let wire = occ(Shape::path_wire(
            &chain
                .pieces
                .iter()
                .map(|s| s.curve(frame))
                .collect::<Vec<_>>(),
        ))?;
        let base = frame.to_world(chain.start());
        let base_g = chain
            .pieces
            .iter()
            .flat_map(|s| (0..=8).map(move |k| s.point(k as f64 / 8.0)))
            .map(|q| dot(sub(frame.to_world(q), base), g))
            .fold(f64::INFINITY, f64::min);
        let ends = [
            (chain.start(), chain.pieces[0].tangent(0.0), -1.0, "start"),
            (
                chain.end(),
                chain.pieces[chain.pieces.len() - 1].tangent(1.0),
                1.0,
                "end",
            ),
        ];
        let mut keep = Vec::new();
        for i in 0..slab.count(TopoKind::Solid) as u32 {
            let piece = occ(slab.sub_shape(TopoKind::Solid, i))?;
            if occ(piece.distance_to(&wire))?.distance > TOUCH {
                continue;
            }
            let verts = occ(piece.vertices())?;
            let far = verts
                .iter()
                .map(|v| dot(sub(*v, base), g))
                .fold(f64::NEG_INFINITY, f64::max);
            if far >= base_g + big - 1e-3 {
                return Err(self.rib_gap(chain, frame, g, big, solids));
            }
            if extend {
                for (q, tan, sgn, which) in ends {
                    let tw = frame.dir_to_world([tan[0] * sgn, tan[1] * sgn]);
                    let o = frame.to_world(q);
                    let reach = verts
                        .iter()
                        .map(|v| dot(sub(*v, o), tw))
                        .fold(f64::NEG_INFINITY, f64::max);
                    if reach >= big - 1e-3 {
                        return Err(format!(
                            "rib profile {}: its {which} at ({}, {}) does not meet the part even when extended — draw it to the part, or turn off Extend to part",
                            chain.label,
                            fmt(q[0]),
                            fmt(q[1])
                        ));
                    }
                }
            }
            keep.push(piece);
        }
        if keep.is_empty() {
            return Err(format!(
                "rib profile {}: the profile lies inside the part, so the rib adds nothing",
                chain.label
            ));
        }
        Ok(keep)
    }

    /// Where along the profile nothing stops the rib (rays from the profile toward `g` that miss every part).
    fn rib_gap(
        &self,
        chain: &Chain,
        frame: &Frame,
        g: [f64; 3],
        big: f64,
        solids: &[usize],
    ) -> String {
        let total = chain.length();
        let n = 24;
        let mut open: Vec<(f64, [f64; 2])> = Vec::new();
        for k in 0..=n {
            let s = total * k as f64 / n as f64;
            let q = chain.point_at(s);
            let a = frame.to_world(q);
            let ray = Shape::path_wire(&[Curve3::Line(a, add(a, scale(g, big)))]);
            let hits = ray.ok().is_some_and(|ray| {
                solids.iter().any(|&i| {
                    ray.distance_to(&self.bodies[i].shape)
                        .is_ok_and(|d| d.distance < 1e-6)
                })
            });
            if !hits {
                open.push((s, q));
            }
        }
        match (open.first(), open.last()) {
            (Some((s0, q0)), Some((s1, q1))) => format!(
                "rib profile {}: nothing stops the rib from {} to {} mm along the profile (({}, {}) to ({}, {})) — the part is not there in the rib direction. Flip the direction, change Rib direction, or move the profile over the part",
                chain.label,
                fmt(*s0),
                fmt(*s1),
                fmt(q0[0]),
                fmt(q0[1]),
                fmt(q1[0]),
                fmt(q1[1])
            ),
            _ => format!(
                "rib profile {}: the rib does not close against the part (its thickness runs past the part's edge) — make it thinner or move the profile",
                chain.label
            ),
        }
    }

    /// Tapers a parallel rib's side faces by `draft` as it grows toward `g`:
    /// cuts the slab with half-spaces hinged on the chord at each drafted face.
    #[allow(clippy::too_many_arguments)]
    fn rib_draft(
        &self,
        slab: Shape,
        frame: &Frame,
        chain: &Chain,
        g: [f64; 3],
        t: f64,
        side: &str,
        draft: f64,
        big: f64,
    ) -> R<Shape> {
        let n = frame.n;
        let c = norm(sub(
            frame.to_world(chain.end()),
            frame.to_world(chain.start()),
        ));
        let p0 = frame.to_world(chain.start());
        let faces: Vec<(f64, f64)> = match side {
            "side1" => vec![(1.0, t)],
            "side2" => vec![(-1.0, t)],
            _ => vec![(1.0, t / 2.0), (-1.0, t / 2.0)],
        };
        let mut cutters = Vec::new();
        for (sigma, off) in faces {
            let normal = norm(add(scale(n, sigma * draft.cos()), scale(g, draft.sin())));
            let pt = add(p0, scale(n, sigma * off));
            let u2 = cross(normal, c);
            let origin = sub(sub(pt, scale(c, big)), scale(u2, big));
            let fr = gc_occt::Frame::with_x(origin, normal, c);
            cutters.push(occ(Shape::box_at(&fr, [2.0 * big, 2.0 * big, big]))?);
        }
        Ok(occ(slab.boolean(BooleanOp::Cut, &cutters, &BooleanOptions::default()))?.shape)
    }

    // ================================================================== Wrap

    pub(super) fn wrap(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let face_ref = p.required_refs("face").map_err(perr)?[0].clone();
        let (bi, fi) = self.find_face(&face_ref).ok_or_else(|| {
            format!("the face `{face_ref}` no longer exists — reselect the face to wrap onto")
        })?;
        let target = occ(self.bodies[bi].shape.face(fi))?;
        let fd = occ(self.bodies[bi].shape.faces())?[fi as usize].clone();
        // Flat pieces to wrap, each with its sketch plane's normal.
        let mut flat: Vec<(Shape, Frame)> = Vec::new();
        if p.choice("source") == "text" {
            let plane = p
                .refs("plane")
                .first()
                .cloned()
                .unwrap_or_else(|| "plane:front".into());
            let frame = self.plane_frame(&plane)?;
            for face in text_faces(p, &frame)? {
                flat.push((face, frame));
            }
        } else {
            let refs = p.refs("profiles");
            if refs.is_empty() {
                return Err("pick the sketch regions to wrap (or set Wrap to Text)".into());
            }
            for r in refs {
                let Ref::Region { sketch, region } = parse_ref(r) else {
                    return Err(format!("`{r}` is not a sketch region"));
                };
                let sk = self.sketches.get(sketch).ok_or(
                    "the regions' sketch is not built (is it suppressed or after the wrap?)",
                )?;
                let reg = sk
                    .region(region)
                    .ok_or_else(|| format!("region `{region}` no longer exists — reselect it"))?;
                flat.push((region_face(sk, reg)?.0, sk.frame));
            }
        }
        // Too long to go round a cylinder or cone once?
        if let (Some(axis), Some(r)) = (fd.axis, fd.radius) {
            if matches!(
                fd.surface,
                gc_occt::SurfaceType::Cylinder | gc_occt::SurfaceType::Cone
            ) {
                let a = norm(axis.dir);
                // The whole set (every glyph of a text) measured together, per sketch plane normal.
                let (mut lo, mut hi) = (f64::INFINITY, f64::NEG_INFINITY);
                for (s, fr) in &flat {
                    let nr = sub(fr.n, scale(a, dot(fr.n, a)));
                    if dot(nr, nr) < 1e-12 {
                        continue;
                    }
                    let tu = norm(cross(a, norm(nr)));
                    for v in occ(s.vertices())? {
                        lo = lo.min(dot(v, tu));
                        hi = hi.max(dot(v, tu));
                    }
                }
                let w = hi - lo;
                if w.is_finite() && w >= std::f64::consts::TAU * r - 1e-6 {
                    return Err(format!(
                        "the shape to wrap is {} mm wide but the face is only {} mm round — make it smaller",
                        fmt(w),
                        fmt(std::f64::consts::TAU * r)
                    ));
                }
            }
        }
        let mut wrapped = Vec::new();
        for (s, fr) in &flat {
            let w = occ(s.wrap_onto(&target, fr.n)).map_err(|e| format!("wrap: {e}"))?;
            for i in 0..w.count(TopoKind::Face) as u32 {
                wrapped.push(occ(w.face(i))?);
            }
        }
        let mut warn = None;
        let fb = fd.bbox;
        let wb = occ(occ(Shape::compound(&wrapped))?.bounding_box())?;
        if let Some(wb) = wb {
            let over = (0..3)
                .map(|k| (fb.min[k] - wb.min[k]).max(wb.max[k] - fb.max[k]))
                .fold(0.0f64, f64::max);
            if over > 1e-3 {
                warn = Some(format!(
                    "the wrapped shape runs {} mm past the face's edges — move it or make it smaller",
                    fmt(over)
                ));
            }
        }
        let body_ref = format!("body:{}", self.bodies[bi].id);
        match p.choice("mode") {
            "scribe" => {
                let tool = occ(Shape::compound(&wrapped))?;
                let res = occ(self.bodies[bi].shape.boolean(
                    BooleanOp::Split,
                    &[tool],
                    &BooleanOptions::default(),
                ))?;
                let names = propagate(&res, &[&self.bodies[bi].faces, &[]], &[], fid, "scribe");
                let mut shape = res.shape;
                let mut names = names;
                // The splitter returns a compound holding the one solid.
                if shape.count(TopoKind::Solid) == 1
                    && shape.shape_type() != gc_occt::ShapeType::Solid
                {
                    let solid = occ(shape.sub_shape(TopoKind::Solid, 0))?;
                    let all: Vec<Shape> = (0..shape.count(TopoKind::Face) as u32)
                        .filter_map(|i| shape.face(i).ok())
                        .collect();
                    names = (0..solid.count(TopoKind::Face) as u32)
                        .map(|i| {
                            solid
                                .face(i)
                                .ok()
                                .and_then(|f| all.iter().position(|g| g.is_same(&f)))
                                .and_then(|k| names.get(k).cloned())
                                .unwrap_or_else(|| format!("{fid}.scribe.{i}"))
                        })
                        .collect();
                    shape = solid;
                }
                self.bodies[bi].shape = shape;
                self.bodies[bi].faces = names;
            }
            mode => {
                let depth = p.length("depth").map_err(perr)?;
                if depth <= 0.0 {
                    return Err("the depth must be more than 0".into());
                }
                let sign = if mode == "deboss" { -1.0 } else { 1.0 };
                // On general curved surfaces (revolved splines, B-splines, etc.),
                // two coincident curved faces cause OCCT booleans to degenerate.
                // Shift the mating base slightly across the skin so the side walls
                // intersect the target face cleanly and transversally without
                // changing the resulting emboss height or deboss depth.
                let general_curved = !matches!(
                    fd.surface,
                    gc_occt::SurfaceType::Plane
                        | gc_occt::SurfaceType::Cylinder
                        | gc_occt::SurfaceType::Cone
                );
                let embed = if general_curved {
                    (depth * 0.2).clamp(0.05, 0.25)
                } else {
                    0.0
                };
                let mut tools = Vec::new();
                for w in &wrapped {
                    let solid = if embed > 0.0 {
                        match w
                            .offset_surface(-sign * embed)
                            .and_then(|off| off.shape.thicken(sign * (depth + embed)))
                        {
                            Ok(r) => r.shape,
                            Err(_) => {
                                occ(w.thicken(sign * depth))
                                    .map_err(|e| {
                                        format!(
                                            "could not thicken the wrapped shape by {} mm: {e}",
                                            fmt(depth)
                                        )
                                    })?
                                    .shape
                            }
                        }
                    } else {
                        occ(w.thicken(sign * depth))
                            .map_err(|e| {
                                format!(
                                    "could not thicken the wrapped shape by {} mm: {e}",
                                    fmt(depth)
                                )
                            })?
                            .shape
                    };
                    tools.push(solid);
                }
                let op = if mode == "deboss" { "remove" } else { "add" };
                if general_curved && tools.len() > 1 {
                    for (ti, t) in tools.into_iter().enumerate() {
                        let names: Vec<String> = (0..t.count(TopoKind::Face))
                            .map(|i| format!("{fid}.{mode}.{ti}.{i}"))
                            .collect();
                        self.apply_op(fid, op, t, names, std::slice::from_ref(&body_ref))?;
                    }
                } else {
                    let tool = if tools.len() == 1 {
                        tools.pop().expect("one")
                    } else {
                        occ(Shape::compound(&tools))?
                    };
                    let names = indexed_names(&tool, fid, mode);
                    self.apply_op(fid, op, tool, names, &[body_ref])?;
                }
            }
        }
        Ok(warn)
    }

    // ================================================================== Coil

    pub(super) fn coil(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let axis_ref = p
            .refs("axis")
            .first()
            .cloned()
            .unwrap_or_else(|| "axis:z".into());
        let (o, d) = self.axis(&axis_ref)?;
        let mut diameter = p.length("diameter").map_err(perr)?;
        if diameter <= 1e-9 {
            diameter = 2.0
                * self.round_radius_of(&axis_ref).ok_or(
                    "give a diameter, or pick a round face or circular edge to take it from",
                )?;
        }
        let (mut turns, mut pitch, mut height) = (0.0, 0.0, 0.0);
        match p.choice("spec") {
            "turns_height" => {
                turns = p.scalar("turns").map_err(perr)?;
                height = p.length("height").map_err(perr)?;
            }
            "height_pitch" => {
                height = p.length("height").map_err(perr)?;
                pitch = p.length("pitch").map_err(perr)?;
            }
            _ => {
                turns = p.scalar("turns").map_err(perr)?;
                pitch = p.length("pitch").map_err(perr)?;
            }
        }
        match p.choice("spec") {
            "turns_height" if turns > 0.0 => pitch = height / turns,
            "height_pitch" if pitch > 0.0 => turns = height / pitch,
            _ => {}
        }
        if turns <= 0.0 || pitch <= 0.0 {
            return Err("the revolutions, pitch and height must all be more than 0".into());
        }
        let size = p.length("section_size").map_err(perr)?;
        if size <= 0.0 {
            return Err("the section size must be more than 0".into());
        }
        let section = p.choice("section");
        let h = size * 3f64.sqrt() / 2.0;
        let (radial_half, axial) = match section {
            "triangle_out" | "triangle_in" => (h / 2.0, size),
            _ => (size / 2.0, size),
        };
        if pitch < axial - 1e-9 {
            return Err(format!(
                "the pitch ({} mm) is less than the section ({} mm): the turns would overlap — increase the pitch or make the section smaller",
                fmt(pitch),
                fmt(axial)
            ));
        }
        let rc = match p.choice("position") {
            "inside" => diameter / 2.0 - radial_half,
            "outside" => diameter / 2.0 + radial_half,
            _ => diameter / 2.0,
        };
        if rc - radial_half <= 1e-6 {
            return Err(format!(
                "the section ({} mm) is too big for a {} mm coil: it would cross the axis",
                fmt(size),
                fmt(diameter)
            ));
        }
        let x0 = perpendicular(d);
        let start = add(o, scale(x0, rc));
        let sec_frame = gc_occt::Frame::with_x(start, cross(x0, d), x0);
        let pr = Profile::new(sec_frame);
        let pr = match section {
            "square" => pr.with_rect([-size / 2.0, -size / 2.0], [size / 2.0, size / 2.0]),
            "triangle_out" => pr.with_polygon(&[
                [-h / 2.0, -size / 2.0],
                [h / 2.0, 0.0],
                [-h / 2.0, size / 2.0],
            ]),
            "triangle_in" => pr.with_polygon(&[
                [h / 2.0, -size / 2.0],
                [h / 2.0, size / 2.0],
                [-h / 2.0, 0.0],
            ]),
            _ => pr.with_circle([0.0, 0.0], size / 2.0),
        };
        let sec = occ(pr.face())?;
        let path = occ(Shape::path_wire(&[Curve3::Helix {
            origin: o,
            axis: d,
            x: x0,
            radius: rc,
            pitch,
            turns,
            left_handed: p.choice("handedness") == "left",
            taper: 0.0,
        }]))?;
        let solid = occ(sec.sweep_binormal(&path, d)).map_err(|e| format!("coil: {e}"))?;
        let names = indexed_names(&solid, fid, "coil");
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({ "coil": { "turns": turns, "pitch_mm": pitch, "height_mm": turns * pitch, "section_center_diameter_mm": 2.0 * rc } }),
        );
        self.apply_op(fid, p.choice("operation"), solid, names, &[])?;
        Ok(None)
    }

    /// Radius of a round face or circular edge reference.
    pub(super) fn round_radius_of(&self, r: &str) -> Option<f64> {
        match parse_ref(r) {
            Ref::Face(face) => {
                let (bi, fi) = self.find_face(face)?;
                self.bodies[bi].shape.faces().ok()?.get(fi as usize)?.radius
            }
            Ref::Edge(e) => {
                let (bi, ei) = self.find_edge(e)?;
                Some(
                    self.bodies[bi]
                        .shape
                        .edges()
                        .ok()?
                        .get(ei as usize)?
                        .circle?
                        .radius,
                )
            }
            _ => None,
        }
    }
}

/// An offset strip beside piece `s`, from offset `o1` to `o2` on its left.
fn strip(s: &S2, o1: f64, o2: f64, frame: gc_occt::Frame) -> R<Shape> {
    let segs = match s {
        S2::Line(a, b) => {
            let l = left(unit2(v2(*a, *b)));
            let pts = [at(*a, l, o1), at(*b, l, o1), at(*b, l, o2), at(*a, l, o2)];
            return occ(Profile::new(frame).with_polygon(&pts).face());
        }
        S2::Arc { c, r, a0, a1 } => {
            // Left of travel is toward the centre on a counter-clockwise arc.
            let k = if a1 > a0 { -1.0 } else { 1.0 };
            let (r1, r2) = (r + k * o1, r + k * o2);
            if r1.min(r2) <= 1e-9 {
                return Err(format!(
                    "the rib is thicker than the radius ({} mm) of an arc in its profile",
                    fmt(*r)
                ));
            }
            let p = |rr: f64, a: f64| [c[0] + rr * a.cos(), c[1] + rr * a.sin()];
            vec![
                S2::Arc {
                    c: *c,
                    r: r1,
                    a0: *a0,
                    a1: *a1,
                }
                .occ(),
                Segment::Line {
                    from: p(r1, *a1),
                    to: p(r2, *a1),
                },
                S2::Arc {
                    c: *c,
                    r: r2,
                    a0: *a1,
                    a1: *a0,
                }
                .occ(),
                Segment::Line {
                    from: p(r2, *a0),
                    to: p(r1, *a0),
                },
            ]
        }
    };
    occ(Profile::new(frame).with_loop(segs).face())
}

// ------------------------------------------------------------------ text

const SANS: &[u8] = include_bytes!("../../../../apps/web/public/fonts/LiberationSans-Regular.ttf");
const SANS_BOLD: &[u8] =
    include_bytes!("../../../../apps/web/public/fonts/LiberationSans-Bold.ttf");
const SANS_ITALIC: &[u8] =
    include_bytes!("../../../../apps/web/public/fonts/LiberationSans-Italic.ttf");

fn ensure_fonts() {
    if !gc_scad::text::has_fonts() {
        gc_scad::text::register_font("Liberation Sans", SANS.to_vec());
        gc_scad::text::register_font("Liberation Sans:style=Bold", SANS_BOLD.to_vec());
        gc_scad::text::register_font("Liberation Sans:style=Italic", SANS_ITALIC.to_vec());
    }
}

/// Twice the signed area of a closed polygon.
fn area2(c: &[[f64; 2]]) -> f64 {
    (0..c.len())
        .map(|i| {
            let (a, b) = (c[i], c[(i + 1) % c.len()]);
            a[0] * b[1] - b[0] * a[1]
        })
        .sum()
}

fn inside(p: [f64; 2], c: &[[f64; 2]]) -> bool {
    let mut win = false;
    let n = c.len();
    for i in 0..n {
        let (a, b) = (c[i], c[(i + n - 1) % n]);
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            win = !win;
        }
    }
    win
}

/// The text as planar faces on `frame`: glyph outlines (even-odd) grouped
/// into outer contours with their holes, centred on (x, y) and turned by `angle`.
fn text_faces(p: &Params<'_>, frame: &Frame) -> R<Vec<Shape>> {
    let text = p.text("text");
    if text.trim().is_empty() {
        return Err("the text is empty".into());
    }
    let size = p.length("size").map_err(perr)?;
    if size <= 0.0 {
        return Err("the text height must be more than 0".into());
    }
    let (x, y) = (p.length("x").map_err(perr)?, p.length("y").map_err(perr)?);
    let ang = p.angle("angle").map_err(perr)?.to_radians();
    let font = match p.choice("font") {
        "sans" => "Liberation Sans",
        "sans_italic" => "Liberation Sans:style=Italic",
        _ => "Liberation Sans:style=Bold",
    };
    ensure_fonts();
    let node = gc_scad::text::text(&gc_scad::text::TextArgs {
        text,
        size,
        font: Some(font),
        halign: "center",
        valign: "center",
        spacing: 1.0,
        segments: 6,
    })?;
    let gc_scad::csg::Node::Polygon { contours } = node else {
        return Err("the text has no visible characters".into());
    };
    let (ca, sa) = (ang.cos(), ang.sin());
    let place = |q: [f64; 2]| [x + q[0] * ca - q[1] * sa, y + q[0] * sa + q[1] * ca];
    let contours: Vec<Vec<[f64; 2]>> = contours
        .into_iter()
        .map(|c| {
            let mut c: Vec<[f64; 2]> = c.into_iter().map(place).collect();
            // Drop a repeated closing point and zero-length steps.
            c.dedup_by(|a, b| len2(v2(*a, *b)) < 1e-9);
            if c.len() > 2 && len2(v2(c[0], c[c.len() - 1])) < 1e-9 {
                c.pop();
            }
            c
        })
        .filter(|c| c.len() >= 3 && area2(c).abs() > 1e-9)
        .collect();
    let depth: Vec<usize> = (0..contours.len())
        .map(|i| {
            (0..contours.len())
                .filter(|&j| j != i && inside(contours[i][0], &contours[j]))
                .count()
        })
        .collect();
    let occ_frame = gc_occt::Frame::with_x(frame.origin, frame.n, frame.x);
    let mut faces = Vec::new();
    for i in (0..contours.len()).filter(|&i| depth[i].is_multiple_of(2)) {
        let mut pr = Profile::new(occ_frame).with_polygon(&contours[i]);
        for j in (0..contours.len())
            .filter(|&j| depth[j] == depth[i] + 1 && inside(contours[j][0], &contours[i]))
        {
            pr = pr.with_polygon(&contours[j]);
        }
        faces.push(occ(pr.face()).map_err(|e| format!("text outline: {e}"))?);
    }
    if faces.is_empty() {
        return Err("the text has no visible characters".into());
    }
    Ok(faces)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chains_join_pieces_in_any_order_and_reject_closed_loops() {
        let pieces = vec![
            ("b".to_string(), S2::Line([10.0, 0.0], [10.0, 10.0])),
            ("a".to_string(), S2::Line([0.0, 0.0], [10.0, 0.0])),
            ("c".to_string(), S2::Line([50.0, 0.0], [60.0, 0.0])),
        ];
        let c = chains(pieces).unwrap();
        assert_eq!(c.len(), 2);
        let two = c.iter().find(|c| c.pieces.len() == 2).unwrap();
        assert!((two.length() - 20.0).abs() < 1e-12);
        let tri = vec![
            ("a".to_string(), S2::Line([0.0, 0.0], [1.0, 0.0])),
            ("b".to_string(), S2::Line([1.0, 0.0], [0.0, 1.0])),
            ("c".to_string(), S2::Line([0.0, 1.0], [0.0, 0.0])),
        ];
        assert!(chains(tri).unwrap_err().contains("closed"));
    }

    #[test]
    fn nested_text_contours() {
        let sq = |h: f64| vec![[-h, -h], [h, -h], [h, h], [-h, h]];
        assert!(inside([0.0, 0.0], &sq(1.0)));
        assert!(!inside([2.0, 0.0], &sq(1.0)));
        assert!(area2(&sq(1.0)) > 0.0);
    }
}
