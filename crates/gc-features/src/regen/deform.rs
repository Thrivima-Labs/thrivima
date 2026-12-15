//! Free-form deform (control cage). Two modes:
//!
//! * `face_cage`: a u × v grid of points laid on each picked face; moved
//!   points (and, with a falloff, their neighbours) give a smooth
//!   displacement field over the face, which is refitted with its border
//!   pole rows held (gc-occt `refit_face`), so the face stays joined and
//!   keeps position, tangent or curvature at its border exactly. With the
//!   border unlocked the moves warp the part locally instead (radial
//!   sources), so the neighbours stretch with it.
//! * `body_cage`: a trivariate Bernstein lattice around the part's bounding
//!   box (Sederberg–Parry FFD), every face refitted within a tolerance.
//!
//! The rebuild reports what it achieved in the feature's status data
//! (`faces_changed`, `max_deviation_mm`, per-border tangent gaps,
//! `refit_ok`, `warnings`) plus the cage itself, which the viewport draws
//! and drags (apps/web deformField.ts mirrors [`field`] for the preview).

use super::{dedupe, occ, perr, propagate, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::Feature;
use gc_occt::deform::{FaceUv, Falloff, Field, Pins, RadialSource};
use gc_occt::{OpResult, SurfaceType};
use serde_json::{json, Value};

type V3 = [f64; 3];

fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
fn scale(a: V3, k: f64) -> V3 {
    [a[0] * k, a[1] * k, a[2] * k]
}
fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
fn len(a: V3) -> f64 {
    dot(a, a).sqrt()
}
fn r4(x: f64) -> f64 {
    (x * 1e4).round() / 1e4
}
fn r4v(v: V3) -> Value {
    json!([r4(v[0]), r4(v[1]), r4(v[2])])
}

/// How far a pin box reaches beyond its face's own bounding box, mm.
pub const PIN_MARGIN_MM: f64 = 0.01;

/// Default distance over which the field rises from zero at a pinned face:
/// a quarter of the smallest lattice cell.
pub fn default_pin_blend(cell_mm: f64) -> f64 {
    0.25 * cell_mm
}

/// Side names in gc-occt's order.
const SIDES: [&str; 4] = ["u0", "u1", "v0", "v1"];
const ORDER_NAMES: [&str; 3] = ["g0", "g1", "g2"];
/// A border meeting its neighbour within this angle counts as tangent.
const TANGENT_DEG: f64 = 1.0;

/// The displacement field of a cage, in the face's normalised (s, t) ∈ [0, 1]².
/// Pure, so the viewport's draft preview can compute exactly the same thing.
pub mod field {
    /// Monotone map of [0, 1] onto itself whose first `order` derivatives
    /// vanish at both ends: interpolating in it makes the field leave the
    /// border flat (G1) or flat and unbent (G2).
    pub fn smooth_map(order: u8, s: f64) -> f64 {
        let s = s.clamp(0.0, 1.0);
        match order {
            0 => s,
            1 => s * s * (3.0 - 2.0 * s),
            _ => s * s * s * (s * (s * 6.0 - 15.0) + 10.0),
        }
    }

    /// Falloff weight at r = distance / radius.
    pub fn falloff(cubic: bool, r: f64) -> f64 {
        if r >= 1.0 {
            0.0
        } else if cubic {
            1.0 - r * r * (3.0 - 2.0 * r)
        } else {
            0.5 * (1.0 + (std::f64::consts::PI * r).cos())
        }
    }

    /// A cubic spline through (x[i], y[i]): natural ends, or periodic with
    /// period 1 (x in [0, 1), y repeating).
    pub struct Spline {
        x: Vec<f64>,
        y: Vec<f64>,
        m: Vec<f64>,
        periodic: bool,
    }

    impl Spline {
        pub fn new(x: &[f64], y: &[f64], periodic: bool) -> Self {
            let n = x.len();
            let mut m = vec![0.0; n];
            if n >= 3 && !periodic {
                // Tridiagonal system for the second derivatives (natural: m0 = mn = 0).
                let mut a = vec![0.0; n];
                let mut b = vec![0.0; n];
                let mut c = vec![0.0; n];
                let mut d = vec![0.0; n];
                for i in 1..n - 1 {
                    let h0 = x[i] - x[i - 1];
                    let h1 = x[i + 1] - x[i];
                    a[i] = h0;
                    b[i] = 2.0 * (h0 + h1);
                    c[i] = h1;
                    d[i] = 6.0 * ((y[i + 1] - y[i]) / h1 - (y[i] - y[i - 1]) / h0);
                }
                for i in 2..n - 1 {
                    let w = a[i] / b[i - 1];
                    b[i] -= w * c[i - 1];
                    d[i] -= w * d[i - 1];
                }
                for i in (1..n - 1).rev() {
                    m[i] = (d[i] - c[i] * m[i + 1]) / b[i];
                }
            } else if n >= 3 && periodic {
                // Cyclic system, solved densely (n ≤ 12).
                let h = |i: usize| {
                    let j = (i + 1) % n;
                    let xj = if j == 0 { x[0] + 1.0 } else { x[j] };
                    xj - x[i]
                };
                let mut mat = vec![vec![0.0; n + 1]; n];
                for (i, row) in mat.iter_mut().enumerate() {
                    let ip = (i + n - 1) % n;
                    let inx = (i + 1) % n;
                    let (h0, h1) = (h(ip), h(i));
                    row[ip] += h0;
                    row[i] += 2.0 * (h0 + h1);
                    row[inx] += h1;
                    row[n] = 6.0 * ((y[inx] - y[i]) / h1 - (y[i] - y[ip]) / h0);
                }
                for col in 0..n {
                    let piv = (col..n)
                        .max_by(|&a, &b| mat[a][col].abs().total_cmp(&mat[b][col].abs()))
                        .unwrap_or(col);
                    mat.swap(col, piv);
                    let p = mat[col][col];
                    if p.abs() < 1e-300 {
                        continue;
                    }
                    let pivot = mat[col].clone();
                    for (r, row) in mat.iter_mut().enumerate() {
                        let f = row[col] / p;
                        if r != col && f != 0.0 {
                            for (x, y) in row.iter_mut().zip(&pivot).skip(col) {
                                *x -= f * y;
                            }
                        }
                    }
                }
                for i in 0..n {
                    m[i] = if mat[i][i].abs() > 1e-300 {
                        mat[i][n] / mat[i][i]
                    } else {
                        0.0
                    };
                }
            }
            Spline {
                x: x.to_vec(),
                y: y.to_vec(),
                m,
                periodic,
            }
        }

        pub fn at(&self, q: f64) -> f64 {
            let n = self.x.len();
            if n == 1 {
                return self.y[0];
            }
            let (i, x0, x1, y0, y1, m0, m1, q) = if self.periodic {
                let q = q - q.floor();
                let i = match self.x.iter().rposition(|&v| v <= q) {
                    Some(i) => i,
                    None => n - 1,
                };
                let j = (i + 1) % n;
                let x0 = if q < self.x[0] {
                    self.x[n - 1] - 1.0
                } else {
                    self.x[i]
                };
                let x1 = if j == 0 { self.x[0] + 1.0 } else { self.x[j] };
                (i, x0, x1, self.y[i], self.y[j], self.m[i], self.m[j], q)
            } else {
                let i = self.x.iter().rposition(|&v| v <= q).unwrap_or(0).min(n - 2);
                (
                    i,
                    self.x[i],
                    self.x[i + 1],
                    self.y[i],
                    self.y[i + 1],
                    self.m[i],
                    self.m[i + 1],
                    q,
                )
            };
            let _ = i;
            let h = x1 - x0;
            let a = (x1 - q) / h;
            let b = (q - x0) / h;
            a * y0 + b * y1 + ((a * a * a - a) * m0 + (b * b * b - b) * m1) * h * h / 6.0
        }
    }

    /// One direction of the cage: `n` nodes, closed (periodic) or with
    /// its ends mapped by [`smooth_map`] of `order`.
    #[derive(Clone, Copy, Debug)]
    pub struct Axis {
        pub n: usize,
        pub closed: bool,
        pub order: u8,
    }

    impl Axis {
        /// Node i's position in s.
        pub fn node(&self, i: usize) -> f64 {
            if self.closed {
                i as f64 / self.n as f64
            } else {
                i as f64 / (self.n - 1) as f64
            }
        }
        fn coord(&self, s: f64) -> f64 {
            if self.closed {
                s
            } else {
                smooth_map(self.order, s)
            }
        }
        fn knots(&self) -> Vec<f64> {
            (0..self.n).map(|i| self.coord(self.node(i))).collect()
        }
    }

    /// Displacements (index j * nu + i) interpolated at (s, t).
    pub fn eval(u: Axis, v: Axis, nodes: &[[f64; 3]], s: f64, t: f64) -> [f64; 3] {
        let ku = u.knots();
        let kv = v.knots();
        let (qs, qt) = (u.coord(s), v.coord(t));
        let mut out = [0.0; 3];
        for (c, o) in out.iter_mut().enumerate() {
            let col: Vec<f64> = (0..v.n)
                .map(|j| {
                    let row: Vec<f64> = (0..u.n).map(|i| nodes[j * u.n + i][c]).collect();
                    if row.iter().all(|x| *x == 0.0) {
                        0.0
                    } else {
                        Spline::new(&ku, &row, u.closed).at(qs)
                    }
                })
                .collect();
            *o = if col.iter().all(|x| *x == 0.0) {
                0.0
            } else {
                Spline::new(&kv, &col, v.closed).at(qt)
            };
        }
        out
    }
}

/// One parsed point move of a face cage.
#[derive(Debug, Clone, Copy)]
struct Move {
    face: usize,
    u: usize,
    v: usize,
    dn: Option<f64>,
    xyz: Option<V3>,
}

fn num(v: &Value) -> Option<f64> {
    v.as_f64()
}

fn int_pair(v: Option<&Value>, key: &str, lo: u64, hi: u64, default: [usize; 2]) -> R<[usize; 2]> {
    let Some(v) = v else { return Ok(default) };
    let a = v
        .as_array()
        .filter(|a| a.len() == 2)
        .ok_or_else(|| format!("{key} must be [u, v], e.g. [4, 4]"))?;
    let mut out = [0usize; 2];
    for (k, x) in a.iter().enumerate() {
        let n = x
            .as_u64()
            .filter(|n| (lo..=hi).contains(n))
            .ok_or_else(|| {
                format!("{key}[{k}] must be a whole number from {lo} to {hi} (got {x})")
            })?;
        out[k] = n as usize;
    }
    Ok(out)
}

fn xyz_of(v: &Value) -> Option<V3> {
    let a = v.as_array()?;
    if a.len() != 3 {
        return None;
    }
    Some([num(&a[0])?, num(&a[1])?, num(&a[2])?])
}

fn parse_moves(v: Option<&Value>, faces: usize, grid: [usize; 2]) -> R<Vec<Move>> {
    let Some(v) = v else { return Ok(vec![]) };
    if v.is_null() {
        return Ok(vec![]);
    }
    let list = v
        .as_array()
        .ok_or("moves must be a list like [{\"u\": 1, \"v\": 1, \"dn\": 5}]")?;
    let mut out = Vec::new();
    for (k, m) in list.iter().enumerate() {
        let o = m.as_object().ok_or_else(|| {
            format!("moves[{k}] must be an object like {{\"u\": 1, \"v\": 1, \"dn\": 5}}")
        })?;
        let idx = |key: &str, max: usize| -> R<usize> {
            o.get(key)
                .and_then(Value::as_u64)
                .map(|n| n as usize)
                .filter(|n| *n < max)
                .ok_or_else(|| {
                    format!(
                        "moves[{k}].{key} must be a grid index from 0 to {} (grid is {} × {})",
                        max - 1,
                        grid[0],
                        grid[1]
                    )
                })
        };
        let face = match o.get("face") {
            None | Some(Value::Null) => 0,
            Some(_) => idx("face", faces.max(1))?,
        };
        let dn = o.get("dn").and_then(num);
        let xyz = o.get("xyz").and_then(xyz_of);
        if dn.is_none() == xyz.is_none() {
            return Err(format!(
                "moves[{k}] needs exactly one of dn (mm along the normal) or xyz ([x, y, z] mm)"
            ));
        }
        out.push(Move {
            face,
            u: idx("u", grid[0])?,
            v: idx("v", grid[1])?,
            dn,
            xyz,
        });
    }
    Ok(out)
}

fn reflect(p: V3, o: V3, n: V3) -> V3 {
    sub(p, scale(n, 2.0 * dot(sub(p, o), n)))
}

fn surface_word(t: SurfaceType) -> &'static str {
    match t {
        SurfaceType::Plane => "plane",
        SurfaceType::Cylinder => "cylinder",
        SurfaceType::Cone => "cone",
        SurfaceType::Sphere => "sphere",
        SurfaceType::Torus => "torus",
        SurfaceType::BSpline => "spline",
        SurfaceType::SurfaceOfRevolution => "revolved",
        SurfaceType::SurfaceOfExtrusion => "extruded",
        SurfaceType::Offset => "offset",
        SurfaceType::Other => "other",
    }
}

