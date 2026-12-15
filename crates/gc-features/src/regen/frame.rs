//! Frames / weldments (R6, R7-C): a profile swept along each segment, one
//! part per member, mitred or butted where two members meet (SolidWorks'
//! structural members). Every member reports its cut
//! length and end angles for the cut list, and leaves its geometry in
//! `r6.weld.geo` for trim/extend, end caps, gussets and weld beads.
//!
//! Profiles come from the weldment library (regen/weld/profiles.rs). A
//! profile's origin sits on the segment unless a pierce point says otherwise.
//! Member faces are named `<frame>.m<k>.start`, `.end` (the end faces) and
//! `.s<i>` (the sides); R6's `.f<i>` names stay valid as aliases.

use super::r6::{perpendicular, unit, Member};
use super::weld::{half_space, Cut, MemberGeo};
use super::{add, cross, dot, norm, occ, scale, sub, Body, BodyKind, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::TopoKind;
use std::collections::HashMap;
use std::rc::Rc;

/// A straight member before trimming.
struct Seg {
    a: [f64; 3],
    b: [f64; 3],
    /// Unit direction a → b.
    d: [f64; 3],
    /// Profile "up" (perpendicular to `d`).
    up: [f64; 3],
    /// The path reference it came from.
    source: String,
}

fn key(p: [f64; 3]) -> (i64, i64, i64) {
    (
        (p[0] * 1e3).round() as i64,
        (p[1] * 1e3).round() as i64,
        (p[2] * 1e3).round() as i64,
    )
}

impl Regen {
    /// Straight segments (with an up direction) of the frame's path refs.
    fn frame_segments(&self, refs: &[String]) -> R<Vec<Seg>> {
        let mut out = Vec::new();
        for r in refs {
            let (sketch_n, pieces) = match parse_ref(r) {
                Ref::SketchLine { sketch, .. } => (
                    self.sketches.get(sketch).map(|s| s.frame.n),
                    self.path_pieces(r)?,
                ),
                _ => (None, self.path_pieces(r)?),
            };
            for piece in pieces {
                for e in occ(piece.edges())? {
                    if e.curve != gc_occt::CurveType::Line {
                        return Err(format!(
                            "frame members follow straight segments: `{r}` is curved; pick lines"
                        ));
                    }
                    let d = unit(sub(e.end, e.start), "a segment")?;
                    let reference = sketch_n.unwrap_or(if d[2].abs() > 0.99 {
                        [1.0, 0.0, 0.0]
                    } else {
                        [0.0, 0.0, 1.0]
                    });
                    let mut up = sub(reference, scale(d, dot(reference, d)));
                    if dot(up, up) < 1e-12 {
                        up = perpendicular(d);
                    }
                    out.push(Seg {
                        a: e.start,
                        b: e.end,
                        d,
                        up: norm(up),
                        source: r.clone(),
                    });
                }
            }
        }
        if out.is_empty() {
            return Err("pick the segments the frame follows".into());
        }
        Ok(out)
    }

    pub(super) fn frame(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let family = p.choice("profile").to_string();
        let mut sec = self.weld_section(p)?;
        if p.bool("mirror") {
            sec = sec.mirrored();
        }
        let pierce = sec.pierce_point(p.choice("pierce"))?;
        let sec = Rc::new(sec.shifted(pierce));
        let corner = p.choice("corner");
        let gap = p.length("gap").map_err(super::perr)?;
        if gap < 0.0 {
            return Err("the weld gap can't be negative".into());
        }
        let rot = p.angle("rotation").map_err(super::perr)?.to_radians();
        let segs = self.frame_segments(p.required_refs("path").map_err(super::perr)?)?;
        // Profile axes of a segment: x across, y up, rotated about d.
        let geos: Vec<MemberGeo> = segs
            .iter()
            .map(|s| {
                let x0 = cross(s.up, s.d);
                let (c, sn) = (rot.cos(), rot.sin());
                let x = add(scale(x0, c), scale(s.up, sn));
                let y = cross(s.d, x);
                let len = dot(sub(s.b, s.a), s.d);
                MemberGeo {
                    a: s.a,
                    d: s.d,
                    x,
                    y,
                    len,
                    section: sec.clone(),
                    cuts: [
                        Cut {
                            p: s.a,
                            n: scale(s.d, -1.0),
                        },
                        Cut { p: s.b, n: s.d },
                    ],
                }
            })
            .collect();
        let mut geos = geos;
        // Far side of a member's profile along a world direction w (⟂ its axis).
        let reach = |g: &MemberGeo, w: [f64; 3]| -> f64 { g.extent(w).1 };
        // Joints: each shared end with exactly two members.
        let mut ends: HashMap<(i64, i64, i64), Vec<(usize, bool)>> = HashMap::new();
        for (i, s) in segs.iter().enumerate() {
            ends.entry(key(s.a)).or_default().push((i, false));
            ends.entry(key(s.b)).or_default().push((i, true));
        }
        let mut joints = 0usize;
        if corner != "none" {
            let mut keys: Vec<_> = ends.keys().copied().collect();
            keys.sort_unstable();
            for k in keys {
                let list = &ends[&k];
                if list.len() != 2 {
                    continue;
                }
                let (mut i, mut ie) = list[0];
                let (mut j, mut je) = list[1];
                // Butt 1: the earlier segment runs through; butt 2: the later one.
                if (j < i) != (corner == "butt2") {
                    std::mem::swap(&mut i, &mut j);
                    std::mem::swap(&mut ie, &mut je);
                }
                let (si, sj) = (&segs[i], &segs[j]);
                let pnt = if ie { si.b } else { si.a };
                // u: i's direction into the joint; w: j's direction out of it.
                let u = if ie { si.d } else { scale(si.d, -1.0) };
                let w = if je { scale(sj.d, -1.0) } else { sj.d };
                if dot(u, w) > 1.0 - 1e-9 {
                    continue; // collinear: square ends meet
                }
                joints += 1;
                let (ei, ej) = (usize::from(ie), usize::from(je));
                if corner == "miter" {
                    let n = norm(add(u, w));
                    let at = sub(pnt, scale(n, gap / 2.0));
                    geos[i].cuts[ei] = Cut { p: at, n };
                    geos[j].cuts[ej] = Cut {
                        p: add(pnt, scale(n, gap / 2.0)),
                        n: scale(n, -1.0),
                    };
                } else {
                    // Butt: i runs through to j's outside, j stops at i's side (less the gap).
                    let hi = reach(&geos[i], w);
                    let hj = reach(&geos[j], u);
                    geos[i].cuts[ei] = Cut {
                        p: add(pnt, scale(u, hj)),
                        n: u,
                    };
                    geos[j].cuts[ej] = Cut {
                        p: add(pnt, scale(w, hi + gap)),
                        n: scale(w, -1.0),
                    };
                }
            }
        }
        for (k, (s, g)) in segs.iter().zip(geos).enumerate() {
            let solid = member_solid(&g, false)?;
            if solid.count(TopoKind::Solid) == 0 {
                return Err(format!(
                    "member {} vanished at its corners: the segments are too short for the profile",
                    k + 1
                ));
            }
            let id = format!("{fid}.m{k}");
            let faces = member_face_names(&solid, &g, &id)?;
            for (i, n) in faces.iter().enumerate() {
                self.r6.aliases.insert(format!("{id}.f{i}"), n.clone());
            }
            self.bodies.push(Body {
                id: id.clone(),
                // "<frame> <n>": unique across frames, and how agents name a member.
                name: format!("{} {}", f.name, k + 1),
                faces,
                shape: solid,
                kind: BodyKind::Solid,
                sheet: None,
                color: None,
                pre: None,
            });
            self.r6.members.insert(
                id.clone(),
                Member {
                    feature: fid.to_string(),
                    profile: family.clone(),
                    label: g.section.label.clone(),
                    length: (g.length() * 1e4).round() / 1e4,
                    angles: [g.angle(0), g.angle(1)],
                    kind: "member",
                    designation: g.section.designation.clone(),
                    segment: s.source.clone(),
                    index: Some(k),
                    ends: Some([s.a, s.b]),
                    trimmed_by: Vec::new(),
                },
            );
            self.r6.weld.geo.insert(id, g);
        }
        Ok((joints == 0 && segs.len() > 1 && corner != "none")
            .then(|| "no two members meet end to end, so no corner was trimmed".to_string()))
    }
}

/// A member's solid between its two end planes (`outer`: without holes, the
/// envelope other members are coped to).
pub(super) fn member_solid(g: &MemberGeo, outer: bool) -> R<gc_occt::Shape> {
    let square = |e: usize| dot(g.cuts[e].n, g.d).abs() > 1.0 - 1e-12;
    let margin = g.radius() + 1.0;
    let t0 = if square(0) {
        g.tip(0)
    } else {
        g.tip(0) - margin
    };
    let t1 = if square(1) {
        g.tip(1)
    } else {
        g.tip(1) + margin
    };
    if t1 - t0 <= 1e-6 {
        return Err("a member is shorter than its end cuts".into());
    }
    let face = g.face_at(t0, outer)?;
    let mut solid = occ(face.extrude(scale(g.d, t1 - t0)))?.shape;
    let size = g.radius();
    for (e, cut) in g.cuts.iter().enumerate().take(2) {
        if !square(e) {
            solid = occ(solid.cut(&[half_space(cut, size)?]))?.shape;
        }
    }
    Ok(solid)
}

/// `<id>.start` / `.end` for the end faces, `<id>.s<i>` for the sides.
pub(super) fn member_face_names(solid: &gc_occt::Shape, g: &MemberGeo, id: &str) -> R<Vec<String>> {
    let descs = occ(solid.faces())?;
    let mid = (g.tip(0) + g.tip(1)) / 2.0;
    let mut side = 0;
    let mut seen: HashMap<String, usize> = HashMap::new();
    Ok(descs
        .iter()
        .map(|fd| {
            let end = fd
                .normal
                .filter(|n| {
                    matches!(fd.surface, gc_occt::SurfaceType::Plane) && dot(*n, g.d).abs() > 1e-3
                })
                .map(|_| {
                    if dot(sub(fd.centroid, g.a), g.d) < mid {
                        "start"
                    } else {
                        "end"
                    }
                });
            let base = match end {
                Some(e) => format!("{id}.{e}"),
                None => {
                    side += 1;
                    format!("{id}.s{}", side - 1)
                }
            };
            let n = seen.entry(base.clone()).or_insert(0);
            *n += 1;
            if *n == 1 {
                base
            } else {
                format!("{base}#{n}")
            }
        })
        .collect())
}

// The section outlines are tested in regen/weld/profiles.rs; members in tests/weld.rs.
