//! 2D pocket, offset (contour-parallel) strategy, with rest machining.

use super::{clip_polyline, interior_point, order_loops, Ctx};
use crate::geom::{dist, P2};
use crate::job::depth_levels;
use crate::poly::{self, Loop, Region, Shape};
use crate::toolpath::{Builder, Move, MoveKind};

/// The material region one level of a pocket must clear, and where the tool
/// centre may go.
pub struct Level {
    pub z: f64,
    pub cavity: Shape,
    /// Tool-centre region (cavity shrunk by tool radius plus stock to leave).
    pub allowed: Region,
    /// Material to remove at this level (cavity within the stock, minus what
    /// an earlier, larger tool already cleared when resting).
    pub material: Region,
    /// True when the cavity reaches past the stock (clearing around a part).
    pub open: bool,
}

/// Levels for a pocket picked at `p` (or the whole area around the part).
pub fn levels(ctx: &mut Ctx, p: Option<P2>) -> (Vec<Level>, f64) {
    let r = ctx.r();
    let top = ctx.top();
    let z_ref = (ctx.part.top() - 0.05).min(top - 0.05);
    let pick = match p {
        Some(p) => p,
        None => {
            // Around the part: a point just outside the stock.
            let s = ctx.job.stock;
            [s.min[0] - r, s.min[1] - r]
        }
    };
    let Some(ref_cav) = ctx.cavity(z_ref, pick) else {
        ctx.warn("geometry", "No pocket at the picked point");
        return (Vec::new(), top);
    };
    let inner = interior_point(&ref_cav).unwrap_or(pick);
    // The floor under the pick when it is inside the cavity (the face the user
    // clicked), else under a point well inside it.
    let floor = if poly::shape_contains(&ref_cav, pick) && poly::loop_dist(&ref_cav[0], pick) > 0.05
    {
        match ctx.part.floor_at(pick) {
            Some(z) if z > ctx.part.bottom() + 1e-6 => z,
            _ => ctx.part.bottom() - ctx.op.break_through,
        }
    } else {
        ctx.cavity_floor(&ref_cav)
    };
    let bottom = ctx.bottom_or(floor);
    let floors: Vec<f64> = ctx.part.levels.iter().map(|(z, _)| *z).collect();
    let stock = ctx.stock_region();
    let reach = poly::offset(&stock, r * 0.95);
    let rest = ctx.rest_radius();
    let mut out = Vec::new();
    for z in depth_levels(top, bottom, ctx.op.stepdown, &floors) {
        let Some(cav) = ctx.cavity(z, inner) else {
            continue;
        };
        let cav_r: Region = vec![cav.clone()];
        let allowed = poly::intersection(&poly::offset(&cav_r, -(r + ctx.leave())), &reach);
        let mut material = poly::intersection(&cav_r, &stock);
        if let Some(rp) = rest {
            material = poly::difference(&material, &poly::opening(&cav_r, rp + ctx.leave()));
        }
        let open = !poly::contains(&stock, inner)
            || poly::region_area(&cav_r) > poly::region_area(&stock) * 1.05
            || cav_touches_outside(&cav, &stock);
        out.push(Level {
            z,
            cavity: cav,
            allowed,
            material,
            open,
        });
    }
    (out, bottom)
}

fn cav_touches_outside(cav: &Shape, stock: &Region) -> bool {
    // A cavity whose outer loop lies outside the stock is the open area around the part.
    cav.first().is_some_and(|o| {
        o.iter()
            .any(|p| !poly::contains(stock, *p) && poly::boundary_dist(stock, *p) > 1e-3)
    })
}

