//! Pure-Rust Wavefront `.obj` and 3D Manufacturing Format (`.3mf`) mesh importers,
//! plus a binary STL bridge and mesh analysis summary.
//!
//! Zero external XML or ZIP dependencies: `.3mf` archives are unpacked via a
//! compact ZIP Central Directory reader using the crate's existing `flate2`
//! pure-Rust DEFLATE backend.

use flate2::read::DeflateDecoder;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::io::Read;

/// A single triangle mesh extracted from an `.obj` or `.3mf` file, in millimetres.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImportedMesh {
    pub name: String,
    /// Vertex coordinates in millimetres.
    pub vertices: Vec<[f64; 3]>,
    /// Zero-based triangle vertex indices into `vertices`.
    pub triangles: Vec<[u32; 3]>,
}

/// Summary statistics and watertightness diagnostics for imported meshes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MeshImportSummary {
    pub format: String,
    pub mesh_count: usize,
    pub object_names: Vec<String>,
    pub vertex_count: usize,
    pub triangle_count: usize,
    pub bbox_min: [f64; 3],
    pub bbox_max: [f64; 3],
    pub size_mm: [f64; 3],
    pub watertight: bool,
    pub open_boundary_edges: usize,
    pub non_manifold_edges: usize,
}

// ---------------------------------------------------------------------------
// Wavefront .obj parser
// ---------------------------------------------------------------------------

/// Parse a Wavefront `.obj` file into one or more named [`ImportedMesh`]es.
///
/// Supports:
/// - `v x y z [w]` vertices
/// - `o <name>` and `g <name>` object/group partitioning
/// - `f` faces with positive 1-based and negative relative indices
/// - `v`, `v/vt`, `v//vn`, and `v/vt/vn` vertex index syntax
/// - Triangle-fan triangulation for quads and n-gons
pub fn parse_obj(bytes: &[u8]) -> Result<Vec<ImportedMesh>, String> {
    let text = std::str::from_utf8(bytes)
        .map_err(|_| "OBJ file is not valid UTF-8 text".to_string())?;

    let mut global_verts: Vec<[f64; 3]> = Vec::new();
    let mut current_name = "Mesh".to_string();
    let mut groups: Vec<(String, Vec<[u32; 3]>)> = Vec::new();
    let mut group_idx: HashMap<String, usize> = HashMap::new();

    for (line_no, raw_line) in text.lines().enumerate() {
        let line = raw_line.split('#').next().unwrap_or("").trim();
        if line.is_empty() {
            continue;
        }
        let mut tokens = line.split_whitespace();
        let Some(cmd) = tokens.next() else {
            continue;
        };
        match cmd {
            "v" => {
                let x = parse_f64_token(tokens.next(), line_no + 1, "x")?;
                let y = parse_f64_token(tokens.next(), line_no + 1, "y")?;
                let z = parse_f64_token(tokens.next(), line_no + 1, "z")?;
                global_verts.push([x, y, z]);
            }
            "o" | "g" => {
                let name = tokens.collect::<Vec<_>>().join(" ");
                let clean = name.trim();
                if !clean.is_empty() {
                    current_name = clean.to_string();
                }
            }
            "f" => {
                let mut face_verts: Vec<usize> = Vec::new();
                for tok in tokens {
                    let v_part = tok.split('/').next().unwrap_or("");
                    if v_part.is_empty() {
                        continue;
                    }
                    let idx_i64: i64 = v_part.parse().map_err(|_| {
                        format!("OBJ line {}: invalid vertex index `{v_part}`", line_no + 1)
                    })?;
                    let resolved = resolve_obj_index(idx_i64, global_verts.len()).ok_or_else(
                        || {
                            format!(
                                "OBJ line {}: vertex index {idx_i64} out of range ({} vertices so far)",
                                line_no + 1,
                                global_verts.len()
                            )
                        },
                    )?;
                    face_verts.push(resolved);
                }
                if face_verts.len() < 3 {
                    continue;
                }
                let gi = *group_idx.entry(current_name.clone()).or_insert_with(|| {
                    let i = groups.len();
                    groups.push((current_name.clone(), Vec::new()));
                    i
                });
                let tris = &mut groups[gi].1;
                let v0 = face_verts[0] as u32;
                for w in face_verts[1..].windows(2) {
                    let (v1, v2) = (w[0] as u32, w[1] as u32);
                    if v0 != v1 && v1 != v2 && v2 != v0 {
                        tris.push([v0, v1, v2]);
                    }
                }
            }
            _ => {}
        }
    }

    let mut out = Vec::new();
    for (name, global_tris) in groups {
        if global_tris.is_empty() {
            continue;
        }
        // Compact each mesh to its own local vertex array.
        let mut local_verts: Vec<[f64; 3]> = Vec::new();
        let mut remap: HashMap<u32, u32> = HashMap::new();
        let mut local_tris: Vec<[u32; 3]> = Vec::with_capacity(global_tris.len());
        for tri in global_tris {
            let mut lt = [0u32; 3];
            for k in 0..3 {
                let gv = tri[k];
                lt[k] = *remap.entry(gv).or_insert_with(|| {
                    let idx = local_verts.len() as u32;
                    local_verts.push(global_verts[gv as usize]);
                    idx
                });
            }
            local_tris.push(lt);
        }
        out.push(ImportedMesh {
            name,
            vertices: local_verts,
            triangles: local_tris,
        });
    }

    if out.is_empty() {
        return Err("OBJ file contains no triangular faces".into());
    }
    Ok(out)
}

