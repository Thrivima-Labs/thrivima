//! 2D contour: profile a loop inside or outside with cutter compensation,
//! arc lead-in and lead-out, holding tabs, multiple depths and finishing passes.

use super::Ctx;
use crate::geom::{add, dist, lerp, norm, perp, scale, sub, P2};
use crate::job::{depth_levels, nearest_loop, Side};
use crate::poly::{self, Loop};
use crate::toolpath::{Builder, Move, MoveKind};

/// One loop to profile, re-found at every level from how it was picked.
#[derive(Clone, Copy)]
enum Pick {
    Silhouette,
    Point(P2),
}

pub fn run(ctx: &mut Ctx) -> Vec<Move> {
    let mut b = ctx.builder();
    let picks: Vec<Pick> = if ctx.explicit_loops().is_empty() {
        ctx.picks()
            .into_iter()
            .map(|p| p.map_or(Pick::Silhouette, Pick::Point))
            .collect()
    } else {
        Vec::new()
    };
    for l in ctx.explicit_loops() {
        let bottom = ctx.bottom_or(ctx.part.bottom() - ctx.op.break_through);
        let side = ctx.op.side;
        profile(
            ctx,
            &mut b,
            &|_z| vec![(l.clone(), side == Side::Inside)],
            bottom,
            side,
        );
    }
    for pick in picks {
        let z_ref = ctx.part.top() - 0.05;
        let bottom = match pick {
            Pick::Silhouette => ctx.part.bottom() - ctx.op.break_through,
            Pick::Point(p) => {
                let sec = ctx.part.section(z_ref.min(ctx.top() - 0.05));
                match nearest_loop(&sec, p) {
                    Some((l, hole)) => {
                        if hole {
                            ctx.cavity_floor(&vec![poly::oriented(&l, true)])
                        } else {
                            // Outside a boss: the floor just beyond the loop.
                            let outside =
                                poly::offset(&vec![vec![poly::oriented(&l, true)]], ctx.r() + 0.5);
                            outside
                                .first()
                                .and_then(|s| s.first())
                                .and_then(|o| o.first().copied())
                                .and_then(|q| ctx.part.floor_at(q))
                                .unwrap_or(ctx.part.bottom() - ctx.op.break_through)
                        }
                    }
                    None => {
                        ctx.warn("geometry", "Nothing to profile near the picked point");
                        continue;
                    }
                }
            }
        };
        let bottom = ctx.bottom_or(bottom);
        let side = ctx.op.side;
        let part = ctx.part;
        let find = move |z: f64| -> Vec<(Loop, bool)> {
            let sec = part.shadow_above(z);
            match pick {
                Pick::Silhouette => sec.iter().map(|s| (s[0].clone(), false)).collect(),
                Pick::Point(p) => nearest_loop(&sec, p).into_iter().collect(),
            }
        };
        profile(ctx, &mut b, &find, bottom, side);
    }
    b.retract_full();
    b.finish()
}

fn profile(
    ctx: &mut Ctx,
    b: &mut Builder,
    find: &dyn Fn(f64) -> Vec<(Loop, bool)>,
    bottom: f64,
    side: Side,
) {
    let r = ctx.r();
    let op = ctx.op;
    let top = ctx.top();
    if bottom >= top {
        ctx.warn("empty", "The bottom of the cut is above its top");
        return;
    }
    let finishing = op.finish_passes > 0 && op.finish_stepover > 0.0;
    let rough_leave = ctx.leave() + if finishing { op.finish_stepover } else { 0.0 };
    let floors: Vec<f64> = ctx.part.levels.iter().map(|(z, _)| *z).collect();
    let levels = depth_levels(top, bottom, op.stepdown, &floors);
    let mut paths_last: Vec<Loop> = Vec::new();
    for (li, &z) in levels.iter().enumerate() {
        let paths = offset_paths(&find(z), r + rough_leave, side, op.climb);
        if paths.is_empty() && li == 0 {
            ctx.warn("geometry", "The contour has no loop at this height");
        }
        for path in &paths {
            pass(ctx, b, path, z, bottom, side);
        }
        paths_last = paths;
    }
    if finishing {
        let z = bottom;
        for k in (0..op.finish_passes).rev() {
            let extra = op.finish_stepover * k as f64 / op.finish_passes as f64;
            let paths = offset_paths(&find(z), r + ctx.leave() + extra, side, op.climb);
            for path in &paths {
                pass(ctx, b, path, z, bottom, side);
            }
        }
    }
    let _ = paths_last;
}

