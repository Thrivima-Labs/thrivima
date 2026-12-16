//! The `import` feature: bodies from a STEP or IGES file (see `crate::import`).
//!
//! Body ids and face names depend only on the file and the feature's
//! parameters, never on timing or cache state:
//! - every placed instance (`placement = instances`): body `{fid}.i{n}`, `n`
//!   the leaf's position in the file's depth-first order;
//! - one body per part (`placement = parts`, or a single `product`):
//!   `{fid}.p{k}`, `k` the product's position in the file;
//! - a part with several solids adds `.{s}`; faces are
//!   `{fid}.import.{key}.{i}` with `i` the face's index in that solid.
//!
//! Assembly instances point at `(tab, part)`, so these ids are what keeps an
//! assembly built from an import attached across regenerations and restarts.

use super::{occ, BodyKind, Precomputed, Regen, R};
use crate::import::{self, ImportError};
use crate::params::Params;
use gc_occt::xde::{mat_mul, CadFormat, IDENTITY};
use gc_occt::{Shape, TopoKind};
use std::collections::HashMap;

/// Inverse of a rigid row-major 4x4 transform.
fn rigid_inverse(m: &[f64; 16]) -> [f64; 16] {
    let mut r = IDENTITY;
    for i in 0..3 {
        for j in 0..3 {
            r[i * 4 + j] = m[j * 4 + i];
        }
    }
    for i in 0..3 {
        r[i * 4 + 3] = -(0..3).map(|k| r[i * 4 + k] * m[k * 4 + 3]).sum::<f64>();
    }
    r
}

fn is_identity(m: &[f64; 16]) -> bool {
    m.iter()
        .zip(IDENTITY.iter())
        .all(|(a, b)| (a - b).abs() < 1e-12)
}

fn apply(m: &[f64; 16], p: [f64; 3]) -> [f64; 3] {
    [
        m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
        m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
        m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
    ]
}

fn rotate(m: &[f64; 16], v: [f64; 3]) -> [f64; 3] {
    [
        m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[4] * v[0] + m[5] * v[1] + m[6] * v[2],
        m[8] * v[0] + m[9] * v[1] + m[10] * v[2],
    ]
}

/// A part-space face descriptor in the placed body's space.
fn place_face(f: &gc_occt::FaceDescriptor, m: &[f64; 16], moved: bool) -> gc_occt::FaceDescriptor {
    let mut g = f.clone();
    if !moved {
        return g;
    }
    g.centroid = apply(m, f.centroid);
    g.normal = f.normal.map(|n| rotate(m, n));
    g.axis = f.axis.map(|a| gc_occt::Axis {
        origin: apply(m, a.origin),
        dir: rotate(m, a.dir),
    });
    let (lo, hi) = (f.bbox.min, f.bbox.max);
    let mut bb = gc_occt::BBox {
        min: [f64::MAX; 3],
        max: [f64::MIN; 3],
    };
    for c in 0..8 {
        let p = apply(
            m,
            [
                if c & 1 == 0 { lo[0] } else { hi[0] },
                if c & 2 == 0 { lo[1] } else { hi[1] },
                if c & 4 == 0 { lo[2] } else { hi[2] },
            ],
        );
        for (k, v) in p.iter().enumerate() {
            bb.min[k] = bb.min[k].min(*v);
            bb.max[k] = bb.max[k].max(*v);
        }
    }
    g.bbox = bb;
    g
}

struct Pick {
    key: String,
    product: usize,
    transform: [f64; 16],
    color: Option<[f32; 3]>,
}