fn parse_f64_token(tok: Option<&str>, line: usize, axis: &str) -> Result<f64, String> {
    let raw = tok.ok_or_else(|| format!("OBJ line {line}: missing {axis} coordinate"))?;
    let val: f64 = raw
        .parse()
        .map_err(|_| format!("OBJ line {line}: invalid float `{raw}`"))?;
    if !val.is_finite() {
        return Err(format!("OBJ line {line}: non-finite float `{raw}`"));
    }
    Ok(val)
}

fn resolve_obj_index(idx: i64, len: usize) -> Option<usize> {
    if idx > 0 {
        let u = (idx - 1) as usize;
        (u < len).then_some(u)
    } else if idx < 0 {
        let back = (-idx) as usize;
        (back > 0 && back <= len).then(|| len - back)
    } else {
        None
    }
}

// ---------------------------------------------------------------------------
// 3MF (.3mf) parser (minimal pure-Rust ZIP + XML)
// ---------------------------------------------------------------------------

/// Parse a `.3mf` archive into [`ImportedMesh`]es with coordinates converted to millimetres.
pub fn parse_3mf(bytes: &[u8]) -> Result<Vec<ImportedMesh>, String> {
    let entries = read_zip_entries(bytes)?;
    let model_bytes = find_3mf_model(&entries)
        .ok_or_else(|| "3MF archive does not contain a 3D/3dmodel.model file".to_string())?;
    let xml = std::str::from_utf8(model_bytes)
        .map_err(|_| "3MF model XML is not valid UTF-8".to_string())?;
    parse_3mf_model_xml(xml)
}

fn find_3mf_model(entries: &BTreeMap<String, Vec<u8>>) -> Option<&[u8]> {
    for (name, data) in entries {
        if name.eq_ignore_ascii_case("3d/3dmodel.model")
            || name.eq_ignore_ascii_case("/3d/3dmodel.model")
        {
            return Some(data.as_slice());
        }
    }
    for (name, data) in entries {
        if name.to_ascii_lowercase().ends_with(".model") {
            return Some(data.as_slice());
        }
    }
    None
}

fn unit_scale_mm(unit: &str) -> f64 {
    match unit.trim().to_ascii_lowercase().as_str() {
        "micron" => 0.001,
        "millimeter" | "millimetre" | "" => 1.0,
        "centimeter" | "centimetre" => 10.0,
        "meter" | "metre" => 1000.0,
        "inch" => 25.4,
        "foot" => 304.8,
        _ => 1.0,
    }
}

#[derive(Debug, Clone)]
struct Raw3mfObject {
    id: String,
    name: String,
    vertices: Vec<[f64; 3]>,
    triangles: Vec<[u32; 3]>,
    components: Vec<(String, [f64; 12])>,
}

const IDENTITY_3MF: [f64; 12] = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0];

/// Apply a 3MF 3x4 row-vector affine transform `[m00 m01 m02 m10 m11 m12 m20 m21 m22 m30 m31 m32]`.
/// Per 3MF Core Specification §3.3:
/// `x' = x*m00 + y*m10 + z*m20 + m30`
/// `y' = x*m01 + y*m11 + z*m21 + m31`
/// `z' = x*m02 + y*m12 + z*m22 + m32`
fn apply_3mf_transform(m: &[f64; 12], p: [f64; 3]) -> [f64; 3] {
    [
        p[0] * m[0] + p[1] * m[3] + p[2] * m[6] + m[9],
        p[0] * m[1] + p[1] * m[4] + p[2] * m[7] + m[10],
        p[0] * m[2] + p[1] * m[5] + p[2] * m[8] + m[11],
    ]
}

