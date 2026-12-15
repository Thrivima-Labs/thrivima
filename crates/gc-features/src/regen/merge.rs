//! Merging coplanar faces after a multi-region extrude (R5 F15).
//!
//! Extruding several regions of one sketch together fuses one prism per
//! region, which leaves the caps (and sides along a shared line) split into
//! pieces with seams. They are merged into one face here. The merged face
//! keeps the first of its pieces' names (sorted); the others become aliases
//! of it, so a fillet or sketch that named a piece before still resolves.

use super::R;
use gc_occt::{Shape, TopoKind};
use std::collections::BTreeSet;

/// A merged shape, its face names, and `(old, new)` alias pairs.
type Merged = (Shape, Vec<String>, Vec<(String, String)>);

/// `shape` with same-domain faces merged, its face names, and the
/// `(old, new)` names of pieces that merged into another face's name.
pub(super) fn unify_named(shape: &Shape, names: &[String], fid: &str) -> R<Merged> {
    // The merge only tidies seams, so a merge OCCT cannot make keeps the pieces: the
    // feature itself worked. (Book 3D-46: a Ø30/Ø15 ring added across an arm's end face
    // leaves its bore in pieces, and merging them raised "TopoDS_Vertex hasn't gp_Pnt".)
    let Ok(res) = shape.unify_with_history() else {
        return Ok((shape.clone(), names.to_vec(), vec![]));
    };
    let n = res.shape.count(TopoKind::Face);
    if n == shape.count(TopoKind::Face) {
        // Nothing merged: keep the shape and names exactly as they were.
        return Ok((shape.clone(), names.to_vec(), vec![]));
    }
    let mut out = Vec::with_capacity(n);
    let mut aliases = Vec::new();
    for f in 0..n as u32 {
        let olds: BTreeSet<(bool, &String)> = res
            .history
            .face_origins(f)
            .iter()
            .filter(|o| o.input == 0 && o.from_face)
            .filter_map(|o| names.get(o.index as usize))
            .map(|n| (generic(n, fid), n))
            .collect();
        // A name the history gave (`ex.end`, `ex.side.l3`) wins over a fallback (`ex.f9`).
        let mut it = olds.into_iter().map(|(_, n)| n);
        match it.next() {
            Some(first) => {
                for other in it {
                    aliases.push((other.clone(), first.clone()));
                }
                out.push(first.clone());
            }
            None => out.push(format!("{fid}.u{f}")),
        }
    }
    // OCCT's merge history can leave out the piece it rebuilt the face from:
    // find the face each unmatched piece now lies in by its centroid.
    let olds = shape.faces().unwrap_or_default();
    for (i, d) in olds.iter().enumerate() {
        let Some(name) = names.get(i) else { continue };
        if out.contains(name) || aliases.iter().any(|(a, _)| a == name) {
            continue;
        }
        let home = (0..n as u32).find(|&f| {
            res.shape
                .face_distance_to_point(f, d.centroid)
                .is_ok_and(|x| x.distance < 1e-6)
        });
        if let Some(f) = home {
            let target = out[f as usize].clone();
            if &target != name {
                aliases.push((name.clone(), target));
            }
        }
    }
    Ok((res.shape, out, aliases))
}

/// A fallback name (`{fid}.f<n>`, `{fid}.u<n>`) rather than one from history.
fn generic(name: &str, fid: &str) -> bool {
    name.strip_prefix(fid)
        .and_then(|r| r.strip_prefix(".f").or_else(|| r.strip_prefix(".u")))
        .is_some_and(|r| !r.is_empty() && r.bytes().all(|b| b.is_ascii_digit()))
}