/// One picked face, laid out as a cage.
struct Cage {
    name: String,
    bi: usize,
    uv: FaceUv,
    u: field::Axis,
    v: field::Axis,
    /// Samples per cage step (the refit grid is every second fine sample).
    k: usize,
    nodes: Vec<V3>,
    normals: Vec<V3>,
    locked: Vec<bool>,
    offsets: Vec<V3>,
}

impl Cage {
    fn coarse(&self) -> (usize, usize) {
        let su = if self.u.closed {
            self.u.n
        } else {
            self.u.n - 1
        };
        let sv = if self.v.closed {
            self.v.n
        } else {
            self.v.n - 1
        };
        (su * self.k + 1, sv * self.k + 1)
    }
    fn index(&self, i: usize, j: usize) -> usize {
        j * self.u.n + i
    }
}

/// Samples per cage step so the refit grid has about 24 spans a side.
fn steps_for(n: usize, closed: bool) -> usize {
    let spans = if closed { n } else { n - 1 };
    24usize.div_ceil(spans).max(2)
}

impl Regen {
    pub(super) fn deform(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let tol = match p.length_opt("refit_tolerance_mm").map_err(perr)? {
            Some(t) if t > 0.0 => t,
            Some(_) => return Err("refit_tolerance_mm must be above 0".into()),
            None => 0.05,
        };
        let mirror = match p.refs("symmetry").first() {
            Some(r) => {
                let fr = self.plane_frame(r)?;
                Some((fr.origin, fr.n))
            }
            None => None,
        };
        match p.choice("mode") {
            "" | "face_cage" => self.deform_faces(f, p, tol, mirror),
            "body_cage" => self.deform_body(f, p, tol, mirror),
            other => Err(format!("unknown mode `{other}`: face_cage or body_cage")),
        }
    }