fn compose_3mf_transform(parent: &[f64; 12], child: &[f64; 12]) -> [f64; 12] {
    // Applying child first, then parent: p' = apply(parent, apply(child, p))
    let mut out = [0.0f64; 12];
    for row in 0..3 {
        for col in 0..3 {
            out[row * 3 + col] = child[row * 3] * parent[col]
                + child[row * 3 + 1] * parent[3 + col]
                + child[row * 3 + 2] * parent[6 + col];
        }
    }
    let t = apply_3mf_transform(parent, [child[9], child[10], child[11]]);
    out[9] = t[0];
    out[10] = t[1];
    out[11] = t[2];
    out
}

fn parse_3mf_transform(raw: Option<&str>) -> [f64; 12] {
    let Some(s) = raw else {
        return IDENTITY_3MF;
    };
    let nums: Vec<f64> = s
        .split_whitespace()
        .filter_map(|t| t.parse::<f64>().ok())
        .filter(|v| v.is_finite())
        .collect();
    if nums.len() == 12 {
        let mut out = [0.0f64; 12];
        out.copy_from_slice(&nums);
        out
    } else {
        IDENTITY_3MF
    }
}

fn parse_3mf_model_xml(xml: &str) -> Result<Vec<ImportedMesh>, String> {
    let mut scale = 1.0f64;
    let mut objects: Vec<Raw3mfObject> = Vec::new();
    let mut current_obj: Option<Raw3mfObject> = None;
    let mut build_items: Vec<(String, [f64; 12])> = Vec::new();

    for tag in iter_xml_tags(xml) {
        if tag.is_closing {
            if tag.local_name.eq_ignore_ascii_case("object") {
                if let Some(obj) = current_obj.take() {
                    objects.push(obj);
                }
            }
            continue;
        }
        match tag.local_name.to_ascii_lowercase().as_str() {
            "model" => {
                if let Some(u) = tag.attr("unit") {
                    scale = unit_scale_mm(u);
                }
            }
            "object" => {
                let id = tag
                    .attr("id")
                    .map(str::to_string)
                    .unwrap_or_else(|| (objects.len() + 1).to_string());
                let name = tag
                    .attr("name")
                    .filter(|s| !s.trim().is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("Object_{id}"));
                let obj = Raw3mfObject {
                    id,
                    name,
                    vertices: Vec::new(),
                    triangles: Vec::new(),
                    components: Vec::new(),
                };
                if tag.is_self_closing {
                    objects.push(obj);
                } else {
                    current_obj = Some(obj);
                }
            }
            "vertex" => {
                if let Some(obj) = current_obj.as_mut() {
                    let x = parse_attr_f64(&tag, "x")?;
                    let y = parse_attr_f64(&tag, "y")?;
                    let z = parse_attr_f64(&tag, "z")?;
                    obj.vertices.push([x, y, z]);
                }
            }
            "triangle" => {
                if let Some(obj) = current_obj.as_mut() {
                    let v1 = parse_attr_u32(&tag, "v1")?;
                    let v2 = parse_attr_u32(&tag, "v2")?;
                    let v3 = parse_attr_u32(&tag, "v3")?;
                    obj.triangles.push([v1, v2, v3]);
                }
            }
            "component" => {
                if let Some(obj) = current_obj.as_mut() {
                    if let Some(oid) = tag.attr("objectid") {
                        obj.components
                            .push((oid.to_string(), parse_3mf_transform(tag.attr("transform"))));
                    }
                }
            }
            "item" => {
                if let Some(oid) = tag.attr("objectid") {
                    build_items
                        .push((oid.to_string(), parse_3mf_transform(tag.attr("transform"))));
                }
            }
            _ => {}
        }
    }
    if let Some(obj) = current_obj.take() {
        objects.push(obj);
    }

    let by_id: HashMap<&str, &Raw3mfObject> =
        objects.iter().map(|o| (o.id.as_str(), o)).collect();
    let mut out: Vec<ImportedMesh> = Vec::new();

    if !build_items.is_empty() {
        for (oid, xf) in &build_items {
            collect_3mf_object(oid, xf, scale, &by_id, &mut out, 0)?;
        }
    } else {
        for obj in &objects {
            if !obj.triangles.is_empty() {
                out.push(materialize_3mf_mesh(obj, &IDENTITY_3MF, scale)?);
            }
        }
    }

    if out.is_empty() {
        return Err("3MF model contains no mesh triangles".into());
    }
    Ok(out)
}

fn collect_3mf_object(
    oid: &str,
    xf: &[f64; 12],
    scale: f64,
    by_id: &HashMap<&str, &Raw3mfObject>,
    out: &mut Vec<ImportedMesh>,
    depth: usize,
) -> Result<(), String> {
    if depth > 32 {
        return Err("3MF component hierarchy exceeds maximum nesting depth".into());
    }
    let Some(obj) = by_id.get(oid) else {
        return Ok(());
    };
    if !obj.triangles.is_empty() {
        out.push(materialize_3mf_mesh(obj, xf, scale)?);
    }
    for (child_id, child_xf) in &obj.components {
        let combined = compose_3mf_transform(xf, child_xf);
        collect_3mf_object(child_id, &combined, scale, by_id, out, depth + 1)?;
    }
    Ok(())
}