/// Tool-centre loops for profiling `loops` at distance `d`.
pub fn offset_paths(loops: &[(Loop, bool)], d: f64, side: Side, climb: bool) -> Vec<Loop> {
    let mut out = Vec::new();
    for (l, hole) in loops {
        let filled = vec![vec![poly::oriented(l, true)]];
        let res = match side {
            Side::On => filled,
            Side::Outside => poly::offset(&filled, d),
            Side::Inside => poly::offset(&filled, -d),
        };
        for s in res {
            // Outside: the outer loop; inside: every loop of the shrunk area.
            let take: Vec<Loop> = if side == Side::Outside {
                vec![s[0].clone()]
            } else {
                s.clone()
            };
            for t in take {
                // Climb with a clockwise spindle keeps the wall on the right:
                // clockwise around a boss, counter-clockwise inside a pocket.
                let wall_inside = side == Side::Inside || *hole && side == Side::On;
                let ccw = wall_inside == climb;
                out.push(poly::oriented(&t, ccw));
            }
        }
    }
    out
}

fn pass(ctx: &Ctx, b: &mut Builder, path: &Loop, z: f64, bottom: f64, _side: Side) {
    pass_at(ctx, b, path, z, bottom);
}

/// Profile one loop at `z`: lead in, cut (lifting over tabs that sit on
/// `bottom`), lead out.
pub fn pass_at(ctx: &Ctx, b: &mut Builder, path: &Loop, z: f64, bottom: f64) {
    if path.len() < 3 {
        return;
    }
    let op = ctx.op;
    let here = b.pos.map(crate::geom::xy).unwrap_or(path[0]);
    let start_loop = start_on_segment(path, here);
    let n = start_loop.len();
    let t0 = norm(sub(start_loop[1 % n], start_loop[0]));
    let t1 = norm(sub(start_loop[0], start_loop[n - 1]));
    let s = start_loop[0];
    let lr = op.lead_radius.max(0.0);
    let air_sign = if op.climb { 1.0 } else { -1.0 };
    let lead_cw = !op.climb;
    // Climb milling keeps material on the right of travel (leads curve in from
    // the left, CCW); conventional milling reverses the loop so material is on
    // the left (leads curve in from the right, CW).
    if lr > 1e-6 {
        let nl = scale(perp(t0), air_sign);
        let c = add(s, scale(nl, lr));
        let a = sub(c, scale(t0, lr));
        b.travel_to(a, false);
        b.plunge(z);
        b.arc(MoveKind::LeadIn, [s[0], s[1], z], c, lead_cw, b.feed);
    } else {
        b.travel_to(s, false);
        b.plunge(z);
    }
    // Tabs: lift over them on levels below the tab top.
    let mut pts: Vec<(P2, f64)> = Vec::new();
    let mut closed = start_loop.clone();
    closed.push(s);
    let tab = op
        .tabs
        .filter(|t| t.count > 0 && z < bottom + t.height - 1e-9);
    match tab {
        Some(t) => {
            let total = poly::loop_length(&start_loop, true);
            let half = t.width * 0.5 + ctx.r();
            let zones: Vec<(f64, f64)> = (0..t.count)
                .map(|k| {
                    let c = total * (k as f64 + 0.5) / t.count as f64;
                    (c - half, c + half)
                })
                .filter(|(a, b)| *a > 0.0 && *b < total)
                .collect();
            let zt = bottom + t.height;
            let mut acc = 0.0;
            let in_tab = |s: f64| zones.iter().any(|(a, b)| s > *a && s < *b);
            pts.push((closed[0], if in_tab(0.0) { zt } else { z }));
            for w in closed.windows(2) {
                let l = dist(w[0], w[1]);
                let mut cuts: Vec<f64> = zones
                    .iter()
                    .flat_map(|(a, b)| [*a, *b])
                    .filter(|x| *x > acc && *x < acc + l)
                    .collect();
                cuts.sort_by(f64::total_cmp);
                for c in cuts {
                    let p = lerp(w[0], w[1], (c - acc) / l);
                    let z_before = pts.last().map(|q| q.1).unwrap_or(z);
                    pts.push((p, z_before));
                    pts.push((p, if in_tab(c + 1e-6) { zt } else { z }));
                }
                acc += l;
                pts.push((w[1], if in_tab(acc - 1e-6) { zt } else { z }));
            }
        }
        None => pts.extend(closed.iter().map(|p| (*p, z))),
    }
    cut_runs(b, &pts);
    if lr > 1e-6 {
        let nl = scale(perp(t1), air_sign);
        let c = add(s, scale(nl, lr));
        let e = add(c, scale(t1, lr));
        b.arc(MoveKind::LeadOut, [e[0], e[1], z], c, lead_cw, b.feed);
    }
    if let Some(p) = b.pos {
        b.rapid([p[0], p[1], b.retract]);
    }
}