    fn deform_faces(
        &mut self,
        f: &Feature,
        p: &Params<'_>,
        tol: f64,
        mirror: Option<(V3, V3)>,
    ) -> R<Option<String>> {
        let fid = f.id.as_str();
        let refs = p.refs("faces").to_vec();
        if refs.is_empty() {
            return Err("pick the face to deform (faces: find_faces lists them)".into());
        }
        let grid = int_pair(p.json("grid"), "grid", 2, 12, [4, 4])?;
        let moves = parse_moves(p.json("moves"), refs.len(), grid)?;
        let falloff = p
            .length_opt("falloff_mm")
            .map_err(perr)?
            .unwrap_or(0.0)
            .max(0.0);
        let cubic = p.choice("falloff_profile") == "cubic";
        let lock = !p.feature.params.contains_key("lock_border") || p.bool("lock_border");
        let want: u8 = match p.choice("continuity") {
            "g0" => 0,
            "" | "g1" => 1,
            "g2" => 2,
            other => return Err(format!("unknown continuity `{other}`: g0, g1 or g2")),
        };
        let mut warnings: Vec<String> = Vec::new();

        // Lay a cage on every face (its parameterisation, nodes and borders).
        let mut cages: Vec<Cage> = Vec::new();
        for r in &refs {
            let Ref::Face(name) = parse_ref(r) else {
                return Err(format!(
                    "`{r}` is not a face; pick faces (find_faces lists them)"
                ));
            };
            let (bi, fi) = self.find_face(name).ok_or_else(|| {
                format!("face `{name}` no longer exists — reselect it (find_faces lists the current faces)")
            })?;
            let real = self.bodies[bi].faces[fi as usize].clone();
            if cages.iter().any(|c| c.name == real) {
                continue;
            }
            // A first look tells whether the face closes on itself (the step count depends on it).
            let probe = occ(self.bodies[bi].shape.face_uv(fi, 3, 3))?;
            if let Some(why) = &probe.not_rectangular {
                return Err(format!(
                    "face:{real} cannot take a cage: {why}. Deform works on faces whose outline is the four sides of their surface (a box side, a loft or a cylinder wall); split the face first, or use mode body_cage"
                ));
            }
            let u = field::Axis {
                n: grid[0],
                closed: probe.closed_u,
                order: want,
            };
            let v = field::Axis {
                n: grid[1],
                closed: probe.closed_v,
                order: want,
            };
            let k = steps_for(grid[0], u.closed).max(steps_for(grid[1], v.closed));
            let su = if u.closed { u.n } else { u.n - 1 };
            let sv = if v.closed { v.n } else { v.n - 1 };
            let (ns, nt) = (su * k + 1, sv * k + 1);
            let uv =
                occ(self.bodies[bi]
                    .shape
                    .face_uv(fi, (2 * ns - 1) as u32, (2 * nt - 1) as u32))?;
            let fine_ns = 2 * ns - 1;
            let mut nodes = Vec::new();
            let mut normals = Vec::new();
            let mut locked = Vec::new();
            for j in 0..v.n {
                for i in 0..u.n {
                    let q = (j * k * 2) * fine_ns + i * k * 2;
                    nodes.push(uv.points[q]);
                    normals.push(uv.normals[q]);
                    let on_border = (!u.closed && (i == 0 || i == u.n - 1))
                        || (!v.closed && (j == 0 || j == v.n - 1));
                    locked.push(lock && on_border);
                }
            }
            let count = nodes.len();
            cages.push(Cage {
                name: real,
                bi,
                uv,
                u,
                v,
                k,
                nodes,
                normals,
                locked,
                offsets: vec![[0.0; 3]; count],
            });
        }

        // Moves, mirrored copies, and the falloff onto neighbouring nodes.
        let mut applied: Vec<(usize, usize, V3)> = Vec::new(); // (cage, node, move)
        for m in &moves {
            let Some(c) = cages.get(m.face) else { continue };
            let q = c.index(m.u, m.v);
            let d = match (m.dn, m.xyz) {
                (Some(dn), _) => scale(c.normals[q], dn),
                (_, Some(x)) => x,
                _ => [0.0; 3],
            };
            applied.push((m.face, q, d));
            if let Some((o, n)) = mirror {
                let target = reflect(c.nodes[q], o, n);
                let step = cages.iter().map(grid_step).fold(f64::INFINITY, f64::min);
                let found = cages
                    .iter()
                    .enumerate()
                    .flat_map(|(ci, c)| {
                        c.nodes
                            .iter()
                            .enumerate()
                            .map(move |(qi, p)| (ci, qi, len(sub(*p, target))))
                    })
                    .min_by(|a, b| a.2.total_cmp(&b.2));
                match found {
                    Some((ci, qi, dist)) if dist < 0.25 * step => {
                        if !(ci == m.face && qi == q) {
                            let dm = match m.dn {
                                Some(dn) => scale(cages[ci].normals[qi], dn),
                                None => sub(reflect(add(c.nodes[q], d), o, n), target),
                            };
                            applied.push((ci, qi, dm));
                        }
                    }
                    _ => warnings.push(format!(
                        "the mirror of point u{} v{} lands on no cage point (the cage is not symmetric about the plane), so it was not mirrored",
                        m.u, m.v
                    )),
                }
            }
        }
        let mut ignored = 0usize;
        for &(ci, q, d) in &applied {
            if cages[ci].locked[q] {
                ignored += 1;
                continue;
            }
            let c = &mut cages[ci];
            if falloff <= 0.0 {
                c.offsets[q] = add(c.offsets[q], d);
                continue;
            }
            let at = c.nodes[q];
            for n in 0..c.nodes.len() {
                if c.locked[n] {
                    continue;
                }
                let w = field::falloff(cubic, len(sub(c.nodes[n], at)) / falloff);
                if w > 0.0 {
                    c.offsets[n] = add(c.offsets[n], scale(d, w));
                }
            }
        }
        if ignored > 0 {
            warnings.push(format!(
                "{ignored} move(s) were on the border, which Lock border keeps in place; turn Lock border off to move the border and its neighbours"
            ));
        }

        let moved = cages
            .iter()
            .any(|c| c.offsets.iter().any(|o| len(*o) > 0.0))
            || (!lock && !applied.is_empty());
        let mut report = DeformReport {
            tol,
            refit_ok: true,
            ..Default::default()
        };
        if moved && !lock {
            self.deform_unlocked(fid, &cages, &applied, falloff, cubic, tol, &mut report)?;
        } else if moved {
            for c in cages.iter_mut() {
                if c.offsets.iter().all(|o| len(*o) == 0.0) {
                    continue;
                }
                self.refit_cage(fid, c, want, &mut report, &mut warnings)?;
            }
        }
        report.warnings.extend(warnings);
        let data = report.json("face_cage", Some(&cages), None);
        let msg = report.message(moved);
        self.feature_data.insert(fid.to_string(), data);
        Ok(msg)
    }

