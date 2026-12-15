//! 3D finishing on the mesh: parallel (raster) passes from a drop cutter,
//! and Z-level waterline passes from tool-offset sections.

use super::{clip_polyline, Ctx};
use crate::geom::{dist, dist3, P2, P3};
use crate::poly::{self, Region};
use crate::toolpath::{Builder, Move, MoveKind};

/// The region the tool centre may cover: the part seen from above grown by
/// the margin, within reach of the stock.
fn boundary(ctx: &Ctx) -> Region {
    let r = ctx.r();
    let margin = ctx.op.margin.unwrap_or(r);
    let sil = ctx.part.silhouette();
    let grown = poly::offset(&sil, margin);
    poly::intersection(&grown, &poly::offset(&ctx.stock_region(), r))
}

fn simplify3(pts: &[P3], tol: f64) -> Vec<P3> {
    if pts.len() < 3 {
        return pts.to_vec();
    }
    let mut keep = vec![false; pts.len()];
    keep[0] = true;
    keep[pts.len() - 1] = true;
    let mut stack = vec![(0usize, pts.len() - 1)];
    while let Some((i, j)) = stack.pop() {
        let (a, b) = (pts[i], pts[j]);
        let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
        let l2 = ab[0] * ab[0] + ab[1] * ab[1];
        let mut best = (0.0, 0);
        for (k, p) in pts.iter().enumerate().take(j).skip(i + 1) {
            // Deviation measured vertically at the same plan position: on a steep
            // slope a small 3D distance can hide a deep vertical one (a gouge).
            let ap = [p[0] - a[0], p[1] - a[1]];
            let t = if l2 > 1e-24 {
                ((ap[0] * ab[0] + ap[1] * ab[1]) / l2).clamp(0.0, 1.0)
            } else {
                0.0
            };
            let q = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
            let d = (p[2] - q[2]).abs() + (p[0] - q[0]).hypot(p[1] - q[1]);
            let _ = dist3;
            if d > best.0 {
                best = (d, k);
            }
        }
        if best.0 > tol {
            keep[best.1] = true;
            stack.push((i, best.1));
            stack.push((best.1, j));
        }
    }
    pts.iter()
        .zip(keep)
        .filter_map(|(p, k)| k.then_some(*p))
        .collect()
}

/// Points between `a` and `b` (exclusive) where the drop height leaves the
/// straight line between them by more than `tol`.
fn refine(drop: &mut dyn FnMut(P2) -> P3, a: P3, b: P3, tol: f64, depth: u32, out: &mut Vec<P3>) {
    if depth > 14 || dist([a[0], a[1]], [b[0], b[1]]) < 0.002 {
        // A jump the tool can only make vertically (it leaves a wall's edge):
        // climb at the lower end before crossing, or cross before going down.
        if (a[2] - b[2]).abs() > tol {
            out.push(if a[2] < b[2] {
                [a[0], a[1], b[2]]
            } else {
                [b[0], b[1], a[2]]
            });
        }
        return;
    }
    let m = drop([(a[0] + b[0]) * 0.5, (a[1] + b[1]) * 0.5]);
    // Either way off the line: below it, the surface can still rise above the
    // line in the other half (a drop off an edge next to a climb).
    if (m[2] - (a[2] + b[2]) * 0.5).abs() > tol {
        refine(drop, a, m, tol, depth + 1, out);
        out.push(m);
        refine(drop, m, b, tol, depth + 1, out);
    }
}

