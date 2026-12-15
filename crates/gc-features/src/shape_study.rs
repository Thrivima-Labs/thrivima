//! Shape studies on a real solid: gc-gen's [`gc_gen::shape`] optimisers,
//! evaluated by warping the B-rep (gc-occt, the same `warp_pinned` the
//! `deform` feature's `body_cage` calls) and analysing the result with
//! gc-fea through the same voxel mesher and classifier as `POST …/fea`.
//!
//! One evaluation, in order, each a possible reject:
//! 1. warp the source by the lattice offsets, pinned faces held exactly;
//! 2. solid check: BRepCheck, one solid in one closed shell, no free edges,
//!    no collapsed faces, no crossing faces (self-intersection);
//! 3. every pinned face compared with the source's at a 7 × 7 grid of its
//!    surface: any displacement above 1e-9 mm is a reject;
//! 4. mass = B-rep volume × density;
//! 5. gc-fea: voxel tetrahedra from `Shape::classify_points`, boundary
//!    fitted to the tessellation, linear static solve, gc-fea's print
//!    criterion → safety factor and where;
//! 6. printability on the tessellation (gc-gen `print::check`): thinnest
//!    member, overhang beyond 45°, build volume.
//!
//! `Shape` is not `Send`: each worker thread reads the source from BREP
//! bytes once (topology indices survive the round trip) and keeps it.

use crate::regen::analysis::shape_mesh;
use crate::regen::fea::BodyDomain;
use gc_fea::mesh::MeshOptions;
use gc_fea::solve::{SolveOptions, Study};
use gc_gen::print::PrintRules;
use gc_gen::shape::{Cage, ShapeEval, ShapeObjective, V3};
use gc_occt::deform::{Field, Pins};
use gc_occt::Shape;
use std::cell::RefCell;
use std::time::{Duration, Instant};

/// Everything an evaluation needs, all plain data (shared across threads).
#[derive(Clone)]
pub struct Setup {
    /// A key for the worker threads' cached source shape.
    pub key: u64,
    pub brep: Vec<u8>,
    pub cage: Cage,
    pub pins: Pins,
    pub refit_tolerance_mm: f64,
    pub study: Study,
    pub element_size_mm: f64,
    pub density_g_cm3: f64,
    pub rules: PrintRules,
    /// Worker threads for a batch (each solve then runs single-threaded).
    pub workers: usize,
    /// Most time one evaluation may take.
    pub eval_timeout: Duration,
    /// Run OCCT's self-interference test on every evaluation (slow) rather
    /// than on the final candidates only.
    pub self_intersection_each: bool,
    /// Where the fold check samples the map's Jacobian: grid points inside
    /// the source solid ([`fold_points`]).
    pub fold_points: Vec<V3>,
}

/// A 16 × 16 × 16 grid over the lattice box, kept where it is inside the
/// source solid (ray parity on its tessellation): the material whose local
/// orientation a warp must preserve.
pub fn fold_points(shape: &Shape, cage: &Cage) -> Result<Vec<V3>, String> {
    let (m, _) = shape_mesh(shape)?;
    let par = gc_fea::trisoup::Parity::new(&m.positions, &m.indices);
    let n = 16;
    let mut out = Vec::new();
    for i in 0..n {
        for j in 0..n {
            for k in 0..n {
                let p: V3 = [
                    cage.origin[0] + cage.size[0] * (i as f64 + 0.5) / n as f64,
                    cage.origin[1] + cage.size[1] * (j as f64 + 0.5) / n as f64,
                    cage.origin[2] + cage.size[2] * (k as f64 + 0.5) / n as f64,
                ];
                if par.inside(p) {
                    out.push(p);
                }
            }
        }
    }
    Ok(out)
}

/// Smallest Jacobian determinant of the lattice map a candidate may have:
/// a volume element may shrink to 20 % of itself, not further.
pub const MIN_JACOBIAN: f64 = 0.2;

/// Largest difference between the FEA voxel mesh's volume and the B-rep's
/// before a candidate is a reject (a crossing surface loses voxels).
pub const MAX_VOLUME_MISMATCH: f64 = 0.015;