    /// Refit one face through its cage, holding its border to the asked continuity.
    fn refit_cage(
        &mut self,
        fid: &str,
        c: &mut Cage,
        want: u8,
        report: &mut DeformReport,
        warnings: &mut Vec<String>,
    ) -> R<()> {
        let bi = c.bi;
        let fi = self.bodies[bi]
            .faces
            .iter()
            .position(|n| *n == c.name)
            .ok_or_else(|| {
                format!(
                    "face:{} was lost by an earlier step of this feature",
                    c.name
                )
            })? as u32;
        // Per side: the order asked, lowered where the neighbour cannot support it.
        let mut orders: [Option<u8>; 4] = [None; 4];
        let mut rows: Vec<Value> = Vec::new();
        for (k, side) in c.uv.sides.iter().enumerate() {
            let closed = if k < 2 { c.u.closed } else { c.v.closed };
            if closed {
                continue;
            }
            let mut o = want;
            let neighbor = side
                .neighbor
                .and_then(|i| self.bodies[bi].faces.get(i as usize).cloned());
            if want == 2 {
                if let (Some(crease), Some(nb)) = (side.crease_deg, &neighbor) {
                    if crease > TANGENT_DEG {
                        o = 1;
                        warnings.push(format!(
                            "the {} border of face:{} meets face:{nb} ({}) at a {:.1}° edge: curvature continuity (G2) only exists across a tangent joint, so that border was built G1 (it keeps its angle); pick G1 to silence this, or round the edge first",
                            SIDES[k],
                            c.name,
                            side.neighbor_surface.map(surface_word).unwrap_or("face"),
                            crease
                        ));
                    }
                }
            }
            orders[k] = Some(o);
            rows.push(json!({
                "face": format!("face:{}", c.name),
                "side": SIDES[k],
                "neighbor": neighbor.map(|n| format!("face:{n}")),
                "neighbor_type": side.neighbor_surface.map(surface_word),
                "crease_deg": side.crease_deg.map(r4),
                "requested": ORDER_NAMES[want as usize],
                "achieved": ORDER_NAMES[o as usize],
            }));
        }
        // The field's end maps follow the strongest order of each direction's two sides.
        let ord = |a: Option<u8>, b: Option<u8>| a.unwrap_or(0).max(b.unwrap_or(0));
        c.u.order = ord(orders[0], orders[1]);
        c.v.order = ord(orders[2], orders[3]);

        let (ns, nt) = c.coarse();
        let (fns, fnt) = (2 * ns - 1, 2 * nt - 1);
        let offs = c.offsets.clone();
        let target = |a: usize, b: usize| -> V3 {
            let s = a as f64 / (fns - 1) as f64;
            let t = b as f64 / (fnt - 1) as f64;
            add(c.uv.points[b * fns + a], field::eval(c.u, c.v, &offs, s, t))
        };
        let fine: Vec<V3> = (0..fnt)
            .flat_map(|b| (0..fns).map(move |a| (a, b)))
            .map(|(a, b)| target(a, b))
            .collect();
        let coarse: Vec<V3> = (0..nt)
            .flat_map(|b| (0..ns).map(move |a| (a, b)))
            .map(|(a, b)| fine[(2 * b) * fns + 2 * a])
            .collect();
        let fit = occ(self.bodies[bi].shape.refit_face(
            fi,
            (ns as u32, nt as u32),
            &coarse,
            orders,
            (fns as u32, fnt as u32),
        ))
        .map_err(|e| {
            format!(
                "{e} — face:{} could not be rebuilt through its cage",
                c.name
            )
        })?;
        let dev = fit
            .check
            .iter()
            .zip(&fine)
            .map(|(a, b)| len(sub(*a, *b)))
            .fold(0.0, f64::max);
        for (k, row) in rows.iter_mut().enumerate() {
            let side = SIDES
                .iter()
                .position(|s| Some(*s) == row["side"].as_str())
                .unwrap_or(k);
            row["gap_deg"] = json!(fit.side_gap_deg[side].map(r4));
            row["curvature_gap"] =
                json!(fit.side_curvature_gap[side].map(|x| (x * 1e6).round() / 1e6));
        }
        report.borders.extend(rows);
        report.max_dev = report.max_dev.max(dev);
        report.faces_changed += 1;
        report.edge_gap = report.edge_gap.max(fit.edge_gap);
        self.take_deformed(bi, fid, fit.result);
        Ok(())
    }

