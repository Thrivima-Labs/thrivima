//! R8-A: hole callouts and thread notes in STEP AP242.
//!
//! OCCT 7.6's STEP writer does not write XDE notes (STEPCAFControl_Writer
//! has no notes support and TKXDESTEP has no XCAFDoc_NotesTool code), so a
//! note travels as what the writer does support: a semantic diameter
//! dimension on the hole's (or thread's) cylindrical face, its value the
//! face's diameter and its name the callout text (`M6x1-6H ↧ 6 · ⌀5 ↧ 8`).
//! Every AP242 reader that shows dimension names shows the note, attached to
//! the right face, and `pmi::read_step` reads it back by name.

use super::{Body, Regen};
use gc_occt::pmi::{DimensionType, PmiItem, PmiKind, Targets};

type V = [f64; 3];

fn sub(a: V, b: V) -> V {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn dot(a: V, b: V) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V, b: V) -> V {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn len(a: V) -> f64 {
    dot(a, a).sqrt()
}

/// One note: the part (index into the exported parts), the face, the text.
pub struct Note {
    pub item: PmiItem,
    pub text: String,
    pub source: &'static str,
    pub feature: String,
}

/// The cylindrical face of `b` on a hole's axis with the drill's radius.
fn hole_face(b: &Body, point: V, axis: V, radius: f64) -> Option<u32> {
    b.face_descriptors().into_iter().find_map(|d| {
        let (gc_occt::SurfaceType::Cylinder, Some(ax), Some(r)) = (d.surface, d.axis, d.radius)
        else {
            return None;
        };
        let parallel = len(cross(ax.dir, axis)) < 1e-6 * len(axis).max(1.0);
        let on_axis = len(cross(sub(point, ax.origin), ax.dir)) / len(ax.dir).max(1e-12) < 1e-4;
        (parallel && on_axis && (r - radius).abs() < 1e-4).then_some(d.index)
    })
}

/// Notes for every hole and cosmetic thread on the exported parts. A tapped
/// hole's thread is in its hole callout, so it is written once.
pub fn notes(rg: &Regen, parts: &[&Body]) -> Vec<Note> {
    let mut out = Vec::new();
    let mut tapped_faces: Vec<(usize, u32)> = Vec::new();
    for h in &rg.holes {
        if h.callout.is_empty() || h.drill <= 0.0 {
            continue;
        }
        let found = parts
            .iter()
            .enumerate()
            .filter(|(_, b)| h.body.as_ref().is_none_or(|id| &b.id == id))
            .find_map(|(pi, b)| hole_face(b, h.point, h.axis, h.drill / 2.0).map(|f| (pi, f)));
        let Some((pi, face)) = found else { continue };
        if out
            .iter()
            .any(|n: &Note| n.item.part == pi as u32 && n.item.targets.faces == [face])
        {
            // A patterned copy that resolved to the same face: once is enough.
            continue;
        }
        if h.thread.is_some() {
            tapped_faces.push((pi, face));
        }
        out.push(Note {
            item: PmiItem {
                part: pi as u32,
                targets: Targets {
                    faces: vec![face],
                    edges: vec![],
                },
                kind: PmiKind::Dimension {
                    kind: DimensionType::Diameter,
                    second: Targets::default(),
                    value: h.drill,
                    tolerance: None,
                },
                label: h.callout.clone(),
                text: Some(h.point),
            },
            text: h.callout.clone(),
            source: "hole",
            feature: h.feature.clone(),
        });
    }
    for t in rg.threads() {
        let Some(pi) = parts.iter().position(|b| b.id == t.body) else {
            continue;
        };
        let Some(face) = parts[pi]
            .faces
            .iter()
            .position(|f| f == &t.face)
            .map(|f| f as u32)
        else {
            continue;
        };
        if tapped_faces.contains(&(pi, face)) {
            continue;
        }
        out.push(Note {
            item: PmiItem {
                part: pi as u32,
                targets: Targets {
                    faces: vec![face],
                    edges: vec![],
                },
                kind: PmiKind::Dimension {
                    kind: DimensionType::Diameter,
                    second: Targets::default(),
                    value: 2.0 * t.face_radius,
                    tolerance: None,
                },
                label: t.note.clone(),
                text: Some(t.start),
            },
            text: t.note.clone(),
            source: "thread",
            feature: t.feature.clone(),
        });
    }
    out
}