/// The smallest Jacobian determinant of p ↦ p + D(p) (lattice × pin ramp)
/// at `samples` (points inside the material), by central differences, and
/// where. Above zero, the material keeps its orientation everywhere: the
/// warp does not turn it inside out locally. (Distant faces meeting is
/// caught by the full self-intersection check on the final candidates.)
pub fn fold_check(
    src: &Shape,
    cage: &Cage,
    pins: &Pins,
    offsets: &[V3],
    samples: &[V3],
) -> Result<(f64, V3), String> {
    if offsets.iter().all(|o| o.iter().all(|v| *v == 0.0)) || samples.is_empty() {
        return Ok((1.0, [0.0; 3]));
    }
    let h = 1e-3 * cage.size.iter().cloned().fold(0.0, f64::max).max(1.0);
    let mut pts = Vec::with_capacity(samples.len() * 6);
    let centres = samples;
    for c in samples {
        for a in 0..3 {
            for sgn in [-1.0, 1.0] {
                let mut p = *c;
                p[a] += sgn * h;
                pts.push(p);
            }
        }
    }
    let d = field_at(src, cage, pins, offsets, &pts)?;
    let mut best = (f64::INFINITY, [0.0; 3]);
    for (q, c) in centres.iter().enumerate() {
        let mut j = [[0.0; 3]; 3];
        for a in 0..3 {
            let (m, p) = (d[q * 6 + 2 * a], d[q * 6 + 2 * a + 1]);
            for r in 0..3 {
                j[r][a] = (p[r] - m[r]) / (2.0 * h) + if r == a { 1.0 } else { 0.0 };
            }
        }
        let det = j[0][0] * (j[1][1] * j[2][2] - j[1][2] * j[2][1])
            - j[0][1] * (j[1][0] * j[2][2] - j[1][2] * j[2][0])
            + j[0][2] * (j[1][0] * j[2][1] - j[1][1] * j[2][0]);
        if det < best.0 {
            best = (det, *c);
        }
    }
    Ok(best)
}

thread_local! {
    static SOURCE: RefCell<Option<(u64, Shape)>> = const { RefCell::new(None) };
}

fn with_source<T>(s: &Setup, f: impl FnOnce(&Shape) -> T) -> Result<T, String> {
    SOURCE.with(|c| {
        let mut c = c.borrow_mut();
        if c.as_ref().is_none_or(|(k, _)| *k != s.key) {
            let shape = Shape::from_brep_bin(&s.brep)
                .map_err(|e| format!("reading the source solid: {e}"))?;
            *c = Some((s.key, shape));
        }
        Ok(f(&c.as_ref().expect("set above").1))
    })
}

pub struct Objective {
    pub setup: Setup,
}

/// Largest distance between a face of `a` and the same face of `b`, sampled
/// on a 7 × 7 grid of its (u, v) box, mm.
pub fn face_displacement(a: &Shape, b: &Shape, face: u32) -> Result<f64, String> {
    let fa = a.face_uv(face, 7, 7).map_err(|e| e.to_string())?;
    let fb = b.face_uv(face, 7, 7).map_err(|e| e.to_string())?;
    if fa.points.len() != fb.points.len() {
        return Ok(f64::INFINITY);
    }
    Ok(fa
        .points
        .iter()
        .zip(&fb.points)
        .map(|(p, q)| {
            ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt()
        })
        .fold(0.0, f64::max))
}

/// The warped solid for these handle offsets (the source itself when none moves).
pub fn warp(
    source: &Shape,
    cage: &Cage,
    pins: &Pins,
    tol: f64,
    offsets: &[V3],
) -> Result<(Shape, f64), String> {
    if offsets.iter().all(|o| o.iter().all(|v| *v == 0.0)) {
        return Ok((source.clone(), 0.0));
    }
    let field = Field::Lattice {
        origin: cage.origin,
        size: cage.size,
        dims: cage.dims.map(|d| d as u32),
        moves: offsets.to_vec(),
    };
    let w = source
        .warp_pinned(&field, pins, tol)
        .map_err(|e| format!("the lattice moves fold the part over itself: {e}"))?;
    Ok((w.result.shape, w.max_deviation))
}

fn reject(why: String) -> ShapeEval {
    ShapeEval {
        ok: false,
        reject: Some(why),
        ..Default::default()
    }
}

