//! 2D chamfer: a cone tool run along an edge loop at the depth and offset
//! that give the chamfer width, with the tip a little past it.

use super::{contour, Ctx};
use crate::job::{nearest_loop, Side};
use crate::poly::{self, Loop};
use crate::toolpath::Move;

pub fn run(ctx: &mut Ctx) -> Vec<Move> {
    let tool = ctx.tool;
    if !tool.is_tipped() {
        ctx.warn("tool_kind", "2D chamfer needs a chamfer mill or spot drill");
        return Vec::new();
    }
    let width = if ctx.op.chamfer_width > 0.0 {
        ctx.op.chamfer_width
    } else {
        0.5
    };
    let tip = ctx.op.tip_offset.max(0.0);
    // Axial cone drop for a horizontal chamfer `width` on a cone of `tip_angle`
    // (matches Tool::profile / Tool::radius_at).
    let half = (tool.tip_angle.clamp(10.0, 179.0) * 0.5).to_radians();
    let depth = width / half.tan();
    if depth + tip > tool.tip_length() + 1e-6 {
        ctx.warn(
            "tool_size",
            format!(
                "A {} mm chamfer with {} mm tip offset needs {} mm of cone, more than this tool has ({} mm)",
                crate::tool::trim(width),
                crate::tool::trim(tip),
                crate::tool::trim(depth + tip),
                crate::tool::trim(tool.tip_length())
            ),
        );
    }
    let z_top = ctx.op.top.unwrap_or(ctx.part.top());
    let z_wall = (z_top - depth - 0.05).max(ctx.part.bottom() + 0.01);
    let z_tip = z_top - depth - tip + ctx.op.bottom_offset;
    let rho = tool.radius_at(tip);
    let mut b = ctx.builder();
    // The tip may pass the bottom: never lift over tabs here.
    let no_tabs_below = z_tip - 1.0e3;
    let explicit = ctx.explicit_loops();
    let mut loops: Vec<(Loop, bool)> = explicit
        .into_iter()
        .map(|l| (l, ctx.op.side == Side::Inside))
        .collect();
    if loops.is_empty() {
        let sec = ctx.part.section(z_wall);
        for p in ctx.picks() {
            match p {
                None => loops.extend(sec.iter().map(|s| (s[0].clone(), false))),
                Some(p) => loops.extend(nearest_loop(&sec, p)),
            }
        }
    }
    for (l, hole) in loops {
        let side = if hole { Side::Inside } else { Side::Outside };
        for path in contour::offset_paths(&[(l, hole)], rho, side, ctx.op.climb) {
            contour::pass_at(
                ctx,
                &mut b,
                &poly::oriented(&path, poly::signed_area(&path) > 0.0),
                z_tip,
                no_tabs_below,
            );
        }
    }
    b.retract_full();
    b.finish()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job::{Job, Machine, Operation, Part, Selection, Stock, StockShape};
    use crate::tool::{Tool, ToolKind};
    use crate::toolpath::MoveKind;
    use std::collections::BTreeMap;

    fn run_chamfer(
        tip_angle: f64,
        width: f64,
        tip_offset: f64,
    ) -> (f64, Vec<crate::toolpath::Warning>) {
        let mut tool: Tool = serde_json::from_value(serde_json::json!({
            "name": "Chamfer",
            "number": 1,
            "kind": "chamfer",
            "diameter": 10.0,
            "tip_angle": tip_angle,
            "tip_diameter": 0.0,
        }))
        .unwrap();
        tool.kind = ToolKind::Chamfer;
        let mut tools = BTreeMap::new();
        tools.insert("ch".to_string(), tool.clone());
        let mut op: Operation = serde_json::from_value(serde_json::json!({
            "id": "ch1",
            "name": "Chamfer",
            "kind": "chamfer",
            "tool": "ch",
            "top": 0.0,
            "chamfer_width": width,
            "tip_offset": tip_offset,
            "lead_radius": 0.0,
        }))
        .unwrap();
        op.geometry = vec![Selection::Silhouette];
        let block = crate::mesh::extrude_layers(&[(
            -10.0,
            0.0,
            vec![vec![poly::rect([-10.0, -10.0], [10.0, 10.0])]],
        )]);
        let job = Job {
            part: crate::testing::part_in(&block),
            stock: Stock {
                min: [-20.0, -20.0, -10.0],
                max: [20.0, 20.0, 0.0],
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
        let moves = run(&mut ctx);
        let cut_z = moves
            .iter()
            .find(|m| m.kind == MoveKind::Cut)
            .map(|m| m.to[2])
            .unwrap();
        (cut_z, ctx.warnings)
    }

    #[test]
    fn chamfer_depth_matches_cone_tip_angle() {
        // 90°: tan(45°) = 1 -> depth = 1.0, z_tip = -(1.0 + 0.2) = -1.2
        let (z90, w90) = run_chamfer(90.0, 1.0, 0.2);
        assert!((z90 - (-1.2)).abs() < 1e-6, "z90={z90}");
        assert!(w90.is_empty(), "{w90:?}");

        // 60°: tan(30°) = 1/sqrt(3) -> depth = sqrt(3) ≈ 1.73205, z_tip = -(sqrt(3) + 0.2)
        let (z60, w60) = run_chamfer(60.0, 1.0, 0.2);
        let want60 = -(3.0f64.sqrt() + 0.2);
        assert!((z60 - want60).abs() < 1e-6, "z60={z60} vs {want60}");
        assert!(w60.is_empty(), "{w60:?}");

        // 120°: tan(60°) = sqrt(3) -> depth = 1/sqrt(3) ≈ 0.57735, z_tip = -(1/sqrt(3) + 0.2)
        let (z120, w120) = run_chamfer(120.0, 1.0, 0.2);
        let want120 = -(1.0 / 3.0f64.sqrt() + 0.2);
        assert!((z120 - want120).abs() < 1e-6, "z120={z120} vs {want120}");
        assert!(w120.is_empty(), "{w120:?}");

        // 60° tool has radius 5 -> tip_length = 5*sqrt(3) ≈ 8.66; width=4.8 -> depth=8.31 + tip=0.5 > 8.66 -> warns!
        let (_, w_too_big) = run_chamfer(60.0, 4.8, 0.5);
        assert!(
            w_too_big.iter().any(|w| w.code == "tool_size"),
            "expected tool_size warning: {w_too_big:?}"
        );
    }
}
