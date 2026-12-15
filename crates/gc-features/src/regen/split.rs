//! Split part (R6): cut parts along a plane or planar face into pieces that
//! are parts of their own (Fusion's Split Body).
//!
//! The first piece kept (behind the plane when both are) keeps the part's id, so features, mates and
//! drawings that named the part stay on it; the front piece is
//! `{part}.{feature}`. A part split into more than two pieces numbers the
//! extra ones `.2`, `.3`… by position.

use super::{dot, occ, propagate, sub, Body, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::{Profile, Shape, TopoKind};

impl Regen {
    pub(super) fn split_part(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let plane = self.plane_frame(Self::first_ref(p, "tool")?)?;
        let keep = p.choice("keep");
        let mut ids = Vec::new();
        for r in p.required_refs("bodies").map_err(super::perr)? {
            match parse_ref(r) {
                Ref::Body(b) => ids.push(b.to_string()),
                _ => return Err(format!("`{r}` is not a part")),
            }
        }
        let big = self.through_length() * 2.0;
        let tool = occ(
            Profile::new(gc_occt::Frame::with_x(plane.origin, plane.n, plane.x))
                .with_rect([-big, -big], [big, big])
                .face(),
        )?;
        let mut untouched = Vec::new();
        for id in ids {
            let bi = self
                .body_index(&id)
                .ok_or_else(|| format!("part `{id}` no longer exists"))?;
            let res = occ(self.bodies[bi].shape.split(std::slice::from_ref(&tool)))?;
            let names = propagate(&res, &[&self.bodies[bi].faces, &[]], &[], fid, "split");
            let all_faces: Vec<Shape> = (0..res.shape.count(TopoKind::Face) as u32)
                .filter_map(|i| res.shape.face(i).ok())
                .collect();
            let solids = res.shape.count(TopoKind::Solid);
            if solids < 2 {
                untouched.push(self.bodies[bi].name.clone());
                continue;
            }
            // (side: >0 in front, piece, face names)
            let mut pieces: Vec<(f64, Shape, Vec<String>)> = Vec::new();
            for s in 0..solids as u32 {
                let solid = occ(res.shape.sub_shape(TopoKind::Solid, s))?;
                let c = occ(solid.mass_properties())?.center_of_mass;
                let fnames = (0..solid.count(TopoKind::Face) as u32)
                    .map(|i| {
                        solid
                            .face(i)
                            .ok()
                            .and_then(|f| all_faces.iter().position(|g| g.is_same(&f)))
                            .and_then(|k| names.get(k).cloned())
                            .unwrap_or_else(|| format!("{fid}.f{i}"))
                    })
                    .collect();
                pieces.push((dot(sub(c, plane.origin), plane.n), solid, fnames));
            }
            pieces.sort_by(|a, b| a.0.total_cmp(&b.0));
            let old = self.bodies.remove(bi);
            let mut extra = 1;
            let mut at = bi;
            for (side, shape, faces) in pieces {
                let front = side > 0.0;
                if (keep == "front" && !front) || (keep == "back" && front) {
                    continue;
                }
                // The first piece kept (the back one when both are) keeps the part's id.
                let first = !self.bodies.iter().any(|b| b.id == old.id);
                let (bid, name) = if first {
                    (old.id.clone(), old.name.clone())
                } else {
                    extra += 1;
                    let suffix = if extra == 2 {
                        String::new()
                    } else {
                        format!(".{extra}")
                    };
                    (
                        format!("{}.{fid}{suffix}", old.id),
                        format!("{} ({})", old.name, extra),
                    )
                };
                self.bodies.insert(
                    at,
                    Body {
                        id: bid,
                        name,
                        shape,
                        faces,
                        kind: old.kind,
                        sheet: None,
                        color: old.color,
                        pre: None,
                    },
                );
                at += 1;
            }
        }
        if !untouched.is_empty() {
            return Ok(Some(format!(
                "the plane does not cross {}",
                untouched.join(", ")
            )));
        }
        Ok(None)
    }
}