    /// Border unlocked: the moves warp the part around them, so neighbours stretch along.
    #[allow(clippy::too_many_arguments)]
    fn deform_unlocked(
        &mut self,
        fid: &str,
        cages: &[Cage],
        applied: &[(usize, usize, V3)],
        falloff: f64,
        cubic: bool,
        tol: f64,
        report: &mut DeformReport,
    ) -> R<()> {
        let mut by_body: std::collections::BTreeMap<usize, Vec<RadialSource>> = Default::default();
        for &(ci, q, d) in applied {
            let c = &cages[ci];
            let radius = falloff.max(grid_step(c));
            by_body.entry(c.bi).or_default().push(RadialSource {
                center: c.nodes[q],
                displacement: d,
                radius,
            });
        }
        for (bi, sources) in by_body {
            let field = Field::Radial {
                sources,
                falloff: if cubic {
                    Falloff::Cubic
                } else {
                    Falloff::Cosine
                },
            };
            let w = occ(self.bodies[bi].shape.warp(&field, tol)).map_err(|e| {
                format!("{e} — the part could not be warped around the moved points")
            })?;
            report.max_dev = report.max_dev.max(w.max_deviation);
            report.faces_changed += w.faces_changed as usize;
            report.refit_ok &= w.refit_ok;
            self.take_deformed(bi, fid, w.result);
        }
        Ok(())
    }

