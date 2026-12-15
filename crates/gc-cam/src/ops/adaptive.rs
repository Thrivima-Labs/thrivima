//! Adaptive clearing: the tool's radial engagement is held near a target
//! along the whole path, so the load on the cutter stays constant and deep
//! axial cuts become safe.
//!
//! The material still to cut is a bitmap at a fraction of the tool radius.
//! At each small step the tool turns towards the material (kept on its
//! right: climb milling) until the area it would newly cut matches the
//! target width times the step, found by bisection on the heading. Passes
//! end when the tool runs out of material or would be overloaded; the next
//! starts at the nearest point where the tool just touches material, reached
//! through cleared space with the tool down, or with a new helical entry.
//! A last pass along the walls removes the cusps between passes.

use super::{pocket, Ctx};
use crate::geom::{dist, norm, P2};
use crate::poly::{self, Region};
use crate::toolpath::{Builder, Move, MoveKind};
use std::collections::VecDeque;

pub struct Grid {
    pub x0: f64,
    pub y0: f64,
    pub h: f64,
    pub nx: usize,
    pub ny: usize,
}

impl Grid {
    pub fn cell(&self, p: P2) -> Option<(usize, usize)> {
        let i = ((p[0] - self.x0) / self.h).floor();
        let j = ((p[1] - self.y0) / self.h).floor();
        (i >= 0.0 && j >= 0.0 && i < self.nx as f64 && j < self.ny as f64)
            .then_some((i as usize, j as usize))
    }
    pub fn centre(&self, i: usize, j: usize) -> P2 {
        [
            self.x0 + (i as f64 + 0.5) * self.h,
            self.y0 + (j as f64 + 0.5) * self.h,
        ]
    }
}

/// Cells whose centres lie inside `region` (even-odd scanline fill).
pub fn raster(region: &Region, g: &Grid) -> Vec<bool> {
    let mut out = vec![false; g.nx * g.ny];
    let edges: Vec<(P2, P2)> = region
        .iter()
        .flatten()
        .flat_map(|l| (0..l.len()).map(move |i| (l[i], l[(i + 1) % l.len()])))
        .collect();
    let mut xs: Vec<f64> = Vec::new();
    for j in 0..g.ny {
        let y = g.y0 + (j as f64 + 0.5) * g.h;
        xs.clear();
        for (a, b) in &edges {
            if (a[1] > y) != (b[1] > y) {
                xs.push(a[0] + (y - a[1]) / (b[1] - a[1]) * (b[0] - a[0]));
            }
        }
        xs.sort_by(f64::total_cmp);
        for pair in xs.as_chunks::<2>().0 {
            let i0 = ((pair[0] - g.x0) / g.h - 0.5).ceil().max(0.0) as usize;
            let i1 = ((pair[1] - g.x0) / g.h - 0.5).floor();
            if i1 < 0.0 {
                continue;
            }
            let i1 = (i1 as usize).min(g.nx - 1);
            for i in i0..=i1 {
                out[j * g.nx + i] = true;
            }
        }
    }
    out
}

/// Reusable scratch buffers for separable Euclidean distance transforms.
struct EdtScratch {
    f: Vec<f64>,
    buf: Vec<f64>,
    out: Vec<f64>,
    v: Vec<usize>,
    z: Vec<f64>,
}

impl EdtScratch {
    fn new(nx: usize, ny: usize) -> Self {
        let m = nx.max(ny);
        Self {
            f: vec![0.0; nx * ny],
            buf: vec![0.0; m],
            out: vec![0.0; m],
            v: vec![0usize; m],
            z: vec![0.0; m + 1],
        }
    }