pub fn parallel(ctx: &mut Ctx) -> Vec<Move> {
    let tool = ctx.tool;
    let r = ctx.r();
    let step = if ctx.op.stepover > 0.0 {
        ctx.op.stepover
    } else {
        (0.1 * tool.diameter).max(0.05)
    };
    let tol = ctx.op.tolerance.clamp(0.001, 0.5);
    let ds = (r * 0.12).clamp(0.04, 0.3);
    let bottom = ctx.op.bottom.unwrap_or(ctx.part.bottom()) + ctx.op.bottom_offset;
    let region = boundary(ctx);
    let Some((mn, mx)) = poly::bounds(&region) else {
        ctx.warn(
            "geometry",
            "Nothing to machine: the part has no area from above",
        );
        return Vec::new();
    };
    let a = ctx.op.angle.to_radians();
    let (sa, ca) = a.sin_cos();
    let to_xy = |u: f64, v: f64| -> P2 { [u * ca - v * sa, u * sa + v * ca] };
    let corners = [mn, [mx[0], mn[1]], mx, [mn[0], mx[1]]];
    let uv: Vec<P2> = corners
        .iter()
        .map(|p| [p[0] * ca + p[1] * sa, -p[0] * sa + p[1] * ca])
        .collect();
    let (umin, umax) = uv
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |acc, p| {
            (acc.0.min(p[0]), acc.1.max(p[0]))
        });
    let (vmin, vmax) = uv
        .iter()
        .fold((f64::INFINITY, f64::NEG_INFINITY), |acc, p| {
            (acc.0.min(p[1]), acc.1.max(p[1]))
        });
    let n = ((vmax - vmin) / step).ceil().max(1.0) as usize;
    let leave = ctx.op.stock_to_leave;
    let mut buf = Vec::new();
    let mut passes: Vec<Vec<P3>> = Vec::new();
    for k in 0..=n {
        let v = vmin + (vmax - vmin) * k as f64 / n as f64;
        let line = [to_xy(umin - 1.0, v), to_xy(umax + 1.0, v)];
        let mut pieces = clip_polyline(&line, &region, ds);
        if ctx.op.zigzag && k % 2 == 1 {
            pieces.reverse();
            for p in &mut pieces {
                p.reverse();
            }
        }
        for piece in pieces {
            let len = poly::loop_length(&piece, false);
            let m = ((len / ds).ceil() as usize).max(1);
            let (a0, b0) = (piece[0], piece[piece.len() - 1]);
            let mut drop = |p: P2| -> P3 {
                let z = ctx
                    .part
                    .mesh
                    .drop_cutter(tool, p, &mut buf)
                    .unwrap_or(f64::NEG_INFINITY)
                    + leave;
                [p[0], p[1], z.max(bottom)]
            };
            let samples: Vec<P3> = (0..=m)
                .map(|i| drop(crate::geom::lerp(a0, b0, i as f64 / m as f64)))
                .collect();
            // Where the surface turns sharply between samples (a wall's edge),
            // split until the straight move stays within tolerance of it.
            let mut pts: Vec<P3> = Vec::with_capacity(samples.len());
            for w in samples.windows(2) {
                pts.push(w[0]);
                refine(&mut drop, w[0], w[1], tol, 0, &mut pts);
            }
            if let Some(l) = samples.last() {
                pts.push(*l);
            }
            passes.push(simplify3(&pts, tol));
        }
    }
    emit_3d(ctx, passes, step)
}

/// Emit 3D passes; nearby pass ends link along the surface, others lift.
fn emit_3d(ctx: &Ctx, passes: Vec<Vec<P3>>, step: f64) -> Vec<Move> {
    let tool = ctx.tool;
    let mut b = ctx.builder();
    let mut buf = Vec::new();
    let bottom = ctx.op.bottom.unwrap_or(ctx.part.bottom()) + ctx.op.bottom_offset;
    for pass in passes.into_iter().filter(|p| !p.is_empty()) {
        let s = pass[0];
        let linked = match b.pos {
            Some(p)
                if p[2] < b.retract - 1e-9 && dist([p[0], p[1]], [s[0], s[1]]) <= step * 2.5 =>
            {
                // Lift just over the highest point between the two ends, cross, and
                // drop in: a short stay-down link that cannot touch the surface.
                let m = ((dist([p[0], p[1]], [s[0], s[1]]) / 0.05).ceil() as usize).max(1);
                let mut top = p[2].max(s[2]);
                for i in 0..=m {
                    let q = crate::geom::lerp([p[0], p[1]], [s[0], s[1]], i as f64 / m as f64);
                    if let Some(z) = ctx.part.mesh.drop_cutter(tool, q, &mut buf) {
                        top = top.max(z.max(bottom) + ctx.op.stock_to_leave);
                    }
                }
                let top = top + 0.05;
                b.push(MoveKind::Link, [p[0], p[1], top], b.feed);
                b.push(MoveKind::Link, [s[0], s[1], top], b.feed);
                b.push(MoveKind::Link, s, b.plunge_feed);
                true
            }
            _ => false,
        };
        if !linked {
            b.travel_to([s[0], s[1]], false);
            b.push(MoveKind::Plunge, s, b.plunge_feed);
        }
        for p in pass.iter().skip(1) {
            b.push(MoveKind::Cut, *p, b.feed);
        }
    }
    b.retract_full();
    b.finish()
}

