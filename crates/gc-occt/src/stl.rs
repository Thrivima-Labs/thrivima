//! STL (binary and ASCII) reader producing a [`ProductTree`] of exact OCCT
//! polyhedral solids/shells, with vertex welding, connected-component splitting,
//! and coplanar face unification when `heal` is enabled.

use crate::error::{OcctError, Result};
use crate::shape::{Shape, TopoKind};
use crate::xde::{Instance, Product, ProductTree, IDENTITY};
use std::collections::{HashMap, HashSet};

/// Refuse meshes above this many triangles: every unmerged triangle becomes a
/// B-rep face in OCCT.
pub const MAX_TRIANGLES: usize = 400_000;

/// Only run `ShapeUpgrade_UnifySameDomain` up to this many triangles per
/// connected component, and only when adjacent triangles are actually coplanar.
const UNIFY_MAX_TRIANGLES: usize = 25_000;

struct RawSolid {
    name: String,
    triangles: Vec<[[f64; 3]; 3]>,
}

/// True when `data` looks like an ASCII STL file (starts with `solid` after
/// optional UTF-8 BOM/whitespace and contains `facet` and `vertex` tokens).
pub(crate) fn is_ascii_stl(data: &[u8]) -> bool {
    let body = data.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(data);
    let head = &body[..body.len().min(16_384)];
    let Ok(text) = std::str::from_utf8(head) else {
        return false;
    };
    let trimmed = text.trim_start();
    let Some(rest) = trimmed
        .get(..5)
        .filter(|s| s.eq_ignore_ascii_case("solid"))
        .map(|_| &trimmed[5..])
    else {
        return false;
    };
    // "solid" must be followed by whitespace or newline, not another letter.
    if let Some(first) = rest.chars().next() {
        if !first.is_ascii_whitespace() {
            return false;
        }
    }
    let lower = trimmed.to_ascii_lowercase();
    lower.contains("facet") && lower.contains("vertex")
}

/// Exact binary STL triangle count if `data` matches the 84 + 50 * N layout.
pub(crate) fn binary_stl_count(data: &[u8]) -> Option<usize> {
    let n = u32::from_le_bytes(data.get(80..84)?.try_into().ok()?) as usize;
    if n == 0 {
        return None;
    }
    let expected = n.checked_mul(50)?.checked_add(84)?;
    (expected == data.len()).then_some(n)
}

/// Sniff whether `data` is an ASCII or binary STL file.
pub(crate) fn sniff_stl(data: &[u8]) -> bool {
    if is_ascii_stl(data) {
        return true;
    }
    binary_stl_count(data).is_some()
}

fn parse_binary(data: &[u8]) -> Result<Vec<RawSolid>> {
    if data.len() < 84 {
        return Err(OcctError::InvalidInput(
            "the STL file is too short for a binary STL".into(),
        ));
    }
    let n = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
    if n == 0 {
        return Err(OcctError::InvalidInput(
            "the STL file has no triangles".into(),
        ));
    }
    if n > MAX_TRIANGLES {
        return Err(OcctError::InvalidInput(format!(
            "the STL has {n} triangles, over the {MAX_TRIANGLES} triangle limit"
        )));
    }
    let need = n
        .checked_mul(50)
        .and_then(|s| s.checked_add(84))
        .ok_or_else(|| OcctError::InvalidInput("the STL triangle count overflows".into()))?;
    if data.len() < need {
        return Err(OcctError::InvalidInput(format!(
            "the binary STL says {n} triangles (needs {need} bytes) but is only {} bytes",
            data.len()
        )));
    }
    let mut tris = Vec::with_capacity(n);
    for i in 0..n {
        let base = 84 + i * 50 + 12; // skip 12-byte facet normal
        let mut tri = [[0.0f64; 3]; 3];
        let mut valid = true;
        for (v, out) in tri.iter_mut().enumerate() {
            for (a, coord) in out.iter_mut().enumerate() {
                let o = base + v * 12 + a * 4;
                let f = f32::from_le_bytes([data[o], data[o + 1], data[o + 2], data[o + 3]]) as f64;
                if !f.is_finite() {
                    valid = false;
                }
                *coord = if f == 0.0 { 0.0 } else { f };
            }
        }
        if valid {
            tris.push(tri);
        }
    }
    Ok(vec![RawSolid {
        name: String::new(),
        triangles: tris,
    }])
}