    fn deform_body(
        &mut self,
        f: &Feature,
        p: &Params<'_>,
        tol: f64,
        mirror: Option<(V3, V3)>,
    ) -> R<Option<String>> {
        let fid = f.id.as_str();
        let bi = match p.refs("faces").first() {
            Some(r) => {
                let name = r.strip_prefix("face:").unwrap_or(r);
                self.find_face(name)
                    .ok_or_else(|| {
                        format!(
                            "face `{name}` no longer exists — reselect a face of the part to bend"
                        )
                    })?
                    .0
            }
            None => {
                let solids: Vec<usize> = (0..self.bodies.len()).collect();
                match solids.as_slice() {
                    [one] => *one,
                    [] => return Err("there is no part to bend yet".into()),
                    _ => {
                        return Err(
                            "there are several parts: pick a face of the one to bend (faces)"
                                .into(),
                        )
                    }
                }
            }
        };
        let dims = match p.json("lattice") {
            None | Some(Value::Null) => [3usize, 3, 3],
            Some(v) => {
                let a = v
                    .as_array()
                    .filter(|a| a.len() == 3)
                    .ok_or("lattice must be [nx, ny, nz], e.g. [3, 3, 3]")?;
                let mut d = [0usize; 3];
                for (k, x) in a.iter().enumerate() {
                    d[k] = x.as_u64().filter(|n| (2..=6).contains(n)).ok_or_else(|| {
                        format!("lattice[{k}] must be a whole number from 2 to 6 (got {x})")
                    })? as usize;
                }
                d
            }
        };
        let bb = occ(self.bodies[bi].shape.bounding_box())?.ok_or("the part is empty")?;
        let mut origin = bb.min;
        let mut size = sub(bb.max, bb.min);
        for k in 0..3 {
            if size[k] < 1e-6 {
                origin[k] -= 0.5;
                size[k] = 1.0;
            }
        }
        let node = |i: usize, j: usize, k: usize| -> V3 {
            [
                origin[0] + size[0] * i as f64 / (dims[0] - 1) as f64,
                origin[1] + size[1] * j as f64 / (dims[1] - 1) as f64,
                origin[2] + size[2] * k as f64 / (dims[2] - 1) as f64,
            ]
        };
        let idx = |i: usize, j: usize, k: usize| (i * dims[1] + j) * dims[2] + k;
        let mut moves = vec![[0.0; 3]; dims[0] * dims[1] * dims[2]];
        let mut warnings = Vec::new();
        let list = match p.json("lattice_moves") {
            None | Some(Value::Null) => vec![],
            Some(v) => v.as_array().cloned().ok_or("lattice_moves must be a list like [{\"i\": 0, \"j\": 0, \"k\": 1, \"xyz\": [3, 3, 0]}]")?,
        };
        for (n, m) in list.iter().enumerate() {
            let o = m.as_object().ok_or_else(|| format!("lattice_moves[{n}] must be an object like {{\"i\": 0, \"j\": 0, \"k\": 1, \"xyz\": [3, 3, 0]}}"))?;
            let ix = |key: &str, max: usize| -> R<usize> {
                o.get(key)
                    .and_then(Value::as_u64)
                    .map(|v| v as usize)
                    .filter(|v| *v < max)
                    .ok_or_else(|| {
                        format!("lattice_moves[{n}].{key} must be from 0 to {}", max - 1)
                    })
            };
            let (i, j, k) = (ix("i", dims[0])?, ix("j", dims[1])?, ix("k", dims[2])?);
            let d = o
                .get("xyz")
                .and_then(xyz_of)
                .ok_or_else(|| format!("lattice_moves[{n}].xyz must be [x, y, z] mm"))?;
            moves[idx(i, j, k)] = add(moves[idx(i, j, k)], d);
            if let Some((po, pn)) = mirror {
                let at = node(i, j, k);
                let target = reflect(at, po, pn);
                let mut best: Option<(usize, f64)> = None;
                for a in 0..dims[0] {
                    for b in 0..dims[1] {
                        for c in 0..dims[2] {
                            let dist = len(sub(node(a, b, c), target));
                            if best.is_none_or(|(_, e)| dist < e) {
                                best = Some((idx(a, b, c), dist));
                            }
                        }
                    }
                }
                let cell = size.iter().cloned().fold(f64::INFINITY, f64::min)
                    / (dims.iter().max().copied().unwrap_or(2) as f64);
                match best {
                    Some((q, dist)) if dist < 0.25 * cell => {
                        if q != idx(i, j, k) {
                            moves[q] = add(moves[q], sub(reflect(add(at, d), po, pn), target));
                        }
                    }
                    _ => warnings.push(format!("the mirror of lattice point {i},{j},{k} lands on no lattice point (the part is not centred on the plane), so it was not mirrored")),
                }
            }
        }
        let mut report = DeformReport {
            tol,
            refit_ok: true,
            ..Default::default()
        };
        // Pinned faces (a shape study's fixtures, loads and keep-outs; any
        // face a person wants held): the field is exactly zero around them.
        // Server-side params, deliberately not in gc-core's catalogue.
        let mut pins = Pins::default();
        for r in p.refs("pinned") {
            let name = r.strip_prefix("face:").unwrap_or(r);
            let (b, fi) = self.find_face(name).ok_or_else(|| {
                format!("pinned face `{name}` no longer exists — reselect the faces to hold")
            })?;
            if b != bi {
                return Err(format!(
                    "pinned face `{name}` is on another part than the one being bent"
                ));
            }
            pins.faces.push(fi);
        }
        if !pins.faces.is_empty() {
            let cell = (0..3)
                .map(|k| size[k] / (dims[k] - 1) as f64)
                .fold(f64::INFINITY, f64::min);
            pins.blend_mm = match p.length_opt("pin_blend_mm").map_err(perr)? {
                Some(b) if b >= 0.0 => b,
                Some(_) => return Err("pin_blend_mm must be 0 or more".into()),
                None => default_pin_blend(cell),
            };
            pins.margin_mm = PIN_MARGIN_MM;
        }
        let moved = moves.iter().any(|m| len(*m) > 0.0);
        if moved {
            let field = Field::Lattice {
                origin,
                size,
                dims: [dims[0] as u32, dims[1] as u32, dims[2] as u32],
                moves: moves.clone(),
            };
            let w = occ(self.bodies[bi].shape.warp_pinned(&field, &pins, tol)).map_err(|e| {
                format!("{e} — the lattice moves fold the part over itself; move the points less")
            })?;
            report.max_dev = w.max_deviation;
            report.faces_changed = w.faces_changed as usize;
            report.refit_ok = w.refit_ok;
            self.take_deformed(bi, fid, w.result);
        }
        report.warnings = warnings;
        let lattice = json!({
            "body": format!("body:{}", self.bodies[bi].id),
            "pinned_faces": p.refs("pinned"),
            "pin_blend_mm": r4(pins.blend_mm),
            "dims": dims,
            "origin": r4v(origin),
            "size": r4v(size),
            "moves": moves.iter().map(|m| r4v(*m)).collect::<Vec<_>>(),
        });
        let data = report.json("body_cage", None, Some(lattice));
        let msg = report.message(moved);
        self.feature_data.insert(fid.to_string(), data);
        Ok(msg)
    }

