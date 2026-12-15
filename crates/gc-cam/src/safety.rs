//! Static checks of a toolpath against the part, the fixtures and the tool:
//! gouges, holder collisions, low rapids, tool length and stepdown.

use crate::geom::{dist3, P3};
use crate::job::{Job, OpKind, Operation, Part};
use crate::tool::{trim, Tool, ToolKind};
use crate::toolpath::{linearize, Move, MoveKind, Warning};

/// Points along the toolpath at most `step` apart, with their move kinds.
/// Rapids straight up out of a cut only leave material the cut removed, so
/// they are not sampled.
fn samples(moves: &[Move], step: f64) -> Vec<(P3, MoveKind)> {
    // Chords of arcs sit inside them: keep that error far below the gouge tolerance.
    let pts = linearize(moves, None, 0.0005);
    let mut out = Vec::with_capacity(pts.len() * 2);
    let mut prev: Option<P3> = None;
    for (p, i) in pts {
        let kind = moves[i].kind;
        if let Some(q) = prev {
            if kind == MoveKind::Rapid && (p[0] - q[0]).hypot(p[1] - q[1]) < 1e-9 && p[2] >= q[2] {
                prev = Some(p);
                continue;
            }
            let n = ((dist3(p, q) / step).ceil() as usize).max(1);
            for k in 1..=n {
                let t = k as f64 / n as f64;
                out.push((
                    [
                        q[0] + (p[0] - q[0]) * t,
                        q[1] + (p[1] - q[1]) * t,
                        q[2] + (p[2] - q[2]) * t,
                    ],
                    kind,
                ));
            }
        } else {
            out.push((p, kind));
        }
        prev = Some(p);
    }
    out
}

