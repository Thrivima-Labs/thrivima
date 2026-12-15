//! Sparse symmetric systems: CSR storage, Jacobi-preconditioned conjugate
//! gradients (large systems) and an envelope (skyline) Cholesky after a
//! reverse Cuthill–McKee ordering (small systems, where a direct answer costs
//! less than iterating).

use std::time::Instant;

pub type V3 = [f64; 3];

pub fn sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn scale(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
pub fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub fn norm(a: V3) -> f64 {
    dot(a, a).sqrt()
}
pub fn unit(a: V3) -> Option<V3> {
    let l = norm(a);
    (l > 1e-300 && l.is_finite()).then(|| scale(a, 1.0 / l))
}

/// Eigenvalues (ascending) and eigenvectors (columns) of a small symmetric
/// matrix by cyclic Jacobi rotations.
pub fn sym_eigen(a: &[Vec<f64>]) -> (Vec<f64>, Vec<Vec<f64>>) {
    let n = a.len();
    let mut m: Vec<Vec<f64>> = a.to_vec();
    let mut v = vec![vec![0.0; n]; n];
    for (i, row) in v.iter_mut().enumerate() {
        row[i] = 1.0;
    }
    for _sweep in 0..100 {
        let off: f64 = (0..n)
            .flat_map(|i| (0..n).filter(move |&j| j != i).map(move |j| (i, j)))
            .map(|(i, j)| m[i][j] * m[i][j])
            .sum();
        let scale: f64 = (0..n).map(|i| m[i][i] * m[i][i]).sum::<f64>().max(1e-300);
        if off <= 1e-30 * scale {
            break;
        }
        for p in 0..n {
            for q in p + 1..n {
                if m[p][q].abs() < 1e-300 {
                    continue;
                }
                let theta = (m[q][q] - m[p][p]) / (2.0 * m[p][q]);
                let sign = if theta >= 0.0 { 1.0 } else { -1.0 };
                let t = sign / (theta.abs() + (theta * theta + 1.0).sqrt());
                let c = 1.0 / (t * t + 1.0).sqrt();
                let s = t * c;
                for row in m.iter_mut() {
                    let (mkp, mkq) = (row[p], row[q]);
                    row[p] = c * mkp - s * mkq;
                    row[q] = s * mkp + c * mkq;
                }
                let (rp, rq) = (m[p].clone(), m[q].clone());
                for (k, (mpk, mqk)) in rp.into_iter().zip(rq).enumerate() {
                    m[p][k] = c * mpk - s * mqk;
                    m[q][k] = s * mpk + c * mqk;
                }
                for row in v.iter_mut() {
                    let (vkp, vkq) = (row[p], row[q]);
                    row[p] = c * vkp - s * vkq;
                    row[q] = s * vkp + c * vkq;
                }
            }
        }
    }
    let mut idx: Vec<usize> = (0..n).collect();
    idx.sort_by(|&i, &j| m[i][i].total_cmp(&m[j][j]));
    let vals = idx.iter().map(|&i| m[i][i]).collect();
    let vecs = (0..n)
        .map(|r| idx.iter().map(|&i| v[r][i]).collect())
        .collect();
    (vals, vecs)
}

/// Inverse of a small dense matrix by Gauss–Jordan with partial pivoting;
/// `None` when singular (relative pivot below 1e-14).
pub fn invert(a: &[Vec<f64>]) -> Option<Vec<Vec<f64>>> {
    let n = a.len();
    let mut m: Vec<Vec<f64>> = a
        .iter()
        .enumerate()
        .map(|(i, r)| {
            let mut row = r.clone();
            row.extend((0..n).map(|j| if i == j { 1.0 } else { 0.0 }));
            row
        })
        .collect();
    let big = a
        .iter()
        .flatten()
        .fold(0.0f64, |x, y| x.max(y.abs()))
        .max(1e-300);
    for c in 0..n {
        let p = (c..n).max_by(|&i, &j| m[i][c].abs().total_cmp(&m[j][c].abs()))?;
        if m[p][c].abs() < 1e-14 * big {
            return None;
        }
        m.swap(c, p);
        let d = m[c][c];
        for x in m[c].iter_mut() {
            *x /= d;
        }
        for r in 0..n {
            if r != c {
                let f = m[r][c];
                if f != 0.0 {
                    let pivot = m[c].clone();
                    for (x, y) in m[r].iter_mut().zip(pivot) {
                        *x -= f * y;
                    }
                }
            }
        }
    }
    Some(m.into_iter().map(|r| r[n..].to_vec()).collect())
}

/// A symmetric matrix in compressed sparse row form (both triangles stored,
/// so a product is one pass over rows that threads can split).
#[derive(Debug, Clone)]
pub struct Csr {
    pub n: usize,
    pub row_ptr: Vec<usize>,
    pub cols: Vec<u32>,
    pub vals: Vec<f64>,
}

impl Csr {
    /// The pattern from each row's sorted, unique column list.
    pub fn from_pattern(rows: Vec<Vec<u32>>) -> Csr {
        let n = rows.len();
        let mut row_ptr = Vec::with_capacity(n + 1);
        row_ptr.push(0);
        let mut cols = Vec::with_capacity(rows.iter().map(Vec::len).sum());
        for r in rows {
            cols.extend_from_slice(&r);
            row_ptr.push(cols.len());
        }
        let nnz = cols.len();
        Csr {
            n,
            row_ptr,
            cols,
            vals: vec![0.0; nnz],
        }
    }

    /// Position of (r, c) in `vals`; the pattern must contain it.
    #[inline]
    pub fn pos(&self, r: usize, c: u32) -> Option<usize> {
        let s = self.row_ptr[r];
        let row = &self.cols[s..self.row_ptr[r + 1]];
        row.binary_search(&c).ok().map(|k| s + k)
    }

    pub fn nnz(&self) -> usize {
        self.cols.len()
    }

    pub fn diag(&self) -> Vec<f64> {
        (0..self.n)
            .map(|r| self.pos(r, r as u32).map(|p| self.vals[p]).unwrap_or(0.0))
            .collect()
    }

    fn mul_rows(&self, x: &[f64], y: &mut [f64], first: usize) {
        for (k, yr) in y.iter_mut().enumerate() {
            let r = first + k;
            let mut s = 0.0;
            for p in self.row_ptr[r]..self.row_ptr[r + 1] {
                s += self.vals[p] * x[self.cols[p] as usize];
            }
            *yr = s;
        }
    }

    /// y = A x, split over `threads` scoped threads when worth it.
    pub fn mul(&self, x: &[f64], y: &mut [f64], threads: usize) {
        if threads <= 1 || self.nnz() < 400_000 {
            self.mul_rows(x, y, 0);
            return;
        }
        let chunk = self.n.div_ceil(threads);
        std::thread::scope(|s| {
            for (i, part) in y.chunks_mut(chunk).enumerate() {
                s.spawn(move || self.mul_rows(x, part, i * chunk));
            }
        });
    }
}

/// How an iterative or direct solve went.
#[derive(Debug, Clone, serde::Serialize)]
pub struct SolveStats {
    /// `pcg` (Jacobi-preconditioned conjugate gradients) or `cholesky`.
    pub method: &'static str,
    pub iterations: usize,
    /// ‖b − A x‖ / ‖b‖ at the end, recomputed from the answer.
    pub relative_residual: f64,
    pub ms: f64,
}

#[derive(Debug)]
pub enum SolveFail {
    /// Did not reach the tolerance within the iteration or time budget.
    NotConverged {
        iterations: usize,
        residual: f64,
        timed_out: bool,
    },
    /// A non-positive pivot or curvature: the matrix is not positive definite.
    NotPositiveDefinite,
}

fn dotv(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}

/// Jacobi-preconditioned conjugate gradients from x = 0.
pub fn pcg(
    a: &Csr,
    b: &[f64],
    tol: f64,
    max_iter: usize,
    deadline: Option<Instant>,
    threads: usize,
) -> Result<(Vec<f64>, SolveStats), SolveFail> {
    let t0 = Instant::now();
    let n = a.n;
    let inv: Vec<f64> = a
        .diag()
        .into_iter()
        .map(|d| if d > 0.0 { 1.0 / d } else { 0.0 })
        .collect();
    if inv.contains(&0.0) {
        return Err(SolveFail::NotPositiveDefinite);
    }
    let bn = dotv(b, b).sqrt();
    let mut x = vec![0.0; n];
    if bn == 0.0 {
        return Ok((
            x,
            SolveStats {
                method: "pcg",
                iterations: 0,
                relative_residual: 0.0,
                ms: 0.0,
            },
        ));
    }
    let mut r = b.to_vec();
    let mut z: Vec<f64> = r.iter().zip(&inv).map(|(r, d)| r * d).collect();
    let mut p = z.clone();
    let mut ap = vec![0.0; n];
    let mut rz = dotv(&r, &z);
    let mut it = 0;
    let mut res = 1.0;
    while it < max_iter {
        a.mul(&p, &mut ap, threads);
        let pap = dotv(&p, &ap);
        if pap <= 0.0 || !pap.is_finite() {
            return Err(SolveFail::NotPositiveDefinite);
        }
        let alpha = rz / pap;
        for i in 0..n {
            x[i] += alpha * p[i];
            r[i] -= alpha * ap[i];
        }
        it += 1;
        res = dotv(&r, &r).sqrt() / bn;
        if res <= tol {
            break;
        }
        if it % 50 == 0 {
            if let Some(d) = deadline {
                if Instant::now() > d {
                    return Err(SolveFail::NotConverged {
                        iterations: it,
                        residual: res,
                        timed_out: true,
                    });
                }
            }
        }
        for i in 0..n {
            z[i] = r[i] * inv[i];
        }
        let rz2 = dotv(&r, &z);
        let beta = rz2 / rz;
        rz = rz2;
        for i in 0..n {
            p[i] = z[i] + beta * p[i];
        }
    }
    if res > tol {
        return Err(SolveFail::NotConverged {
            iterations: it,
            residual: res,
            timed_out: false,
        });
    }
    // The recurrence drifts from the true residual; report the true one.
    a.mul(&x, &mut ap, threads);
    let true_res = ap
        .iter()
        .zip(b)
        .map(|(y, b)| (b - y) * (b - y))
        .sum::<f64>()
        .sqrt()
        / bn;
    Ok((
        x,
        SolveStats {
            method: "pcg",
            iterations: it,
            relative_residual: true_res,
            ms: t0.elapsed().as_secs_f64() * 1e3,
        },
    ))
}

/// Reverse Cuthill–McKee order of a graph given as adjacency lists.
pub fn rcm(adj: &[Vec<u32>]) -> Vec<usize> {
    let n = adj.len();
    let mut seen = vec![false; n];
    let mut order = Vec::with_capacity(n);
    let deg = |i: usize| adj[i].len();
    let mut by_deg: Vec<usize> = (0..n).collect();
    by_deg.sort_by_key(|&i| deg(i));
    for &start in &by_deg {
        if seen[start] {
            continue;
        }
        // A pseudo-peripheral start: the far end of a breadth-first sweep.
        let mut s = start;
        for _ in 0..2 {
            let mut lvl = vec![usize::MAX; 0];
            lvl.resize(n, usize::MAX);
            let mut q = std::collections::VecDeque::from([s]);
            lvl[s] = 0;
            let mut last = s;
            while let Some(u) = q.pop_front() {
                last = u;
                for &v in &adj[u] {
                    let v = v as usize;
                    if lvl[v] == usize::MAX && !seen[v] {
                        lvl[v] = lvl[u] + 1;
                        q.push_back(v);
                    }
                }
            }
            s = last;
        }
        let mut q = std::collections::VecDeque::from([s]);
        seen[s] = true;
        while let Some(u) = q.pop_front() {
            order.push(u);
            let mut nb: Vec<usize> = adj[u]
                .iter()
                .map(|&v| v as usize)
                .filter(|&v| !seen[v])
                .collect();
            nb.sort_by_key(|&v| deg(v));
            for v in nb {
                seen[v] = true;
                q.push_back(v);
            }
        }
    }
    order.reverse();
    order
}

/// Envelope (profile) entries a Cholesky factor of `a` would need under
/// `perm` (new index → old index).
pub fn envelope_size(a: &Csr, perm: &[usize]) -> usize {
    let mut inv = vec![0usize; a.n];
    for (new, &old) in perm.iter().enumerate() {
        inv[old] = new;
    }
    let mut total = 0;
    for (new, &old) in perm.iter().enumerate() {
        let first = (a.row_ptr[old]..a.row_ptr[old + 1])
            .map(|p| inv[a.cols[p] as usize])
            .min()
            .unwrap_or(new)
            .min(new);
        total += new - first + 1;
    }
    total
}

/// Direct solve by envelope Cholesky (L Lᵀ) under `perm`.
pub fn skyline_cholesky(
    a: &Csr,
    b: &[f64],
    perm: &[usize],
) -> Result<(Vec<f64>, SolveStats), SolveFail> {
    let t0 = Instant::now();
    let n = a.n;
    let mut inv = vec![0usize; n];
    for (new, &old) in perm.iter().enumerate() {
        inv[old] = new;
    }
    // Row i of L holds columns first[i]..=i at start[i]..
    let mut first = vec![0usize; n];
    for (new, &old) in perm.iter().enumerate() {
        first[new] = (a.row_ptr[old]..a.row_ptr[old + 1])
            .map(|p| inv[a.cols[p] as usize])
            .min()
            .unwrap_or(new)
            .min(new);
    }
    let mut start = vec![0usize; n + 1];
    for i in 0..n {
        start[i + 1] = start[i] + (i - first[i] + 1);
    }
    let mut l = vec![0.0; start[n]];
    for (new, &old) in perm.iter().enumerate() {
        for p in a.row_ptr[old]..a.row_ptr[old + 1] {
            let c = inv[a.cols[p] as usize];
            if c <= new {
                l[start[new] + c - first[new]] = a.vals[p];
            }
        }
    }
    let big = a.diag().into_iter().fold(0.0f64, f64::max);
    for i in 0..n {
        let fi = first[i];
        for j in fi..=i {
            let fj = first[j];
            let k0 = fi.max(fj);
            let mut s = l[start[i] + j - fi];
            for k in k0..j {
                s -= l[start[i] + k - fi] * l[start[j] + k - fj];
            }
            if j == i {
                if s <= 1e-13 * big || !s.is_finite() {
                    return Err(SolveFail::NotPositiveDefinite);
                }
                l[start[i] + i - fi] = s.sqrt();
            } else {
                l[start[i] + j - fi] = s / l[start[j] + j - fj];
            }
        }
    }
    // Forward then back substitution on the permuted right-hand side.
    let mut y: Vec<f64> = perm.iter().map(|&old| b[old]).collect();
    for i in 0..n {
        let fi = first[i];
        let mut s = y[i];
        for k in fi..i {
            s -= l[start[i] + k - fi] * y[k];
        }
        y[i] = s / l[start[i] + i - fi];
    }
    for i in (0..n).rev() {
        let fi = first[i];
        y[i] /= l[start[i] + i - fi];
        let yi = y[i];
        for k in fi..i {
            y[k] -= l[start[i] + k - fi] * yi;
        }
    }
    let mut x = vec![0.0; n];
    for (new, &old) in perm.iter().enumerate() {
        x[old] = y[new];
    }
    let mut ax = vec![0.0; n];
    a.mul(&x, &mut ax, 1);
    let bn = dotv(b, b).sqrt().max(1e-300);
    let res = ax
        .iter()
        .zip(b)
        .map(|(y, b)| (b - y) * (b - y))
        .sum::<f64>()
        .sqrt()
        / bn;
    Ok((
        x,
        SolveStats {
            method: "cholesky",
            iterations: 0,
            relative_residual: res,
            ms: t0.elapsed().as_secs_f64() * 1e3,
        },
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn laplace(n: usize) -> Csr {
        let rows = (0..n)
            .map(|i| {
                let mut r = vec![];
                if i > 0 {
                    r.push(i as u32 - 1);
                }
                r.push(i as u32);
                if i + 1 < n {
                    r.push(i as u32 + 1);
                }
                r
            })
            .collect();
        let mut a = Csr::from_pattern(rows);
        for i in 0..n {
            for p in a.row_ptr[i]..a.row_ptr[i + 1] {
                a.vals[p] = if a.cols[p] as usize == i { 2.0 } else { -1.0 };
            }
        }
        a
    }

    #[test]
    fn pcg_and_cholesky_agree() {
        let a = laplace(200);
        let b: Vec<f64> = (0..200).map(|i| (i as f64 * 0.1).sin()).collect();
        let (x1, s1) = pcg(&a, &b, 1e-12, 10_000, None, 1).unwrap();
        let adj: Vec<Vec<u32>> = (0..200)
            .map(|i| a.cols[a.row_ptr[i]..a.row_ptr[i + 1]].to_vec())
            .collect();
        let (x2, s2) = skyline_cholesky(&a, &b, &rcm(&adj)).unwrap();
        assert!(s1.relative_residual < 1e-10 && s2.relative_residual < 1e-12);
        for (p, q) in x1.iter().zip(&x2) {
            assert!((p - q).abs() < 1e-8 * (1.0 + q.abs()));
        }
    }

    #[test]
    fn eigen_of_diag_and_rotated() {
        let (v, _) = sym_eigen(&[vec![2.0, 1.0], vec![1.0, 2.0]]);
        assert!((v[0] - 1.0).abs() < 1e-12 && (v[1] - 3.0).abs() < 1e-12);
    }
}