impl Regen {
    pub(super) fn import(&mut self, fid: &str, p: &Params<'_>) -> R<Option<String>> {
        let hash = p.text("blob").trim();
        if hash.is_empty() {
            return Err(ImportError::NoFile.to_string());
        }
        let file = p.text("file_name");
        let format = match p.choice("format") {
            "step" => Some(CadFormat::Step),
            "iges" => Some(CadFormat::Iges),
            "stl" => Some(CadFormat::Stl),
            _ => None,
        };
        let parsed =
            import::parse(hash, p.bool("heal"), file, format, None).map_err(|e| e.to_string())?;
        // STL carries no unit header; honour explicit unit overrides in millimetres.
        let unit_param = p.choice("unit");
        let (stl_scale, shown_unit): (f64, &str) = if parsed.format == "stl" {
            match unit_param {
                "cm" => (10.0, "centimetre"),
                "in" => (25.4, "inch"),
                "m" => (1000.0, "metre"),
                _ => (1.0, &parsed.unit),
            }
        } else {
            (1.0, &parsed.unit)
        };
        let scaled = (stl_scale - 1.0).abs() > 1e-12;
        let shown = if file.is_empty() { "the file" } else { file };
        let product = p.text("product").trim();
        let geometry = |k: usize| parsed.products[k].has_geometry();
        let mut picks: Vec<Pick> = Vec::new();
        if product.is_empty() {
            if p.choice("placement") == "parts" {
                for (k, prod) in parsed
                    .products
                    .iter()
                    .enumerate()
                    .filter(|(k, _)| geometry(*k))
                {
                    let first = parsed.leaves.iter().find(|l| l.product == prod.id);
                    picks.push(Pick {
                        key: format!("p{k}"),
                        product: k,
                        transform: first.map(|l| l.transform).unwrap_or(IDENTITY),
                        color: first.and_then(|l| l.color),
                    });
                }
            } else {
                for (n, l) in parsed.leaves.iter().enumerate() {
                    let Some(k) = parsed.product_index(&l.product).filter(|&k| geometry(k)) else {
                        continue;
                    };
                    picks.push(Pick {
                        key: format!("i{n}"),
                        product: k,
                        transform: l.transform,
                        color: l.color,
                    });
                }
            }
        } else if let Some(k) = parsed.product_index(product) {
            if parsed.products[k].is_part() {
                picks.push(Pick {
                    key: format!("p{k}"),
                    product: k,
                    transform: IDENTITY,
                    color: None,
                });
            } else {
                // A sub-assembly: its leaves relative to its first placement.
                let inst = parsed
                    .instances
                    .iter()
                    .find(|i| i.product == product)
                    .ok_or_else(|| {
                        ImportError::NoProduct(shown.into(), product.into()).to_string()
                    })?;
                let base = self.instance_world(&parsed, &inst.path);
                let inv = rigid_inverse(&base);
                let prefix = format!("{}/", inst.path);
                for (n, l) in parsed.leaves.iter().enumerate() {
                    if !l.path.starts_with(&prefix) {
                        continue;
                    }
                    let Some(k) = parsed.product_index(&l.product).filter(|&k| geometry(k)) else {
                        continue;
                    };
                    picks.push(Pick {
                        key: format!("i{n}"),
                        product: k,
                        transform: mat_mul(&inv, &l.transform),
                        color: l.color,
                    });
                }
            }
        } else {
            // An instance path: that placement (or everything under it), in place.
            let prefix = format!("{product}/");
            for (n, l) in parsed.leaves.iter().enumerate() {
                if l.path != product && !l.path.starts_with(&prefix) {
                    continue;
                }
                let Some(k) = parsed.product_index(&l.product).filter(|&k| geometry(k)) else {
                    continue;
                };
                picks.push(Pick {
                    key: format!("i{n}"),
                    product: k,
                    transform: l.transform,
                    color: l.color,
                });
            }
            if picks.is_empty() {
                return Err(ImportError::NoProduct(shown.into(), product.into()).to_string());
            }
        }
        if picks.is_empty() {
            return Err(ImportError::Empty(shown.into()).to_string());
        }
        let keep_colors = p.bool("colors");
        let mut decoded: HashMap<usize, Shape> = HashMap::new();
        let mut used: HashMap<String, usize> = HashMap::new();
        for b in &self.bodies {
            *used.entry(b.name.clone()).or_default() += 1;
        }
        let mut skipped_surfaces = 0usize;
        for pick in picks {
            let base = match decoded.get(&pick.product) {
                Some(s) => s.clone(),
                None => {
                    let s = parsed.shape(pick.product).ok_or_else(|| {
                        format!("{shown}: part {} could not be decoded", pick.product)
                    })?;
                    decoded.insert(pick.product, s.clone());
                    s
                }
            };
            let moved = !is_identity(&pick.transform);
            let shape = if scaled {
                let mut m = pick.transform;
                for r in 0..3 {
                    for c in 0..4 {
                        m[r * 4 + c] *= stl_scale;
                    }
                }
                occ(base.transform(&m))?.shape
            } else if moved {
                occ(base.located(&pick.transform))?
            } else {
                base
            };
            let info = &parsed.products[pick.product];
            let color = keep_colors.then_some(pick.color.or(info.color)).flatten();
            let mut name = info.display_name.clone();
            let n = used.entry(name.clone()).or_default();
            *n += 1;
            if *n > 1 {
                name = format!("{name} ({n})");
            }
            let solids = shape.count(TopoKind::Solid);
            let derived = (!scaled)
                .then(|| parsed.derived(pick.product, &decoded[&pick.product]))
                .flatten()
                .filter(|_| solids == 1);
            let mesh = (
                import::import_deflection(if scaled {
                    &shape
                } else {
                    &decoded[&pick.product]
                }),
                import::IMPORT_ANGLE,
            );
            let m = pick.transform;
            // Face indices are the part's; they hold for the part's one solid (or its surfaces) as is.
            let face_colors: Vec<(u32, [f32; 3])> = if keep_colors && solids <= 1 {
                parsed
                    .face_colors(pick.product)
                    .iter()
                    .map(|(i, c)| (*i, [c[0], c[1], c[2]]))
                    .collect()
            } else {
                Vec::new()
            };
            let pre_for = |s: Shape| {
                std::rc::Rc::new(Precomputed {
                    shape: s,
                    faces: derived
                        .as_ref()
                        .map(|d| d.faces.iter().map(|f| place_face(f, &m, moved)).collect()),
                    // The part was measured in its own frame: its centre moves and its tensor turns with it.
                    mass: derived
                        .as_ref()
                        .and_then(|d| d.mass)
                        .map(|x| x.transformed(&m)),
                    mesh,
                    face_colors: face_colors.clone(),
                })
            };
            if solids == 0 {
                let id = format!("{fid}.{}", pick.key);
                let faces = (0..shape.count(TopoKind::Face))
                    .map(|i| format!("{fid}.import.{}.{i}", pick.key))
                    .collect();
                self.push_imported(id, name, shape.clone(), faces, BodyKind::Surface, color);
                if let Some(b) = self.bodies.last_mut() {
                    b.pre = Some(pre_for(shape));
                }
                continue;
            }
            if info.shells + info.faces > 0 {
                skipped_surfaces += 1;
            }
            for s in 0..solids {
                let solid = if solids == 1 && shape.shape_type() == gc_occt::ShapeType::Solid {
                    shape.clone()
                } else {
                    occ(shape.sub_shape(TopoKind::Solid, s as u32))?
                };
                let key = if solids == 1 {
                    pick.key.clone()
                } else {
                    format!("{}.{s}", pick.key)
                };
                let faces = (0..solid.count(TopoKind::Face))
                    .map(|i| format!("{fid}.import.{key}.{i}"))
                    .collect();
                let body_name = if solids == 1 {
                    name.clone()
                } else {
                    format!("{name} {}", s + 1)
                };
                let id = format!("{fid}.{key}");
                self.push_imported(id, body_name, solid.clone(), faces, BodyKind::Solid, color);
                if let Some(b) = self.bodies.last_mut() {
                    b.pre = Some(pre_for(solid));
                }
            }
        }
        // The meshes and face analyses made above, for the next server start.
        parsed.persist();
        let parts: Vec<serde_json::Value> = parsed
            .products
            .iter()
            .filter(|p| p.has_geometry())
            .take(500)
            .map(|p| {
                serde_json::json!({
                    "id": p.id, "name": p.display_name, "solids": p.solids,
                    "shells": p.shells, "faces": p.faces, "instances": p.instances,
                })
            })
            .collect();
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({
                "file": file,
                "size": parsed.file_size,
                "format": parsed.format,
                "unit": shown_unit,
                "products": parts,
                "instances": parsed
                    .leaves
                    .iter()
                    .filter(|l| parsed.product_index(&l.product).is_some_and(|k| parsed.products[k].has_geometry()))
                    .count(),
                "warnings": parsed.warnings,
            }),
        );
        let mut warnings = parsed.warnings.clone();
        if skipped_surfaces > 0 {
            warnings.push("loose faces next to solids were left out".into());
        }
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }

    /// World transform of an instance path (`0/3/7`), composed from the root.
    fn instance_world(&self, parsed: &import::Parsed, path: &str) -> [f64; 16] {
        let mut m = IDENTITY;
        let mut prefix = String::new();
        for seg in path.split('/') {
            if !prefix.is_empty() {
                prefix.push('/');
            }
            prefix.push_str(seg);
            if let Some(i) = parsed.instances.iter().find(|i| i.path == prefix) {
                m = mat_mul(&m, &i.transform);
            }
        }
        m
    }

    fn push_imported(
        &mut self,
        id: String,
        name: String,
        shape: Shape,
        faces: Vec<String>,
        kind: BodyKind,
        color: Option<[f32; 3]>,
    ) {
        self.bodies.push(super::Body {
            id,
            name,
            shape,
            faces,
            kind,
            sheet: None,
            color,
            pre: None,
        });
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rigid_inverse_undoes() {
        let m = [
            0.0, -1.0, 0.0, 5.0, 1.0, 0.0, 0.0, 2.0, 0.0, 0.0, 1.0, -3.0, 0.0, 0.0, 0.0, 1.0,
        ];
        let r = mat_mul(&rigid_inverse(&m), &m);
        assert!(is_identity(&r.map(|x| (x * 1e9).round() / 1e9)));
    }
}
