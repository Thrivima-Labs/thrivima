//! Platform solid features in regeneration:
//! - `height_field_slab`: smooth bicubic B-spline height-field slab oriented on a plane frame
//! - `full_round`: 3-face tangent full-round fillet replacing the middle face
//! - `face_fillet`: constant-radius rolling-ball fillet between two faces (adjacent or bridged)
//! - Multi-loop holed `loft` inner hole wire matching helper.

use super::{occ, perr, propagate, Params, Regen, R};
use crate::sketch::Frame;
use gc_occt::{Shape, SurfaceType, TopoKind};

/// Parse a JSON 2D array of positive finite heights (e.g. `[[10,12,10],[12,18,12],[10,12,10]]`).
/// Returns `(rows, cols, flat_row_major)`.
fn parse_height_grid(raw: &str) -> R<(u32, u32, Vec<f64>)> {
    let val: serde_json::Value = serde_json::from_str(raw.trim())
        .map_err(|e| format!("heights must be a JSON 2D array of numbers: {e}"))?;
    let rows_arr = val
        .as_array()
        .ok_or_else(|| "heights must be a JSON 2D array (e.g. [[10,12],[12,14]])".to_string())?;
    let rows = rows_arr.len();
    if rows < 2 {
        return Err(format!(
            "heights grid must have at least 2 rows (got {rows})"
        ));
    }
    let mut cols: Option<usize> = None;
    let mut flat = Vec::new();
    for (r, row_val) in rows_arr.iter().enumerate() {
        let row = row_val.as_array().ok_or_else(|| {
            format!("heights row {r} must be a JSON array of numbers")
        })?;
        match cols {
            None => {
                if row.len() < 2 {
                    return Err(format!(
                        "heights grid must have at least 2 columns (got {})",
                        row.len()
                    ));
                }
                cols = Some(row.len());
                flat.reserve(rows * row.len());
            }
            Some(c) if row.len() != c => {
                return Err(format!(
                    "heights grid must be rectangular: row 0 has {c} columns, row {r} has {}",
                    row.len()
                ));
            }
            _ => {}
        }
        for (c, cell) in row.iter().enumerate() {
            let h = cell.as_f64().ok_or_else(|| {
                format!("heights[{r}][{c}] must be a number")
            })?;
            if !h.is_finite() || h <= 0.0 {
                return Err(format!(
                    "heights[{r}][{c}] must be a finite positive number (got {h})"
                ));
            }
            flat.push(h);
        }
    }
    Ok((rows as u32, cols.unwrap_or(0) as u32, flat))
}

fn is_world_top(fr: &Frame) -> bool {
    let approx_v = |a: [f64; 3], b: [f64; 3]| {
        (a[0] - b[0]).abs() < 1e-9 && (a[1] - b[1]).abs() < 1e-9 && (a[2] - b[2]).abs() < 1e-9
    };
    approx_v(fr.origin, [0.0, 0.0, 0.0])
        && approx_v(fr.x, [1.0, 0.0, 0.0])
        && approx_v(fr.y, [0.0, 1.0, 0.0])
        && approx_v(fr.n, [0.0, 0.0, 1.0])
}

/// Deterministic semantic face names for a local height-field slab (`bottom`, `top`,
/// `front`, `right`, `back`, `left`).
fn slab_face_names(shape: &Shape, fid: &str) -> R<Vec<String>> {
    let descs = occ(shape.faces())?;
    let mut names = Vec::with_capacity(descs.len());
    let mut used = std::collections::HashSet::new();
    for (i, d) in descs.iter().enumerate() {
        let base = if d.surface != SurfaceType::Plane {
            "top"
        } else if let Some(n) = d.normal {
            if n[2] < -0.9 {
                "bottom"
            } else if n[2] > 0.9 {
                "top"
            } else if n[1] < -0.9 {
                "front"
            } else if n[0] > 0.9 {
                "right"
            } else if n[1] > 0.9 {
                "back"
            } else if n[0] < -0.9 {
                "left"
            } else {
                "slab"
            }
        } else {
            "slab"
        };
        let cand = format!("{fid}.{base}");
        if used.insert(cand.clone()) {
            names.push(cand);
        } else {
            names.push(format!("{fid}.slab.{i}"));
        }
    }
    Ok(names)
}

