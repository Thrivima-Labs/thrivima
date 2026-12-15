//! The `mesh` feature: a body built from a stored triangle mesh (binary
//! STL blob), e.g. a generative-design candidate applied to a new tab.
//!
//! The result is a faceted polyhedral solid (one planar face per triangle,
//! shared vertices and edges): honest about being a mesh, exact for mass,
//! export and section, and editable only by further features. Face names
//! are `{fid}.mesh.{i}` in triangle order, so they are stable for a given
//! file.

use super::{occ, BodyKind, Regen, R};
use crate::import;
use crate::params::Params;
use gc_occt::{Shape, TopoKind};
use std::collections::HashMap;

/// The `mesh` kind's definition. Server-only (not in gc-core's catalogue,
/// so gc-wasm stays the same size): the app shows the feature by its name
/// and never edits it in place; a new study makes a new one.
pub fn def() -> gc_core::features::FeatureDef {
    use gc_core::features::{FeatureDef, ParamKind, ParamSpec};
    use gc_core::ParamValue;
    let text = |key: &'static str, label: &'static str, help: &'static str| ParamSpec {
        key,
        label,
        kind: ParamKind::Text,
        default: ParamValue::Text(String::new()),
        help,
        visible_when: None,
    };
    FeatureDef {
        kind: "mesh",
        label: "Mesh body",
        category: "Import",
        summary: "A body from a stored triangle mesh (a generative-design candidate): faceted, exact for mass, export and sections.",
        params: vec![
            text("blob", "Mesh file", "The stored binary STL's content hash."),
            text("name", "Body name", ""),
            text("file_name", "File name", ""),
            ParamSpec { key: "source", label: "Source", kind: ParamKind::Data, default: ParamValue::Json(serde_json::json!({})), help: "Where the mesh came from (study, candidate, numbers).", visible_when: None },
        ],
        shortcut: None,
    }
}

/// Triangles above this are refused: every one becomes a B-rep face.
pub const MAX_TRIANGLES: usize = 400_000;

/// Welded points and polygon (triangle) vertex lists, as `Shape::polyhedron` takes them.
pub type Polyhedron = (Vec<[f64; 3]>, Vec<Vec<u32>>);

/// Binary STL -> welded points and triangles.
pub fn parse_stl(bytes: &[u8]) -> R<Polyhedron> {
    if bytes.len() < 84 {
        return Err("the mesh file is too short for a binary STL".into());
    }
    let n = u32::from_le_bytes([bytes[80], bytes[81], bytes[82], bytes[83]]) as usize;
    if bytes.len() < 84 + 50 * n {
        return Err(format!(
            "the mesh file says {n} triangles but holds {} bytes",
            bytes.len()
        ));
    }
    if n > MAX_TRIANGLES {
        return Err(format!(
            "the mesh has {n} triangles, over the {MAX_TRIANGLES} a mesh body may hold"
        ));
    }
    let mut map: HashMap<[u32; 3], u32> = HashMap::new();
    let mut points: Vec<[f64; 3]> = Vec::new();
    let mut faces = Vec::with_capacity(n);
    for t in 0..n {
        let base = 84 + 50 * t + 12;
        let mut tri = Vec::with_capacity(3);
        for v in 0..3 {
            let mut key = [0u32; 3];
            for (a, k) in key.iter_mut().enumerate() {
                let o = base + 12 * v + 4 * a;
                *k = u32::from_le_bytes([bytes[o], bytes[o + 1], bytes[o + 2], bytes[o + 3]]);
            }
            let next = points.len() as u32;
            let id = *map.entry(key).or_insert_with(|| {
                points.push(key.map(|k| f32::from_bits(k) as f64));
                next
            });
            tri.push(id);
        }
        if tri[0] != tri[1] && tri[1] != tri[2] && tri[0] != tri[2] {
            faces.push(tri);
        }
    }
    Ok((points, faces))
}

impl Regen {
    pub(super) fn mesh_body(&mut self, fid: &str, p: &Params<'_>) -> R<Option<String>> {
        let hash = p.text("blob").trim();
        if hash.is_empty() {
            return Err("no mesh file".into());
        }
        let bytes =
            import::blob_bytes(hash).ok_or("the mesh file is not available to this document")?;
        let (points, faces) = parse_stl(&bytes)?;
        let shape = occ(Shape::polyhedron(&points, &faces))?;
        // Merge coplanar neighbours (flat walls of the design space come out
        // as one face instead of a grid of triangles); keep the facets if
        // the merge fails.
        let shape = if faces.len() <= 150_000 {
            shape.unify().unwrap_or(shape)
        } else {
            shape
        };
        let names = (0..shape.count(TopoKind::Face))
            .map(|i| format!("{fid}.mesh.{i}"))
            .collect();
        let kind = if shape.count(TopoKind::Solid) > 0 {
            BodyKind::Solid
        } else {
            BodyKind::Surface
        };
        let name = p.text("name").trim();
        self.push_new(
            fid,
            if name.is_empty() { "Mesh body" } else { name },
            shape,
            names,
            kind,
        )?;
        if kind == BodyKind::Surface {
            return Ok(Some(
                "the mesh is not closed: kept as a surface body".into(),
            ));
        }
        Ok(None)
    }
}