pub fn waterline(ctx: &mut Ctx) -> Vec<Move> {
    let tool = ctx.tool;
    let r = ctx.r();
    let top = ctx.op.top.unwrap_or(ctx.part.top()).min(ctx.part.top());
    let bottom = ctx.op.bottom.unwrap_or(ctx.part.bottom() + 0.01) + ctx.op.bottom_offset;
    let step = if ctx.op.stepdown > 0.0 {
        ctx.op.stepdown
    } else {
        (0.1 * tool.diameter).max(0.1)
    };
    let leave = ctx.op.stock_to_leave;
    let mut levels = Vec::new();
    let mut z = top - step;
    while z > bottom - 1e-9 {
        levels.push(z);
        z -= step;
    }
    if levels.last().is_none_or(|l| *l > bottom + 1e-6) {
        levels.push(bottom);
    }
    // One drop-cutter grid serves every level: the tool may sit at height z
    // wherever the drop height is below z, so each level's path is that
    // field's contour at z (marching squares), exact up to the grid's
    // interpolation, for any tool shape.
    let reach = poly::offset(&ctx.stock_region(), r);
    let Some((mn, mx)) = poly::bounds(&poly::intersection(
        &poly::offset(&ctx.part.silhouette(), r + 0.5),
        &reach,
    )) else {
        ctx.warn(
            "geometry",
            "Nothing to machine: the part has no area from above",
        );
        return Vec::new();
    };
    let g = (r / 10.0)
        .clamp(0.1, 0.4)
        .max(((mx[0] - mn[0]) * (mx[1] - mn[1]) / 1.2e6).sqrt());
    let nx = ((mx[0] - mn[0]) / g).ceil() as usize + 1;
    let ny = ((mx[1] - mn[1]) / g).ceil() as usize + 1;
    let mut buf = Vec::new();
    // Outside the part the drop is "nothing": below every level.
    let field: Vec<f64> = (0..nx * ny)
        .map(|k| {
            let p = [mn[0] + (k % nx) as f64 * g, mn[1] + (k / nx) as f64 * g];
            ctx.part
                .mesh
                .drop_cutter(tool, p, &mut buf)
                .map_or(f64::NEG_INFINITY, |d| d + leave)
        })
        .collect();
    let mut b = ctx.builder();
    for z in levels {
        let mut loops = contours(&field, nx, ny, mn, g, z);
        // Grid interpolation is only as good as the field is straight: move
        // each contour point onto the true level by bisection along the grid
        // edge it lies on, with the real drop cutter.
        for l in &mut loops {
            for q in l.iter_mut() {
                *q = settle(ctx, tool, *q, mn, g, z - leave, &mut buf);
            }
        }
        // Fill even-odd so outer loops come counter-clockwise and holes clockwise.
        let forbidden = poly::from_loops(&loops);
        let z_safe = z - leave;
        let path_tol = ctx.op.tolerance.clamp(0.001, 0.05);
        for s in &poly::intersection(&forbidden, &reach) {
            for l in s {
                if l.iter().all(|p| poly::boundary_dist(&reach, *p) < 1e-3) {
                    continue;
                }
                // The forbidden area on the right of travel: climb.
                let path: Vec<P2> = if ctx.op.climb {
                    l.iter().rev().copied().collect()
                } else {
                    l.clone()
                };
                let path = poly::simplify(&path, path_tol.min(0.004) * 0.5, true);
                let path = guard_loop(ctx, tool, &path, z_safe, ctx.op.climb, &mut buf);
                if path.len() < 3 {
                    continue;
                }
                let here = b.pos.map(crate::geom::xy).unwrap_or(path[0]);
                let path = poly::start_near(&path, here);
                level_loop(&mut b, &path, z);
            }
        }
    }
    let _ = dist;
    b.retract_full();
    b.finish()
}