impl Regen {
    pub(super) fn height_field_slab(&mut self, fid: &str, p: &Params<'_>) -> R<Option<String>> {
        let width = p.length("width").map_err(perr)?;
        let depth = p.length("depth").map_err(perr)?;
        if !(width > 1e-6) {
            return Err("Width must be greater than 0".into());
        }
        if !(depth > 1e-6) {
            return Err("Depth must be greater than 0".into());
        }
        let (rows, cols, heights) = parse_height_grid(p.text("heights"))?;
        let local = occ(Shape::make_height_field_slab(
            width, depth, rows, cols, &heights,
        ))?;
        let local_names = slab_face_names(&local, fid)?;

        let plane_ref = p
            .refs("plane")
            .first()
            .map(String::as_str)
            .unwrap_or("plane:top");
        let fr = self.plane_frame(plane_ref)?;

        let (shape, names) = if is_world_top(&fr) {
            (local, local_names)
        } else {
            let mat = [
                fr.x[0], fr.y[0], fr.n[0], fr.origin[0],
                fr.x[1], fr.y[1], fr.n[1], fr.origin[1],
                fr.x[2], fr.y[2], fr.n[2], fr.origin[2],
                0.0,     0.0,     0.0,     1.0,
            ];
            let tr = occ(local.transform(&mat))?;
            let names = propagate(&tr, &[&local_names], &[], fid, "slab");
            (tr.shape, names)
        };

        self.apply_op(
            fid,
            p.choice("operation"),
            shape,
            names,
            &p.refs("merge_scope").to_vec(),
        )?;
        Ok(None)
    }

    pub(super) fn full_round(&mut self, fid: &str, p: &Params<'_>) -> R<Option<String>> {
        let side_a_ref = Self::first_ref(p, "side_a")?;
        let middle_ref = Self::first_ref(p, "middle")?;
        let side_b_ref = Self::first_ref(p, "side_b")?;

        let (bi_a, fi_a) = self
            .find_face(side_a_ref)
            .ok_or_else(|| format!("side_a face `{side_a_ref}` no longer exists"))?;
        let (bi_m, fi_m) = self
            .find_face(middle_ref)
            .ok_or_else(|| format!("middle face `{middle_ref}` no longer exists"))?;
        let (bi_b, fi_b) = self
            .find_face(side_b_ref)
            .ok_or_else(|| format!("side_b face `{side_b_ref}` no longer exists"))?;

        if bi_a != bi_m || bi_m != bi_b {
            return Err("full_round faces (side_a, middle, side_b) must all belong to the same part".into());
        }
        if fi_a == fi_m || fi_m == fi_b || fi_a == fi_b {
            return Err("full_round requires three distinct faces".into());
        }

        let res = occ(self.bodies[bi_m]
            .shape
            .full_round_fillet_op(fi_a, fi_m, fi_b))?;
        let names = propagate(&res, &[&self.bodies[bi_m].faces], &[], fid, "full_round");
        self.bodies[bi_m].shape = res.shape;
        self.bodies[bi_m].faces = names;
        Ok(None)
    }

    pub(super) fn face_fillet(&mut self, fid: &str, p: &Params<'_>) -> R<Option<String>> {
        let face_a_ref = Self::first_ref(p, "face_a")?;
        let face_b_ref = Self::first_ref(p, "face_b")?;
        let radius = p.length("radius").map_err(perr)?;
        if !(radius > 1e-9) {
            return Err("face_fillet radius must be greater than 0".into());
        }

        let (bi_a, fi_a) = self
            .find_face(face_a_ref)
            .ok_or_else(|| format!("face_a `{face_a_ref}` no longer exists"))?;
        let (bi_b, fi_b) = self
            .find_face(face_b_ref)
            .ok_or_else(|| format!("face_b `{face_b_ref}` no longer exists"))?;

        if bi_a != bi_b {
            return Err("face_fillet faces (face_a, face_b) must belong to the same part".into());
        }
        if fi_a == fi_b {
            return Err("face_fillet requires two distinct faces".into());
        }

        let res = occ(self.bodies[bi_a].shape.face_fillet_op(fi_a, fi_b, radius))?;
        let names = propagate(&res, &[&self.bodies[bi_a].faces], &[], fid, "face_fillet");
        self.bodies[bi_a].shape = res.shape;
        self.bodies[bi_a].faces = names;
        Ok(None)
    }
}

/// 3D length-weighted centroid of a wire (falling back to bounding-box center).
fn wire_centroid(w: &Shape) -> [f64; 3] {
    if let Ok(edges) = w.edges() {
        let mut sum = [0.0; 3];
        let mut total = 0.0;
        for e in edges {
            if e.degenerated || e.length <= 1e-12 {
                continue;
            }
            sum[0] += e.mid[0] * e.length;
            sum[1] += e.mid[1] * e.length;
            sum[2] += e.mid[2] * e.length;
            total += e.length;
        }
        if total > 1e-12 {
            return [sum[0] / total, sum[1] / total, sum[2] / total];
        }
    }
    w.bounding_box()
        .ok()
        .flatten()
        .map(|bb| bb.center())
        .unwrap_or([0.0; 3])
}