    fn compute(&mut self, mask: &[bool], nx: usize, ny: usize, scale: f32, dst: &mut Vec<f32>) {
        const INF: f64 = 1e20;
        for (dst_f, &m) in self.f.iter_mut().zip(mask.iter()) {
            *dst_f = if m { 0.0 } else { INF };
        }
        for i in 0..nx {
            for j in 0..ny {
                self.buf[j] = self.f[j * nx + i];
            }
            dt1(
                &self.buf[..ny],
                &mut self.out[..ny],
                &mut self.v,
                &mut self.z,
            );
            for j in 0..ny {
                self.f[j * nx + i] = self.out[j];
            }
        }
        for j in 0..ny {
            self.buf[..nx].copy_from_slice(&self.f[j * nx..(j + 1) * nx]);
            dt1(
                &self.buf[..nx],
                &mut self.out[..nx],
                &mut self.v,
                &mut self.z,
            );
            self.f[j * nx..(j + 1) * nx].copy_from_slice(&self.out[..nx]);
        }
        dst.clear();
        dst.extend(self.f.iter().map(|&d| {
            if d >= INF * 0.5 {
                f32::INFINITY
            } else {
                d.sqrt() as f32 * scale
            }
        }));
    }
}

/// Reusable scratch buffers for BFS linking (generation counter avoids clearing `nx * ny`).
struct BfsScratch {
    stamp: Vec<u32>,
    prev: Vec<u32>,
    gen: u32,
    q: VecDeque<usize>,
}

impl BfsScratch {
    fn new(n: usize) -> Self {
        Self {
            stamp: vec![0; n],
            prev: vec![0; n],
            gen: 0,
            q: VecDeque::new(),
        }
    }

    fn next_gen(&mut self) -> u32 {
        self.gen = self.gen.wrapping_add(1);
        if self.gen == 0 {
            self.stamp.fill(0);
            self.gen = 1;
        }
        self.q.clear();
        self.gen
    }
}

/// Euclidean distance (in cells) from every cell to the nearest `true` cell
/// (Felzenszwalb–Huttenlocher, separable).
pub fn edt(mask: &[bool], nx: usize, ny: usize) -> Vec<f32> {
    let mut sc = EdtScratch::new(nx, ny);
    let mut out = Vec::with_capacity(nx * ny);
    sc.compute(mask, nx, ny, 1.0, &mut out);
    out
}

fn dt1(f: &[f64], d: &mut [f64], v: &mut [usize], z: &mut [f64]) {
    let n = f.len();
    if n == 0 {
        return;
    }
    let mut k = 0usize;
    v[0] = 0;
    z[0] = f64::NEG_INFINITY;
    z[1] = f64::INFINITY;
    for q in 1..n {
        loop {
            let p = v[k];
            let s = ((f[q] + (q * q) as f64) - (f[p] + (p * p) as f64))
                / (2.0 * q as f64 - 2.0 * p as f64);
            if s <= z[k] && k > 0 {
                k -= 1;
                continue;
            }
            if s <= z[k] {
                v[0] = q;
                z[0] = f64::NEG_INFINITY;
                z[1] = f64::INFINITY;
                break;
            }
            k += 1;
            v[k] = q;
            z[k] = s;
            z[k + 1] = f64::INFINITY;
            break;
        }
    }
    k = 0;
    for (q, dq) in d.iter_mut().enumerate().take(n) {
        while z[k + 1] < q as f64 {
            k += 1;
        }
        let p = v[k];
        let dx = q as f64 - p as f64;
        *dq = dx * dx + f[p];
    }
}

struct State<'a> {
    g: Grid,
    material: Vec<bool>,
    allowed: Vec<bool>,
    r: f64,
    /// Precomputed integer row spans `(dj, di_lo, di_hi)` for a disc of radius `r`.
    disc_rows: Vec<(isize, isize, isize)>,
    cell_area: f64,
    left: usize,
    _ctx: std::marker::PhantomData<&'a ()>,
}

fn precompute_disc(r: f64, h: f64) -> Vec<(isize, isize, isize)> {
    let rc = (r / h).ceil() as isize;
    let r2 = (r / h) * (r / h);
    let mut rows = Vec::new();
    for dj in -rc..=rc {
        let rem = r2 - (dj * dj) as f64;
        if rem >= 0.0 {
            let span = rem.sqrt().floor() as isize;
            rows.push((dj, -span, span));
        }
    }
    rows
}