fn materialize_3mf_mesh(
    obj: &Raw3mfObject,
    xf: &[f64; 12],
    scale: f64,
) -> Result<ImportedMesh, String> {
    let n = obj.vertices.len();
    for &[a, b, c] in &obj.triangles {
        if (a as usize) >= n || (b as usize) >= n || (c as usize) >= n {
            return Err(format!(
                "3MF object `{}` has out-of-range triangle index ({a}, {b}, {c}) for {n} vertices",
                obj.name
            ));
        }
    }
    let vertices: Vec<[f64; 3]> = obj
        .vertices
        .iter()
        .map(|&v| {
            let t = apply_3mf_transform(xf, v);
            [t[0] * scale, t[1] * scale, t[2] * scale]
        })
        .collect();
    Ok(ImportedMesh {
        name: obj.name.clone(),
        vertices,
        triangles: obj.triangles.clone(),
    })
}

fn parse_attr_f64(tag: &XmlTag<'_>, key: &str) -> Result<f64, String> {
    let raw = tag
        .attr(key)
        .ok_or_else(|| format!("3MF <{}> missing `{key}` attribute", tag.local_name))?;
    let v: f64 = raw
        .parse()
        .map_err(|_| format!("3MF <{}> invalid float `{raw}`", tag.local_name))?;
    if !v.is_finite() {
        return Err(format!("3MF <{}> non-finite float `{raw}`", tag.local_name));
    }
    Ok(v)
}

fn parse_attr_u32(tag: &XmlTag<'_>, key: &str) -> Result<u32, String> {
    let raw = tag
        .attr(key)
        .ok_or_else(|| format!("3MF <{}> missing `{key}` attribute", tag.local_name))?;
    raw.parse()
        .map_err(|_| format!("3MF <{}> invalid integer `{raw}`", tag.local_name))
}

struct XmlTag<'a> {
    local_name: &'a str,
    is_closing: bool,
    is_self_closing: bool,
    attrs: Vec<(&'a str, &'a str)>,
}

impl<'a> XmlTag<'a> {
    fn attr(&self, name: &str) -> Option<&'a str> {
        self.attrs
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| *v)
    }
}

/// Lightweight streaming XML tag iterator handling comments, processing
/// instructions, namespaces (`ns:tag` -> `tag`), and single/double-quoted attributes.
fn iter_xml_tags(xml: &str) -> Vec<XmlTag<'_>> {
    let bytes = xml.as_bytes();
    let mut tags = Vec::new();
    let mut i = 0usize;
    while i < bytes.len() {
        let Some(rel_lt) = xml[i..].find('<') else {
            break;
        };
        i += rel_lt + 1;
        if i >= bytes.len() {
            break;
        }
        if xml[i..].starts_with("!--") {
            if let Some(end) = xml[i + 3..].find("-->") {
                i += 3 + end + 3;
            } else {
                break;
            }
            continue;
        }
        if bytes[i] == b'?' || bytes[i] == b'!' {
            if let Some(end) = xml[i..].find('>') {
                i += end + 1;
            } else {
                break;
            }
            continue;
        }
        // Find matching '>' outside quotes.
        let start = i;
        let mut quote: Option<u8> = None;
        while i < bytes.len() {
            let b = bytes[i];
            if let Some(q) = quote {
                if b == q {
                    quote = None;
                }
            } else if b == b'"' || b == b'\'' {
                quote = Some(b);
            } else if b == b'>' {
                break;
            }
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let inner = xml[start..i].trim();
        i += 1;
        if inner.is_empty() {
            continue;
        }
        let (is_closing, rest) = if let Some(r) = inner.strip_prefix('/') {
            (true, r.trim())
        } else {
            (false, inner)
        };
        let (is_self_closing, rest) = if !is_closing {
            if let Some(r) = rest.strip_suffix('/') {
                (true, r.trim())
            } else {
                (false, rest)
            }
        } else {
            (false, rest)
        };
        let name_end = rest
            .find(|c: char| c.is_ascii_whitespace())
            .unwrap_or(rest.len());
        let raw_name = &rest[..name_end];
        let local_name = raw_name.rsplit(':').next().unwrap_or(raw_name);
        let attr_str = rest[name_end..].trim();
        let attrs = parse_xml_attrs(attr_str);
        tags.push(XmlTag {
            local_name,
            is_closing,
            is_self_closing,
            attrs,
        });
    }
    tags
}

