//! Pure-Rust binary glTF 2.0 (`.glb`) exporter for Part Studios and Assemblies.
//!
//! Emits a specification-compliant glTF 2.0 binary container:
//! - 12-byte header (`magic = b"glTF"`, `version = 2`, total `length`)
//! - 4-byte space-padded JSON chunk (`0x4E4F534A`)
//! - 4-byte zero-padded BIN chunk (`0x004E4942`)
//!
//! Positions carry exact `min`/`max` accessor bounds, optional mm → m scaling
//! (`0.001`, per glTF 2.0's metre convention), optional Z-up → Y-up conversion
//! (`(x, y, z) -> (x, z, -y)`, right-handed with det = +1), PBR
//! `metallicRoughness` materials, and automatic vertex normal recomputation
//! when normals are missing or malformed.

use crate::regen::Regen;
use serde_json::{json, Value};
use std::collections::BTreeMap;

/// Alias for [`Regen`] for callers referring to regeneration output.
pub type RegenOutput = Regen;

/// GLB header magic (`"glTF"` = `0x46546C67` little-endian).
pub const GLB_MAGIC: [u8; 4] = *b"glTF";
/// glTF 2.0 binary container version.
pub const GLB_VERSION: u32 = 2;
/// JSON chunk type (`"JSON"` = `0x4E4F534A` little-endian).
pub const CHUNK_TYPE_JSON: u32 = 0x4E4F_534A;
/// BIN chunk type (`"BIN\0"` = `0x004E4942` little-endian).
pub const CHUNK_TYPE_BIN: u32 = 0x004E_4942;

const TARGET_ARRAY_BUFFER: u32 = 34962;
const TARGET_ELEMENT_ARRAY_BUFFER: u32 = 34963;
const COMPONENT_UNSIGNED_INT: u32 = 5125;
const COMPONENT_FLOAT: u32 = 5126;

/// Default PBR colour for bodies without an explicit appearance.
pub const DEFAULT_BASE_COLOR: [f32; 4] = [0.72, 0.75, 0.79, 1.0];
/// Default PBR metallic factor for CAD parts.
pub const DEFAULT_METALLIC: f32 = 0.15;
/// Default PBR roughness factor for CAD parts.
pub const DEFAULT_ROUGHNESS: f32 = 0.45;

/// A single named triangle mesh with PBR material properties to encode into GLB.
#[derive(Debug, Clone, PartialEq)]
pub struct GlbMesh {
    pub name: String,
    pub positions: Vec<[f32; 3]>,
    pub normals: Vec<[f32; 3]>,
    pub indices: Vec<u32>,
    pub base_color: [f32; 4],
    pub metallic: f32,
    pub roughness: f32,
}

impl GlbMesh {
    /// Construct a mesh with default metallic/roughness PBR parameters.
    pub fn new(
        name: impl Into<String>,
        positions: Vec<[f32; 3]>,
        normals: Vec<[f32; 3]>,
        indices: Vec<u32>,
        base_color: [f32; 4],
    ) -> Self {
        Self {
            name: name.into(),
            positions,
            normals,
            indices,
            base_color,
            metallic: DEFAULT_METALLIC,
            roughness: DEFAULT_ROUGHNESS,
        }
    }
}

/// Export options controlling units, coordinate convention, and B-rep tessellation.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct GlbOptions {
    /// Scale positions from millimetres to metres (`0.001`), per glTF 2.0 spec.
    pub scale_to_meters: bool,
    /// Convert right-handed CAD Z-up to right-handed glTF Y-up: `(x, y, z) -> (x, z, -y)`.
    pub convert_z_up_to_y_up: bool,
    /// Linear deflection in mm when meshing OCCT B-rep bodies.
    pub linear_deflection: f64,
    /// Angular deflection in radians when meshing OCCT B-rep bodies.
    pub angular_deflection: f64,
}

impl Default for GlbOptions {
    fn default() -> Self {
        Self {
            scale_to_meters: true,
            convert_z_up_to_y_up: true,
            linear_deflection: 0.05,
            angular_deflection: 0.15,
        }
    }
}

