//! Shaded drawing views: the model's faces rendered in their part colours
//! with a z-buffer, as a PNG laid under the view's hidden-line edges (the
//! coloured isometric of a part drawing, SolidWorks' "shaded with edges").
//!
//! A raster rather than filled polygons: painter's sorting of thousands of
//! triangles gets overlaps wrong on ordinary parts, and a z-buffer is exact
//! and keeps exported files a bounded size. The edges stay vector lines on
//! top, so the view still prints crisply.

use base64::Engine;
use gc_drawing::{ShadeImage, ViewFrame};
use gc_occt::Shape;
use std::io::Write;

type V3 = [f64; 3];

/// The app's default part look ("cad-satin"), for parts with no colour or material.
pub const DEFAULT_RGB: [u8; 3] = [0x98, 0xa2, 0xae];

/// The longer side of the picture, in output pixels.
const TARGET_PX: f64 = 1400.0;
/// Supersampling per axis, for smooth silhouettes.
const SS: usize = 2;
/// Hard ceiling on triangles across the whole view (after adaptive coarser re-meshing).
const MAX_TRIANGLES: usize = 8_000_000;
/// Above this per-body triangle count, re-mesh fresh at coarser drawing deflection
/// so a fine kept triangulation never stalls shading or blows the budget.
const SOFT_BODY_TRIANGLES: usize = 200_000;
/// Soft total triangle target before switching remaining bodies to coarser fresh meshing.
const SOFT_TOTAL_TRIANGLES: usize = 600_000;

/// One solid to shade, with its RGB colour and opacity (`0.0` hidden .. `1.0` opaque).
#[derive(Clone, Copy)]
pub struct ShadeBody<'a> {
    pub shape: &'a Shape,
    pub color: [u8; 3],
    pub opacity: f32,
}

/// Optional shading tweaks (e.g. section cut planes whose cap faces shade
/// flatter and lighter so black hatch lines remain crisp on top).
#[derive(Default)]
pub struct ShadeOptions<'a> {
    /// `(point, unit_normal)` of cutting planes for section views.
    pub section_planes: &'a [(V3, V3)],
}

/// Material base colours, as the app's material presets draw them
/// (packages/ai-core/src/materialPresets.ts).
pub fn material_rgb(name: &str) -> Option<[u8; 3]> {
    let hex: u32 = match name {
        "Steel" => 0xb9bcbf,
        "Stainless steel 304" => 0xc4c6c8,
        "Aluminium 6061" => 0xd4d8dc,
        "Brass" => 0xd8b46a,
        "Copper" => 0xe3a181,
        "Titanium Ti-6Al-4V" => 0xb8b1a8,
        "ABS" => 0xe9e6dd,
        "PLA" => 0x3f7fd0,
        "PETG" => 0x2f6f8f,
        "Nylon PA12" => 0xdcdad4,
        "Polycarbonate" => 0xe8f0f5,
        "Acetal (POM)" => 0xf1efe9,
        "Wood (oak)" => 0xb08a5a,
        "TPU 95A" => 0x26272a,
        "Anodised aluminium" => 0x45484d,
        "FR-4 (PCB)" => 0x1d6b3c,
        "Carbon fibre" => 0x1c1d20,
        _ => return None,
    };
    Some([(hex >> 16) as u8, (hex >> 8) as u8, hex as u8])
}

/// A part's colour in the app's order: its own colour, else its material's,
/// else the body's (an import or OpenSCAD colour), else the default look.
pub fn part_rgb(props: Option<&serde_json::Value>, body_color: Option<[f32; 3]>) -> [u8; 3] {
    let unit = |v: f64| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    if let Some(c) = props
        .and_then(|p| p.get("color"))
        .and_then(|c| c.as_array())
        .filter(|c| c.len() >= 3)
    {
        let v: Vec<f64> = c.iter().take(3).filter_map(|x| x.as_f64()).collect();
        if v.len() == 3 {
            return [unit(v[0]), unit(v[1]), unit(v[2])];
        }
    }
    if let Some(rgb) = props
        .and_then(|p| p.get("material"))
        .and_then(|m| m.as_str())
        .and_then(material_rgb)
    {
        return rgb;
    }
    if let Some(c) = body_color {
        return [unit(c[0] as f64), unit(c[1] as f64), unit(c[2] as f64)];
    }
    DEFAULT_RGB
}

/// A part's display opacity from its `parts` collection entry (`appearance.opacity`),
/// defaulting to `1.0` (opaque).
pub fn part_opacity(props: Option<&serde_json::Value>) -> f32 {
    props
        .and_then(|p| p.get("appearance"))
        .and_then(|a| a.get("opacity"))
        .and_then(|o| o.as_f64())
        .filter(|o| o.is_finite())
        .map_or(1.0, |o| o.clamp(0.0, 1.0) as f32)
}

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn norm(a: V3) -> V3 {
    let l = dot(a, a).sqrt();
    if l > 0.0 {
        [a[0] / l, a[1] / l, a[2] / l]
    } else {
        a
    }
}
fn lin(a: V3, x: f64, b: V3, y: f64, c: V3, z: f64) -> V3 {
    [
        a[0] * x + b[0] * y + c[0] * z,
        a[1] * x + b[1] * y + c[1] * z,
        a[2] * x + b[2] * y + c[2] * z,
    ]
}