impl Objective {
    fn eval_on(&self, src: &Shape, offsets: &[V3], threads: usize) -> ShapeEval {
        let s = &self.setup;
        let t0 = Instant::now();
        let mut stage = [0.0; 5];
        let lap = |t: &mut Instant| {
            let ms = t.elapsed().as_secs_f64() * 1e3;
            *t = Instant::now();
            ms
        };
        let mut t = Instant::now();
        // A fold (the map's Jacobian determinant reaching zero) is a reject
        // before any kernel work: the warp would cross faces.
        let (jmin, jat) = match fold_check(src, &s.cage, &s.pins, offsets, &s.fold_points) {
            Ok(x) => x,
            Err(e) => return reject(e),
        };
        if jmin < MIN_JACOBIAN {
            return ShapeEval { min_jacobian: jmin, ..reject(format!("the lattice folds the part: Jacobian determinant {jmin:.3} at ({:.1}, {:.1}, {:.1}) mm (limit {MIN_JACOBIAN})", jat[0], jat[1], jat[2])) };
        }
        let (shape, dev) = match warp(src, &s.cage, &s.pins, s.refit_tolerance_mm, offsets) {
            Ok(x) => x,
            Err(e) => return reject(e),
        };
        stage[0] = lap(&mut t);
        // Crossing faces are checked by the fold test above during a search
        // (the BOP self-interference test costs seconds on refitted faces);
        // final candidates get the full check (`self_intersection_check`).
        let chk = match shape.solid_check(s.self_intersection_each) {
            Ok(c) => c,
            Err(e) => return reject(format!("solid check failed: {e}")),
        };
        if !chk.ok() {
            return reject(format!(
                "invalid solid: BRepCheck {}, {} solid(s), {} shell(s), {} free edge(s), {} self-intersection(s), {} collapsed face(s), volume {:.1} mm³",
                if chk.valid { "ok" } else { "faulty" },
                chk.solids,
                chk.shells,
                chk.free_edges,
                chk.self_intersections,
                chk.collapsed_faces,
                chk.volume
            ));
        }
        let mut pinned_move: f64 = 0.0;
        for &f in &s.pins.faces {
            match face_displacement(src, &shape, f) {
                Ok(d) => pinned_move = pinned_move.max(d),
                Err(e) => return reject(format!("pinned face {f} could not be compared: {e}")),
            }
        }
        if pinned_move > 1e-9 {
            return reject(format!("a pinned face moved {pinned_move:.6} mm"));
        }
        stage[1] = lap(&mut t);
        let (mesh, _) = match shape_mesh(&shape) {
            Ok(m) => m,
            Err(e) => return reject(format!("tessellating the solid: {e}")),
        };
        stage[2] = lap(&mut t);
        let deadline = Instant::now() + s.eval_timeout;
        // Ray parity on the solid's tessellation: OCCT's classifier costs
        // ~30 ms a point on refitted faces (measured), parity microseconds.
        // `POST …/fea` does the same for any body with free-form faces.
        let domain = BodyDomain::new(&shape, &mesh, deadline).with_parity(&mesh);
        let mo = MeshOptions {
            element_size: s.element_size_mm,
            deadline: Some(deadline),
            ..Default::default()
        };
        let so = SolveOptions {
            deadline: Some(deadline),
            threads,
            ..Default::default()
        };
        let run = match gc_fea::run::run(&domain, s.study.clone(), &mo, &so) {
            Ok(r) => r,
            Err(e) => return reject(format!("gc-fea: {e}")),
        };
        stage[3] = lap(&mut t);
        // A surface that crosses itself shows up as voxel material missing
        // (ray parity counts the overlap as outside): valid shapes agree
        // within 0.01 % on the bracket, so 1.5 % is a reject.
        let vol_err = run.mesh.report.mesh_volume / chk.volume - 1.0;
        if vol_err.abs() > MAX_VOLUME_MISMATCH {
            return reject(format!(
                "invalid solid: the voxel mesh holds {:.1} mm³ against the B-rep's {:.1} mm³ ({:+.2} %): the surface crosses itself",
                run.mesh.report.mesh_volume,
                chk.volume,
                100.0 * vol_err
            ));
        }
        // Utilisation each handle sees: Bernstein-weighted 4-norm.
        let n = s.cage.n();
        let mut acc = vec![0.0; n];
        let mut wacc = vec![0.0; n];
        for t in 0..run.mesh.tets.len() {
            let p = run.mesh.centroid(t);
            let v = run.mesh.volume(t);
            let u = run.eval.per_element[t].u;
            for (h, w) in s.cage.weights(p).into_iter().enumerate() {
                acc[h] += w * v * u.powi(4);
                wacc[h] += w * v;
            }
        }
        let handle_utilisation = acc
            .iter()
            .zip(&wacc)
            .map(|(a, w)| if *w > 0.0 { (a / w).powf(0.25) } else { 0.0 })
            .collect();
        let gm = gc_gen::mesh::Mesh {
            positions: mesh.positions.clone(),
            indices: mesh.indices.clone(),
        };
        let pr = gc_gen::print::check(&gm, &s.rules);
        stage[4] = lap(&mut t);
        let crit = &run.eval.critical;
        let (_, dmax) = run.max_deflection();
        ShapeEval {
            ok: true,
            reject: None,
            mass_g: chk.volume * s.density_g_cm3 / 1000.0,
            volume_mm3: chk.volume,
            mesh_volume_mm3: run.mesh.report.mesh_volume,
            safety_factor: run.eval.min_safety_factor,
            sf_at_mm: crit.at,
            governing: crit.mode.words().to_string(),
            max_displacement_mm: dmax,
            thinnest_mm: pr.thinnest_mm,
            thinnest_p1_mm: pr.thinnest_p1_mm,
            overhang_mm2: pr.overhang_area_mm2,
            overhang_frac: pr.overhang_frac,
            extents_mm: pr.extents_mm,
            fits_build_volume: pr.fits_build_volume,
            pinned_move_mm: pinned_move,
            refit_deviation_mm: dev,
            handle_utilisation,
            tets: run.mesh.tets.len(),
            solve_ms: t0.elapsed().as_secs_f64() * 1e3,
            min_jacobian: jmin,
            stage_ms: stage,
        }
    }
}