    /// Store a deformed body: the history is one to one, so every face keeps its name.
    fn take_deformed(&mut self, bi: usize, fid: &str, res: OpResult) {
        let mut names = propagate(&res, &[&self.bodies[bi].faces], &[], fid, "deform");
        dedupe(&res.shape, &mut names);
        self.bodies[bi].shape = res.shape;
        self.bodies[bi].faces = names;
    }
}

/// A face's cage layout for an agent (MCP `inspect_face_uv`): whether it can
/// take a cage and why not, which way u and v run, the grid nodes with their
/// indices, and each border's neighbour and crease (G2 needs a tangent one).
pub(super) fn inspect_face(rg: &Regen, face: &str, grid: Option<&Value>) -> R<Value> {
    let grid = int_pair(grid, "grid", 2, 12, [4, 4])?;
    let name = face.strip_prefix("face:").unwrap_or(face);
    let (bi, fi) = rg.find_face(name).ok_or_else(|| {
        format!("face `{name}` does not exist (find_faces lists the current faces)")
    })?;
    let b = &rg.bodies[bi];
    let probe = occ(b.shape.face_uv(fi, 3, 3))?;
    let u = field::Axis {
        n: grid[0],
        closed: probe.closed_u,
        order: 1,
    };
    let v = field::Axis {
        n: grid[1],
        closed: probe.closed_v,
        order: 1,
    };
    let su = if u.closed { u.n } else { u.n - 1 };
    let sv = if v.closed { v.n } else { v.n - 1 };
    let uv = occ(b
        .shape
        .face_uv(fi, (su * 4 + 1) as u32, (sv * 4 + 1) as u32))?;
    let ns = su * 4 + 1;
    let mut nodes = Vec::new();
    for j in 0..v.n {
        for i in 0..u.n {
            let q = (j * 4) * ns + i * 4;
            let border =
                (!u.closed && (i == 0 || i == u.n - 1)) || (!v.closed && (j == 0 || j == v.n - 1));
            nodes.push(json!({ "u": i, "v": j, "xyz": r4v(uv.points[q]), "normal": r4v(uv.normals[q]), "border": border }));
        }
    }
    let dir = |a: V3, b: V3| {
        let d = sub(b, a);
        let l = len(d);
        if l > 1e-12 {
            r4v(scale(d, 1.0 / l))
        } else {
            Value::Null
        }
    };
    let mid_j = (sv / 2) * 4;
    let mid_i = (su / 2) * 4;
    let sides: Vec<Value> = uv
        .sides
        .iter()
        .enumerate()
        .map(|(k, s)| {
            let closed = if k < 2 { u.closed } else { v.closed };
            let tangent = s.crease_deg.is_none_or(|c| c <= TANGENT_DEG);
            json!({
                "side": SIDES[k],
                "closed": closed,
                "neighbor": s.neighbor.and_then(|i| b.faces.get(i as usize)).map(|n| format!("face:{n}")),
                "neighbor_type": s.neighbor_surface.map(surface_word),
                "crease_deg": s.crease_deg.map(r4),
                "g2_possible": !closed && tangent,
            })
        })
        .collect();
    Ok(json!({
        "face": format!("face:{}", b.faces[fi as usize]),
        "part": format!("body:{}", b.id),
        "surface": surface_word(uv.surface),
        "cage_ok": uv.not_rectangular.is_none(),
        "why_not": uv.not_rectangular,
        "closed": [u.closed, v.closed],
        "grid": grid,
        "u_runs_along": dir(uv.points[mid_j * ns + mid_i], uv.points[mid_j * ns + mid_i + 1]),
        "v_runs_along": dir(uv.points[mid_j * ns + mid_i], uv.points[(mid_j + 1) * ns + mid_i]),
        "u_range": [r4(uv.u.0), r4(uv.u.1)],
        "v_range": [r4(uv.v.0), r4(uv.v.1)],
        "nodes": nodes,
        "sides": sides,
        "note": "Move points with deform (faces: [this face], moves: [{u, v, dn}]); border nodes stay while lock_border is true. u0/u1/v0/v1 are the borders at u = 0, u = grid − 1, v = 0, v = grid − 1.",
    }))
}

/// Shortest distance between neighbouring cage nodes.
fn grid_step(c: &Cage) -> f64 {
    let mut best = f64::INFINITY;
    for j in 0..c.v.n {
        for i in 0..c.u.n {
            let q = c.index(i, j);
            if i + 1 < c.u.n {
                best = best.min(len(sub(c.nodes[c.index(i + 1, j)], c.nodes[q])));
            }
            if j + 1 < c.v.n {
                best = best.min(len(sub(c.nodes[c.index(i, j + 1)], c.nodes[q])));
            }
        }
    }
    if best.is_finite() && best > 0.0 {
        best
    } else {
        1.0
    }
}