impl State<'_> {
    fn allowed_at(&self, p: P2) -> bool {
        self.g
            .cell(p)
            .is_some_and(|(i, j)| self.allowed[j * self.g.nx + i])
    }

    /// Material area (mm²) inside the disc at `q`, using precomputed integer
    /// row spans to avoid per-cell floating-point math in the inner loop.
    fn engagement(&self, q: P2) -> f64 {
        let g = &self.g;
        let ci = ((q[0] - g.x0) / g.h).floor() as isize;
        let cj = ((q[1] - g.y0) / g.h).floor() as isize;
        let nx = g.nx as isize;
        let ny = g.ny as isize;
        let mut n = 0u32;
        for &(dj, di0, di1) in &self.disc_rows {
            let j = cj + dj;
            if j < 0 || j >= ny {
                continue;
            }
            let i0 = (ci + di0).max(0);
            let i1 = (ci + di1).min(nx - 1);
            if i0 > i1 {
                continue;
            }
            let row = j as usize * g.nx;
            for &m in &self.material[row + i0 as usize..=row + i1 as usize] {
                n += u32::from(m);
            }
        }
        f64::from(n) * self.cell_area
    }

    fn span(&self, a: P2, b: P2) -> (usize, usize, usize, usize) {
        let g = &self.g;
        let lo = [a[0].min(b[0]) - self.r, a[1].min(b[1]) - self.r];
        let hi = [a[0].max(b[0]) + self.r, a[1].max(b[1]) + self.r];
        let i0 = ((lo[0] - g.x0) / g.h - 0.5).floor().max(0.0) as usize;
        let j0 = ((lo[1] - g.y0) / g.h - 0.5).floor().max(0.0) as usize;
        let i1 = (((hi[0] - g.x0) / g.h + 0.5).ceil().max(0.0) as usize).min(g.nx);
        let j1 = (((hi[1] - g.y0) / g.h + 0.5).ceil().max(0.0) as usize).min(g.ny);
        (i0, i1.max(i0), j0, j1.max(j0))
    }

    /// Remove the material swept by the disc from `a` to `b`.
    fn stamp(&mut self, a: P2, b: P2, r: f64) {
        let (i0, i1, j0, j1) = {
            let rr = self.r;
            self.r = r;
            let s = self.span(a, b);
            self.r = rr;
            s
        };
        for j in j0..j1 {
            for i in i0..i1 {
                let k = j * self.g.nx + i;
                if self.material[k] {
                    let c = self.g.centre(i, j);
                    if crate::geom::seg_dist(c, a, b).0 <= r {
                        self.material[k] = false;
                        self.left -= 1;
                    }
                }
            }
        }
    }
}

pub fn run(ctx: &mut Ctx) -> Vec<Move> {
    let mut b = ctx.builder();
    let r = ctx.r();
    let w = if ctx.op.stepover > 0.0 {
        ctx.op.stepover.min(r * 1.6)
    } else {
        0.2 * r
    };
    for p in ctx.picks() {
        let (levels, _) = pocket::levels(ctx, p);
        let mut z_prev = ctx.top();
        for lv in &levels {
            if lv.allowed.is_empty() {
                ctx.warn(
                    "geometry",
                    format!("The tool does not fit at Z{}", crate::tool::trim(lv.z)),
                );
                continue;
            }
            clear_level(ctx, &mut b, lv, w, z_prev);
            if ctx.op.finish_walls {
                walls(ctx, &mut b, lv);
            }
            if let Some(q) = b.pos {
                b.rapid([q[0], q[1], b.retract]);
            }
            z_prev = lv.z;
        }
    }
    b.retract_full();
    b.finish()
}