/// Warp and run the full validity check (OCCT self-interference included).
pub fn full_check(setup: &Setup, offsets: &[V3]) -> Option<String> {
    let src = match Shape::from_brep_bin(&setup.brep) {
        Ok(s) => s,
        Err(e) => return Some(format!("reading the source solid: {e}")),
    };
    let (shape, _) = match warp(
        &src,
        &setup.cage,
        &setup.pins,
        setup.refit_tolerance_mm,
        offsets,
    ) {
        Ok(x) => x,
        Err(e) => return Some(e),
    };
    match shape.solid_check(true) {
        Ok(c) if c.ok() => None,
        Ok(c) => Some(format!(
            "invalid solid (full check): BRepCheck {}, {} shell(s), {} free edge(s), {} self-intersection(s), {} collapsed face(s)",
            if c.valid { "ok" } else { "faulty" },
            c.shells,
            c.free_edges,
            c.self_intersections,
            c.collapsed_faces
        )),
        Err(e) => Some(format!("solid check failed: {e}")),
    }
}

impl ShapeObjective for Objective {
    fn validate(&self, batch: &[Vec<V3>]) -> Vec<Option<String>> {
        std::thread::scope(|sc| {
            let hs: Vec<_> = batch
                .iter()
                .map(|o| sc.spawn(|| full_check(&self.setup, o)))
                .collect();
            hs.into_iter()
                .map(|h| {
                    h.join()
                        .unwrap_or_else(|_| Some("the validity check crashed".into()))
                })
                .collect()
        })
    }

    fn evaluate(&self, offsets: &[V3]) -> ShapeEval {
        let threads = std::thread::available_parallelism()
            .map(|n| n.get().min(8))
            .unwrap_or(1);
        with_source(&self.setup, |src| self.eval_on(src, offsets, threads)).unwrap_or_else(reject)
    }

    fn evaluate_many(&self, batch: &[Vec<V3>]) -> Vec<ShapeEval> {
        let workers = self.setup.workers.clamp(1, batch.len().max(1));
        if workers <= 1 {
            return batch.iter().map(|o| self.evaluate(o)).collect();
        }
        // Static round-robin assignment: which thread solves which point
        // does not change any result (each solve is deterministic and
        // single-threaded), only the wall time.
        let mut out: Vec<Option<ShapeEval>> = vec![None; batch.len()];
        std::thread::scope(|sc| {
            let handles: Vec<_> = (0..workers)
                .map(|w| {
                    sc.spawn(move || {
                        (w..batch.len())
                            .step_by(workers)
                            .map(|i| {
                                (
                                    i,
                                    with_source(&self.setup, |src| self.eval_on(src, &batch[i], 1))
                                        .unwrap_or_else(reject),
                                )
                            })
                            .collect::<Vec<_>>()
                    })
                })
                .collect();
            for h in handles {
                // A crashed thread leaves its points empty: they come back as rejects.
                if let Ok(v) = h.join() {
                    for (i, e) in v {
                        out[i] = Some(e);
                    }
                }
            }
        });
        out.into_iter()
            .map(|e| e.unwrap_or_else(|| reject("an evaluation thread crashed".into())))
            .collect()
    }
}

