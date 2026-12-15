//! Drilling: spot, drill, peck or chip-break cycles at the part's holes.

use super::Ctx;
use crate::geom::dist;
use crate::job::{find_holes, DrillCycle, Hole, Selection};
use crate::toolpath::{Cycle, CycleKind, Move, MoveKind};

/// The holes an operation selects, nearest-neighbour ordered.
pub fn selected(ctx: &Ctx, holes: &[Hole]) -> Vec<Hole> {
    let mut out: Vec<Hole> = Vec::new();
    let sel = &ctx.op.geometry;
    for h in holes {
        // Without a selection: the holes this drill makes.
        let take = (sel.is_empty()
            && (h.diameter - ctx.tool.diameter).abs() <= 0.2
            && ctx.op.spot_diameter <= 0.0)
            || (sel.is_empty()
                && ctx.op.spot_diameter > 0.0
                && h.diameter < ctx.tool.diameter * 2.0)
            || sel.iter().any(|s| match s {
                Selection::Holes {
                    diameter,
                    tolerance,
                } => diameter.is_none_or(|d| (h.diameter - d).abs() <= *tolerance),
                Selection::Point { point, .. } => dist(*point, h.center) <= h.diameter * 0.5 + 0.5,
                Selection::Silhouette => true,
                Selection::Loops { .. } => false,
            });
        if take {
            out.push(h.clone());
        }
    }
    let mut ordered = Vec::with_capacity(out.len());
    let mut cur = [ctx.job.stock.min[0], ctx.job.stock.min[1]];
    while !out.is_empty() {
        let i = (0..out.len())
            .min_by(|&a, &b| dist(out[a].center, cur).total_cmp(&dist(out[b].center, cur)))
            .unwrap_or(0);
        let h = out.swap_remove(i);
        cur = h.center;
        ordered.push(h);
    }
    ordered
}

pub fn run(ctx: &mut Ctx) -> Vec<Move> {
    let holes = find_holes(ctx.part);
    let sel = selected(ctx, &holes);
    if sel.is_empty() {
        ctx.warn("geometry", "No holes match this operation's selection");
        return Vec::new();
    }
    let tool = ctx.tool;
    let mut b = ctx.builder();
    let kind = match ctx.op.cycle {
        DrillCycle::Drill => CycleKind::Drill,
        DrillCycle::Dwell => CycleKind::Dwell,
        DrillCycle::Peck => CycleKind::Peck,
        DrillCycle::ChipBreak => CycleKind::ChipBreak,
    };
    let spot = ctx.op.spot_diameter > 0.0;
    let spot_diameter = if spot && ctx.op.spot_diameter > tool.diameter {
        ctx.warn(
            "tool_size",
            format!(
                "Spot diameter Ø{} mm exceeds tool diameter Ø{} mm; clamped to Ø{} mm",
                crate::tool::trim(ctx.op.spot_diameter),
                crate::tool::trim(tool.diameter),
                crate::tool::trim(tool.diameter),
            ),
        );
        tool.diameter
    } else {
        ctx.op.spot_diameter
    };
    let mut wrong_size = Vec::new();
    for h in &sel {
        let top = ctx.op.top.unwrap_or(h.top);
        let z = if let Some(bz) = ctx.op.bottom {
            bz + ctx.op.bottom_offset
        } else if spot {
            top - tool.profile(spot_diameter * 0.5).unwrap_or(0.0) + ctx.op.bottom_offset
        } else {
            match h.floor {
                Some(f) => f + ctx.op.bottom_offset,
                None => {
                    ctx.part.bottom() - ctx.op.break_through - tool.tip_length()
                        + ctx.op.bottom_offset
                }
            }
        };
        if !spot && (h.diameter - tool.diameter).abs() > 0.1 {
            wrong_size.push(h.diameter);
        }
        let retract = (top + ctx.job.retract).min(ctx.clearance_z.max(top));
        let clearance = ctx.clearance_z.max(retract);
        b.travel_to(h.center, false);
        let cycle = Cycle {
            kind,
            retract,
            clearance,
            peck: if ctx.op.peck > 0.0 {
                ctx.op.peck
            } else {
                tool.diameter
            },
            dwell: if kind == CycleKind::Dwell {
                ctx.op.dwell.max(0.1)
            } else {
                ctx.op.dwell
            },
        };
        b.moves.push(Move {
            kind: MoveKind::Drill,
            to: [h.center[0], h.center[1], z],
            feed: ctx
                .plunge_feed()
                .max(ctx.feed().min(ctx.plunge_feed() * 3.0)),
            arc: None,
            cycle: Some(cycle),
        });
        b.pos = Some([h.center[0], h.center[1], clearance]);
    }
    if !wrong_size.is_empty() {
        let d = crate::tool::trim(wrong_size[0]);
        ctx.warn(
            "tool_size",
            format!(
                "{} hole{} of Ø{d} mm with a Ø{} mm {}",
                wrong_size.len(),
                if wrong_size.len() == 1 { "" } else { "s" },
                crate::tool::trim(tool.diameter),
                tool.kind.label().to_lowercase()
            ),
        );
    }
    b.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job::{Job, Machine, Operation, Part, Stock, StockShape};
    use crate::poly;
    use crate::tool::Tool;
    use std::collections::BTreeMap;

    #[test]
    fn spot_diameter_clamps_to_tool_and_retract_clamps_to_clearance() {
        let tool: Tool = serde_json::from_value(serde_json::json!({
            "name": "Spot 6",
            "number": 1,
            "kind": "spot",
            "diameter": 6.0,
            "tip_angle": 90.0,
        }))
        .unwrap();
        let mut tools = BTreeMap::new();
        tools.insert("spot".to_string(), tool.clone());
        let outer = vec![vec![poly::rect([-20.0, -20.0], [20.0, 20.0])]];
        let with_hole = poly::difference(&outer, &vec![vec![poly::circle([0.0, 0.0], 2.5)]]);
        let mesh = crate::mesh::extrude_layers(&[(-10.0, 0.0, with_hole)]);
        let op: Operation = serde_json::from_value(serde_json::json!({
            "id": "d1",
            "name": "Spot",
            "kind": "drill",
            "tool": "spot",
            "spot_diameter": 10.0,
        }))
        .unwrap();
        let job = Job {
            part: crate::testing::part_in(&mesh),
            stock: Stock {
                min: [-20.0, -20.0, -10.0],
                max: [20.0, 20.0, 0.0],
                shape: StockShape::Box,
            },
            tools,
            operations: vec![op.clone()],
            clearance: 3.0,
            retract: 8.0, // larger than clearance: must clamp to clearance_z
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
            clearance_z: 3.0,
            prev_radii: Vec::new(),
            warnings: Vec::new(),
        };
        let moves = run(&mut ctx);
        let drill_move = moves
            .iter()
            .find(|m| m.cycle.is_some())
            .expect("drill move");
        // 90° Ø6 spot drill clamped to Ø6 cuts 3 mm deep (not 0 mm air cut).
        assert!(
            (drill_move.to[2] - (-3.0)).abs() < 1e-6,
            "z={}",
            drill_move.to[2]
        );
        assert!(
            ctx.warnings.iter().any(|w| w.code == "tool_size"),
            "expected clamp warning: {:?}",
            ctx.warnings
        );
        let c = drill_move.cycle.unwrap();
        assert!(
            c.retract <= c.clearance + 1e-9,
            "retract {} must not exceed clearance {}",
            c.retract,
            c.clearance
        );
        assert!((c.retract - 3.0).abs() < 1e-6);
    }
}