fn clear_level(ctx: &mut Ctx, b: &mut Builder, lv: &pocket::Level, w: f64, z_prev: f64) {
    let r = ctx.r();
    let Some((mn, mx)) = poly::bounds(&lv.material) else {
        return;
    };
    let span = [(mx[0] - mn[0]) + 2.0 * r, (mx[1] - mn[1]) + 2.0 * r];
    let mut h = (r / 8.0).clamp(0.05, 0.5);
    // Keep the bitmap within ~1.5M cells on large parts.
    h = h.max((span[0] * span[1] / 1.5e6).sqrt());
    let pad = r + 3.0 * h;
    let g = Grid {
        x0: mn[0] - pad,
        y0: mn[1] - pad,
        h,
        nx: ((span[0] + 2.0 * pad) / h).ceil() as usize + 1,
        ny: ((span[1] + 2.0 * pad) / h).ceil() as usize + 1,
    };
    let material = raster(&lv.material, &g);
    // Conservative: a cell admits the tool only when its whole square is in.
    let allowed = raster(&poly::offset(&lv.allowed, -0.75 * h), &g);
    let left = material.iter().filter(|m| **m).count();
    if left == 0 {
        return;
    }
    let disc_rows = precompute_disc(r, h);
    let mut st = State {
        g,
        material,
        allowed,
        r,
        disc_rows,
        cell_area: h * h,
        left,
        _ctx: std::marker::PhantomData,
    };
    let step = (r / 6.0).max(1.5 * h);
    let target = w * step;
    let z = lv.z;
    let z_top = z_prev + 0.5;
    let mut pos: Option<P2> = None;
    let n_cells = st.g.nx * st.g.ny;
    let mut blocked = vec![false; n_cells];
    let mut edt_sc = EdtScratch::new(st.g.nx, st.g.ny);
    let mut bfs_sc = BfsScratch::new(n_cells);
    let mut dm: Vec<f32> = Vec::with_capacity(n_cells);
    // `allowed` never changes during a level: compute its clearance map lazily once.
    let mut da_cache: Option<Vec<f32>> = None;
    let mut stuck = 0;
    let mut first_entry = true;
    for _pass in 0..20_000 {
        let nx = st.g.nx;
        edt_sc.compute(&st.material, nx, st.g.ny, h as f32, &mut dm);
        let touch = (r - 0.25 * h) as f32;
        let any = (0..dm.len()).any(|k| st.allowed[k] && !blocked[k] && dm[k] < touch);
        if !any {
            break;
        }
        // Next start: nearest touching cell through free space, tool down.
        let mut start: Option<(P2, Vec<P2>)> = None;
        if let Some(cur) = pos {
            start = bfs(&st, &dm, &blocked, cur, touch, &mut bfs_sc);
        }
        let mut heading: Option<P2> = None;
        match &start {
            Some((s, path)) => {
                let mut simp = poly::simplify(path, h * 0.7, false);
                simp.push(*s);
                for w in simp.windows(2) {
                    b.push(MoveKind::Link, [w[1][0], w[1][1], z], b.feed);
                    st.stamp(w[0], w[1], r);
                }
                pos = Some(*s);
            }
            None => {
                // New entry: the most open spot that still has material under the disc.
                let da = da_cache.get_or_insert_with(|| {
                    let inv: Vec<bool> = st.allowed.iter().map(|a| !a).collect();
                    let mut out = Vec::with_capacity(n_cells);
                    edt_sc.compute(&inv, nx, st.g.ny, 1.0, &mut out);
                    out
                });
                let mut best: Option<(f32, usize)> = None;
                for k in 0..dm.len() {
                    if st.allowed[k]
                        && !blocked[k]
                        && dm[k] < touch
                        && best.is_none_or(|bb| da[k] > bb.0)
                    {
                        best = Some((da[k], k));
                    }
                }
                let Some((clear, k)) = best else { break };
                let c = st.g.centre(k % nx, k / nx);
                let room = f64::from(clear) * h - h;
                let hr = (0.8 * r).min(room).max(0.0);
                if pos.is_some() || !first_entry {
                    if let Some(q) = b.pos {
                        b.rapid([q[0], q[1], b.retract]);
                    }
                }
                first_entry = false;
                if hr >= 0.15 {
                    b.helix(c, hr, z_top, z, ctx.op.ramp_angle.max(0.5));
                    st.stamp(c, c, hr + r);
                    pos = Some([c[0] + hr, c[1]]);
                    heading = Some([0.0, 1.0]);
                } else {
                    b.travel_to(c, false);
                    b.push(
                        MoveKind::Plunge,
                        [c[0], c[1], z_top.min(b.retract)],
                        b.plunge_feed,
                    );
                    b.plunge(z);
                    st.stamp(c, c, r);
                    pos = Some(c);
                    ctx.warnings.push(crate::toolpath::Warning {
                        code: "plunge".into(),
                        message: "No room for a helix: the tool plunges straight in here".into(),
                        at: Some([c[0], c[1], z]),
                    });
                }
            }
        }
        let Some(mut p) = pos else { break };
        let mut dir = heading.unwrap_or_else(|| initial_heading(&st, p));
        let mut pts = vec![p];
        let mut n_steps = 0;
        for _ in 0..200_000 {
            let Some((q, d)) = next_step(&st, p, dir, step, target) else {
                break;
            };
            st.stamp(p, q, r);
            p = q;
            dir = d;
            pts.push(q);
            n_steps += 1;
        }
        if n_steps == 0 {
            if let Some((i, j)) = st.g.cell(p) {
                blocked[j * nx + i] = true;
            }
            stuck += 1;
            if stuck > 400 {
                break;
            }
            // The disc here touches material it cannot advance into: clear what it can.
            st.stamp(p, p, r);
            continue;
        }
        stuck = 0;
        let simp = poly::simplify(&pts, h * 0.3, false);
        b.cut_polyline(&simp, z, MoveKind::Cut);
        pos = Some(p);
    }
}