fn dist2(a: [f64; 3], b: [f64; 3]) -> f64 {
    let dx = a[0] - b[0];
    let dy = a[1] - b[1];
    let dz = a[2] - b[2];
    dx * dx + dy * dy + dz * dz
}

/// Optimal (minimum total squared distance) bijection between `prev` centroids and `curr` centroids.
/// Exact for k <= 7, greedy nearest-pair for larger k.
fn match_centroids(prev: &[[f64; 3]], curr: &[[f64; 3]]) -> Vec<usize> {
    let k = prev.len();
    debug_assert_eq!(k, curr.len());
    if k <= 1 {
        return (0..k).collect();
    }
    if k <= 7 {
        fn search(
            idx: usize,
            cost: f64,
            used: &mut [bool],
            perm: &mut Vec<usize>,
            best_cost: &mut f64,
            best_perm: &mut Vec<usize>,
            prev: &[[f64; 3]],
            curr: &[[f64; 3]],
        ) {
            if cost >= *best_cost {
                return;
            }
            if idx == prev.len() {
                *best_cost = cost;
                *best_perm = perm.clone();
                return;
            }
            for j in 0..curr.len() {
                if !used[j] {
                    used[j] = true;
                    perm.push(j);
                    search(
                        idx + 1,
                        cost + dist2(prev[idx], curr[j]),
                        used,
                        perm,
                        best_cost,
                        best_perm,
                        prev,
                        curr,
                    );
                    perm.pop();
                    used[j] = false;
                }
            }
        }
        let mut used = vec![false; k];
        let mut perm = Vec::with_capacity(k);
        let mut best_cost = f64::INFINITY;
        let mut best_perm = (0..k).collect();
        search(0, 0.0, &mut used, &mut perm, &mut best_cost, &mut best_perm, prev, curr);
        return best_perm;
    }

    // Greedy nearest-pair fallback for >7 holes.
    let mut pairs = Vec::with_capacity(k * k);
    for i in 0..k {
        for j in 0..k {
            pairs.push((dist2(prev[i], curr[j]), i, j));
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let mut assign = vec![usize::MAX; k];
    let mut used_j = vec![false; k];
    for (_, i, j) in pairs {
        if assign[i] == usize::MAX && !used_j[j] {
            assign[i] = j;
            used_j[j] = true;
        }
    }
    assign
}

/// Extract corresponding inner hole wire chains across non-thin loft sections.
/// Returns `(chains, optional_warning)` where `chains` has one `Vec<Shape>` per hole loop
/// when every section has the same positive number of inner wires.
pub(super) fn loft_hole_chains(
    profiles: &[(Shape, Vec<String>, Frame)],
) -> R<(Vec<Vec<Shape>>, Option<String>)> {
    if profiles.is_empty() {
        return Ok((Vec::new(), None));
    }
    let mut per_section: Vec<Vec<(Shape, [f64; 3])>> = Vec::with_capacity(profiles.len());
    for (face, _, _) in profiles {
        let outer = occ(face.outer_wire())?;
        let mut holes = Vec::new();
        for wi in 0..face.count(TopoKind::Wire) as u32 {
            let w = occ(face.sub_shape(TopoKind::Wire, wi))?;
            if !w.is_same(&outer) {
                let c = wire_centroid(&w);
                holes.push((w, c));
            }
        }
        per_section.push(holes);
    }

    let k = per_section[0].len();
    let all_match = per_section.iter().all(|h| h.len() == k);
    if !all_match {
        let any_holes = per_section.iter().any(|h| !h.is_empty());
        let warn = any_holes.then(|| {
            "loft sections have different numbers of inner holes; inner holes were not lofted".into()
        });
        return Ok((Vec::new(), warn));
    }
    if k == 0 {
        return Ok((Vec::new(), None));
    }

    let mut chains: Vec<Vec<Shape>> = (0..k).map(|_| Vec::with_capacity(profiles.len())).collect();
    let mut prev_centroids: Vec<[f64; 3]> = Vec::with_capacity(k);
    for (j, (w, c)) in per_section[0].iter().enumerate() {
        chains[j].push(w.clone());
        prev_centroids.push(*c);
    }

    for section in &per_section[1..] {
        let curr_centroids: Vec<[f64; 3]> = section.iter().map(|(_, c)| *c).collect();
        let assign = match_centroids(&prev_centroids, &curr_centroids);
        let mut next_centroids = vec![[0.0; 3]; k];
        for (chain_idx, &sec_idx) in assign.iter().enumerate() {
            chains[chain_idx].push(section[sec_idx].0.clone());
            next_centroids[chain_idx] = section[sec_idx].1;
        }
        prev_centroids = next_centroids;
    }

    Ok((chains, None))
}