fn parse_ascii(data: &[u8]) -> Result<Vec<RawSolid>> {
    let body = data.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(data);
    let text = String::from_utf8_lossy(body);
    let mut solids: Vec<RawSolid> = Vec::new();
    let mut cur_name = String::new();
    let mut cur_tris: Vec<[[f64; 3]; 3]> = Vec::new();
    let mut verts: Vec<[f64; 3]> = Vec::with_capacity(3);
    let mut total_tris = 0usize;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mut it = line.split_whitespace();
        let Some(kw) = it.next() else {
            continue;
        };
        if kw.eq_ignore_ascii_case("solid") {
            if !cur_tris.is_empty() {
                solids.push(RawSolid {
                    name: std::mem::take(&mut cur_name),
                    triangles: std::mem::take(&mut cur_tris),
                });
            }
            cur_name = line[kw.len()..].trim().to_string();
            verts.clear();
        } else if kw.eq_ignore_ascii_case("endsolid") {
            if !cur_tris.is_empty() {
                solids.push(RawSolid {
                    name: std::mem::take(&mut cur_name),
                    triangles: std::mem::take(&mut cur_tris),
                });
            }
            cur_name.clear();
            verts.clear();
        } else if kw.eq_ignore_ascii_case("vertex") {
            let (Some(xs), Some(ys), Some(zs)) = (it.next(), it.next(), it.next()) else {
                continue;
            };
            let (Ok(x), Ok(y), Ok(z)) = (xs.parse::<f64>(), ys.parse::<f64>(), zs.parse::<f64>())
            else {
                continue;
            };
            if x.is_finite() && y.is_finite() && z.is_finite() {
                verts.push([
                    if x == 0.0 { 0.0 } else { x },
                    if y == 0.0 { 0.0 } else { y },
                    if z == 0.0 { 0.0 } else { z },
                ]);
            }
            if verts.len() == 3 {
                total_tris += 1;
                if total_tris > MAX_TRIANGLES {
                    return Err(OcctError::InvalidInput(format!(
                        "the STL has more than {MAX_TRIANGLES} triangles"
                    )));
                }
                cur_tris.push([verts[0], verts[1], verts[2]]);
                verts.clear();
            }
        } else if kw.eq_ignore_ascii_case("endloop") || kw.eq_ignore_ascii_case("endfacet") {
            verts.clear();
        }
    }
    if !cur_tris.is_empty() {
        solids.push(RawSolid {
            name: cur_name,
            triangles: cur_tris,
        });
    }
    if solids.is_empty() {
        return Err(OcctError::InvalidInput(
            "the STL file has no triangles".into(),
        ));
    }
    Ok(solids)
}

fn parse_raw_solids(data: &[u8]) -> Result<Vec<RawSolid>> {
    if is_ascii_stl(data) {
        return parse_ascii(data);
    }
    if binary_stl_count(data).is_some() {
        return parse_binary(data);
    }
    // Some binary STLs carry trailing padding bytes; accept if the header count fits.
    if data.len() >= 84 {
        let n = u32::from_le_bytes([data[80], data[81], data[82], data[83]]) as usize;
        if n > 0
            && n <= MAX_TRIANGLES
            && n.checked_mul(50)
                .and_then(|s| s.checked_add(84))
                .is_some_and(|need| need <= data.len())
        {
            return parse_binary(data);
        }
    }
    parse_ascii(data)
}

struct Dsu {
    parent: Vec<usize>,
}

impl Dsu {
    fn new(n: usize) -> Self {
        Self {
            parent: (0..n).collect(),
        }
    }
    fn find(&mut self, mut x: usize) -> usize {
        while self.parent[x] != x {
            self.parent[x] = self.parent[self.parent[x]];
            x = self.parent[x];
        }
        x
    }
    fn union(&mut self, a: usize, b: usize) {
        let ra = self.find(a);
        let rb = self.find(b);
        if ra != rb {
            self.parent[rb] = ra;
        }
    }
}