/// Transform a 3D vector from Z-up to Y-up if enabled: `(x, y, z) -> (x, z, -y)`.
///
/// The Jacobian determinant is `+1`, so triangle winding order is preserved.
#[inline]
fn transform_vec(v: [f32; 3], z_up_to_y_up: bool) -> [f32; 3] {
    if z_up_to_y_up {
        [v[0], v[2], -v[1]]
    } else {
        v
    }
}

#[inline]
fn sanitize_f32(v: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

fn normalize3(v: [f32; 3]) -> Option<[f32; 3]> {
    let x = v[0] as f64;
    let y = v[1] as f64;
    let z = v[2] as f64;
    let len = (x * x + y * y + z * z).sqrt();
    if len.is_finite() && len > 1e-12 {
        Some([(x / len) as f32, (y / len) as f32, (z / len) as f32])
    } else {
        None
    }
}

/// Recompute area-weighted smooth vertex normals from positions and triangle indices.
fn recompute_normals(positions: &[[f32; 3]], indices: &[u32]) -> Vec<[f32; 3]> {
    let mut accum = vec![[0.0f64; 3]; positions.len()];
    for tri in indices.as_chunks::<3>().0 {
        let (i0, i1, i2) = (tri[0] as usize, tri[1] as usize, tri[2] as usize);
        if i0 >= positions.len() || i1 >= positions.len() || i2 >= positions.len() {
            continue;
        }
        let a = positions[i0];
        let b = positions[i1];
        let c = positions[i2];
        let ux = (b[0] - a[0]) as f64;
        let uy = (b[1] - a[1]) as f64;
        let uz = (b[2] - a[2]) as f64;
        let vx = (c[0] - a[0]) as f64;
        let vy = (c[1] - a[1]) as f64;
        let vz = (c[2] - a[2]) as f64;
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        if nx.is_finite() && ny.is_finite() && nz.is_finite() {
            for &idx in &[i0, i1, i2] {
                accum[idx][0] += nx;
                accum[idx][1] += ny;
                accum[idx][2] += nz;
            }
        }
    }
    accum
        .into_iter()
        .map(|a| {
            let len = (a[0] * a[0] + a[1] * a[1] + a[2] * a[2]).sqrt();
            if len.is_finite() && len > 1e-12 {
                [(a[0] / len) as f32, (a[1] / len) as f32, (a[2] / len) as f32]
            } else {
                [0.0, 1.0, 0.0]
            }
        })
        .collect()
}

fn pad_to_4(buf: &mut Vec<u8>, byte: u8) {
    let rem = buf.len() % 4;
    if rem != 0 {
        buf.resize(buf.len() + (4 - rem), byte);
    }
}

/// Encode a slice of [`GlbMesh`]es into a glTF 2.0 binary (`.glb`) buffer.
pub fn export_glb(meshes: &[GlbMesh], opts: GlbOptions) -> Result<Vec<u8>, String> {
    if meshes.is_empty() {
        return Err("no meshes to export".into());
    }

    let scale = if opts.scale_to_meters { 0.001f32 } else { 1.0f32 };
    let mut bin: Vec<u8> = Vec::new();
    let mut buffer_views: Vec<Value> = Vec::new();
    let mut accessors: Vec<Value> = Vec::new();
    let mut materials: Vec<Value> = Vec::new();
    let mut gltf_meshes: Vec<Value> = Vec::new();
    let mut nodes: Vec<Value> = Vec::new();
    let mut root_node_indices: Vec<usize> = Vec::new();

    for (mesh_idx, m) in meshes.iter().enumerate() {
        if m.positions.is_empty() || m.indices.len() < 3 {
            continue;
        }
        if m.indices.len() % 3 != 0 {
            return Err(format!(
                "mesh `{}` has {} indices (must be a multiple of 3)",
                m.name,
                m.indices.len()
            ));
        }
        let vert_count = m.positions.len();
        if let Some(&bad) = m.indices.iter().find(|&&idx| (idx as usize) >= vert_count) {
            return Err(format!(
                "mesh `{}` has out-of-bounds vertex index {bad} (vertex count {vert_count})",
                m.name
            ));
        }

        // Transform and scale positions; compute exact accessor min/max bounds.
        let mut pos_out: Vec<[f32; 3]> = Vec::with_capacity(vert_count);
        let mut min_b = [f32::INFINITY; 3];
        let mut max_b = [f32::NEG_INFINITY; 3];
        for &p in &m.positions {
            let t = transform_vec(
                [sanitize_f32(p[0]), sanitize_f32(p[1]), sanitize_f32(p[2])],
                opts.convert_z_up_to_y_up,
            );
            let s = [t[0] * scale, t[1] * scale, t[2] * scale];
            for k in 0..3 {
                if s[k] < min_b[k] {
                    min_b[k] = s[k];
                }
                if s[k] > max_b[k] {
                    max_b[k] = s[k];
                }
            }
            pos_out.push(s);
        }

        // Validate or recompute normals.
        let need_normals = m.normals.len() != vert_count
            || m.normals
                .iter()
                .all(|n| (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]) < 1e-12);
        let nrm_out: Vec<[f32; 3]> = if need_normals {
            recompute_normals(&pos_out, &m.indices)
        } else {
            let fallback = recompute_normals(&pos_out, &m.indices);
            m.normals
                .iter()
                .enumerate()
                .map(|(i, &n)| {
                    let t = transform_vec(n, opts.convert_z_up_to_y_up);
                    normalize3(t).unwrap_or(fallback[i])
                })
                .collect()
        };

        // 1. POSITION bufferView + accessor
        pad_to_4(&mut bin, 0);
        let pos_offset = bin.len();
        for p in &pos_out {
            bin.extend_from_slice(&p[0].to_le_bytes());
            bin.extend_from_slice(&p[1].to_le_bytes());
            bin.extend_from_slice(&p[2].to_le_bytes());
        }
        let pos_len = bin.len() - pos_offset;
        let pos_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 0,
            "byteOffset": pos_offset,
            "byteLength": pos_len,
            "target": TARGET_ARRAY_BUFFER
        }));
        let pos_acc = accessors.len();
        accessors.push(json!({
            "bufferView": pos_bv,
            "componentType": COMPONENT_FLOAT,
            "count": vert_count,
            "type": "VEC3",
            "min": [min_b[0], min_b[1], min_b[2]],
            "max": [max_b[0], max_b[1], max_b[2]]
        }));

        // 2. NORMAL bufferView + accessor
        pad_to_4(&mut bin, 0);
        let nrm_offset = bin.len();
        for n in &nrm_out {
            bin.extend_from_slice(&n[0].to_le_bytes());
            bin.extend_from_slice(&n[1].to_le_bytes());
            bin.extend_from_slice(&n[2].to_le_bytes());
        }
        let nrm_len = bin.len() - nrm_offset;
        let nrm_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 0,
            "byteOffset": nrm_offset,
            "byteLength": nrm_len,
            "target": TARGET_ARRAY_BUFFER
        }));
        let nrm_acc = accessors.len();
        accessors.push(json!({
            "bufferView": nrm_bv,
            "componentType": COMPONENT_FLOAT,
            "count": vert_count,
            "type": "VEC3"
        }));

        // 3. INDICES bufferView + accessor
        pad_to_4(&mut bin, 0);
        let idx_offset = bin.len();
        let mut idx_min = u32::MAX;
        let mut idx_max = 0u32;
        for &idx in &m.indices {
            idx_min = idx_min.min(idx);
            idx_max = idx_max.max(idx);
            bin.extend_from_slice(&idx.to_le_bytes());
        }
        let idx_len = bin.len() - idx_offset;
        let idx_bv = buffer_views.len();
        buffer_views.push(json!({
            "buffer": 0,
            "byteOffset": idx_offset,
            "byteLength": idx_len,
            "target": TARGET_ELEMENT_ARRAY_BUFFER
        }));
        let idx_acc = accessors.len();
        accessors.push(json!({
            "bufferView": idx_bv,
            "componentType": COMPONENT_UNSIGNED_INT,
            "count": m.indices.len(),
            "type": "SCALAR",
            "min": [idx_min],
            "max": [idx_max]
        }));

        // 4. PBR metallicRoughness material
        let mat_idx = materials.len();
        let c = [
            m.base_color[0].clamp(0.0, 1.0),
            m.base_color[1].clamp(0.0, 1.0),
            m.base_color[2].clamp(0.0, 1.0),
            m.base_color[3].clamp(0.0, 1.0),
        ];
        let metallic = m.metallic.clamp(0.0, 1.0);
        let roughness = m.roughness.clamp(0.0, 1.0);
        let name = if m.name.trim().is_empty() {
            format!("Part_{}", mesh_idx + 1)
        } else {
            m.name.clone()
        };
        let mut mat = json!({
            "name": format!("{name}_mat"),
            "doubleSided": true,
            "pbrMetallicRoughness": {
                "baseColorFactor": [c[0], c[1], c[2], c[3]],
                "metallicFactor": metallic,
                "roughnessFactor": roughness
            }
        });
        if c[3] < 0.999 {
            mat["alphaMode"] = json!("BLEND");
        }
        materials.push(mat);

        // 5. Mesh & Node
        let gltf_mesh_idx = gltf_meshes.len();
        gltf_meshes.push(json!({
            "name": name,
            "primitives": [{
                "attributes": {
                    "POSITION": pos_acc,
                    "NORMAL": nrm_acc
                },
                "indices": idx_acc,
                "material": mat_idx,
                "mode": 4
            }]
        }));
        let node_idx = nodes.len();
        nodes.push(json!({
            "name": name,
            "mesh": gltf_mesh_idx
        }));
        root_node_indices.push(node_idx);
    }

    if gltf_meshes.is_empty() {
        return Err("no non-empty triangle meshes to export".into());
    }

    pad_to_4(&mut bin, 0);
    let bin_byte_len = bin.len();

    let gltf_json = json!({
        "asset": {
            "version": "2.0",
            "generator": "GraphiCAD glTF 2.0 Exporter"
        },
        "scene": 0,
        "scenes": [{
            "name": "Scene",
            "nodes": root_node_indices
        }],
        "nodes": nodes,
        "meshes": gltf_meshes,
        "materials": materials,
        "accessors": accessors,
        "bufferViews": buffer_views,
        "buffers": [{
            "byteLength": bin_byte_len
        }]
    });

    let mut json_bytes =
        serde_json::to_vec(&gltf_json).map_err(|e| format!("failed to encode glTF JSON: {e}"))?;
    pad_to_4(&mut json_bytes, b' ');

    let total_len_usize = 12 + 8 + json_bytes.len() + 8 + bin.len();
    let total_len = u32::try_from(total_len_usize)
        .map_err(|_| "GLB output exceeds 4 GiB container limit".to_string())?;
    let json_len = u32::try_from(json_bytes.len())
        .map_err(|_| "GLB JSON chunk exceeds 4 GiB limit".to_string())?;
    let bin_len =
        u32::try_from(bin.len()).map_err(|_| "GLB BIN chunk exceeds 4 GiB limit".to_string())?;

    let mut out = Vec::with_capacity(total_len_usize);
    // 12-byte GLB header
    out.extend_from_slice(&GLB_MAGIC);
    out.extend_from_slice(&GLB_VERSION.to_le_bytes());
    out.extend_from_slice(&total_len.to_le_bytes());
    // JSON chunk header + payload
    out.extend_from_slice(&json_len.to_le_bytes());
    out.extend_from_slice(&CHUNK_TYPE_JSON.to_le_bytes());
    out.extend_from_slice(&json_bytes);
    // BIN chunk header + payload
    out.extend_from_slice(&bin_len.to_le_bytes());
    out.extend_from_slice(&CHUNK_TYPE_BIN.to_le_bytes());
    out.extend_from_slice(&bin);

    Ok(out)
}