/// The point near `q` (on the same grid edge rooted at `o`) where the drop
/// height crosses `z`.
fn settle(
    ctx: &Ctx,
    tool: &crate::tool::Tool,
    q: P2,
    o: P2,
    g: f64,
    z: f64,
    buf: &mut Vec<u32>,
) -> P2 {
    let h = |p: P2, buf: &mut Vec<u32>| {
        ctx.part
            .mesh
            .drop_cutter(tool, p, buf)
            .unwrap_or(f64::NEG_INFINITY)
    };
    let u = (q[0] - o[0]) / g;
    let v = (q[1] - o[1]) / g;
    let du = (u - u.round()).abs();
    let dv = (v - v.round()).abs();
    // Exact endpoints of the grid edge q lies on so a steep vertical cliff
    // (where linear interpolation puts q very close to one grid node) still
    // brackets the crossing reliably.
    let (mut a, mut b) = if du >= dv {
        let i0 = u.floor();
        let j = v.round();
        (
            [o[0] + i0 * g, o[1] + j * g],
            [o[0] + (i0 + 1.0) * g, o[1] + j * g],
        )
    } else {
        let i = u.round();
        let j0 = v.floor();
        (
            [o[0] + i * g, o[1] + j0 * g],
            [o[0] + i * g, o[1] + (j0 + 1.0) * g],
        )
    };
    let (ha, hb) = (h(a, buf), h(b, buf));
    if (ha > z) == (hb > z) {
        return q;
    }
    // Keep `a` on the low (free) side.
    if ha > z {
        std::mem::swap(&mut a, &mut b);
    }
    // g/256 is well inside the tolerance.
    for _ in 0..8 {
        let m = crate::geom::lerp(a, b, 0.5);
        if h(m, buf) > z {
            b = m;
        } else {
            a = m;
        }
    }
    // Step 3 µm onto the free side so arc-fitting chords (3 µm) stay clear of vertical walls.
    let d = dist(a, b);
    if d > 1e-9 {
        let s = 0.003 / d;
        [a[0] + (a[0] - b[0]) * s, a[1] + (a[1] - b[1]) * s]
    } else {
        a
    }
}

/// Prevent marching-squares diagonals and simplified chords around sharp
/// convex vertical corners from cutting into the part: any segment whose
/// midpoint intrudes above `z` is refined outward along the free-side normal.
fn guard_loop(
    ctx: &Ctx,
    tool: &crate::tool::Tool,
    path: &[P2],
    z: f64,
    climb: bool,
    buf: &mut Vec<u32>,
) -> Vec<P2> {
    if path.len() < 3 {
        return path.to_vec();
    }
    let mut out = Vec::with_capacity(path.len() * 2);
    let n = path.len();
    for i in 0..n {
        let a = path[i];
        let b = path[(i + 1) % n];
        out.push(a);
        guard_seg(ctx, tool, a, b, z, climb, 0, buf, &mut out);
    }
    out
}