fn tri_normal(pts: &[[f64; 3]], t: &[u32; 3]) -> Option<[f64; 3]> {
    let a = pts[t[0] as usize];
    let b = pts[t[1] as usize];
    let c = pts[t[2] as usize];
    let u = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let v = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
    let n = [
        u[1] * v[2] - u[2] * v[1],
        u[2] * v[0] - u[0] * v[2],
        u[0] * v[1] - u[1] * v[0],
    ];
    let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
    if len < 1e-12 {
        None
    } else {
        Some([n[0] / len, n[1] / len, n[2] / len])
    }
}

/// Fast O(T) check for whether any two edge-adjacent triangles are coplanar.
fn has_coplanar_neighbors(pts: &[[f64; 3]], tris: &[[u32; 3]]) -> bool {
    let mut edge_normal: HashMap<(u32, u32), [f64; 3]> = HashMap::with_capacity(tris.len() * 3 / 2);
    for t in tris {
        let Some(n) = tri_normal(pts, t) else {
            continue;
        };
        for k in 0..3 {
            let a = t[k];
            let b = t[(k + 1) % 3];
            let key = if a < b { (a, b) } else { (b, a) };
            if let Some(prev) = edge_normal.get(&key) {
                let dot = prev[0] * n[0] + prev[1] * n[1] + prev[2] * n[2];
                if dot.abs() > 0.9999 {
                    return true;
                }
            } else {
                edge_normal.insert(key, n);
            }
        }
    }
    false
}

/// Build an OCCT shape (single solid/shell, or compound of disconnected
/// solids/shells) from one STL solid section.
fn build_section(raw: &RawSolid, heal: bool) -> Result<(Shape, u32, u32)> {
    // Snap scale: 1e-5 mm when healing, 1e-6 mm floor otherwise so vertices
    // never collide below OCCT's Precision::Confusion (1e-7 mm).
    let snap = if heal { 100_000.0 } else { 1_000_000.0 };
    let mut vmap: HashMap<[i64; 3], u32> = HashMap::with_capacity(raw.triangles.len() / 2);
    let mut pts: Vec<[f64; 3]> = Vec::new();
    let mut seen_tris: HashSet<[u32; 3]> = HashSet::with_capacity(raw.triangles.len());
    let mut tris: Vec<[u32; 3]> = Vec::with_capacity(raw.triangles.len());

    for t in &raw.triangles {
        let mut idx = [0u32; 3];
        for (k, p) in t.iter().enumerate() {
            let key = [
                (p[0] * snap).round() as i64,
                (p[1] * snap).round() as i64,
                (p[2] * snap).round() as i64,
            ];
            let next = pts.len() as u32;
            idx[k] = *vmap.entry(key).or_insert_with(|| {
                pts.push(*p);
                next
            });
        }
        if idx[0] == idx[1] || idx[1] == idx[2] || idx[0] == idx[2] {
            continue;
        }
        if tri_normal(&pts, &idx).is_none() {
            continue;
        }
        let mut canon = idx;
        canon.sort_unstable();
        if !seen_tris.insert(canon) {
            continue;
        }
        tris.push(idx);
    }

    if tris.is_empty() {
        return Err(OcctError::InvalidInput(
            "the STL contains only degenerate triangles".into(),
        ));
    }

    // Split disconnected vertex-connected components so multi-part STLs form
    // separate solids rather than one malformed multi-shell solid.
    let mut dsu = Dsu::new(pts.len());
    for t in &tris {
        dsu.union(t[0] as usize, t[1] as usize);
        dsu.union(t[1] as usize, t[2] as usize);
    }
    let mut comp_order: Vec<usize> = Vec::new();
    let mut comp_tris: HashMap<usize, Vec<[u32; 3]>> = HashMap::new();
    for &t in &tris {
        let root = dsu.find(t[0] as usize);
        comp_tris
            .entry(root)
            .or_insert_with(|| {
                comp_order.push(root);
                Vec::new()
            })
            .push(t);
    }

    let mut shapes = Vec::with_capacity(comp_order.len());
    let mut total_solids = 0u32;
    let mut total_shells = 0u32;

    for root in comp_order {
        let ctris = &comp_tris[&root];
        let mut local_map: HashMap<u32, u32> = HashMap::with_capacity(ctris.len());
        let mut cpts: Vec<[f64; 3]> = Vec::new();
        let mut cfaces: Vec<Vec<u32>> = Vec::with_capacity(ctris.len());
        let mut ctris_local: Vec<[u32; 3]> = Vec::with_capacity(ctris.len());
        for t in ctris {
            let mut lt = [0u32; 3];
            for (k, &v) in t.iter().enumerate() {
                let next = cpts.len() as u32;
                lt[k] = *local_map.entry(v).or_insert_with(|| {
                    cpts.push(pts[v as usize]);
                    next
                });
            }
            ctris_local.push(lt);
            cfaces.push(vec![lt[0], lt[1], lt[2]]);
        }
        let shape = Shape::polyhedron(&cpts, &cfaces)?;
        let shape = if heal
            && ctris_local.len() <= UNIFY_MAX_TRIANGLES
            && has_coplanar_neighbors(&cpts, &ctris_local)
        {
            shape.unify().unwrap_or(shape)
        } else {
            shape
        };
        let solids = shape.count(TopoKind::Solid) as u32;
        if solids > 0 {
            total_solids += solids;
        } else {
            total_shells += (shape.count(TopoKind::Shell) as u32).max(1);
        }
        shapes.push(shape);
    }

    let combined = if shapes.len() == 1 {
        shapes.into_iter().next().unwrap()
    } else {
        Shape::compound(&shapes)?
    };
    Ok((combined, total_solids, total_shells))
}