/// Heading with the material on the right: perpendicular to the direction
/// of the material around `p`.
fn initial_heading(st: &State, p: P2) -> P2 {
    let g = &st.g;
    let (i0, i1, j0, j1) = st.span(p, p);
    let mut acc = [0.0, 0.0];
    let reach = st.r + 3.0 * g.h;
    for j in j0..j1 {
        for i in i0..i1 {
            if st.material[j * g.nx + i] {
                let c = g.centre(i, j);
                let d = crate::geom::sub(c, p);
                if crate::geom::len(d) <= reach {
                    acc = crate::geom::add(acc, d);
                }
            }
        }
    }
    let m = norm(acc);
    if m == [0.0, 0.0] {
        return [1.0, 0.0];
    }
    // Material direction rotated +90° keeps it on the right.
    [-m[1], m[0]]
}

fn rot(d: P2, a: f64) -> P2 {
    let (s, c) = a.sin_cos();
    [d[0] * c - d[1] * s, d[0] * s + d[1] * c]
}

/// One step from `p`: the heading whose new cut area is nearest `target`,
/// searched from hard right (into the material) to the left.
fn next_step(st: &State, p: P2, dir: P2, step: f64, target: f64) -> Option<(P2, P2)> {
    let eval = |a: f64| -> Option<(f64, P2, P2)> {
        let d = rot(dir, a);
        let q = [p[0] + d[0] * step, p[1] + d[1] * step];
        st.allowed_at(q).then(|| (st.engagement(q), q, d))
    };
    let angles: Vec<f64> = (0..=20)
        .map(|k| (-110.0 + 13.0 * k as f64).to_radians())
        .collect();
    let mut prev: Option<(f64, f64)> = None; // (angle, engagement) of the last over-target candidate
    let mut best_over: Option<(f64, P2, P2)> = None;
    let mut most: Option<(f64, P2, P2)> = None;
    for &a in &angles {
        let Some((e, q, d)) = eval(a) else {
            prev = None;
            continue;
        };
        if most.is_none_or(|m| e > m.0) {
            most = Some((e, q, d));
        }
        if e <= target {
            if e < target * 0.05 {
                // Turning further left only finds air; the bracket, if any, decides.
                if let Some((pa, _)) = prev {
                    return refine(&eval, pa, a, target);
                }
                break;
            }
            return match prev {
                Some((pa, _)) => refine(&eval, pa, a, target),
                None => Some((q, d)),
            };
        }
        prev = Some((a, e));
        if best_over.is_none_or(|bo| e < bo.0) {
            best_over = Some((e, q, d));
        }
    }
    // Every heading cuts more than the target: take the lightest unless it overloads.
    if let Some((e, q, d)) = best_over {
        if e <= target * 2.5 {
            return Some((q, d));
        }
        return None;
    }
    // Hard right still under the target but not air: keep the most engaged.
    most.filter(|m| m.0 >= target * 0.05).map(|m| (m.1, m.2))
}

fn refine(
    eval: &dyn Fn(f64) -> Option<(f64, P2, P2)>,
    over: f64,
    under: f64,
    target: f64,
) -> Option<(P2, P2)> {
    let (mut a, mut b) = (over, under);
    let mut best = eval(under)?;
    for _ in 0..6 {
        let m = 0.5 * (a + b);
        match eval(m) {
            Some(r) if r.0 > target => a = m,
            Some(r) => {
                best = r;
                b = m;
            }
            None => b = m,
        }
    }
    if best.0 < target * 0.05 {
        return None;
    }
    Some((best.1, best.2))
}