#[allow(clippy::too_many_arguments)]
fn guard_seg(
    ctx: &Ctx,
    tool: &crate::tool::Tool,
    a: P2,
    b: P2,
    z: f64,
    climb: bool,
    depth: u32,
    buf: &mut Vec<u32>,
    out: &mut Vec<P2>,
) {
    if depth >= 6 {
        return;
    }
    let len = dist(a, b);
    if len < 0.02 {
        return;
    }
    let probes = if len > 1.0 {
        [0.5, 0.25, 0.75].as_slice()
    } else {
        [0.5].as_slice()
    };
    let Some(mid) = probes.iter().find_map(|&t| {
        let p = crate::geom::lerp(a, b, t);
        let hp = ctx
            .part
            .mesh
            .drop_cutter(tool, p, buf)
            .unwrap_or(f64::NEG_INFINITY);
        (hp > z + 0.002).then_some(p)
    }) else {
        return;
    };
    // Try both perpendicular directions and pick the side that reaches free space closest.
    let d = [(b[0] - a[0]) / len, (b[1] - a[1]) / len];
    let normals = if climb {
        [[-d[1], d[0]], [d[1], -d[0]]]
    } else {
        [[d[1], -d[0]], [-d[1], d[0]]]
    };
    let mut best_free: Option<(f64, P2, P2)> = None;
    for n_free in normals {
        let mut step = (len * 0.25).clamp(0.05, 0.5);
        let mut hi = mid;
        for _ in 0..8 {
            let cand = [mid[0] + n_free[0] * step, mid[1] + n_free[1] * step];
            let hc = ctx
                .part
                .mesh
                .drop_cutter(tool, cand, buf)
                .unwrap_or(f64::NEG_INFINITY);
            if hc <= z {
                if best_free.as_ref().is_none_or(|b| step < b.0) {
                    best_free = Some((step, cand, hi));
                }
                break;
            }
            hi = cand;
            step *= 2.0;
        }
    }
    let Some((_, mut lo, mut hi)) = best_free else {
        return;
    };
    for _ in 0..8 {
        let m = crate::geom::lerp(lo, hi, 0.5);
        let hm = ctx
            .part
            .mesh
            .drop_cutter(tool, m, buf)
            .unwrap_or(f64::NEG_INFINITY);
        if hm > z {
            hi = m;
        } else {
            lo = m;
        }
    }
    let d_lh = dist(lo, hi);
    if d_lh > 1e-9 {
        let s = 0.003 / d_lh;
        lo = [lo[0] + (lo[0] - hi[0]) * s, lo[1] + (lo[1] - hi[1]) * s];
    }
    guard_seg(ctx, tool, a, lo, z, climb, depth + 1, buf, out);
    out.push(lo);
    guard_seg(ctx, tool, lo, b, z, climb, depth + 1, buf, out);
}

/// A contour piece: the grid edges it starts and ends on, and its end points.
type ContourSeg = ((i64, i64), (i64, i64), P2, P2);