fn parse_xml_attrs(s: &str) -> Vec<(&str, &str)> {
    let mut out = Vec::new();
    let bytes = s.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let k_start = i;
        while i < bytes.len() && bytes[i] != b'=' && !bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        let raw_key = &s[k_start..i];
        let key = raw_key.rsplit(':').next().unwrap_or(raw_key);
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() {
            break;
        }
        let q = bytes[i];
        if q == b'"' || q == b'\'' {
            i += 1;
            let v_start = i;
            while i < bytes.len() && bytes[i] != q {
                i += 1;
            }
            let val = &s[v_start..i];
            if i < bytes.len() {
                i += 1;
            }
            out.push((key, val));
        } else {
            let v_start = i;
            while i < bytes.len() && !bytes[i].is_ascii_whitespace() {
                i += 1;
            }
            out.push((key, &s[v_start..i]));
        }
    }
    out
}

// ---------------------------------------------------------------------------
// Minimal pure-Rust ZIP reader (Stored + DEFLATE via flate2)
// ---------------------------------------------------------------------------

const ZIP_EOCD_SIG: u32 = 0x0605_4B50;
const ZIP_CD_SIG: u32 = 0x0201_4B50;
const ZIP_LH_SIG: u32 = 0x0403_4B50;
const MAX_3MF_ENTRY_UNCOMPRESSED: usize = 256 * 1024 * 1024;

fn read_u16_le(b: &[u8], off: usize) -> Option<u16> {
    b.get(off..off + 2)
        .and_then(|s| s.try_into().ok())
        .map(u16::from_le_bytes)
}

fn read_u32_le(b: &[u8], off: usize) -> Option<u32> {
    b.get(off..off + 4)
        .and_then(|s| s.try_into().ok())
        .map(u32::from_le_bytes)
}