/// Breadth-first search from `from` through cells where the disc cuts
/// nothing, to the nearest cell where it touches material.
fn bfs(
    st: &State,
    dm: &[f32],
    blocked: &[bool],
    from: P2,
    touch: f32,
    sc: &mut BfsScratch,
) -> Option<(P2, Vec<P2>)> {
    let g = &st.g;
    let (si, sj) = g.cell(from)?;
    let nx = g.nx;
    let free = (st.r - 0.1 * g.h) as f32;
    let gen = sc.next_gen();
    let s = sj * nx + si;
    sc.stamp[s] = gen;
    sc.prev[s] = s as u32;
    sc.q.push_back(s);
    let limit = ((st.r * 30.0) / g.h) as usize;
    while let Some(k) = sc.q.pop_front() {
        let (i, j) = (k % nx, k / nx);
        for (di, dj) in [
            (-1i64, 0i64),
            (1, 0),
            (0, -1),
            (0, 1),
            (-1, -1),
            (1, 1),
            (-1, 1),
            (1, -1),
        ] {
            let (ni, nj) = (i as i64 + di, j as i64 + dj);
            if ni < 0 || nj < 0 || ni >= nx as i64 || nj >= g.ny as i64 {
                continue;
            }
            let n = nj as usize * nx + ni as usize;
            if sc.stamp[n] == gen || !st.allowed[n] {
                continue;
            }
            sc.stamp[n] = gen;
            sc.prev[n] = k as u32;
            if dm[n] < touch && !blocked[n] {
                let mut path = vec![g.centre(ni as usize, nj as usize)];
                let mut c = k;
                while c != s {
                    path.push(g.centre(c % nx, c / nx));
                    c = sc.prev[c] as usize;
                }
                path.push(from);
                path.reverse();
                let target = g.centre(ni as usize, nj as usize);
                // Too far through cleared space: cheaper to lift and re-enter.
                if dist(from, target) > st.r * 30.0 || path.len() > limit * 2 {
                    return None;
                }
                return Some((target, path));
            }
            if dm[n] >= free {
                sc.q.push_back(n);
            }
        }
    }
    None
}

/// Finishing pass along the walls of the level (climb), removing the cusps
/// left between adaptive passes.
fn walls(ctx: &Ctx, b: &mut Builder, lv: &pocket::Level) {
    let stock = ctx.stock_region();
    for s in &lv.allowed {
        for (k, l) in s.iter().enumerate() {
            // The outer loop of an open area is where the tool leaves the stock, not a wall.
            if lv.open && k == 0 && l.iter().any(|q| !poly::contains(&stock, *q)) {
                continue;
            }
            let path = if ctx.op.climb {
                l.clone()
            } else {
                l.iter().rev().copied().collect()
            };
            let here = b.pos.map(crate::geom::xy).unwrap_or(path[0]);
            let path = poly::start_near(&path, here);
            let s0 = path[0];
            let near = b.pos.is_some_and(|q| {
                (q[2] - lv.z).abs() < 1e-9 && dist(crate::geom::xy(q), s0) < ctx.r() * 2.0
            });
            if near {
                b.push(MoveKind::Link, [s0[0], s0[1], lv.z], b.feed);
            } else {
                b.travel_to(s0, false);
                b.plunge(lv.z);
            }
            b.cut_loop(&path, lv.z, MoveKind::Cut);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn edt_matches_brute_force() {
        let (nx, ny) = (7, 5);
        let mut m = vec![false; nx * ny];
        m[2 * nx + 3] = true;
        m[4 * nx] = true;
        let d = edt(&m, nx, ny);
        for j in 0..ny {
            for i in 0..nx {
                let mut best = f32::INFINITY;
                for (k, &v) in m.iter().enumerate() {
                    if v {
                        let (a, b) = ((k % nx) as f32, (k / nx) as f32);
                        best = best.min(((a - i as f32).powi(2) + (b - j as f32).powi(2)).sqrt());
                    }
                }
                assert!((d[j * nx + i] - best).abs() < 1e-5);
            }
        }
    }
}
