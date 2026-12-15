//! Facing: raster passes over the whole stock down to the part's top.

use super::Ctx;
use crate::job::depth_levels;
use crate::toolpath::{Move, MoveKind};

pub fn run(ctx: &mut Ctx) -> Vec<Move> {
    let r = ctx.r();
    let top = ctx.top();
    let bottom = ctx.bottom_or(ctx.part.top());
    if bottom >= top - 1e-6 {
        ctx.warn(
            "empty",
            "Nothing to face: the stock top is already at the part's top",
        );
        return Vec::new();
    }
    let a = ctx.op.angle.to_radians();
    let (sa, ca) = a.sin_cos();
    let to_uv = |p: [f64; 2]| [p[0] * ca + p[1] * sa, -p[0] * sa + p[1] * ca];
    let to_xy = |u: f64, v: f64| [u * ca - v * sa, u * sa + v * ca];
    let outline = ctx.job.stock.outline();
    let (mut umin, mut umax, mut vmin, mut vmax) = (
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    );
    for p in &outline {
        let q = to_uv(*p);
        umin = umin.min(q[0]);
        umax = umax.max(q[0]);
        vmin = vmin.min(q[1]);
        vmax = vmax.max(q[1]);
    }
    let m = ctx.op.margin.unwrap_or(0.0);
    let (vlo, vhi) = (vmin - m + r * 0.9, vmax + m - r * 0.9);
    let step = if ctx.op.stepover > 0.0 {
        ctx.op.stepover.min(2.0 * r * 0.95)
    } else {
        1.4 * r
    };
    let lines: Vec<f64> = if vhi <= vlo {
        vec![(vmin + vmax) * 0.5]
    } else {
        let n = ((vhi - vlo) / step - 1e-9).ceil().max(1.0) as usize;
        (0..=n)
            .map(|k| vlo + (vhi - vlo) * k as f64 / n as f64)
            .collect()
    };
    // Lines start and end with the tool clear of the stock.
    let (u0, u1) = (umin - m - r - 2.0, umax + m + r + 2.0);
    let mut b = ctx.builder();
    for z in depth_levels(top, bottom, ctx.op.stepdown, &[]) {
        for (k, v) in lines.iter().enumerate() {
            let (s, e) = if ctx.op.zigzag && k % 2 == 1 {
                (u1, u0)
            } else {
                (u0, u1)
            };
            let ps = to_xy(s, *v);
            let pe = to_xy(e, *v);
            if k == 0 || !ctx.op.zigzag {
                b.travel_to(ps, k > 0);
                b.plunge(z);
            } else {
                b.push(MoveKind::Link, [ps[0], ps[1], z], b.feed);
            }
            b.push(MoveKind::Cut, [pe[0], pe[1], z], b.feed);
        }
        if let Some(p) = b.pos {
            b.rapid([p[0], p[1], b.retract]);
        }
    }
    b.retract_full();
    b.finish()
}