#[derive(Clone, Copy)]
struct Vert {
    /// Supersampled pixel coordinates (x right, y down) and depth toward the viewer.
    x: f64,
    y: f64,
    z: f64,
    rgb: [f64; 3],
}

/// Renders opaque `bodies` (each with its colour) seen along `frame`, in the
/// view-local coordinates whose origin is `origin`. `size` is the model's
/// bounding-box diagonal, which sets the tessellation. None when nothing
/// could be meshed or the model is too big to picture.
pub fn render(
    bodies: &[(&Shape, [u8; 3])],
    frame: &ViewFrame,
    origin: V3,
    size: f64,
) -> Option<ShadeImage> {
    let list: Vec<ShadeBody<'_>> = bodies
        .iter()
        .map(|&(shape, color)| ShadeBody {
            shape,
            color,
            opacity: 1.0,
        })
        .collect();
    render_bodies(&list, frame, origin, size, &ShadeOptions::default())
}

/// Renders `bodies` (supporting per-body opacity and optional section cap
/// shading) seen along `frame`, in view-local coordinates about `origin`.
pub fn render_bodies(
    bodies: &[ShadeBody<'_>],
    frame: &ViewFrame,
    origin: V3,
    size: f64,
    options: &ShadeOptions<'_>,
) -> Option<ShadeImage> {
    let size = if size.is_finite() && size > 1e-6 {
        size
    } else {
        1.0
    };
    let total_faces: usize = bodies
        .iter()
        .filter(|b| b.opacity > 0.0)
        .map(|b| b.shape.count(gc_occt::TopoKind::Face))
        .sum();
    // Adaptive deflection: complex high-face-count shapes (e.g. 24-blade rotors
    // or large assemblies) shade cleanly and fast at drawing-pixel scale.
    let (linear, angular): (f64, f64) = if total_faces > 500 {
        ((size / 300.0).clamp(0.05, 6.0), 0.5)
    } else if total_faces > 150 {
        ((size / 400.0).clamp(0.02, 4.0), 0.4)
    } else {
        ((size * 0.0015).clamp(0.002, 2.0), 0.3)
    };
    let coarse_linear = (size / 350.0).max(linear * 2.0).clamp(0.05, 8.0);
    let coarse_angular = angular.max(0.48);
    let ultra_linear = (size / 150.0).max(coarse_linear * 2.0).clamp(0.15, 16.0);

    let right = frame.right();
    let up = frame.up;
    let toward = frame.toward();
    // Key light from the upper left in front, as product pictures are lit.
    let light = norm(lin(right, -0.45, up, 0.6, toward, 0.66));
    let half = norm(lin(light, 1.0, toward, 1.0, [0.0; 3], 0.0));
    let plane_tol = (size * 1e-4).max(1e-2);

    struct Tri {
        p: [[f64; 3]; 3],
        rgb: [[f64; 3]; 3],
    }
    struct TransTri {
        p: [[f64; 3]; 3],
        rgb: [[f64; 3]; 3],
        alpha: f64,
        z_avg: f64,
    }
    let mut opaque_tris: Vec<Tri> = Vec::new();
    let mut trans_tris: Vec<TransTri> = Vec::new();
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);

    for body in bodies {
        let opacity = body.opacity.clamp(0.0, 1.0);
        if opacity <= 0.0 {
            continue;
        }
        let cur_total = opaque_tris.len() + trans_tris.len();
        let mesh = match body.shape.mesh_keep(linear, angular) {
            Ok(m) => {
                let n = m.indices.len() / 3;
                if n > SOFT_BODY_TRIANGLES || cur_total + n > SOFT_TOTAL_TRIANGLES {
                    let remeshed = body
                        .shape
                        .mesh_fresh(coarse_linear, coarse_angular)
                        .ok()
                        .filter(|c| c.indices.len() < m.indices.len())
                        .unwrap_or(m);
                    let n2 = remeshed.indices.len() / 3;
                    if cur_total + n2 > MAX_TRIANGLES / 2 {
                        body.shape
                            .mesh_fresh(ultra_linear, 0.7)
                            .ok()
                            .filter(|c| c.indices.len() < remeshed.indices.len())
                            .unwrap_or(remeshed)
                    } else {
                        remeshed
                    }
                } else {
                    m
                }
            }
            Err(_) => match body.shape.mesh_fresh(coarse_linear, coarse_angular) {
                Ok(m) => m,
                Err(_) => continue,
            },
        };
        if cur_total + mesh.indices.len() / 3 > MAX_TRIANGLES {
            return None;
        }
        let at = |i: u32| -> (V3, V3) {
            let k = i as usize * 3;
            let p = [
                mesh.positions[k] as f64,
                mesh.positions[k + 1] as f64,
                mesh.positions[k + 2] as f64,
            ];
            let n = [
                mesh.normals[k] as f64,
                mesh.normals[k + 1] as f64,
                mesh.normals[k + 2] as f64,
            ];
            (p, n)
        };
        let base = [
            body.color[0] as f64,
            body.color[1] as f64,
            body.color[2] as f64,
        ];
        let translucent = opacity < 0.99;
        let cap_rgb = [
            (base[0] * 0.58 + 255.0 * 0.42).min(255.0),
            (base[1] * 0.58 + 255.0 * 0.42).min(255.0),
            (base[2] * 0.58 + 255.0 * 0.42).min(255.0),
        ];
        for t in mesh.indices.as_chunks::<3>().0 {
            let (p0, n0) = at(t[0]);
            let (p1, n1) = at(t[1]);
            let (p2, n2) = at(t[2]);
            let pts_w = [p0, p1, p2];
            if !pts_w.iter().flatten().all(|v| v.is_finite()) {
                continue;
            }
            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let tn_raw = cross(e1, e2);
            let tn_len = dot(tn_raw, tn_raw).sqrt();
            let tn = if tn_len > 1e-18 {
                [tn_raw[0] / tn_len, tn_raw[1] / tn_len, tn_raw[2] / tn_len]
            } else {
                toward
            };
            let is_cap = !options.section_planes.is_empty()
                && options.section_planes.iter().any(|&(pp, pn)| {
                    let on_plane = pts_w.iter().all(|pw| {
                        let d = [pw[0] - pp[0], pw[1] - pp[1], pw[2] - pp[2]];
                        dot(d, pn).abs() <= plane_tol
                    });
                    on_plane && dot(tn, pn).abs() > 0.98
                });
            let ns_w = [n0, n1, n2];
            let mut p = [[0.0; 3]; 3];
            let mut rgb = [[0.0; 3]; 3];
            for k in 0..3 {
                let pt = pts_w[k];
                let d = [pt[0] - origin[0], pt[1] - origin[1], pt[2] - origin[2]];
                let (x, y, z) = (dot(d, right), dot(d, up), dot(d, toward));
                lo = [lo[0].min(x), lo[1].min(y)];
                hi = [hi[0].max(x), hi[1].max(y)];
                p[k] = [x, y, z];
                if is_cap {
                    rgb[k] = cap_rgb;
                    continue;
                }
                let mut n = ns_w[k];
                if !n.iter().all(|v| v.is_finite()) || dot(n, n) < 1e-18 {
                    n = tn;
                } else {
                    n = norm(n);
                }
                // A face seen from behind (inside of a thin wall, a reversed face) is lit as its front.
                if dot(n, toward) < 0.0 {
                    n = [-n[0], -n[1], -n[2]];
                }
                let diffuse = dot(n, light).max(0.0);
                if translucent {
                    // Clean glass look: slightly brighter specular + subtle rim so
                    // internal opaque parts read clearly through translucent housings.
                    let spec = dot(n, half).max(0.0).powi(24) * 0.35;
                    let rim = (1.0 - dot(n, toward).abs()).powi(2) * 0.14;
                    let f = 0.52 + 0.48 * diffuse;
                    rgb[k] = [
                        (base[0] * f + 255.0 * (spec + rim)).min(255.0),
                        (base[1] * f + 255.0 * (spec + rim)).min(255.0),
                        (base[2] * f + 255.0 * (spec + rim)).min(255.0),
                    ];
                } else {
                    let spec = dot(n, half).max(0.0).powi(32) * 0.22;
                    let f = 0.42 + 0.58 * diffuse;
                    rgb[k] = [
                        (base[0] * f + 255.0 * spec).min(255.0),
                        (base[1] * f + 255.0 * spec).min(255.0),
                        (base[2] * f + 255.0 * spec).min(255.0),
                    ];
                }
            }
            if translucent {
                let z_avg = (p[0][2] + p[1][2] + p[2][2]) / 3.0;
                trans_tris.push(TransTri {
                    p,
                    rgb,
                    alpha: opacity as f64,
                    z_avg,
                });
            } else {
                opaque_tris.push(Tri { p, rgb });
            }
        }
    }
    // NaN bounds fail `>` too, so a degenerate mesh is refused here.
    if (opaque_tris.is_empty() && trans_tris.is_empty())
        || hi[0].partial_cmp(&lo[0]) != Some(std::cmp::Ordering::Greater)
        || hi[1].partial_cmp(&lo[1]) != Some(std::cmp::Ordering::Greater)
    {
        return None;
    }
    let px = ((hi[0] - lo[0]).max(hi[1] - lo[1]) / TARGET_PX).max(1e-3);
    // One pixel of margin so silhouettes are not cut by the image edge.
    let lo = [lo[0] - px, lo[1] - px];
    let hi = [hi[0] + px, hi[1] + px];
    let w = ((hi[0] - lo[0]) / px).ceil() as usize;
    let h = ((hi[1] - lo[1]) / px).ceil() as usize;
    let (sw, sh) = (w * SS, h * SS);
    let sp = px / SS as f64;
    let mut zbuf = vec![f64::NEG_INFINITY; sw * sh];
    let mut cbuf = vec![[255.0f64; 3]; sw * sh];
    for t in &opaque_tris {
        let v = [0, 1, 2].map(|k| Vert {
            x: (t.p[k][0] - lo[0]) / sp,
            y: (hi[1] - t.p[k][1]) / sp,
            z: t.p[k][2],
            rgb: t.rgb[k],
        });
        raster(&v, sw, sh, &mut zbuf, &mut cbuf);
    }
    if !trans_tris.is_empty() {
        // Back-to-front painter order: nearer is larger z, so sort ascending by z_avg.
        trans_tris.sort_by(|a, b| a.z_avg.total_cmp(&b.z_avg));
        for t in &trans_tris {
            let mut v = [0, 1, 2].map(|k| Vert {
                x: (t.p[k][0] - lo[0]) / sp,
                y: (hi[1] - t.p[k][1]) / sp,
                z: t.p[k][2],
                rgb: t.rgb[k],
            });
            raster_blend(&mut v, t.alpha, sw, sh, &zbuf, &mut cbuf);
        }
    }
    // Box-filter the supersamples down to output pixels.
    let mut rows = vec![0u8; h * (1 + w * 3)];
    let n = (SS * SS) as f64;
    for y in 0..h {
        let row = &mut rows[y * (1 + w * 3)..(y + 1) * (1 + w * 3)];
        row[0] = 0; // PNG filter: none
        for x in 0..w {
            let mut acc = [0.0; 3];
            for dy in 0..SS {
                for dx in 0..SS {
                    let c = cbuf[(y * SS + dy) * sw + x * SS + dx];
                    acc[0] += c[0];
                    acc[1] += c[1];
                    acc[2] += c[2];
                }
            }
            for k in 0..3 {
                row[1 + x * 3 + k] = (acc[k] / n).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    let png = encode_png(w as u32, h as u32, &rows)?;
    Some(ShadeImage {
        min: [lo[0], hi[1] - h as f64 * px],
        max: [lo[0] + w as f64 * px, hi[1]],
        png: base64::engine::general_purpose::STANDARD.encode(png),
    })
}

/// Renders a fixed-size, transparent-background isometric RGBA PNG thumbnail of
/// `bodies` (used for document cards on the Home dashboard when no browser
/// capture has been uploaded yet). Fits the silhouette with generous margin so
/// it floats cleanly over light and dark card backdrops alike.
pub fn render_thumbnail_png(
    bodies: &[ShadeBody<'_>],
    width: usize,
    height: usize,
) -> Option<Vec<u8>> {
    if width < 16 || height < 16 || bodies.is_empty() {
        return None;
    }
    let mut bb_min = [f64::INFINITY; 3];
    let mut bb_max = [f64::NEG_INFINITY; 3];
    for b in bodies {
        if b.opacity <= 0.0 {
            continue;
        }
        if let Ok(Some(bb)) = b.shape.bounding_box() {
            for k in 0..3 {
                bb_min[k] = bb_min[k].min(bb.min[k]);
                bb_max[k] = bb_max[k].max(bb.max[k]);
            }
        }
    }
    if !bb_min.iter().chain(bb_max.iter()).all(|v| v.is_finite()) {
        return None;
    }
    let origin = [
        0.5 * (bb_min[0] + bb_max[0]),
        0.5 * (bb_min[1] + bb_max[1]),
        0.5 * (bb_min[2] + bb_max[2]),
    ];
    let diag_v = [
        bb_max[0] - bb_min[0],
        bb_max[1] - bb_min[1],
        bb_max[2] - bb_min[2],
    ];
    let size = dot(diag_v, diag_v).sqrt();
    if !size.is_finite() || size <= 1e-6 {
        return None;
    }

    // Standard CAD front-right-top isometric view (Z up, eye at +X, -Y, +Z).
    let frame = ViewFrame::new([-1.0, 1.0, -0.8], [0.0, 0.0, 1.0]);
    let right = frame.right();
    let up = frame.up;
    let toward = frame.toward();
    let light = norm(lin(right, -0.45, up, 0.62, toward, 0.64));
    let half = norm(lin(light, 1.0, toward, 1.0, [0.0; 3], 0.0));

    let linear = (size / 260.0).clamp(0.02, 6.0);
    let angular = 0.45;
    let coarse_linear = (size / 140.0).max(linear * 2.0).clamp(0.05, 12.0);

    struct Tri {
        p: [[f64; 3]; 3],
        rgb: [[f64; 3]; 3],
    }
    struct TransTri {
        p: [[f64; 3]; 3],
        rgb: [[f64; 3]; 3],
        alpha: f64,
        z_avg: f64,
    }
    let mut opaque_tris: Vec<Tri> = Vec::new();
    let mut trans_tris: Vec<TransTri> = Vec::new();
    let (mut lo, mut hi) = ([f64::INFINITY; 2], [f64::NEG_INFINITY; 2]);

    for body in bodies {
        let opacity = body.opacity.clamp(0.0, 1.0);
        if opacity <= 0.0 {
            continue;
        }
        let cur_total = opaque_tris.len() + trans_tris.len();
        let mesh = match body.shape.mesh_keep(linear, angular) {
            Ok(m)
                if m.indices.len() / 3 <= 120_000 && cur_total + m.indices.len() / 3 <= 400_000 =>
            {
                m
            }
            Ok(m) => body
                .shape
                .mesh_fresh(coarse_linear, 0.6)
                .ok()
                .filter(|c| c.indices.len() < m.indices.len())
                .unwrap_or(m),
            Err(_) => match body.shape.mesh_fresh(coarse_linear, 0.6) {
                Ok(m) => m,
                Err(_) => continue,
            },
        };
        if cur_total + mesh.indices.len() / 3 > 2_000_000 {
            return None;
        }
        let at = |i: u32| -> (V3, V3) {
            let k = i as usize * 3;
            (
                [
                    mesh.positions[k] as f64,
                    mesh.positions[k + 1] as f64,
                    mesh.positions[k + 2] as f64,
                ],
                [
                    mesh.normals[k] as f64,
                    mesh.normals[k + 1] as f64,
                    mesh.normals[k + 2] as f64,
                ],
            )
        };
        let base = [
            body.color[0] as f64,
            body.color[1] as f64,
            body.color[2] as f64,
        ];
        let translucent = opacity < 0.99;
        for t in mesh.indices.as_chunks::<3>().0 {
            let (p0, n0) = at(t[0]);
            let (p1, n1) = at(t[1]);
            let (p2, n2) = at(t[2]);
            let pts_w = [p0, p1, p2];
            if !pts_w.iter().flatten().all(|v| v.is_finite()) {
                continue;
            }
            let e1 = [p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]];
            let e2 = [p2[0] - p0[0], p2[1] - p0[1], p2[2] - p0[2]];
            let tn_raw = cross(e1, e2);
            let tn_len = dot(tn_raw, tn_raw).sqrt();
            let tn = if tn_len > 1e-18 {
                [tn_raw[0] / tn_len, tn_raw[1] / tn_len, tn_raw[2] / tn_len]
            } else {
                toward
            };
            let ns_w = [n0, n1, n2];
            let mut p = [[0.0; 3]; 3];
            let mut rgb = [[0.0; 3]; 3];
            for k in 0..3 {
                let pt = pts_w[k];
                let d = [pt[0] - origin[0], pt[1] - origin[1], pt[2] - origin[2]];
                let (x, y, z) = (dot(d, right), dot(d, up), dot(d, toward));
                lo = [lo[0].min(x), lo[1].min(y)];
                hi = [hi[0].max(x), hi[1].max(y)];
                p[k] = [x, y, z];
                let mut n = ns_w[k];
                if !n.iter().all(|v| v.is_finite()) || dot(n, n) < 1e-18 {
                    n = tn;
                } else {
                    n = norm(n);
                }
                if dot(n, toward) < 0.0 {
                    n = [-n[0], -n[1], -n[2]];
                }
                let diffuse = dot(n, light).max(0.0);
                let rim = (1.0 - dot(n, toward).abs()).powi(2) * 0.10;
                let spec = dot(n, half).max(0.0).powi(28) * 0.24;
                let f = 0.42 + 0.58 * diffuse;
                rgb[k] = [
                    (base[0] * f + 255.0 * (spec + rim)).min(255.0),
                    (base[1] * f + 255.0 * (spec + rim)).min(255.0),
                    (base[2] * f + 255.0 * (spec + rim)).min(255.0),
                ];
            }
            if translucent {
                let z_avg = (p[0][2] + p[1][2] + p[2][2]) / 3.0;
                trans_tris.push(TransTri {
                    p,
                    rgb,
                    alpha: opacity as f64,
                    z_avg,
                });
            } else {
                opaque_tris.push(Tri { p, rgb });
            }
        }
    }

    if (opaque_tris.is_empty() && trans_tris.is_empty())
        || hi[0].partial_cmp(&lo[0]) != Some(std::cmp::Ordering::Greater)
        || hi[1].partial_cmp(&lo[1]) != Some(std::cmp::Ordering::Greater)
    {
        return None;
    }

    // Fit silhouette inside (width, height) with 14% padding on every side.
    let span_x = hi[0] - lo[0];
    let span_y = hi[1] - lo[1];
    let usable_w = width as f64 * 0.72;
    let usable_h = height as f64 * 0.72;
    let px = (span_x / usable_w).max(span_y / usable_h).max(1e-5);
    let cx = 0.5 * (lo[0] + hi[0]);
    let cy = 0.5 * (lo[1] + hi[1]);
    let view_lo_x = cx - 0.5 * width as f64 * px;
    let view_hi_y = cy + 0.5 * height as f64 * px;

    let (sw, sh) = (width * SS, height * SS);
    let sp = px / SS as f64;
    let mut zbuf = vec![f64::NEG_INFINITY; sw * sh];
    let mut cbuf = vec![[0.0f64; 3]; sw * sh];
    let mut abuf = vec![0.0f64; sw * sh];

    for t in &opaque_tris {
        let v = [0, 1, 2].map(|k| Vert {
            x: (t.p[k][0] - view_lo_x) / sp,
            y: (view_hi_y - t.p[k][1]) / sp,
            z: t.p[k][2],
            rgb: t.rgb[k],
        });
        raster(&v, sw, sh, &mut zbuf, &mut cbuf);
    }
    for i in 0..(sw * sh) {
        if zbuf[i] > f64::NEG_INFINITY {
            abuf[i] = 1.0;
        }
    }
    if !trans_tris.is_empty() {
        trans_tris.sort_by(|a, b| a.z_avg.total_cmp(&b.z_avg));
        for t in &trans_tris {
            let mut v = [0, 1, 2].map(|k| Vert {
                x: (t.p[k][0] - view_lo_x) / sp,
                y: (view_hi_y - t.p[k][1]) / sp,
                z: t.p[k][2],
                rgb: t.rgb[k],
            });
            raster_blend_rgba(&mut v, t.alpha, sw, sh, &zbuf, &mut cbuf, &mut abuf);
        }
    }

    // Box-filter supersamples down to premultiplied -> straight 8-bit RGBA PNG rows.
    let mut rows = vec![0u8; height * (1 + width * 4)];
    let n = (SS * SS) as f64;
    for y in 0..height {
        let row = &mut rows[y * (1 + width * 4)..(y + 1) * (1 + width * 4)];
        row[0] = 0; // PNG filter: none
        for x in 0..width {
            let mut acc_rgb = [0.0; 3];
            let mut acc_a = 0.0;
            for dy in 0..SS {
                for dx in 0..SS {
                    let idx = (y * SS + dy) * sw + x * SS + dx;
                    let a = abuf[idx];
                    acc_a += a;
                    if a > 0.0 {
                        let c = cbuf[idx];
                        acc_rgb[0] += c[0] * a;
                        acc_rgb[1] += c[1] * a;
                        acc_rgb[2] += c[2] * a;
                    }
                }
            }
            let out_a = (acc_a / n).clamp(0.0, 1.0);
            let off = 1 + x * 4;
            if acc_a > 1e-6 {
                row[off] = (acc_rgb[0] / acc_a).round().clamp(0.0, 255.0) as u8;
                row[off + 1] = (acc_rgb[1] / acc_a).round().clamp(0.0, 255.0) as u8;
                row[off + 2] = (acc_rgb[2] / acc_a).round().clamp(0.0, 255.0) as u8;
                row[off + 3] = (out_a * 255.0).round().clamp(0.0, 255.0) as u8;
            }
        }
    }
    encode_png_rgba(width as u32, height as u32, &rows)
}

fn raster_blend_rgba(
    v: &mut [Vert; 3],
    alpha: f64,
    w: usize,
    h: usize,
    zbuf: &[f64],
    cbuf: &mut [[f64; 3]],
    abuf: &mut [f64],
) {
    let mut area = (v[1].x - v[0].x) * (v[2].y - v[0].y) - (v[2].x - v[0].x) * (v[1].y - v[0].y);
    if area.abs() < 1e-12 {
        return;
    }
    if area < 0.0 {
        v.swap(1, 2);
        area = -area;
    }
    let top_left = |a: &Vert, b: &Vert| a.y > b.y || (a.y == b.y && a.x > b.x);
    let tl0 = top_left(&v[1], &v[2]);
    let tl1 = top_left(&v[2], &v[0]);
    let tl2 = top_left(&v[0], &v[1]);

    let x0 = v
        .iter()
        .map(|p| p.x)
        .fold(f64::INFINITY, f64::min)
        .floor()
        .max(0.0) as usize;
    let x1 = (v
        .iter()
        .map(|p| p.x)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as isize)
        .min(w as isize - 1);
    let y0 = v
        .iter()
        .map(|p| p.y)
        .fold(f64::INFINITY, f64::min)
        .floor()
        .max(0.0) as usize;
    let y1 = (v
        .iter()
        .map(|p| p.y)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as isize)
        .min(h as isize - 1);
    if x1 < 0 || y1 < 0 {
        return;
    }
    let inv_a = 1.0 - alpha;
    for y in y0..=y1 as usize {
        let cy = y as f64 + 0.5;
        for x in x0..=x1 as usize {
            let cx = x as f64 + 0.5;
            let w0 = ((v[1].x - cx) * (v[2].y - cy) - (v[2].x - cx) * (v[1].y - cy)) / area;
            let w1 = ((v[2].x - cx) * (v[0].y - cy) - (v[0].x - cx) * (v[2].y - cy)) / area;
            let w2 = 1.0 - w0 - w1;
            let inside = (w0 > 1e-12 || (w0 >= -1e-12 && tl0))
                && (w1 > 1e-12 || (w1 >= -1e-12 && tl1))
                && (w2 > 1e-12 || (w2 >= -1e-12 && tl2));
            if !inside {
                continue;
            }
            let z = w0 * v[0].z + w1 * v[1].z + w2 * v[2].z;
            let i = y * w + x;
            if z > zbuf[i] {
                let dst_a = abuf[i];
                let out_a = alpha + dst_a * inv_a;
                if out_a > 1e-6 {
                    let dst = &mut cbuf[i];
                    for (k, ch) in dst.iter_mut().enumerate() {
                        let src = w0 * v[0].rgb[k] + w1 * v[1].rgb[k] + w2 * v[2].rgb[k];
                        *ch = (src * alpha + *ch * dst_a * inv_a) / out_a;
                    }
                    abuf[i] = out_a;
                }
            }
        }
    }
}

/// Fills one opaque triangle (Gouraud colour, z-buffered; nearer is larger z).
fn raster(v: &[Vert; 3], w: usize, h: usize, zbuf: &mut [f64], cbuf: &mut [[f64; 3]]) {
    let area = (v[1].x - v[0].x) * (v[2].y - v[0].y) - (v[2].x - v[0].x) * (v[1].y - v[0].y);
    if area.abs() < 1e-12 {
        return;
    }
    let x0 = v
        .iter()
        .map(|p| p.x)
        .fold(f64::INFINITY, f64::min)
        .floor()
        .max(0.0) as usize;
    let x1 = (v
        .iter()
        .map(|p| p.x)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as isize)
        .min(w as isize - 1);
    let y0 = v
        .iter()
        .map(|p| p.y)
        .fold(f64::INFINITY, f64::min)
        .floor()
        .max(0.0) as usize;
    let y1 = (v
        .iter()
        .map(|p| p.y)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as isize)
        .min(h as isize - 1);
    if x1 < 0 || y1 < 0 {
        return;
    }
    for y in y0..=y1 as usize {
        let cy = y as f64 + 0.5;
        for x in x0..=x1 as usize {
            let cx = x as f64 + 0.5;
            let w0 = ((v[1].x - cx) * (v[2].y - cy) - (v[2].x - cx) * (v[1].y - cy)) / area;
            let w1 = ((v[2].x - cx) * (v[0].y - cy) - (v[0].x - cx) * (v[2].y - cy)) / area;
            let w2 = 1.0 - w0 - w1;
            if w0 < -1e-9 || w1 < -1e-9 || w2 < -1e-9 {
                continue;
            }
            let z = w0 * v[0].z + w1 * v[1].z + w2 * v[2].z;
            let i = y * w + x;
            if z > zbuf[i] {
                zbuf[i] = z;
                cbuf[i] = [
                    w0 * v[0].rgb[0] + w1 * v[1].rgb[0] + w2 * v[2].rgb[0],
                    w0 * v[0].rgb[1] + w1 * v[1].rgb[1] + w2 * v[2].rgb[1],
                    w0 * v[0].rgb[2] + w1 * v[1].rgb[2] + w2 * v[2].rgb[2],
                ];
            }
        }
    }
}

/// Alpha-blends one translucent triangle over `cbuf` wherever it lies in front
/// of the opaque z-buffer (`z > zbuf[i]`; nearer is larger z). Uses a top-left
/// edge tie-breaker so shared mesh diagonals never double-blend.
fn raster_blend(
    v: &mut [Vert; 3],
    alpha: f64,
    w: usize,
    h: usize,
    zbuf: &[f64],
    cbuf: &mut [[f64; 3]],
) {
    let mut area = (v[1].x - v[0].x) * (v[2].y - v[0].y) - (v[2].x - v[0].x) * (v[1].y - v[0].y);
    if area.abs() < 1e-12 {
        return;
    }
    if area < 0.0 {
        v.swap(1, 2);
        area = -area;
    }
    let top_left = |a: &Vert, b: &Vert| a.y > b.y || (a.y == b.y && a.x > b.x);
    let tl0 = top_left(&v[1], &v[2]);
    let tl1 = top_left(&v[2], &v[0]);
    let tl2 = top_left(&v[0], &v[1]);

    let x0 = v
        .iter()
        .map(|p| p.x)
        .fold(f64::INFINITY, f64::min)
        .floor()
        .max(0.0) as usize;
    let x1 = (v
        .iter()
        .map(|p| p.x)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as isize)
        .min(w as isize - 1);
    let y0 = v
        .iter()
        .map(|p| p.y)
        .fold(f64::INFINITY, f64::min)
        .floor()
        .max(0.0) as usize;
    let y1 = (v
        .iter()
        .map(|p| p.y)
        .fold(f64::NEG_INFINITY, f64::max)
        .ceil() as isize)
        .min(h as isize - 1);
    if x1 < 0 || y1 < 0 {
        return;
    }
    let inv_a = 1.0 - alpha;
    for y in y0..=y1 as usize {
        let cy = y as f64 + 0.5;
        for x in x0..=x1 as usize {
            let cx = x as f64 + 0.5;
            let w0 = ((v[1].x - cx) * (v[2].y - cy) - (v[2].x - cx) * (v[1].y - cy)) / area;
            let w1 = ((v[2].x - cx) * (v[0].y - cy) - (v[0].x - cx) * (v[2].y - cy)) / area;
            let w2 = 1.0 - w0 - w1;
            let inside = (w0 > 1e-12 || (w0 >= -1e-12 && tl0))
                && (w1 > 1e-12 || (w1 >= -1e-12 && tl1))
                && (w2 > 1e-12 || (w2 >= -1e-12 && tl2));
            if !inside {
                continue;
            }
            let z = w0 * v[0].z + w1 * v[1].z + w2 * v[2].z;
            let i = y * w + x;
            if z > zbuf[i] {
                let dst = &mut cbuf[i];
                for (k, ch) in dst.iter_mut().enumerate() {
                    let src = w0 * v[0].rgb[k] + w1 * v[1].rgb[k] + w2 * v[2].rgb[k];
                    *ch = alpha * src + inv_a * *ch;
                }
            }
        }
    }
}

fn crc32(chunks: &[&[u8]]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for data in chunks {
        for &b in *data {
            c ^= b as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 {
                    0xedb8_8320 ^ (c >> 1)
                } else {
                    c >> 1
                };
            }
        }
    }
    !c
}

/// An 8-bit RGB, non-interlaced PNG from filtered scanlines (each row starts
/// with its filter byte): the format gc-drawing's PDF writer embeds as it is.
fn encode_png(w: u32, h: u32, rows: &[u8]) -> Option<Vec<u8>> {
    encode_png_color(w, h, 2, rows)
}

fn encode_png_rgba(w: u32, h: u32, rows: &[u8]) -> Option<Vec<u8>> {
    encode_png_color(w, h, 6, rows)
}

fn encode_png_color(w: u32, h: u32, color_type: u8, rows: &[u8]) -> Option<Vec<u8>> {
    let mut z = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::default());
    z.write_all(rows).ok()?;
    let idat = z.finish().ok()?;
    let mut out = b"\x89PNG\r\n\x1a\n".to_vec();
    let mut chunk = |kind: &[u8], body: &[u8]| {
        out.extend_from_slice(&(body.len() as u32).to_be_bytes());
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out.extend_from_slice(&crc32(&[kind, body]).to_be_bytes());
    };
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&w.to_be_bytes());
    ihdr.extend_from_slice(&h.to_be_bytes());
    ihdr.extend_from_slice(&[8, color_type, 0, 0, 0]);
    chunk(b"IHDR", &ihdr);
    chunk(b"IDAT", &idat);
    chunk(b"IEND", &[]);
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crc_matches_the_png_reference() {
        // CRC of the IEND chunk type, as every PNG ends with.
        assert_eq!(crc32(&[b"IEND"]), 0xae42_6082);
    }

    #[test]
    fn colours_follow_the_apps_order() {
        let both = serde_json::json!({ "color": [1.0, 0.0, 0.0], "material": "Brass" });
        assert_eq!(part_rgb(Some(&both), None), [255, 0, 0]);
        let mat = serde_json::json!({ "material": "Brass" });
        assert_eq!(
            part_rgb(Some(&mat), Some([0.0, 0.0, 1.0])),
            [0xd8, 0xb4, 0x6a]
        );
        assert_eq!(part_rgb(None, Some([0.0, 0.0, 1.0])), [0, 0, 255]);
        assert_eq!(part_rgb(None, None), DEFAULT_RGB);
    }

    #[test]
    fn rgba_png_encoder_emits_valid_png_with_alpha_channel() {
        let mut rows = vec![0u8; 2 * (1 + 2 * 4)];
        rows[1..5].copy_from_slice(&[237, 128, 46, 255]);
        let png = encode_png_rgba(2, 2, &rows).unwrap();
        assert_eq!(&png[..8], b"\x89PNG\r\n\x1a\n");
        // IHDR color type byte is at offset 25 (8 sig + 4 len + 4 "IHDR" + 4 w + 4 h + 1 depth)
        assert_eq!(png[25], 6);
    }
}