fn read_zip_entries(bytes: &[u8]) -> Result<BTreeMap<String, Vec<u8>>, String> {
    if bytes.len() < 22 {
        return Err("3MF file is too small to be a valid ZIP archive".into());
    }
    // Locate End of Central Directory record (search last 64 KiB + 22 bytes).
    let search_start = bytes.len().saturating_sub(65_557);
    let mut eocd_pos = None;
    let mut pos = bytes.len() - 22;
    loop {
        if read_u32_le(bytes, pos) == Some(ZIP_EOCD_SIG) {
            let comment_len = read_u16_le(bytes, pos + 20).unwrap_or(0) as usize;
            if pos + 22 + comment_len == bytes.len() {
                eocd_pos = Some(pos);
                break;
            }
        }
        if pos == search_start {
            break;
        }
        pos -= 1;
    }
    let eocd = eocd_pos.ok_or_else(|| "invalid 3MF: ZIP end-of-central-directory not found".to_string())?;
    let entry_count = read_u16_le(bytes, eocd + 10).ok_or("truncated ZIP EOCD")? as usize;
    let cd_offset = read_u32_le(bytes, eocd + 16).ok_or("truncated ZIP EOCD")? as usize;

    let mut out = BTreeMap::new();
    let mut cur = cd_offset;
    for _ in 0..entry_count {
        if read_u32_le(bytes, cur) != Some(ZIP_CD_SIG) {
            return Err("invalid 3MF: corrupt ZIP central directory header".into());
        }
        let method = read_u16_le(bytes, cur + 10).ok_or("truncated ZIP CD")?;
        let comp_size = read_u32_le(bytes, cur + 20).ok_or("truncated ZIP CD")? as usize;
        let uncomp_size = read_u32_le(bytes, cur + 24).ok_or("truncated ZIP CD")? as usize;
        let name_len = read_u16_le(bytes, cur + 28).ok_or("truncated ZIP CD")? as usize;
        let extra_len = read_u16_le(bytes, cur + 30).ok_or("truncated ZIP CD")? as usize;
        let comment_len = read_u16_le(bytes, cur + 32).ok_or("truncated ZIP CD")? as usize;
        let lh_offset = read_u32_le(bytes, cur + 42).ok_or("truncated ZIP CD")? as usize;

        let name_slice = bytes
            .get(cur + 46..cur + 46 + name_len)
            .ok_or("truncated ZIP entry name")?;
        let name = String::from_utf8_lossy(name_slice).to_string();
        cur = cur
            .checked_add(46 + name_len + extra_len + comment_len)
            .ok_or("ZIP central directory overflow")?;

        if name.ends_with('/') {
            continue;
        }
        if uncomp_size > MAX_3MF_ENTRY_UNCOMPRESSED {
            return Err(format!("3MF entry `{name}` exceeds uncompressed size limit"));
        }

        if read_u32_le(bytes, lh_offset) != Some(ZIP_LH_SIG) {
            return Err(format!("invalid 3MF: missing local header for `{name}`"));
        }
        let lh_name_len = read_u16_le(bytes, lh_offset + 26).ok_or("truncated local header")? as usize;
        let lh_extra_len = read_u16_le(bytes, lh_offset + 28).ok_or("truncated local header")? as usize;
        let data_start = lh_offset
            .checked_add(30 + lh_name_len + lh_extra_len)
            .ok_or("ZIP local header overflow")?;
        let data_end = data_start
            .checked_add(comp_size)
            .ok_or("ZIP compressed data overflow")?;
        let compressed = bytes
            .get(data_start..data_end)
            .ok_or_else(|| format!("truncated compressed payload for `{name}`"))?;

        let decoded = match method {
            0 => compressed.to_vec(),
            8 => {
                let decoder = DeflateDecoder::new(compressed);
                let mut buf = Vec::with_capacity(uncomp_size.min(4 * 1024 * 1024));
                decoder
                    .take((MAX_3MF_ENTRY_UNCOMPRESSED + 1) as u64)
                    .read_to_end(&mut buf)
                    .map_err(|e| format!("failed to inflate 3MF entry `{name}`: {e}"))?;
                if buf.len() > MAX_3MF_ENTRY_UNCOMPRESSED {
                    return Err(format!("3MF entry `{name}` exceeds uncompressed size limit"));
                }
                buf
            }
            other => {
                return Err(format!(
                    "unsupported ZIP compression method {other} for 3MF entry `{name}`"
                ));
            }
        };
        out.insert(name, decoded);
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// Binary STL bridge & mesh summary
// ---------------------------------------------------------------------------

/// Convert one or more [`ImportedMesh`]es into a standard little-endian binary STL buffer.
///
/// This lets `.obj` and `.3mf` files enter GraphiCAD's existing STL/OCCT import pipeline
/// seamlessly.
pub fn mesh_to_stl_bytes(meshes: &[ImportedMesh]) -> Vec<u8> {
    let total_tris: usize = meshes.iter().map(|m| m.triangles.len()).sum();
    let mut out = Vec::with_capacity(84 + total_tris * 50);

    let mut header = [0u8; 80];
    let tag = b"GraphiCAD mesh_import binary STL";
    header[..tag.len()].copy_from_slice(tag);
    out.extend_from_slice(&header);
    out.extend_from_slice(&(total_tris as u32).to_le_bytes());

    for m in meshes {
        for &[i0, i1, i2] in &m.triangles {
            let a = m.vertices[i0 as usize];
            let b = m.vertices[i1 as usize];
            let c = m.vertices[i2 as usize];
            let ux = b[0] - a[0];
            let uy = b[1] - a[1];
            let uz = b[2] - a[2];
            let vx = c[0] - a[0];
            let vy = c[1] - a[1];
            let vz = c[2] - a[2];
            let nx = uy * vz - uz * vy;
            let ny = uz * vx - ux * vz;
            let nz = ux * vy - uy * vx;
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            let n = if len > 1e-15 {
                [(nx / len) as f32, (ny / len) as f32, (nz / len) as f32]
            } else {
                [0.0f32, 0.0, 0.0]
            };
            for v in n {
                out.extend_from_slice(&v.to_le_bytes());
            }
            for pt in [a, b, c] {
                for coord in pt {
                    out.extend_from_slice(&(coord as f32).to_le_bytes());
                }
            }
            out.extend_from_slice(&0u16.to_le_bytes());
        }
    }
    out
}

/// Compute bounding box, counts, object names, and watertightness check for imported meshes.
pub fn mesh_summary(meshes: &[ImportedMesh]) -> MeshImportSummary {
    mesh_summary_with_format(meshes, "mesh")
}

/// Same as [`mesh_summary`], tagged with a format string (`"obj"`, `"3mf"`, etc.).
pub fn mesh_summary_with_format(meshes: &[ImportedMesh], format: &str) -> MeshImportSummary {
    let mut bbox_min = [f64::INFINITY; 3];
    let mut bbox_max = [f64::NEG_INFINITY; 3];
    let mut vertex_count = 0usize;
    let mut triangle_count = 0usize;
    let mut object_names = Vec::with_capacity(meshes.len());
    let mut open_boundary_edges = 0usize;
    let mut non_manifold_edges = 0usize;

    for m in meshes {
        object_names.push(m.name.clone());
        vertex_count += m.vertices.len();
        triangle_count += m.triangles.len();
        for &v in &m.vertices {
            for k in 0..3 {
                bbox_min[k] = bbox_min[k].min(v[k]);
                bbox_max[k] = bbox_max[k].max(v[k]);
            }
        }
        // Quantize positions to 1e-5 mm so welded/duplicated vertices along seams are matched cleanly.
        let quant = |p: [f64; 3]| -> [i64; 3] {
            [
                (p[0] * 1e5).round() as i64,
                (p[1] * 1e5).round() as i64,
                (p[2] * 1e5).round() as i64,
            ]
        };
        let mut edge_counts: HashMap<([i64; 3], [i64; 3]), usize> = HashMap::new();
        for &[i0, i1, i2] in &m.triangles {
            let p0 = quant(m.vertices[i0 as usize]);
            let p1 = quant(m.vertices[i1 as usize]);
            let p2 = quant(m.vertices[i2 as usize]);
            for (u, v) in [(p0, p1), (p1, p2), (p2, p0)] {
                let key = if u <= v { (u, v) } else { (v, u) };
                *edge_counts.entry(key).or_insert(0) += 1;
            }
        }
        for count in edge_counts.values() {
            if *count == 1 {
                open_boundary_edges += 1;
            } else if *count > 2 {
                non_manifold_edges += 1;
            }
        }
    }

    if vertex_count == 0 {
        bbox_min = [0.0; 3];
        bbox_max = [0.0; 3];
    }
    let size_mm = [
        bbox_max[0] - bbox_min[0],
        bbox_max[1] - bbox_min[1],
        bbox_max[2] - bbox_min[2],
    ];
    let watertight = triangle_count > 0 && open_boundary_edges == 0 && non_manifold_edges == 0;

    MeshImportSummary {
        format: format.to_string(),
        mesh_count: meshes.len(),
        object_names,
        vertex_count,
        triangle_count,
        bbox_min,
        bbox_max,
        size_mm,
        watertight,
        open_boundary_edges,
        non_manifold_edges,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::write::DeflateEncoder;
    use flate2::Compression;
    use std::io::Write;

    /// Build a valid ZIP archive (method 0 stored or method 8 deflate) for tests.
    fn build_test_zip(entries: &[(&str, &[u8], bool)]) -> Vec<u8> {
        let mut out = Vec::new();
        let mut cd = Vec::new();
        for &(name, data, compress) in entries {
            let lh_offset = out.len() as u32;
            let (method, payload) = if compress {
                let mut enc = DeflateEncoder::new(Vec::new(), Compression::default());
                enc.write_all(data).unwrap();
                (8u16, enc.finish().unwrap())
            } else {
                (0u16, data.to_vec())
            };
            let crc = 0u32;
            let name_bytes = name.as_bytes();
            // Local file header
            out.extend_from_slice(&ZIP_LH_SIG.to_le_bytes());
            out.extend_from_slice(&20u16.to_le_bytes()); // version needed
            out.extend_from_slice(&0u16.to_le_bytes()); // flags
            out.extend_from_slice(&method.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // mod time
            out.extend_from_slice(&0u16.to_le_bytes()); // mod date
            out.extend_from_slice(&crc.to_le_bytes());
            out.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            out.extend_from_slice(&(data.len() as u32).to_le_bytes());
            out.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes()); // extra len
            out.extend_from_slice(name_bytes);
            out.extend_from_slice(&payload);

            // Central directory record
            cd.extend_from_slice(&ZIP_CD_SIG.to_le_bytes());
            cd.extend_from_slice(&20u16.to_le_bytes()); // version made by
            cd.extend_from_slice(&20u16.to_le_bytes()); // version needed
            cd.extend_from_slice(&0u16.to_le_bytes()); // flags
            cd.extend_from_slice(&method.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes());
            cd.extend_from_slice(&crc.to_le_bytes());
            cd.extend_from_slice(&(payload.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
            cd.extend_from_slice(&(name_bytes.len() as u16).to_le_bytes());
            cd.extend_from_slice(&0u16.to_le_bytes()); // extra
            cd.extend_from_slice(&0u16.to_le_bytes()); // comment
            cd.extend_from_slice(&0u16.to_le_bytes()); // disk
            cd.extend_from_slice(&0u16.to_le_bytes()); // int attrs
            cd.extend_from_slice(&0u32.to_le_bytes()); // ext attrs
            cd.extend_from_slice(&lh_offset.to_le_bytes());
            cd.extend_from_slice(name_bytes);
        }
        let cd_offset = out.len() as u32;
        let cd_size = cd.len() as u32;
        out.extend_from_slice(&cd);
        // EOCD
        out.extend_from_slice(&ZIP_EOCD_SIG.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        out.extend_from_slice(&cd_size.to_le_bytes());
        out.extend_from_slice(&cd_offset.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out
    }

    #[test]
    fn obj_parses_quads_negative_indices_and_groups() {
        let obj = "\
# Cube + separate triangle group
o Box
v 0 0 0
v 10 0 0
v 10 10 0
v 0 10 0
v 0 0 10
v 10 0 10
v 10 10 10
v 0 10 10
f 1/1/1 4/2/1 3/3/1 2/4/1
f 5//2 6//2 7//2 8//2
f 1 2 6 5
f 2 3 7 6
f 3 4 8 7
f 4 1 5 8

g Fin
v 20 0 0
v 25 0 0
v 20 5 0
f -3 -2 -1
";
        let meshes = parse_obj(obj.as_bytes()).expect("parse_obj");
        assert_eq!(meshes.len(), 2);
        assert_eq!(meshes[0].name, "Box");
        assert_eq!(meshes[0].triangles.len(), 12); // 6 quads -> 12 triangles
        assert_eq!(meshes[1].name, "Fin");
        assert_eq!(meshes[1].triangles.len(), 1);
        assert_eq!(meshes[1].vertices[0], [20.0, 0.0, 0.0]);

        let box_summary = mesh_summary_with_format(&meshes[0..1], "obj");
        assert!(box_summary.watertight, "cube should be watertight");
        assert_eq!(box_summary.open_boundary_edges, 0);
        assert_eq!(box_summary.size_mm, [10.0, 10.0, 10.0]);

        let fin_summary = mesh_summary_with_format(&meshes[1..2], "obj");
        assert!(!fin_summary.watertight, "single triangle is open");
        assert_eq!(fin_summary.open_boundary_edges, 3);
    }

    #[test]
    fn threemf_parses_deflated_zip_with_inch_scaling_and_stl_roundtrip() {
        let model_xml = r#"<?xml version="1.0" encoding="UTF-8"?>
<model unit="inch" xml:lang="en-US" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <resources>
    <object id="1" name="InchBlock" type="model">
      <mesh>
        <vertices>
          <vertex x="0" y="0" z="0"/>
          <vertex x="2" y="0" z="0"/>
          <vertex x="2" y="1" z="0"/>
          <vertex x="0" y="1" z="0"/>
          <vertex x="0" y="0" z="0.5"/>
          <vertex x="2" y="0" z="0.5"/>
          <vertex x="2" y="1" z="0.5"/>
          <vertex x="0" y="1" z="0.5"/>
        </vertices>
        <triangles>
          <triangle v1="0" v2="2" v3="1"/>
          <triangle v1="0" v2="3" v3="2"/>
          <triangle v1="4" v2="5" v3="6"/>
          <triangle v1="4" v2="6" v3="7"/>
          <triangle v1="0" v2="1" v3="5"/>
          <triangle v1="0" v2="5" v3="4"/>
          <triangle v1="1" v2="2" v3="6"/>
          <triangle v1="1" v2="6" v3="5"/>
          <triangle v1="2" v2="3" v3="7"/>
          <triangle v1="2" v2="7" v3="6"/>
          <triangle v1="3" v2="0" v3="4"/>
          <triangle v1="3" v2="4" v3="7"/>
        </triangles>
      </mesh>
    </object>
  </resources>
  <build>
    <item objectid="1" transform="1 0 0 0 1 0 0 0 1 1 0 0"/>
  </build>
</model>"#;
        let zip_bytes = build_test_zip(&[("3D/3dmodel.model", model_xml.as_bytes(), true)]);
        let meshes = parse_3mf(&zip_bytes).expect("parse_3mf");
        assert_eq!(meshes.len(), 1);
        assert_eq!(meshes[0].name, "InchBlock");
        assert_eq!(meshes[0].triangles.len(), 12);

        let summary = mesh_summary_with_format(&meshes, "3mf");
        assert!(summary.watertight);
        // x translated by +1 in -> [25.4, 76.2], size = [50.8, 25.4, 12.7] mm.
        assert!((summary.bbox_min[0] - 25.4).abs() < 1e-6);
        assert!((summary.size_mm[0] - 50.8).abs() < 1e-6);
        assert!((summary.size_mm[1] - 25.4).abs() < 1e-6);
        assert!((summary.size_mm[2] - 12.7).abs() < 1e-6);

        // Binary STL bridge roundtrip verification.
        let stl = mesh_to_stl_bytes(&meshes);
        assert_eq!(stl.len(), 84 + 12 * 50);
        let tri_count = u32::from_le_bytes(stl[80..84].try_into().unwrap());
        assert_eq!(tri_count, 12);
        // Verify first triangle's first vertex x == 25.4f32.
        let v0x = f32::from_le_bytes(stl[84 + 12..84 + 16].try_into().unwrap());
        assert!((v0x - 25.4).abs() < 1e-4, "v0x = {v0x}");
    }
}