pub fn check(
    job: &Job,
    part: &Part,
    op: &Operation,
    tool: &Tool,
    moves: &[Move],
    clearance_z: f64,
) -> Vec<Warning> {
    let mut w = Vec::new();
    if moves.is_empty() {
        return w;
    }
    let step = (tool.radius() * 0.5).clamp(0.1, 0.5);
    let pts = samples(moves, step);
    let mut buf = Vec::new();
    // 3D paths are within their own chordal tolerance of the surface by design.
    let path_tol = if matches!(op.kind, OpKind::Parallel | OpKind::Waterline) {
        op.tolerance.max(0.0)
    } else {
        0.0
    };
    let tol = 0.01 + path_tol + (-op.stock_to_leave).max(0.0);
    // A tool rolling along a wall touches it exactly; only real overlap counts.
    let probe = Tool {
        diameter: (tool.diameter - 0.01).max(0.001),
        ..tool.clone()
    };
    let holder = Tool {
        kind: ToolKind::Flat,
        diameter: tool.holder_radius() * 2.0 - 0.01,
        ..tool.clone()
    };
    let part_top = part.top();
    let reach = tool.reach();
    let (mut gouges, mut holder_hits, mut fixture_hits, mut rapid_hits) =
        (0usize, 0usize, 0usize, 0usize);
    let (mut first_gouge, mut first_holder, mut first_fixture, mut first_rapid) =
        (None, None, None, None);
    let mut deepest_gouge: f64 = 0.0;
    let check_part = !part.is_empty();
    for (p, kind) in &pts {
        let xy = [p[0], p[1]];
        if check_part && p[2] < part_top + tol {
            if let Some(z) = part.mesh.drop_cutter(&probe, xy, &mut buf) {
                let d = z - p[2];
                if d > tol {
                    if *kind == MoveKind::Rapid {
                        rapid_hits += 1;
                        first_rapid.get_or_insert(*p);
                    } else {
                        gouges += 1;
                        deepest_gouge = deepest_gouge.max(d);
                        first_gouge.get_or_insert(*p);
                    }
                }
            }
        }
        if check_part && p[2] + reach < part_top - 0.01 {
            if let Some(z) = part.mesh.drop_cutter(&holder, xy, &mut buf) {
                if p[2] + reach < z - 0.01 {
                    holder_hits += 1;
                    first_holder.get_or_insert(*p);
                }
            }
        }
        for f in &job.fixtures {
            let r = tool.radius();
            let hr = tool.holder_radius();
            let near = |rad: f64| {
                p[0] + rad > f.min[0]
                    && p[0] - rad < f.max[0]
                    && p[1] + rad > f.min[1]
                    && p[1] - rad < f.max[1]
            };
            let tool_hits = near(r) && p[2] < f.max[2] && p[2] + reach > f.min[2];
            let holder_hits_f = near(hr) && p[2] + reach < f.max[2];
            if tool_hits || holder_hits_f {
                fixture_hits += 1;
                first_fixture.get_or_insert(*p);
            }
        }
    }
    let at = |p: Option<P3>| p;
    if gouges > 0 {
        let what = if op.kind == OpKind::Chamfer {
            "The chamfer cuts past the model (is the chamfer modelled smaller?)"
        } else {
            "The tool cuts into the part"
        };
        w.push(Warning {
            code: "gouge".into(),
            message: format!(
                "{what}: {gouges} point{} up to {} mm deep",
                if gouges == 1 { "" } else { "s" },
                trim((deepest_gouge * 1000.0).round() / 1000.0)
            ),
            at: at(first_gouge),
        });
    }
    if rapid_hits > 0 {
        w.push(Warning {
            code: "rapid".into(),
            message: "A rapid move passes through the part".into(),
            at: at(first_rapid),
        });
    }
    if holder_hits > 0 {
        w.push(Warning {
            code: "holder".into(),
            message: format!(
                "The holder hits the part: the tool sticks out {} mm; it needs more",
                trim(reach)
            ),
            at: at(first_holder),
        });
    }
    if fixture_hits > 0 {
        w.push(Warning {
            code: "collision".into(),
            message: "The tool or holder hits a fixture".into(),
            at: at(first_fixture),
        });
    }
    // Lateral rapids must stay above the top of the cut.
    let top = op.top.unwrap_or(job.stock.max[2]);
    let mut prev: Option<P3> = None;
    for m in moves {
        if let Some(q) = prev {
            let lateral = (m.to[0] - q[0]).hypot(m.to[1] - q[1]) > 1e-6;
            if m.kind == MoveKind::Rapid
                && lateral
                && (m.to[2] < top + 0.5 - 1e-9 || q[2] < top + 0.5 - 1e-9)
            {
                w.push(Warning {
                    code: "rapid".into(),
                    message: format!(
                        "A rapid crosses at Z{}, below the safe height over the stock (Z{})",
                        trim(m.to[2].min(q[2])),
                        trim(top + 0.5)
                    ),
                    at: Some(m.to),
                });
                break;
            }
        }
        prev = Some(match m.cycle {
            Some(c) => [m.to[0], m.to[1], c.clearance],
            None => m.to,
        });
    }
    let _ = clearance_z;
    // Tool length and stepdown.
    let min_z = pts.iter().map(|(p, _)| p[2]).fold(f64::INFINITY, f64::min);
    let depth = (top - min_z).max(0.0);
    let flute = tool.flute();
    if !matches!(op.kind, OpKind::Drill | OpKind::Chamfer) && depth > flute + 1e-6 {
        w.push(Warning {
            code: "tool_length".into(),
            message: format!(
                "The cut is {} mm deep but the flutes are {} mm long",
                trim(round2(depth)),
                trim(flute)
            ),
            at: None,
        });
    }
    if op.kind == OpKind::Drill && depth > flute + 1e-6 {
        w.push(Warning {
            code: "tool_length".into(),
            message: format!(
                "The holes are {} mm deep but the drill's flutes are {} mm",
                trim(round2(depth)),
                trim(flute)
            ),
            at: None,
        });
    }
    if reach > depth + 15.0 && reach > 4.0 * tool.diameter && holder_hits == 0 {
        let need = (depth + 5.0).max(3.0 * tool.diameter);
        w.push(Warning {
            code: "tool_long".into(),
            message: format!("The tool sticks out {} mm ({:.1}× its diameter) for a {} mm deep cut; {} mm would be stiffer", trim(reach), reach / tool.diameter, trim(round2(depth)), trim(need.ceil())),
            at: None,
        });
    }
    let stepdown = if op.stepdown > 0.0 {
        op.stepdown
    } else {
        depth
    };
    let limit = match op.kind {
        OpKind::Pocket => Some((0.5 * tool.diameter, "a full-width (slotting) pass")),
        OpKind::Contour => Some((tool.diameter.max(flute * 0.5), "a profile pass")),
        OpKind::Adaptive => Some((flute, "adaptive clearing")),
        OpKind::Facing => Some((0.5 * tool.diameter.min(10.0), "facing")),
        _ => None,
    };
    if let Some((max, what)) = limit {
        if stepdown > max + 1e-6 && depth > max + 1e-6 {
            w.push(Warning {
                code: "stepdown".into(),
                message: format!(
                    "A {} mm stepdown is more than this tool should take in {what} ({} mm)",
                    trim(round2(stepdown)),
                    trim(round2(max))
                ),
                at: None,
            });
        }
    }
    w
}

fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}