/// The handles whose lattice cell (node ± half a step, the Voronoi cell)
/// overlaps the bounding box of any of `faces` of `shape`.
pub fn pinned_handles(shape: &Shape, cage: &Cage, faces: &[u32]) -> Result<Vec<bool>, String> {
    let mut pinned = vec![false; cage.n()];
    for &f in faces {
        let face = shape
            .sub_shape(gc_occt::TopoKind::Face, f)
            .map_err(|e| e.to_string())?;
        let bb = face
            .bounding_box()
            .map_err(|e| e.to_string())?
            .ok_or("an empty pinned face")?;
        for (h, p) in pinned.iter_mut().enumerate() {
            let (lo, hi) = cage.cell(h);
            if (0..3).all(|a| bb.min[a] <= hi[a] && bb.max[a] >= lo[a]) {
                *p = true;
            }
        }
    }
    Ok(pinned)
}

/// The lattice the `deform` feature puts around a body (its optimal
/// bounding box, a flat axis widened to 1 mm), so a study's offsets mean
/// the same thing in the applied feature.
pub fn cage_for(shape: &Shape, dims: [usize; 3]) -> Result<Cage, String> {
    let bb = shape
        .bounding_box()
        .map_err(|e| e.to_string())?
        .ok_or("the part is empty")?;
    let mut origin = bb.min;
    let mut size = [
        bb.max[0] - bb.min[0],
        bb.max[1] - bb.min[1],
        bb.max[2] - bb.min[2],
    ];
    for k in 0..3 {
        if size[k] < 1e-6 {
            origin[k] -= 0.5;
            size[k] = 1.0;
        }
    }
    Ok(Cage { dims, origin, size })
}

/// The largest mirror plane of the solid, if one exists: for each axis
/// plane through the bounding-box centre, the solid is mirrored and the
/// symmetric difference of volume measured (common volume vs the part's).
/// Returns (axis, position, mismatch fraction) of the best plane under 1e-4.
pub fn detect_mirror(shape: &Shape) -> Result<Option<(usize, f64, f64)>, String> {
    let bb = shape
        .bounding_box()
        .map_err(|e| e.to_string())?
        .ok_or("the part is empty")?;
    let vol = shape.volume().map_err(|e| e.to_string())?;
    let mut best: Option<(usize, f64, f64, f64)> = None;
    for a in 0..3 {
        let c = 0.5 * (bb.min[a] + bb.max[a]);
        let mut origin = [0.0; 3];
        origin[a] = c;
        let mut normal = [0.0; 3];
        normal[a] = 1.0;
        let m = shape
            .mirror(origin, normal)
            .map_err(|e| e.to_string())?
            .shape;
        let common = shape.common(&[m]).map_err(|e| e.to_string())?;
        let cv = common.shape.volume().map_err(|e| e.to_string())?;
        let mismatch = (vol - cv).abs() / vol.max(1e-9);
        // The plane's area across the part: the largest plane is the one
        // with the biggest section (the two others extents multiplied).
        let area = (0..3)
            .filter(|&k| k != a)
            .map(|k| bb.max[k] - bb.min[k])
            .product::<f64>();
        if mismatch < 1e-4 && best.is_none_or(|b| area > b.3) {
            best = Some((a, c, mismatch, area));
        }
    }
    Ok(best.map(|b| (b.0, b.1, b.2)))
}