#[derive(Default)]
struct DeformReport {
    tol: f64,
    faces_changed: usize,
    max_dev: f64,
    edge_gap: f64,
    borders: Vec<Value>,
    warnings: Vec<String>,
    refit_ok: bool,
}

impl DeformReport {
    fn worst_gap(&self) -> Option<f64> {
        self.borders
            .iter()
            .filter_map(|b| b["gap_deg"].as_f64())
            .reduce(f64::max)
    }

    fn json(&self, mode: &str, cages: Option<&[Cage]>, lattice: Option<Value>) -> Value {
        let mut out = json!({
            "mode": mode,
            "faces_changed": self.faces_changed,
            "max_deviation_mm": r4(self.max_dev),
            "refit_tolerance_mm": self.tol,
            "refit_ok": self.refit_ok && self.max_dev <= self.tol,
            "border_tangent_gap_deg": self.borders,
            "worst_border_gap_deg": self.worst_gap().map(r4),
            "warnings": self.warnings,
        });
        if let Some(cages) = cages {
            out["cages"] = cages
                .iter()
                .map(|c| {
                    let (ns, nt) = c.coarse();
                    let fns = 2 * ns - 1;
                    let mut pts = Vec::with_capacity(ns * nt * 3);
                    let mut nrm = Vec::with_capacity(ns * nt * 3);
                    for b in 0..nt {
                        for a in 0..ns {
                            let q = (2 * b) * fns + 2 * a;
                            pts.extend(c.uv.points[q].iter().map(|x| r4(*x)));
                            nrm.extend(c.uv.normals[q].iter().map(|x| r4(*x)));
                        }
                    }
                    json!({
                        "face": format!("face:{}", c.name),
                        "grid": [c.u.n, c.v.n],
                        "closed": [c.u.closed, c.v.closed],
                        "orders": [c.u.order, c.v.order],
                        "surface": surface_word(c.uv.surface),
                        "nodes": c.nodes.iter().map(|n| r4v(*n)).collect::<Vec<_>>(),
                        "normals": c.normals.iter().map(|n| r4v(*n)).collect::<Vec<_>>(),
                        "locked": c.locked,
                        "offsets": c.offsets.iter().map(|n| r4v(*n)).collect::<Vec<_>>(),
                        "samples": { "n": [ns, nt], "points": pts, "normals": nrm },
                    })
                })
                .collect::<Vec<_>>()
                .into();
        }
        if let Some(l) = lattice {
            out["lattice"] = l;
        }
        out
    }

    /// The status message: None when all is well (then the status is ok).
    fn message(&self, moved: bool) -> Option<String> {
        let mut parts = self.warnings.clone();
        if moved && self.max_dev > self.tol {
            parts.push(format!(
                "the rebuilt surface strays up to {:.3} mm from the cage (tolerance {} mm); add grid points or move them less",
                self.max_dev, self.tol
            ));
        }
        (!parts.is_empty()).then(|| parts.join("; "))
    }
}

#[cfg(test)]
mod tests {
    use super::field::*;

    #[test]
    fn smooth_maps_are_flat_at_the_ends() {
        for order in 1..=2u8 {
            let d = (smooth_map(order, 1e-4) - smooth_map(order, 0.0)) / 1e-4;
            assert!(d < 1e-3, "order {order} slope {d}");
            assert!((smooth_map(order, 0.5) - 0.5).abs() < 1e-12);
        }
        assert_eq!(smooth_map(0, 0.3), 0.3);
    }

    #[test]
    fn the_field_interpolates_its_nodes() {
        let u = Axis {
            n: 4,
            closed: false,
            order: 1,
        };
        let v = Axis {
            n: 4,
            closed: false,
            order: 1,
        };
        let mut nodes = vec![[0.0; 3]; 16];
        nodes[5] = [0.0, 0.0, 5.0];
        nodes[6] = [0.0, 0.0, 5.0];
        for j in 0..4 {
            for i in 0..4 {
                let d = eval(u, v, &nodes, u.node(i), v.node(j));
                assert!((d[2] - nodes[j * 4 + i][2]).abs() < 1e-9, "{i} {j} {d:?}");
            }
        }
        // Flat at the border with G1.
        let a = eval(u, v, &nodes, 0.0, 0.5)[2];
        let b = eval(u, v, &nodes, 1e-4, 0.5)[2];
        assert!(a.abs() < 1e-12 && (b - a).abs() / 1e-4 < 1e-2);
    }

    #[test]
    fn a_closed_direction_wraps() {
        let u = Axis {
            n: 4,
            closed: true,
            order: 0,
        };
        let v = Axis {
            n: 3,
            closed: false,
            order: 0,
        };
        let mut nodes = vec![[0.0; 3]; 12];
        nodes[4] = [1.0, 0.0, 0.0]; // u0 v1
        let a = eval(u, v, &nodes, 0.0, 0.5);
        let b = eval(u, v, &nodes, 1.0, 0.5);
        assert!((a[0] - 1.0).abs() < 1e-9 && (a[0] - b[0]).abs() < 1e-9);
        // Smooth across the seam: the slopes either side agree.
        let l = eval(u, v, &nodes, 0.999, 0.5)[0];
        let r = eval(u, v, &nodes, 0.001, 0.5)[0];
        assert!((l - r).abs() < 1e-6, "{l} {r}");
    }

    #[test]
    fn falloff_fades_to_zero() {
        for cubic in [false, true] {
            assert!((falloff(cubic, 0.0) - 1.0).abs() < 1e-12);
            assert!(falloff(cubic, 1.0).abs() < 1e-12);
            assert!((falloff(cubic, 0.5) - 0.5).abs() < 1e-12);
        }
    }
}
