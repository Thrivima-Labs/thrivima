//! Printability measured on the output mesh: overhang area, thinnest
//! member, build volume and plate fit.

use serde::{Deserialize, Serialize};

use crate::mesh::{cross, dot, normalize, sub, tri_area, Mesh};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrintRules {
    /// Minimum member size, mm (default 2 x 0.4 mm nozzle).
    pub min_member_mm: f64,
    /// Overhang limit, degrees from vertical.
    pub overhang_deg: f64,
    /// Overhanging area allowed before a candidate is flagged, as a fraction
    /// of the surface (small overhangs bridge or take a little support).
    pub overhang_area_frac: f64,
    /// Build direction (unit vector), default +Z.
    pub build_dir: [f64; 3],
    /// Build envelope x, y, z, mm.
    pub build_volume: [f64; 3],
    /// Try the six axis orientations and print the candidate the way that
    /// passes most checks (the layer criterion follows the orientation).
    #[serde(default = "yes")]
    pub auto_orient: bool,
}

fn yes() -> bool {
    true
}

impl Default for PrintRules {
    fn default() -> Self {
        PrintRules {
            min_member_mm: 0.8,
            overhang_deg: 45.0,
            overhang_area_frac: 0.05,
            build_dir: [0.0, 0.0, 1.0],
            build_volume: [340.0, 320.0, 340.0],
            auto_orient: true,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct PrintReport {
    /// Down-facing area steeper than the limit, excluding the plate contact.
    pub overhang_area_mm2: f64,
    pub overhang_frac: f64,
    pub overhang_ok: bool,
    /// Area resting on the plate (down-facing facets at the lowest layer).
    pub plate_contact_mm2: f64,
    /// Thinnest member: smallest inward ray thickness (median of a 5-ray
    /// cone per facet), mm, and the 1st percentile by area.
    pub thinnest_mm: f64,
    pub thinnest_p1_mm: f64,
    pub thinnest_at: [f64; 3],
    pub min_member_ok: bool,
    /// Extents along the build axes and whether they fit the envelope.
    pub extents_mm: [f64; 3],
    pub fits_build_volume: bool,
    /// Fits the plate footprint with the part resting on it.
    pub plate_fit: bool,
    /// Build direction used for this report.
    pub build_dir: [f64; 3],
}

/// The six axis build directions, +Z first.
pub const ORIENTATIONS: [[f64; 3]; 6] = [
    [0.0, 0.0, 1.0],
    [0.0, 0.0, -1.0],
    [1.0, 0.0, 0.0],
    [-1.0, 0.0, 0.0],
    [0.0, 1.0, 0.0],
    [0.0, -1.0, 0.0],
];

pub fn orientation_name(d: [f64; 3]) -> &'static str {
    match d {
        [x, _, _] if x > 0.5 => "+X up",
        [x, _, _] if x < -0.5 => "-X up",
        [_, y, _] if y > 0.5 => "+Y up",
        [_, y, _] if y < -0.5 => "-Y up",
        [_, _, z] if z < -0.5 => "-Z up (flipped)",
        _ => "+Z up (as modelled)",
    }
}

/// Orthonormal frame whose third axis is the build direction.
fn frame(dir: [f64; 3]) -> [[f64; 3]; 3] {
    let z = normalize(dir);
    let helper = if z[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let x = normalize(cross(helper, z));
    let y = cross(z, x);
    // Keep the identity for +Z so extents read as x, y, z.
    if (z[2] - 1.0).abs() < 1e-12 {
        return [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
    }
    [x, y, z]
}

pub fn check(m: &Mesh, rules: &PrintRules) -> PrintReport {
    let t = thickness(m, 4.0 * rules.min_member_mm.max(0.5));
    check_oriented(m, rules, rules.build_dir, t)
}

/// Overhang, plate contact and envelope for build direction `dir`, with a
/// thickness measurement (orientation independent) computed once.
pub fn check_oriented(
    m: &Mesh,
    rules: &PrintRules,
    dir: [f64; 3],
    thick: (f64, f64, [f64; 3]),
) -> PrintReport {
    let f = frame(dir);
    let up = f[2];
    let n = m.n_tris();
    let mut lo = [f64::MAX; 3];
    let mut hi = [f64::MIN; 3];
    for v in m.positions.chunks(3) {
        let p = [v[0] as f64, v[1] as f64, v[2] as f64];
        for a in 0..3 {
            let c = dot(p, f[a]);
            lo[a] = lo[a].min(c);
            hi[a] = hi[a].max(c);
        }
    }
    let extents = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
    let limit = (rules.overhang_deg.to_radians()).sin();
    let mut area = 0.0;
    let mut over = 0.0;
    let mut contact = 0.0;
    // Facets within half a millimetre of the lowest point rest on the plate.
    let plate_band = 0.5;
    for t in 0..n {
        let p = m.tri(t);
        let a = tri_area(&p);
        area += a;
        let nrm = normalize(cross(sub(p[1], p[0]), sub(p[2], p[0])));
        let nz = dot(nrm, up);
        if nz < -limit {
            let zc = (dot(p[0], up) + dot(p[1], up) + dot(p[2], up)) / 3.0;
            if zc - lo[2] <= plate_band {
                contact += a;
            } else {
                over += a;
            }
        }
    }
    let (thin, thin_p1, thin_at) = thick;
    let bv = rules.build_volume;
    let fits = extents[0] <= bv[0] && extents[1] <= bv[1] && extents[2] <= bv[2];
    let overhang_frac = if area > 0.0 { over / area } else { 0.0 };
    PrintReport {
        overhang_area_mm2: over,
        overhang_frac,
        overhang_ok: overhang_frac <= rules.overhang_area_frac,
        plate_contact_mm2: contact,
        thinnest_mm: thin,
        thinnest_p1_mm: thin_p1,
        thinnest_at: thin_at,
        min_member_ok: thin >= rules.min_member_mm - 1e-9,
        extents_mm: extents,
        fits_build_volume: fits,
        plate_fit: fits && contact > 0.0,
        build_dir: dir,
    }
}

/// Uniform bucket grid of triangles for short ray queries.
struct Buckets {
    lo: [f64; 3],
    cell: f64,
    dims: [usize; 3],
    cells: Vec<Vec<u32>>,
}

impl Buckets {
    fn new(m: &Mesh, cell: f64) -> Self {
        let (lo, hi) = m.bbox();
        let dims = [0, 1, 2].map(|a| (((hi[a] - lo[a]) / cell).floor() as usize + 1).max(1));
        let mut cells = vec![Vec::new(); dims[0] * dims[1] * dims[2]];
        for t in 0..m.n_tris() {
            let p = m.tri(t);
            let mut a0 = [0usize; 3];
            let mut a1 = [0usize; 3];
            for a in 0..3 {
                let mn = p.iter().map(|v| v[a]).fold(f64::MAX, f64::min);
                let mx = p.iter().map(|v| v[a]).fold(f64::MIN, f64::max);
                a0[a] = (((mn - lo[a]) / cell).floor().max(0.0) as usize).min(dims[a] - 1);
                a1[a] = (((mx - lo[a]) / cell).floor().max(0.0) as usize).min(dims[a] - 1);
            }
            for k in a0[2]..=a1[2] {
                for j in a0[1]..=a1[1] {
                    for i in a0[0]..=a1[0] {
                        cells[i + dims[0] * (j + dims[1] * k)].push(t as u32);
                    }
                }
            }
        }
        Buckets {
            lo,
            cell,
            dims,
            cells,
        }
    }
}

/// Moller-Trumbore; returns the ray parameter of a hit.
fn ray_tri(o: [f64; 3], d: [f64; 3], p: &[[f64; 3]; 3]) -> Option<f64> {
    let e1 = sub(p[1], p[0]);
    let e2 = sub(p[2], p[0]);
    let h = cross(d, e2);
    let a = dot(e1, h);
    if a.abs() < 1e-14 {
        return None;
    }
    let f = 1.0 / a;
    let s = sub(o, p[0]);
    let u = f * dot(s, h);
    if !(-1e-9..=1.0 + 1e-9).contains(&u) {
        return None;
    }
    let q = cross(s, e1);
    let v = f * dot(d, q);
    if v < -1e-9 || u + v > 1.0 + 1e-9 {
        return None;
    }
    let t = f * dot(e2, q);
    (t > 1e-6).then_some(t)
}

/// Inward thickness per facet: a cone of 5 rays (the inverted normal and
/// four at 20 degrees) from the centroid, the median of the first hits on
/// other facets (shape-diameter style; the median ignores rays that graze a
/// neighbouring facet at a crease). Rays longer than `max_len` count as
/// `max_len`. Returns (min, area-weighted 1st percentile, where the min is).
pub fn thickness(m: &Mesh, max_len: f64) -> (f64, f64, [f64; 3]) {
    summarise_thickness(&thickness_per_facet(m, max_len))
}

/// `(thickness, area, centroid)` per measured facet.
pub fn thickness_per_facet(m: &Mesh, max_len: f64) -> Vec<(f64, f64, [f64; 3])> {
    let n = m.n_tris();
    if n == 0 {
        return Vec::new();
    }
    let b = Buckets::new(m, (max_len / 4.0).max(0.25));
    let mut per: Vec<(f64, f64, [f64; 3])> = Vec::with_capacity(n);
    let mut stamp = vec![u32::MAX; n];
    // Facets a thousand times smaller than the typical one are slivers from
    // surface extraction, not members; their normals are noise.
    let mut areas: Vec<f64> = (0..n).map(|t| tri_area(&m.tri(t))).collect();
    let tiny = {
        let mut s = areas.clone();
        s.sort_by(|a, b| a.total_cmp(b));
        1e-3 * s[s.len() / 2]
    };
    for t in 0..n {
        let p = m.tri(t);
        let a = std::mem::take(&mut areas[t]);
        if a < tiny.max(1e-10) {
            continue;
        }
        let nrm = normalize(cross(sub(p[1], p[0]), sub(p[2], p[0])));
        let c = [0, 1, 2].map(|q| (p[0][q] + p[1][q] + p[2][q]) / 3.0);
        let d0 = [-nrm[0], -nrm[1], -nrm[2]];
        let helper = if d0[0].abs() < 0.9 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let u = normalize(cross(d0, helper));
        let w = cross(d0, u);
        let (s20, c20) = (20f64.to_radians().sin(), 20f64.to_radians().cos());
        let mut dirs = vec![d0];
        for (su, sw) in [(1.0, 0.0), (-1.0, 0.0), (0.0, 1.0), (0.0, -1.0)] {
            dirs.push(normalize(
                [0, 1, 2].map(|q| c20 * d0[q] + s20 * (su * u[q] + sw * w[q])),
            ));
        }
        let mut hits = Vec::with_capacity(5);
        for (ri, d) in dirs.iter().enumerate() {
            let tag = (t * 5 + ri) as u32;
            let end = [0, 1, 2].map(|q| c[q] + max_len * d[q]);
            let mut a0 = [0usize; 3];
            let mut a1 = [0usize; 3];
            for q in 0..3 {
                let mn = c[q].min(end[q]);
                let mx = c[q].max(end[q]);
                a0[q] = (((mn - b.lo[q]) / b.cell).floor().max(0.0) as usize).min(b.dims[q] - 1);
                a1[q] = (((mx - b.lo[q]) / b.cell).floor().max(0.0) as usize).min(b.dims[q] - 1);
            }
            let mut best = max_len;
            for k in a0[2]..=a1[2] {
                for j in a0[1]..=a1[1] {
                    for i in a0[0]..=a1[0] {
                        for &o in &b.cells[i + b.dims[0] * (j + b.dims[1] * k)] {
                            let o = o as usize;
                            if o == t || stamp[o] == tag {
                                continue;
                            }
                            stamp[o] = tag;
                            let q = m.tri(o);
                            if let Some(h) = ray_tri(c, *d, &q) {
                                // Only count exits: the far facet faces along the ray.
                                let qn = cross(sub(q[1], q[0]), sub(q[2], q[0]));
                                if dot(qn, *d) > 0.0 && h < best {
                                    best = h;
                                }
                            }
                        }
                    }
                }
            }
            // Project slanted rays onto the normal so a flat wall reads its
            // true thickness.
            hits.push(if ri == 0 {
                best
            } else {
                (best * c20).min(max_len)
            });
        }
        hits.sort_by(|x, y| x.total_cmp(y));
        per.push((hits[2], a, c));
    }
    per
}

fn summarise_thickness(per: &[(f64, f64, [f64; 3])]) -> (f64, f64, [f64; 3]) {
    if per.is_empty() {
        return (0.0, 0.0, [0.0; 3]);
    }
    let (mut tmin, mut at) = (f64::MAX, [0.0; 3]);
    for (th, _, c) in per {
        if *th < tmin {
            tmin = *th;
            at = *c;
        }
    }
    let total: f64 = per.iter().map(|p| p.1).sum();
    let mut sorted = per.to_vec();
    sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut acc = 0.0;
    let mut p1 = tmin;
    for (th, a, _) in &sorted {
        acc += a;
        if acc >= 0.01 * total {
            p1 = *th;
            break;
        }
    }
    (tmin, p1, at)
}
