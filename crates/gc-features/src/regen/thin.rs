//! Thin extrude, revolve and sweep: the profile becomes a wall of the given
//! thickness first (gc-occt `thin_wall`), then the feature builds from that
//! wall exactly as from a full profile, so operations, end types, draft and
//! naming work unchanged. Closed regions give a band along their boundary;
//! open sketch chains (`thin_curves`) give a strip, the usual way to model
//! a bent sheet or a wall from a single line.

use super::{dot, occ, perr, sub, to_occ_frame, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use crate::sketch::Frame;
use gc_occt::{Shape, TopoKind};

/// A profile face, its edges' tags and its sketch frame (as `Regen::profiles`).
type ProfileFace = (Shape, Vec<String>, Frame);

/// Distance (mm) under which a wall edge lies on the profile it came from.
const ON_PROFILE: f64 = 1e-5;

/// A profile curve the wall's edges are named after: its samples and tag.
struct Source {
    points: Vec<[f64; 3]>,
    tag: String,
}

fn seg_distance(p: [f64; 3], a: [f64; 3], b: [f64; 3]) -> f64 {
    let d = sub(b, a);
    let l2 = dot(d, d).max(1e-300);
    let t = (dot(sub(p, a), d) / l2).clamp(0.0, 1.0);
    let q = [a[0] + d[0] * t, a[1] + d[1] * t, a[2] + d[2] * t];
    let r = sub(p, q);
    dot(r, r).sqrt()
}

fn distance(p: [f64; 3], s: &Source) -> f64 {
    match s.points.as_slice() {
        [] => f64::MAX,
        [one] => dot(sub(p, *one), sub(p, *one)).sqrt(),
        pts => pts
            .windows(2)
            .map(|w| seg_distance(p, w[0], w[1]))
            .fold(f64::MAX, f64::min),
    }
}

fn sources(shape: &Shape, tags: &[String]) -> R<Vec<Source>> {
    Ok(occ(shape.edge_samples(0.01))?
        .into_iter()
        .zip(tags)
        .map(|(points, tag)| Source {
            points,
            tag: tag.clone(),
        })
        .collect())
}

/// Tags for a wall face's edges: the profile curve each lies on, or the one
/// it was offset from with `.thin` (the wall's other side and its ends).
fn wall_tags(face: &Shape, src: &[Source]) -> R<Vec<String>> {
    Ok(occ(face.edges())?
        .iter()
        .map(|e| {
            let (d, tag) = src
                .iter()
                .map(|s| (distance(e.mid, s), s.tag.as_str()))
                .fold((f64::MAX, ""), |a, b| if b.0 < a.0 { b } else { a });
            if d <= ON_PROFILE {
                tag.to_string()
            } else {
                format!("{tag}.thin")
            }
        })
        .collect())
}

/// Wall thicknesses (side 1, side 2) for the `thin` choice, None when off.
/// Side 1 is inside a closed profile and left of an open chain.
pub(super) fn thin_sides(p: &Params) -> R<Option<(f64, f64)>> {
    let mode = p.choice("thin");
    if mode.is_empty() || mode == "off" {
        return Ok(None);
    }
    let t = p.length("thickness").map_err(perr)?;
    let (a, b) = match mode {
        "one_side" => (t, 0.0),
        "other_side" => (0.0, t),
        "midplane" => (t / 2.0, t / 2.0),
        "two_sides" => (t, p.length("thickness2").map_err(perr)?),
        other => return Err(format!("Thin: unknown side `{other}`")),
    };
    if a < 0.0 || b < 0.0 || a + b <= 1e-6 {
        return Err("Thin: the wall thickness must be more than 0".into());
    }
    Ok(Some((a, b)))
}

impl Regen {
    /// The profiles of a thin feature, as `profiles` gives full ones: one
    /// wall face per region or face picked, and per chain of open curves.
    /// None when Thin is off.
    pub(super) fn thin_profiles(&self, p: &Params) -> R<Option<Vec<ProfileFace>>> {
        let Some((s1, s2)) = thin_sides(p)? else {
            return Ok(None);
        };
        let mut out = Vec::new();
        let mut push = |wall: Shape, src: &[Source], frame: Frame| -> R<()> {
            for i in 0..wall.count(TopoKind::Face) as u32 {
                let f = occ(wall.sub_shape(TopoKind::Face, i))?;
                let tags = wall_tags(&f, src)?;
                out.push((f, tags, frame));
            }
            Ok(())
        };
        for (face, tags, frame) in self.profiles(p.refs("profiles"))? {
            let src = sources(&face, &tags)?;
            let wall = occ(face.thin_wall(&to_occ_frame(&frame), s1, s2))?;
            push(wall, &src, frame)?;
        }
        // Open curves, one wall per sketch (its plane): its chains are joined in any order.
        let mut by_sketch: Vec<(&str, Vec<&str>)> = Vec::new();
        for r in p.refs("thin_curves") {
            let Ref::SketchLine { sketch, entity } = parse_ref(r) else {
                return Err(format!(
                    "Open profile: `{r}` is not a sketch curve (pick lines, arcs or splines of a sketch)"
                ));
            };
            match by_sketch.iter_mut().find(|(s, _)| *s == sketch) {
                Some((_, ids)) => ids.push(entity),
                None => by_sketch.push((sketch, vec![entity])),
            }
        }
        for (sketch, ids) in by_sketch {
            let sk = self
                .sketches
                .get(sketch)
                .ok_or("Open profile: the sketch is not built (is it suppressed?)")?;
            let mut pieces = Vec::new();
            let mut src = Vec::new();
            for id in ids {
                let r = format!("sline:{sketch}:{id}");
                for piece in self.path_pieces(&r)? {
                    src.extend(sources(
                        &piece,
                        &vec![id.to_string(); piece.count(TopoKind::Edge)],
                    )?);
                    pieces.push(piece);
                }
            }
            let curves = occ(Shape::compound(&pieces))?;
            let wall = occ(curves.thin_wall(&to_occ_frame(&sk.frame), s1, s2))?;
            push(wall, &src, sk.frame)?;
        }
        if out.is_empty() {
            return Err(
                "Thin: select regions or faces, or open sketch curves under Open profile".into(),
            );
        }
        Ok(Some(out))
    }
}

/// The inner loops of thin loft sections, one per section, in order; none
/// when the walls have no holes (open chains). Sections must agree.
pub(super) fn inner_loops(walls: &[ProfileFace]) -> R<Vec<Shape>> {
    let mut out = Vec::new();
    for (face, _, _) in walls {
        let outer = occ(face.outer_wire())?;
        let holes: Vec<Shape> = (0..face.count(TopoKind::Wire) as u32)
            .map(|i| occ(face.sub_shape(TopoKind::Wire, i)))
            .collect::<R<Vec<_>>>()?
            .into_iter()
            .filter(|w| !w.is_same(&outer))
            .collect();
        match holes.len() {
            0 => {}
            1 => out.extend(holes),
            n => {
                return Err(format!(
                    "a thin loft section has {n} inner loops: loft sections without holes"
                ))
            }
        }
    }
    if !out.is_empty() && out.len() != walls.len() {
        return Err(
            "thin loft sections must all be closed or all open: mix them in separate lofts".into(),
        );
    }
    Ok(out)
}