/// Read binary or ASCII STL bytes into a [`ProductTree`] (millimetres).
pub fn read_stl(data: &[u8], heal: bool) -> Result<ProductTree> {
    let raw_solids = parse_raw_solids(data)?;
    let mut products = Vec::new();
    let mut instances = Vec::new();
    let mut warnings = Vec::new();

    if raw_solids.len() == 1 {
        let raw = &raw_solids[0];
        let (shape, solids, shells) = build_section(raw, heal)?;
        products.push(Product {
            id: "stl:0".into(),
            name: raw.name.clone(),
            is_assembly: false,
            shape: Some(shape),
            color: None,
            face_colors: Vec::new(),
            solids,
            shells,
            free_faces: 0,
        });
        instances.push(Instance {
            parent: None,
            product: 0,
            name: raw.name.clone(),
            transform: IDENTITY,
            color: None,
        });
    } else {
        // Multi-solid ASCII STL: root assembly with one part per solid block.
        products.push(Product {
            id: "stl:root".into(),
            name: String::new(),
            is_assembly: true,
            shape: None,
            color: None,
            face_colors: Vec::new(),
            solids: 0,
            shells: 0,
            free_faces: 0,
        });
        instances.push(Instance {
            parent: None,
            product: 0,
            name: String::new(),
            transform: IDENTITY,
            color: None,
        });
        let mut built = 0usize;
        for (i, raw) in raw_solids.iter().enumerate() {
            match build_section(raw, heal) {
                Ok((shape, solids, shells)) => {
                    let pidx = products.len();
                    let name = if raw.name.is_empty() {
                        format!("Part {}", built + 1)
                    } else {
                        raw.name.clone()
                    };
                    products.push(Product {
                        id: format!("stl:{i}"),
                        name: name.clone(),
                        is_assembly: false,
                        shape: Some(shape),
                        color: None,
                        face_colors: Vec::new(),
                        solids,
                        shells,
                        free_faces: 0,
                    });
                    instances.push(Instance {
                        parent: Some(0),
                        product: pidx,
                        name,
                        transform: IDENTITY,
                        color: None,
                    });
                    built += 1;
                }
                Err(e) => {
                    warnings.push(format!("skipped solid {}: {e}", i + 1));
                }
            }
        }
        if built == 0 {
            return Err(OcctError::InvalidInput(
                "the STL file contains no valid solid geometry".into(),
            ));
        }
    }

    Ok(ProductTree {
        products,
        instances,
        unit: "MILLIMETRE".into(),
        unit_mm: 1.0,
        healed: heal,
        warnings,
    })
}