/// The `deform` feature that reproduces a candidate: `body_cage` with the
/// winning `lattice_moves` (mirror images written out), the pinned faces
/// and the same refit tolerance and pin blend the study used.
pub fn deform_params(
    dims: [usize; 3],
    moves: Vec<serde_json::Value>,
    body_face: &str,
    pinned: &[String],
    refit_tolerance_mm: f64,
    pin_blend_mm: f64,
) -> std::collections::BTreeMap<String, gc_core::ParamValue> {
    use gc_core::ParamValue;
    let mut p = std::collections::BTreeMap::new();
    p.insert("mode".into(), ParamValue::Choice("body_cage".into()));
    p.insert(
        "faces".into(),
        ParamValue::Refs(vec![body_face.to_string()]),
    );
    p.insert("lattice".into(), ParamValue::Json(serde_json::json!(dims)));
    p.insert(
        "lattice_moves".into(),
        ParamValue::Json(serde_json::Value::Array(moves)),
    );
    p.insert("pinned".into(), ParamValue::Refs(pinned.to_vec()));
    p.insert(
        "pin_blend_mm".into(),
        ParamValue::Expr(format!("{:.4} mm", pin_blend_mm)),
    );
    p.insert(
        "refit_tolerance_mm".into(),
        ParamValue::Expr(format!("{refit_tolerance_mm} mm")),
    );
    p
}

/// Tessellate for export at `chord_mm` (angular 0.12 rad, the app's print
/// STL angle) and measure the dihedral angles: over every edge, and over
/// the edges inside B-rep faces only (the B-rep's own edges excluded).
pub fn stl_quality(
    shape: &Shape,
    chord_mm: f64,
) -> Result<
    (
        gc_occt::Mesh,
        gc_gen::dihedral::DihedralStats,
        gc_gen::dihedral::DihedralStats,
    ),
    String,
> {
    let m = shape
        .mesh_fresh(chord_mm, 0.12)
        .map_err(|e| e.to_string())?;
    let gm = gc_gen::mesh::Mesh {
        positions: m.positions.clone(),
        indices: m.indices.clone(),
    };
    let all = gc_gen::dihedral::stats(&gm);
    let mut face_of = vec![u32::MAX; m.indices.len() / 3];
    for &(f, s, c) in &m.face_ranges {
        for t in (s / 3)..((s + c) / 3) {
            face_of[t as usize] = f;
        }
    }
    let inner = gc_gen::dihedral::stats_with(&gm, &|a, b| face_of[a] != face_of[b]);
    Ok((m, all, inner))
}

/// An element size for about `tets` tetrahedra on this solid (two
/// significant figures), as `POST …/fea` picks its automatic one.
pub fn auto_element_size(shape: &Shape, tets: usize) -> Result<f64, String> {
    let (mesh, _) = shape_mesh(shape)?;
    let domain = BodyDomain::new(shape, &mesh, Instant::now() + Duration::from_secs(30));
    let s = gc_fea::mesh::size_for(&domain, tets);
    let d = 10f64.powi(s.log10().floor() as i32 - 1);
    Ok(((s / d).round() * d).max(0.1))
}

/// The displacement field the warp applies (Bernstein lattice × the pin
/// ramp), evaluated at points: for the morph, which is then exact in t
/// (the field is linear in the offsets, so a frame at t is p + t·D(p)).
/// Pin boxes are the faces' bounding boxes grown by the margin.
pub fn field_at(
    shape: &Shape,
    cage: &Cage,
    pins: &Pins,
    offsets: &[V3],
    pts: &[V3],
) -> Result<Vec<V3>, String> {
    let mut boxes = Vec::new();
    for &f in &pins.faces {
        let face = shape
            .sub_shape(gc_occt::TopoKind::Face, f)
            .map_err(|e| e.to_string())?;
        let bb = face
            .bounding_box_fast()
            .map_err(|e| e.to_string())?
            .ok_or("an empty pinned face")?;
        boxes.push((
            bb.min.map(|v| v - pins.margin_mm),
            bb.max.map(|v| v + pins.margin_mm),
        ));
    }
    Ok(pts
        .iter()
        .map(|&p| {
            let mut w: f64 = 1.0;
            for (lo, hi) in &boxes {
                let d = (0..3)
                    .map(|a| (lo[a] - p[a]).max(0.0).max(p[a] - hi[a]).powi(2))
                    .sum::<f64>()
                    .sqrt();
                if d <= 0.0 {
                    w = 0.0;
                    break;
                }
                if pins.blend_mm > 0.0 && d < pins.blend_mm {
                    let r = d / pins.blend_mm;
                    w = w.min(r * r * (3.0 - 2.0 * r));
                }
            }
            if w == 0.0 {
                [0.0; 3]
            } else {
                cage.displacement(offsets, p).map(|v| v * w)
            }
        })
        .collect())
}