pub fn run(ctx: &mut Ctx) -> Vec<Move> {
    let mut b = ctx.builder();
    let r = ctx.r();
    let step = if ctx.op.stepover > 0.0 {
        ctx.op.stepover.min(2.0 * r * 0.95)
    } else {
        r
    };
    for p in ctx.picks() {
        let (levels, _) = levels(ctx, p);
        for lv in levels {
            if lv.allowed.is_empty() {
                ctx.warn(
                    "geometry",
                    format!(
                        "The tool does not fit in the pocket at Z{}",
                        crate::tool::trim(lv.z)
                    ),
                );
                continue;
            }
            if poly::region_area(&lv.material) < 1e-4 {
                continue;
            }
            // Rings from the wall inwards.
            let mut rings: Vec<(usize, Loop)> = Vec::new();
            let mut cur = lv.allowed.clone();
            let mut k = 0;
            while !cur.is_empty() && k < 2000 {
                for s in &cur {
                    for l in s {
                        rings.push((k, l.clone()));
                    }
                }
                k += 1;
                cur = poly::offset(&cur, -step);
            }
            // Only where the disc touches material (rest machining clears less).
            let useful = poly::offset(&lv.material, r - 1e-3);
            let mut pieces: Vec<(usize, Vec<P2>, bool)> = Vec::new();
            for (k, l) in rings {
                let mut closed = l.clone();
                closed.push(l[0]);
                let inside_all = l.iter().all(|q| poly::contains(&useful, *q));
                if inside_all {
                    pieces.push((k, poly::oriented(&l, ctx.op.climb), true));
                } else {
                    for piece in clip_polyline(&closed, &useful, (r * 0.1).max(0.05)) {
                        if poly::loop_length(&piece, false) > r * 0.2 {
                            pieces.push((k, piece, false));
                        }
                    }
                }
            }
            if pieces.is_empty() {
                continue;
            }
            // Open areas clear from the outside in; closed pockets from the centre out.
            if lv.open {
                pieces.sort_by_key(|p| p.0);
            } else {
                pieces.sort_by_key(|p| std::cmp::Reverse(p.0));
            }
            let first_k = pieces[0].0;
            let mut first = true;
            let mut group: Vec<(Vec<P2>, bool)> = Vec::new();
            let mut gk = first_k;
            let flush = |b: &mut Builder,
                         group: &mut Vec<(Vec<P2>, bool)>,
                         first: &mut bool,
                         ctx: &Ctx,
                         lv: &Level| {
                let from = b.pos.map(crate::geom::xy).unwrap_or([0.0, 0.0]);
                let closed: Vec<Vec<P2>> =
                    group.iter().filter(|g| g.1).map(|g| g.0.clone()).collect();
                let open: Vec<Vec<P2>> =
                    group.iter().filter(|g| !g.1).map(|g| g.0.clone()).collect();
                for l in order_loops(closed, from) {
                    enter(b, ctx, lv, &l, *first, true);
                    *first = false;
                    b.cut_loop(&l, lv.z, MoveKind::Cut);
                }
                for l in open {
                    enter(b, ctx, lv, &l, *first, false);
                    *first = false;
                    b.cut_polyline(&l, lv.z, MoveKind::Cut);
                }
                group.clear();
            };
            for (k, l, closed) in pieces {
                if k != gk {
                    flush(&mut b, &mut group, &mut first, ctx, &lv);
                    gk = k;
                }
                group.push((l, closed));
            }
            flush(&mut b, &mut group, &mut first, ctx, &lv);
            if let Some(p) = b.pos {
                b.rapid([p[0], p[1], b.retract]);
            }
        }
    }
    b.retract_full();
    b.finish()
}

/// Get to the start of `path` at the level: first entry by helix (or ramp,
/// or a plunge in the open), later ones by a short link when it stays inside
/// the tool-centre region, else lift and drop.
fn enter(b: &mut Builder, ctx: &Ctx, lv: &Level, path: &[P2], first: bool, closed: bool) {
    let s = path[0];
    let z = lv.z;
    if !first {
        if let Some(p) = b.pos {
            let here = crate::geom::xy(p);
            let d = dist(here, s);
            let ok = d < ctx.r() * 4.0
                && (0..=8).all(|i| {
                    poly::contains(&lv.allowed, crate::geom::lerp(here, s, i as f64 / 8.0))
                        || i == 0
                        || i == 8
                });
            if ok && (p[2] - z).abs() < 1e-9 {
                b.push(MoveKind::Link, [s[0], s[1], z], b.feed);
                return;
            }
        }
    }
    let z_top = (ctx.top() + 0.5).min(b.retract);
    if lv.open && !poly::contains(&ctx.stock_region(), s) {
        b.travel_to(s, false);
        b.plunge(z);
        return;
    }
    // Helix where the area around the start allows it, else ramp along the path.
    let hr = (ctx.r() * 0.5).max(0.2);
    if closed {
        let c = super::centroid(path);
        let fits =
            poly::contains(&lv.allowed, c) && poly::boundary_dist(&lv.allowed, c) > hr + 0.05;
        if fits && poly::loop_length(path, true) < ctx.r() * 8.0 {
            b.helix(c, hr, z_top, z, ctx.op.ramp_angle.max(0.5));
            b.push(MoveKind::Link, [s[0], s[1], z], b.feed);
            return;
        }
        b.travel_to(s, false);
        let mut ring: Vec<P2> = path.to_vec();
        ring.push(path[0]);
        b.ramp_along(&ring, z_top, z, ctx.op.ramp_angle.max(0.5));
        return;
    }
    // Rest pieces start where the disc only just touches what the larger tool left.
    b.travel_to(s, false);
    b.plunge(z);
}