/// Cut a profile whose Z changes in steps: arc-fit each level run, step
/// vertically between runs.
pub fn cut_runs(b: &mut Builder, pts: &[(P2, f64)]) {
    let mut i = 0;
    while i < pts.len() {
        let z = pts[i].1;
        let mut j = i;
        while j + 1 < pts.len() && (pts[j + 1].1 - z).abs() < 1e-9 {
            j += 1;
        }
        if let Some(p) = b.pos {
            if (p[2] - z).abs() > 1e-9 {
                b.push(
                    MoveKind::Cut,
                    [p[0], p[1], z],
                    if z < p[2] { b.plunge_feed } else { b.feed },
                );
            }
        }
        let run: Vec<P2> = pts[i..=j].iter().map(|q| q.0).collect();
        b.cut_polyline(&run, z, MoveKind::Cut);
        i = j + 1;
    }
}

/// Start a closed loop at the middle of the segment nearest `p` (leads sit
/// on a straight piece rather than a corner when there is one).
fn start_on_segment(l: &Loop, p: P2) -> Loop {
    let n = l.len();
    let mut best = (f64::INFINITY, 0usize);
    for i in 0..n {
        let (d, _) = crate::geom::seg_dist(p, l[i], l[(i + 1) % n]);
        // Prefer longer segments a little, so arcs' short chords are avoided.
        let len = dist(l[i], l[(i + 1) % n]);
        let score = d - len.min(5.0) * 0.5;
        if score < best.0 {
            best = (score, i);
        }
    }
    let i = best.1;
    let (a, bb) = (l[i], l[(i + 1) % n]);
    let mut out = Vec::with_capacity(n + 1);
    if dist(a, bb) > 1.0 {
        out.push(lerp(a, bb, 0.5));
        for k in 1..=n {
            out.push(l[(i + k) % n]);
        }
    } else {
        for k in 1..=n {
            out.push(l[(i + k) % n]);
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job::{Job, Machine, Operation, Part, PartIn, Selection, Stock, StockShape};
    use crate::tool::starter_library;
    use crate::toolpath::arc_points;
    use std::collections::BTreeMap;

    fn run_contour(climb: bool, side: Side, square: Loop) -> Vec<Move> {
        let tools: BTreeMap<_, _> = starter_library().into_iter().collect();
        let tool = tools["std-flat-6"].clone(); // Ø6 mm, radius = 3.0
        let flat: Vec<f64> = square.into_iter().flat_map(|p| [p[0], p[1]]).collect();
        let mut op: Operation = serde_json::from_value(serde_json::json!({
            "id": "c1",
            "name": "c1",
            "kind": "contour",
            "tool": "std-flat-6",
            "rpm": 12000,
            "feed": 1200,
            "plunge_feed": 300,
            "climb": climb,
            "lead_radius": 2.0,
            "stepdown": 10.0,
            "top": 0.0,
            "bottom": -5.0,
        }))
        .expect("operation");
        op.side = side;
        op.geometry = vec![Selection::Loops { loops: vec![flat] }];
        let job = Job {
            part: PartIn {
                positions: Vec::new(),
                indices: Vec::new(),
                sections: Vec::new(),
            },
            stock: Stock {
                min: [-30.0, -30.0, -10.0],
                max: [30.0, 30.0, 0.0],
                shape: StockShape::Box,
            },
            tools,
            operations: vec![op.clone()],
            clearance: 10.0,
            retract: 2.0,
            machine: Machine::default(),
            fixtures: Vec::new(),
            only: None,
        };
        let part = Part::new(&job.part);
        let mut ctx = Ctx {
            job: &job,
            part: &part,
            op: &op,
            tool: &tool,
            stock_top: 0.0,
            clearance_z: 10.0,
            prev_radii: Vec::new(),
            warnings: Vec::new(),
        };
        run(&mut ctx)
    }

    #[test]
    fn conventional_milling_leads_stay_on_air_side() {
        // Boss: 20×20 square centered at origin ([-10, 10] × [-10, 10]); tool radius 3.
        // Every point along LeadIn and LeadOut must stay strictly outside the offset
        // boundary (chebyshev distance >= 10 + 3 - eps), never plunging into the boss!
        let boss = vec![[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]];
        for climb in [true, false] {
            let moves = run_contour(climb, Side::Outside, boss.clone());
            let mut prev = None;
            let mut saw_in = false;
            let mut saw_out = false;
            for m in &moves {
                if matches!(m.kind, MoveKind::LeadIn | MoveKind::LeadOut) {
                    let from = prev.expect("lead has start");
                    let a = m.arc.expect("lead is arc");
                    assert_eq!(a.cw, !climb, "climb={climb} lead arc direction");
                    let pts = arc_points(from, m.to, a.center, a.cw, 0.05);
                    for p in std::iter::once(from).chain(pts) {
                        let cheb = p[0].abs().max(p[1].abs());
                        assert!(
                            cheb >= 13.0 - 1e-4,
                            "climb={climb} {:?} gouged boss at ({:.3}, {:.3}), cheb={cheb:.3}",
                            m.kind,
                            p[0],
                            p[1]
                        );
                    }
                    if m.kind == MoveKind::LeadIn {
                        saw_in = true;
                        let start_cheb = from[0].abs().max(from[1].abs());
                        assert!(
                            start_cheb > 14.5,
                            "climb={climb} LeadIn must plunge outside offset loop, got {start_cheb:.3}"
                        );
                    } else {
                        saw_out = true;
                        let end_cheb = m.to[0].abs().max(m.to[1].abs());
                        assert!(
                            end_cheb > 14.5,
                            "climb={climb} LeadOut must exit outside offset loop, got {end_cheb:.3}"
                        );
                    }
                }
                prev = Some(m.to);
            }
            assert!(saw_in && saw_out, "climb={climb}: missing leads");
        }

        // Inside pocket: 40×40 square ([-20, 20] × [-20, 20]); offset loop at ±17.
        // Every point along LeadIn and LeadOut must stay strictly inside ±17 (air side).
        let pocket = vec![[-20.0, -20.0], [20.0, -20.0], [20.0, 20.0], [-20.0, 20.0]];
        for climb in [true, false] {
            let moves = run_contour(climb, Side::Inside, pocket.clone());
            let mut prev = None;
            let mut saw_in = false;
            let mut saw_out = false;
            for m in &moves {
                if matches!(m.kind, MoveKind::LeadIn | MoveKind::LeadOut) {
                    let from = prev.expect("lead has start");
                    let a = m.arc.expect("lead is arc");
                    assert_eq!(a.cw, !climb, "pocket climb={climb} lead arc direction");
                    let pts = arc_points(from, m.to, a.center, a.cw, 0.05);
                    for p in std::iter::once(from).chain(pts) {
                        let cheb = p[0].abs().max(p[1].abs());
                        assert!(
                            cheb <= 17.0 + 1e-4,
                            "pocket climb={climb} {:?} gouged wall at ({:.3}, {:.3}), cheb={cheb:.3}",
                            m.kind,
                            p[0],
                            p[1]
                        );
                    }
                    if m.kind == MoveKind::LeadIn {
                        saw_in = true;
                    } else {
                        saw_out = true;
                    }
                }
                prev = Some(m.to);
            }
            assert!(saw_in && saw_out, "pocket climb={climb}: missing leads");
        }
    }

    #[test]
    fn silhouette_and_point_picks_respect_explicit_side() {
        let tools: BTreeMap<_, _> = starter_library().into_iter().collect();
        let tool = tools["std-flat-6"].clone();
        let outer = vec![vec![poly::rect([-20.0, -20.0], [20.0, 20.0])]];
        let with_hole = poly::difference(
            &outer,
            &vec![vec![poly::rect([-10.0, -10.0], [10.0, 10.0])]],
        );
        let mesh = crate::mesh::extrude_layers(&[(-10.0, 0.0, with_hole)]);
        let part_in = crate::testing::part_in(&mesh);
        let run_pick = |sel: Selection, side: Side| -> f64 {
            let mut op: Operation = serde_json::from_value(serde_json::json!({
                "id": "c",
                "name": "c",
                "kind": "contour",
                "tool": "std-flat-6",
                "stepdown": 10.0,
                "lead_radius": 0.0,
                "bottom": -5.0,
            }))
            .unwrap();
            op.side = side;
            op.geometry = vec![sel];
            let job = Job {
                part: part_in.clone(),
                stock: Stock {
                    min: [-25.0, -25.0, -10.0],
                    max: [25.0, 25.0, 0.0],
                    shape: StockShape::Box,
                },
                tools: tools.clone(),
                operations: vec![op.clone()],
                clearance: 10.0,
                retract: 2.0,
                machine: Machine::default(),
                fixtures: Vec::new(),
                only: None,
            };
            let part = Part::new(&job.part);
            let mut ctx = Ctx {
                job: &job,
                part: &part,
                op: &op,
                tool: &tool,
                stock_top: 0.0,
                clearance_z: 10.0,
                prev_radii: Vec::new(),
                warnings: Vec::new(),
            };
            run(&mut ctx)
                .iter()
                .filter(|m| m.kind == MoveKind::Cut)
                .map(|m| m.to[0].abs().max(m.to[1].abs()))
                .fold(0.0, f64::max)
        };
        // Silhouette (±20) with Side::Outside → ±23; with Side::Inside → ±17.
        assert!((run_pick(Selection::Silhouette, Side::Outside) - 23.0).abs() < 0.2);
        assert!((run_pick(Selection::Silhouette, Side::Inside) - 17.0).abs() < 0.2);
        // Hole loop (±10) picked by Point with Side::Inside → ±7; with Side::Outside → ±13.
        let hole_pick = Selection::Point {
            point: [10.0, 0.0],
            z: None,
        };
        assert!((run_pick(hole_pick.clone(), Side::Inside) - 7.0).abs() < 0.2);
        assert!((run_pick(hole_pick, Side::Outside) - 13.0).abs() < 0.2);
    }
}