/// Closed contours of a grid field at `level` (marching squares; values
/// below the level are outside). Saddles split the way that keeps the
/// higher (forbidden) side joined, which never lets the tool through a pinch.
fn contours(f: &[f64], nx: usize, ny: usize, o: P2, g: f64, level: f64) -> Vec<Vec<P2>> {
    let inside = |i: usize, j: usize| -> bool {
        if i >= nx || j >= ny {
            return false;
        }
        f[j * nx + i] > level
    };
    let node = |i: usize, j: usize| [o[0] + i as f64 * g, o[1] + j as f64 * g];
    // A crossing point on the edge between nodes, keyed by that edge.
    let cross = |a: (usize, usize), b: (usize, usize)| -> P2 {
        let (fa, fb) = (f[a.1 * nx + a.0], f[b.1 * nx + b.0]);
        let t = if fa.is_finite() && fb.is_finite() && (fb - fa).abs() > 1e-12 {
            ((level - fa) / (fb - fa)).clamp(0.0, 1.0)
        } else if fa > level {
            0.999
        } else {
            0.001
        };
        crate::geom::lerp(node(a.0, a.1), node(b.0, b.1), t)
    };
    let key = |a: (usize, usize), b: (usize, usize)| -> (i64, i64) {
        let (p, q) = if (a.1, a.0) < (b.1, b.0) {
            (a, b)
        } else {
            (b, a)
        };
        ((p.1 * nx + p.0) as i64, (q.1 * nx + q.0) as i64)
    };
    // Directed segments with the inside on the left; the field outside the grid is outside.
    let mut segs: Vec<ContourSeg> = Vec::new();
    let (cx, cy) = (nx + 1, ny + 1);
    for j in 0..cy.saturating_sub(1) {
        for i in 0..cx.saturating_sub(1) {
            // Cell corners (with a virtual outside ring at index nx/ny so loops close).
            let c = [
                (i.wrapping_sub(1), j.wrapping_sub(1)),
                (i, j.wrapping_sub(1)),
                (i, j),
                (i.wrapping_sub(1), j),
            ];
            let ins: Vec<bool> = c
                .iter()
                .map(|&(a, b)| a < nx && b < ny && inside(a, b))
                .collect();
            let edges = [(0, 1), (1, 2), (2, 3), (3, 0)];
            let pt = |e: usize| -> ((i64, i64), P2) {
                let (a, b) = (c[edges[e].0], c[edges[e].1]);
                let valid = |p: (usize, usize)| p.0 < nx && p.1 < ny;
                if valid(a) && valid(b) {
                    (key(a, b), cross(a, b))
                } else {
                    // An edge to the virtual ring: the crossing sits on the grid's border node.
                    let n = if valid(a) { a } else { b };
                    let other = if valid(a) { b } else { a };
                    let k = (
                        -((n.1 * nx + n.0) as i64) - 1,
                        (other.0.wrapping_add(1) as i64) * 3 + other.1.wrapping_add(1) as i64,
                    );
                    let pn = node(n.0, n.1);
                    let dir = [
                        other.0.wrapping_add(1) as f64 - (n.0 + 1) as f64,
                        other.1.wrapping_add(1) as f64 - (n.1 + 1) as f64,
                    ];
                    (k, [pn[0] + dir[0] * g * 0.001, pn[1] + dir[1] * g * 0.001])
                }
            };
            let idx =
                (ins[0] as u8) | (ins[1] as u8) << 1 | (ins[2] as u8) << 2 | (ins[3] as u8) << 3;
            // Segment from edge e1 to e2 with the inside on the left.
            let pairs: &[(usize, usize)] = match idx {
                0 | 15 => &[],
                1 => &[(3, 0)],
                2 => &[(0, 1)],
                3 => &[(3, 1)],
                4 => &[(1, 2)],
                5 => &[(1, 0), (3, 2)],
                6 => &[(0, 2)],
                7 => &[(3, 2)],
                8 => &[(2, 3)],
                9 => &[(2, 0)],
                10 => &[(0, 3), (2, 1)],
                11 => &[(2, 1)],
                12 => &[(1, 3)],
                13 => &[(1, 0)],
                14 => &[(0, 3)],
                _ => &[],
            };
            for &(e1, e2) in pairs {
                let (k1, p1) = pt(e1);
                let (k2, p2) = pt(e2);
                segs.push((k1, k2, p1, p2));
            }
        }
    }
    // Chain by edge keys.
    let mut by_start: std::collections::HashMap<(i64, i64), Vec<usize>> =
        std::collections::HashMap::new();
    for (n, s) in segs.iter().enumerate() {
        by_start.entry(s.0).or_default().push(n);
    }
    let mut used = vec![false; segs.len()];
    let mut out = Vec::new();
    for n in 0..segs.len() {
        if used[n] {
            continue;
        }
        used[n] = true;
        let start = segs[n].0;
        let mut l = vec![segs[n].2];
        let mut cur = segs[n].1;
        let mut guard = 0;
        while cur != start && guard <= segs.len() {
            guard += 1;
            let Some(&m) = by_start
                .get(&cur)
                .and_then(|v| v.iter().find(|&&m| !used[m]))
            else {
                break;
            };
            used[m] = true;
            l.push(segs[m].2);
            cur = segs[m].1;
        }
        if l.len() >= 3 {
            out.push(l);
        }
    }
    out
}

fn level_loop(b: &mut Builder, path: &[P2], z: f64) {
    b.travel_to(path[0], false);
    b.plunge(z);
    b.cut_loop(path, z, MoveKind::Cut);
    if let Some(p) = b.pos {
        b.rapid([p[0], p[1], b.retract]);
    }
}