/// Export regenerated B-rep bodies from a [`Regen`] output to a `.glb` byte buffer.
///
/// `appearances` maps body id or body name to linear/sRGB RGBA `[r, g, b, a]` in `0..=1`.
pub fn export_regen_glb(
    regen: &RegenOutput,
    scale_to_meters: bool,
    appearances: &BTreeMap<String, [f32; 4]>,
) -> Result<Vec<u8>, String> {
    let opts = GlbOptions {
        scale_to_meters,
        ..GlbOptions::default()
    };
    export_regen_glb_with(regen, None, appearances, opts)
}

/// Export regenerated B-rep bodies (optionally filtered to `body_id`) with full [`GlbOptions`].
pub fn export_regen_glb_with(
    regen: &RegenOutput,
    body_id: Option<&str>,
    appearances: &BTreeMap<String, [f32; 4]>,
    opts: GlbOptions,
) -> Result<Vec<u8>, String> {
    let mut meshes = Vec::new();
    for body in &regen.bodies {
        if let Some(target_id) = body_id {
            if body.id != target_id {
                continue;
            }
        }
        let occt_mesh = body
            .shape
            .mesh(opts.linear_deflection, opts.angular_deflection)
            .map_err(|e| format!("failed to tessellate body `{}`: {e}", body.name))?;
        if occt_mesh.positions.len() < 9 || occt_mesh.indices.len() < 3 {
            continue;
        }
        let positions: Vec<[f32; 3]> = occt_mesh.positions.as_chunks::<3>().0.to_vec();
        let normals: Vec<[f32; 3]> = occt_mesh.normals.as_chunks::<3>().0.to_vec();
        let color = appearances
            .get(&body.id)
            .or_else(|| appearances.get(&body.name))
            .copied()
            .or_else(|| body.color.map(|rgb| [rgb[0], rgb[1], rgb[2], 1.0]))
            .unwrap_or(DEFAULT_BASE_COLOR);
        meshes.push(GlbMesh::new(
            if body.name.trim().is_empty() {
                body.id.clone()
            } else {
                body.name.clone()
            },
            positions,
            normals,
            occt_mesh.indices,
            color,
        ));
    }
    if meshes.is_empty() {
        return Err(body_id
            .map(|id| format!("no body `{id}` to export as GLB"))
            .unwrap_or_else(|| "no geometry to export as GLB".into()));
    }
    export_glb(&meshes, opts)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn unit_tetrahedron() -> GlbMesh {
        GlbMesh {
            name: "Tetra".into(),
            positions: vec![
                [0.0, 0.0, 0.0],
                [100.0, 0.0, 0.0],
                [0.0, 200.0, 0.0],
                [0.0, 0.0, 300.0],
            ],
            normals: Vec::new(), // force recomputation
            indices: vec![0, 2, 1, 0, 1, 3, 1, 2, 3, 2, 0, 3],
            base_color: [0.2, 0.5, 0.8, 1.0],
            metallic: 0.3,
            roughness: 0.6,
        }
    }

    fn parse_glb_chunks(bytes: &[u8]) -> (u32, u32, Value, Vec<u8>) {
        assert!(bytes.len() >= 28, "GLB too short: {}", bytes.len());
        assert_eq!(&bytes[0..4], &GLB_MAGIC);
        let version = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
        let total_len = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
        assert_eq!(total_len as usize, bytes.len());

        let json_len = u32::from_le_bytes(bytes[12..16].try_into().unwrap()) as usize;
        let json_type = u32::from_le_bytes(bytes[16..20].try_into().unwrap());
        assert_eq!(json_type, CHUNK_TYPE_JSON);
        assert_eq!(json_len % 4, 0, "JSON chunk must be 4-byte aligned");
        let json_slice = &bytes[20..20 + json_len];
        let json_val: Value = serde_json::from_slice(json_slice).expect("valid glTF JSON");

        let bin_hdr = 20 + json_len;
        let bin_len = u32::from_le_bytes(bytes[bin_hdr..bin_hdr + 4].try_into().unwrap()) as usize;
        let bin_type = u32::from_le_bytes(bytes[bin_hdr + 4..bin_hdr + 8].try_into().unwrap());
        assert_eq!(bin_type, CHUNK_TYPE_BIN);
        assert_eq!(bin_len % 4, 0, "BIN chunk must be 4-byte aligned");
        let bin_slice = bytes[bin_hdr + 8..bin_hdr + 8 + bin_len].to_vec();
        assert_eq!(bin_hdr + 8 + bin_len, bytes.len());

        (version, total_len, json_val, bin_slice)
    }

    #[test]
    fn glb_header_chunks_bounds_and_y_up_scaling() {
        let mesh = unit_tetrahedron();
        let bytes = export_glb(&[mesh], GlbOptions::default()).expect("export_glb");
        let (version, total_len, json_val, bin) = parse_glb_chunks(&bytes);
        assert_eq!(version, 2);
        assert_eq!(total_len as usize, bytes.len());
        assert_eq!(json_val["asset"]["version"], "2.0");
        assert_eq!(json_val["buffers"][0]["byteLength"], bin.len());

        // Check POSITION accessor bounds after (x, y, z) -> (x, z, -y) * 0.001:
        // (0,0,0) -> (0,0,0)
        // (100,0,0) -> (0.1,0,0)
        // (0,200,0) -> (0,0,-0.2)
        // (0,0,300) -> (0,0.3,0)
        let pos_acc = &json_val["accessors"][0];
        let min = pos_acc["min"].as_array().unwrap();
        let max = pos_acc["max"].as_array().unwrap();
        assert!((min[0].as_f64().unwrap() - 0.0).abs() < 1e-6);
        assert!((min[1].as_f64().unwrap() - 0.0).abs() < 1e-6);
        assert!((min[2].as_f64().unwrap() + 0.2).abs() < 1e-6);
        assert!((max[0].as_f64().unwrap() - 0.1).abs() < 1e-6);
        assert!((max[1].as_f64().unwrap() - 0.3).abs() < 1e-6);
        assert!((max[2].as_f64().unwrap() - 0.0).abs() < 1e-6);

        // Verify recomputed normals are unit length.
        let nrm_bv = &json_val["bufferViews"][1];
        let nrm_off = nrm_bv["byteOffset"].as_u64().unwrap() as usize;
        let nrm_len = nrm_bv["byteLength"].as_u64().unwrap() as usize;
        assert_eq!(nrm_len, 4 * 12);
        for v in 0..4 {
            let base = nrm_off + v * 12;
            let nx = f32::from_le_bytes(bin[base..base + 4].try_into().unwrap());
            let ny = f32::from_le_bytes(bin[base + 4..base + 8].try_into().unwrap());
            let nz = f32::from_le_bytes(bin[base + 8..base + 12].try_into().unwrap());
            let len = (nx * nx + ny * ny + nz * nz).sqrt();
            assert!((len - 1.0).abs() < 1e-4, "normal {v} len = {len}");
        }
    }

    #[test]
    fn glb_preserves_z_up_and_mm_when_disabled_and_handles_blend_alpha() {
        let mut m1 = unit_tetrahedron();
        m1.name = "GlassCover".into();
        m1.base_color = [0.9, 0.95, 1.0, 0.35];
        let mut m2 = unit_tetrahedron();
        m2.name = "Bracket".into();
        m2.base_color = [0.8, 0.2, 0.1, 1.0];

        let opts = GlbOptions {
            scale_to_meters: false,
            convert_z_up_to_y_up: false,
            ..GlbOptions::default()
        };
        let bytes = export_glb(&[m1, m2], opts).expect("multi-mesh glb");
        let (_, _, json_val, _) = parse_glb_chunks(&bytes);

        assert_eq!(json_val["meshes"].as_array().unwrap().len(), 2);
        assert_eq!(json_val["nodes"].as_array().unwrap().len(), 2);
        assert_eq!(json_val["materials"][0]["alphaMode"], "BLEND");
        assert!(json_val["materials"][1].get("alphaMode").is_none());

        let max = json_val["accessors"][0]["max"].as_array().unwrap();
        assert!((max[0].as_f64().unwrap() - 100.0).abs() < 1e-4);
        assert!((max[1].as_f64().unwrap() - 200.0).abs() < 1e-4);
        assert!((max[2].as_f64().unwrap() - 300.0).abs() < 1e-4);
    }

    #[test]
    fn glb_rejects_empty_or_invalid_indices() {
        assert!(export_glb(&[], GlbOptions::default()).is_err());
        let mut bad = unit_tetrahedron();
        bad.indices = vec![0, 1, 99];
        assert!(export_glb(&[bad], GlbOptions::default()).is_err());
    }
}
