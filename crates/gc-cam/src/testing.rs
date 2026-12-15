//! Parts and jobs for tests: a NEMA 17 motor plate (31 mm hole pattern,
//! 22 mm pilot bore, 6 mm thick) and its program.

use crate::geom::P2;
use crate::job::{Job, Machine, Operation, PartIn, Selection, Stock, StockShape, Tabs};
use crate::mesh::{extrude_layers, Mesh};
use crate::poly::{self, Region};
use crate::tool::starter_library;
use std::collections::BTreeMap;

pub fn rounded_rect(c: P2, w: f64, h: f64, r: f64) -> Region {
    let core = vec![vec![poly::rect(
        [c[0] - w / 2.0 + r, c[1] - h / 2.0 + r],
        [c[0] + w / 2.0 - r, c[1] + h / 2.0 - r],
    )]];
    poly::offset(&core, r)
}

/// The plate in the WCS: top at Z0, 60 × 60 with R5 corners, Ø22 bore, four
/// Ø3.4 holes on a 31 mm square, and a 1 mm deep, Ø30 recess for the motor's pilot.
pub fn motor_plate() -> Mesh {
    let outer = rounded_rect([0.0, 0.0], 60.0, 60.0, 5.0);
    let mut holes: Vec<Vec<P2>> = vec![poly::circle([0.0, 0.0], 11.0)];
    for (x, y) in [(15.5, 15.5), (-15.5, 15.5), (-15.5, -15.5), (15.5, -15.5)] {
        holes.push(poly::circle([x, y], 1.7));
    }
    let hole_r = poly::union_loops(&holes);
    let body = poly::difference(&outer, &hole_r);
    let recess = poly::difference(&body, &vec![vec![poly::circle([0.0, 0.0], 15.0)]]);
    extrude_layers(&[(-6.0, -1.0, body), (-1.0, 0.0, recess)])
}

/// A closed solid whose top is the height field `f` over a square of side
/// `size` centred on the origin (n × n cells), with a flat bottom at `bottom`.
pub fn heightfield_solid(size: f64, n: usize, bottom: f64, f: impl Fn(f64, f64) -> f64) -> Mesh {
    let h = size / n as f64;
    let at = |i: usize, j: usize| -> [f64; 3] {
        let (x, y) = (-size / 2.0 + i as f64 * h, -size / 2.0 + j as f64 * h);
        [x, y, f(x, y)]
    };
    let mut p: Vec<f64> = Vec::new();
    let mut tri = |a: [f64; 3], b: [f64; 3], c: [f64; 3]| {
        p.extend_from_slice(&[a[0], a[1], a[2], b[0], b[1], b[2], c[0], c[1], c[2]])
    };
    let low = |q: [f64; 3]| [q[0], q[1], bottom];
    for j in 0..n {
        for i in 0..n {
            let (a, b, c, d) = (at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j + 1));
            tri(a, b, c);
            tri(a, c, d);
            tri(low(a), low(c), low(b));
            tri(low(a), low(d), low(c));
        }
    }
    for k in 0..n {
        // Walls, outward: -y, +x, +y, -x.
        let walls = [
            (at(k, 0), at(k + 1, 0)),
            (at(n, k), at(n, k + 1)),
            (at(k + 1, n), at(k, n)),
            (at(0, k + 1), at(0, k)),
        ];
        for (a, b) in walls {
            tri(low(a), low(b), b);
            tri(low(a), b, a);
        }
    }
    Mesh::new(&p, &[])
}

pub fn part_in(m: &Mesh) -> PartIn {
    PartIn {
        positions: m.p.iter().flat_map(|p| p.iter().copied()).collect(),
        indices: m.t.iter().flat_map(|t| t.iter().copied()).collect(),
        sections: Vec::new(),
    }
}

pub fn op(id: &str, kind: &str, tool: &str, extra: serde_json::Value) -> Operation {
    let mut v = serde_json::json!({ "id": id, "name": id, "kind": kind, "tool": tool, "rpm": 12000, "feed": 1200, "plunge_feed": 300 });
    if let (Some(o), Some(e)) = (v.as_object_mut(), extra.as_object()) {
        for (k, x) in e {
            o.insert(k.clone(), x.clone());
        }
    }
    serde_json::from_value(v).expect("operation")
}

/// Face, adaptive-clear the bore, pocket the recess, drill, contour with tabs and chamfer.
pub fn plate_job() -> Job {
    let m = motor_plate();
    let tools: BTreeMap<_, _> = starter_library().into_iter().collect();
    let _ = (
        Selection::Silhouette,
        Tabs {
            count: 4,
            width: 4.0,
            height: 1.0,
        },
    );
    Job {
        part: part_in(&m),
        stock: Stock {
            min: [-35.0, -35.0, -6.0],
            max: [35.0, 35.0, 1.0],
            shape: StockShape::Box,
        },
        tools,
        operations: vec![
            op(
                "face",
                "facing",
                "std-flat-10",
                serde_json::json!({ "stepdown": 1.0 }),
            ),
            op(
                "bore",
                "adaptive",
                "std-flat-6",
                serde_json::json!({ "geometry": [{ "type": "point", "point": [0.0, 0.0] }], "stepdown": 3.5, "stepover": 0.6 }),
            ),
            op(
                "recess",
                "pocket",
                "std-flat-6",
                serde_json::json!({ "geometry": [{ "type": "point", "point": [13.0, 0.0] }], "stepover": 2.4 }),
            ),
            op(
                "drill",
                "drill",
                "std-drill-34",
                serde_json::json!({ "cycle": "peck", "peck": 2.0, "feed": 150, "plunge_feed": 150 }),
            ),
            op(
                "profile",
                "contour",
                "std-flat-6",
                serde_json::json!({ "stepdown": 2.5, "lead_radius": 1.0, "tabs": { "count": 4, "width": 4.0, "height": 1.0 }, "finish_passes": 1, "finish_stepover": 0.2 }),
            ),
            op(
                "chamfer",
                "chamfer",
                "std-chamfer-6",
                serde_json::json!({ "geometry": [{ "type": "silhouette" }], "chamfer_width": 0.5, "tip_offset": 0.3 }),
            ),
        ],
        clearance: 10.0,
        retract: 2.0,
        machine: Machine::default(),
        fixtures: Vec::new(),
        only: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::job::Part;

    #[test]
    fn plate_geometry() {
        let p = Part::new(&part_in(&motor_plate()));
        assert!((p.top() - 0.0).abs() < 1e-9 && (p.bottom() + 6.0).abs() < 1e-9);
        let lv: Vec<f64> = p.levels.iter().map(|l| l.0).collect();
        assert!(
            lv.iter().any(|z| z.abs() < 1e-6) && lv.iter().any(|z| (z + 1.0).abs() < 1e-6),
            "{lv:?}"
        );
        let holes = crate::job::find_holes(&p);
        // Four M3 clearance holes and the bore go through; the pilot recess has a floor.
        assert_eq!(holes.len(), 6, "{holes:?}");
        assert!(
            holes
                .iter()
                .filter(|h| (h.diameter - 3.4).abs() < 0.02)
                .count()
                == 4
        );
        assert_eq!(holes.iter().filter(|h| h.floor.is_none()).count(), 5);
        let recess = holes
            .iter()
            .find(|h| (h.diameter - 30.0).abs() < 0.02)
            .expect("recess");
        assert!((recess.floor.unwrap_or(9.0) + 1.0).abs() < 1e-6);
    }

    #[test]
    fn plate_program() {
        let job = plate_job();
        let out = crate::generate(&job).expect("generate");
        for tp in &out.toolpaths {
            eprintln!(
                "{}: {} moves, {:.0} mm cut, {:.1} s, {:.0} ms, warnings {:?}",
                tp.op,
                tp.moves.len(),
                tp.stats.cut_length,
                tp.stats.time,
                tp.ms,
                tp.warnings
                    .iter()
                    .map(|w| (&w.message, w.at))
                    .collect::<Vec<_>>()
            );
            assert!(!tp.moves.is_empty(), "{} is empty", tp.op);
            // The test plate has no modelled chamfer, so the chamfer is meant to cut past it.
            if tp.op != "chamfer" {
                assert!(
                    !tp.warnings
                        .iter()
                        .any(|w| w.code == "gouge" || w.code == "rapid"),
                    "{} gouges",
                    tp.op
                );
            }
        }
    }
}

#[cfg(test)]
mod resim {
    use crate::job::{Job, Part};
    use crate::sim::{deviation, Deviation, Sim};
    use crate::tool::Tool;
    use crate::toolpath::{Coolant, Stats, Toolpath};

    struct Run {
        sim: Sim,
        events: Vec<crate::sim::Event>,
        lines: usize,
        segments: usize,
    }

    fn job_without_chamfer() -> Job {
        let mut job = super::plate_job();
        // The test model has no chamfer, so that operation is meant to cut past it.
        job.operations.retain(|o| o.id != "chamfer");
        job
    }

    /// Post with `id`, read the G-code back and simulate the motion it describes.
    fn resim(job: &Job, part: &Part, toolpaths: &[Toolpath], id: &str) -> Run {
        let def = crate::post::resolve(&serde_json::Value::String(id.into())).expect("post");
        let program = crate::post::Program {
            name: "Motor plate".into(),
            number: 1,
            units: "mm".into(),
            work_offset: 54,
            toolpaths: toolpaths.to_vec(),
            tools: job.tools.clone(),
            comment: String::new(),
            safe_z: job.stock.max[2] + job.clearance,
            op_names: Default::default(),
        };
        let text = crate::post::post(&def, &program).expect("posted").text;
        let parsed = crate::gcode::parse(&text).expect("parse");
        let paths: Vec<(Toolpath, Tool)> = parsed
            .segments
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let (key, tool) = job
                    .tools
                    .iter()
                    .find(|(_, t)| t.number == s.tool)
                    .expect("tool by number");
                let tp = Toolpath {
                    op: format!("seg{i}"),
                    tool: key.clone(),
                    tool_number: s.tool,
                    rpm: s.rpm,
                    coolant: Coolant::Off,
                    moves: s.moves.clone(),
                    warnings: Vec::new(),
                    stats: Stats::default(),
                    ms: 0.0,
                };
                (tp, tool.clone())
            })
            .collect();
        let mut sim = Sim::new(&job.stock, Some(part), paths, 0.1);
        let total = sim.total;
        let events = sim.seek(total).events;
        Run {
            sim,
            events,
            lines: text.lines().count(),
            segments: parsed.segments.len(),
        }
    }

    fn report(id: &str, r: &Run, d: &Deviation) {
        eprintln!(
            "{id}: {} lines, {} segments, {} moves, {} events {:?}\n  floors/tops: {} cells, max excess {:.4}, mean excess {:.4}, max gouge {:.4}, out of tolerance {}\n  walls at {:?}: max {:.4}, mean {:.4} over {} samples",
            r.lines,
            r.segments,
            r.sim.total,
            r.events.len(),
            r.events.iter().take(4).map(|e| (&e.kind, e.at)).collect::<Vec<_>>(),
            d.cells,
            d.max_excess,
            d.mean_excess,
            d.max_gouge,
            d.out_of_tolerance,
            d.wall_levels,
            d.wall_max,
            d.wall_mean,
            d.wall_samples
        );
    }

    /// The posted G-code, read back, removes the same stock as the toolpaths
    /// it was written from (GRBL expands the drilling cycles, LinuxCNC keeps
    /// them canned; both split and fit arcs).
    #[test]
    fn plate_gcode_resim() {
        let job = job_without_chamfer();
        let out = crate::generate(&job).expect("generate");
        let part = Part::new(&job.part);
        let direct: Vec<(Toolpath, Tool)> = out
            .toolpaths
            .iter()
            .map(|t| (t.clone(), job.tools[&t.tool].clone()))
            .collect();
        let mut base = Sim::new(&job.stock, Some(&part), direct, 0.1);
        let total = base.total;
        base.seek(total);
        for id in ["grbl", "linuxcnc"] {
            let r = resim(&job, &part, &out.toolpaths, id);
            report(id, &r, &deviation(&r.sim, &part, 0.05));
            let (a, b) = (&base.hm.z, &r.sim.hm.z);
            let differ = a
                .iter()
                .zip(b)
                .filter(|(x, y)| (**x - **y).abs() > 0.01 && (x.is_finite() || y.is_finite()))
                .count();
            let dv = (r.sim.removed - base.removed).abs() / base.removed;
            eprintln!("  vs. the toolpaths: {differ} of {} cells differ, removed volume {:.1} vs {:.1} mm³", a.len(), r.sim.removed, base.removed);
            assert!(
                dv < 5e-4,
                "{id}: removed volume differs by {:.4}%",
                dv * 100.0
            );
            assert!(
                (differ as f64) < a.len() as f64 * 2e-3,
                "{id}: {differ} cells differ"
            );
        }
    }

    /// The finished plate against the model: G-code posted, read back and
    /// simulated must leave floors and tops exact and walls within 0.05 mm,
    /// with no collision or gouge events.
    #[test]
    fn plate_deviation_vs_part() {
        let job = job_without_chamfer();
        let out = crate::generate(&job).expect("generate");
        let part = Part::new(&job.part);
        for id in ["grbl", "linuxcnc"] {
            let r = resim(&job, &part, &out.toolpaths, id);
            let d = deviation(&r.sim, &part, 0.05);
            report(id, &r, &d);
            assert!(
                r.events.iter().all(|e| e.kind != "gouge"),
                "{id}: gouge events"
            );
            assert!(d.max_gouge < 0.05, "{id}: max gouge {}", d.max_gouge);
            assert!(d.wall_max < 0.05, "{id}: wall deviation {}", d.wall_max);
            assert!(d.max_excess < 0.2, "{id}: material left {}", d.max_excess);
        }
    }
}

#[cfg(test)]
mod surface3d {
    use super::*;
    use crate::job::Part;

    /// A dome (a sphere cap) machined with 3D parallel and waterline passes:
    /// no gouges, and the simulated stock follows the surface within the scallop.
    #[test]
    fn dome_parallel_and_waterline() {
        let m = heightfield_solid(50.0, 100, -16.0, |x, y| {
            (60.0f64 * 60.0 - x * x - y * y).sqrt() - 60.0
        });
        let tools: BTreeMap<_, _> = starter_library().into_iter().collect();
        let job = Job {
            part: part_in(&m),
            stock: Stock {
                min: [-27.0, -27.0, -16.0],
                max: [27.0, 27.0, 1.0],
                shape: StockShape::Box,
            },
            tools,
            operations: vec![
                op(
                    "parallel",
                    "parallel",
                    "std-ball-6",
                    serde_json::json!({ "stepover": 0.5, "tolerance": 0.01 }),
                ),
                op(
                    "waterline",
                    "waterline",
                    "std-ball-6",
                    serde_json::json!({ "stepdown": 1.0, "tolerance": 0.01 }),
                ),
            ],
            clearance: 10.0,
            retract: 2.0,
            machine: Machine::default(),
            fixtures: Vec::new(),
            only: None,
        };
        let out = crate::generate(&job).expect("generate");
        for tp in &out.toolpaths {
            eprintln!(
                "{}: {} moves, {:.0} mm, {:.0} ms, {:?}",
                tp.op,
                tp.moves.len(),
                tp.stats.cut_length,
                tp.ms,
                tp.warnings
                    .iter()
                    .map(|w| (&w.message, w.at))
                    .collect::<Vec<_>>()
            );
            assert!(tp.moves.len() > 50, "{} has a toolpath", tp.op);
            assert!(
                !tp.warnings
                    .iter()
                    .any(|w| w.code == "gouge" || w.code == "rapid"),
                "{}",
                tp.op
            );
        }
        let part = Part::new(&job.part);
        let paths = out
            .toolpaths
            .iter()
            .map(|t| (t.clone(), job.tools[&t.tool].clone()))
            .collect();
        let mut sim = crate::sim::Sim::new(&job.stock, Some(&part), paths, 0.2);
        let total = sim.total;
        let t0 = crate::now_ms();
        let f = sim.seek(total);
        eprintln!("sim {:.0} ms, events {:?}", crate::now_ms() - t0, f.events);
        assert!(f.events.is_empty(), "{:?}", f.events);
        let d = crate::sim::deviation(&sim, &part, 0.05);
        eprintln!("{d:?}");
        // Ball scallop at 0.5 mm stepover on R3: 0.5² / (8·3) ≈ 0.01 mm, plus the grid.
        assert!(d.max_gouge < 0.03, "{}", d.max_gouge);
    }

    #[test]
    fn overhang_contour_pocket_and_adaptive_never_gouge() {
        // Reproduces Ex 01 overhanging flange + Ex 100 rear pocket undercut:
        // upper flange 60×30 (Z=-8..0) with Ø14 hole at (15,0) overhanging a narrower
        // stem 26×30 at X in [-30..-4] (Z=-20..-8), so the Ø14 hole opens into air
        // below Z=-8 and the right side of the upper flange is a 34mm overhang.
        let top_outer = vec![vec![poly::rect([-30.0, -15.0], [30.0, 15.0])]];
        let top_with_hole =
            poly::difference(&top_outer, &vec![vec![poly::circle([15.0, 0.0], 7.0)]]);
        let stem = vec![vec![poly::rect([-30.0, -15.0], [-4.0, 15.0])]];
        let m = extrude_layers(&[(-20.0, -8.0, stem), (-8.0, 0.0, top_with_hole)]);
        let tools: BTreeMap<_, _> = starter_library().into_iter().collect();
        let job = Job {
            part: part_in(&m),
            stock: Stock {
                min: [-34.0, -19.0, -20.0],
                max: [34.0, 19.0, 1.0],
                shape: StockShape::Box,
            },
            tools,
            operations: vec![
                op(
                    "contour_outer",
                    "contour",
                    "std-flat-6",
                    serde_json::json!({ "geometry": [{ "type": "silhouette" }], "stepdown": 5.0, "lead_radius": 1.0 }),
                ),
                op(
                    "bore_hole",
                    "pocket",
                    "std-flat-6",
                    serde_json::json!({ "geometry": [{ "type": "point", "point": [15.0, 0.0] }], "stepdown": 4.0, "bottom": -16.0 }),
                ),
                op(
                    "adaptive_outer",
                    "adaptive",
                    "std-flat-10",
                    serde_json::json!({ "stepdown": 10.0, "stepover": 1.5 }),
                ),
            ],
            clearance: 10.0,
            retract: 2.0,
            machine: Machine::default(),
            fixtures: Vec::new(),
            only: None,
        };
        let out = crate::generate(&job).expect("generate");
        for tp in &out.toolpaths {
            assert!(!tp.moves.is_empty(), "{} produced no moves", tp.op);
            let gouges: Vec<_> = tp.warnings.iter().filter(|w| w.code == "gouge").collect();
            assert!(
                gouges.is_empty(),
                "{} gouged into overhang: {:?}",
                tp.op,
                gouges
            );
        }
        let part = Part::new(&job.part);
        let paths = out
            .toolpaths
            .iter()
            .map(|t| (t.clone(), job.tools[&t.tool].clone()))
            .collect();
        let mut sim = crate::sim::Sim::new(&job.stock, Some(&part), paths, 0.4);
        let total = sim.total;
        let f = sim.seek(total);
        let sim_gouges: Vec<_> = f.events.iter().filter(|e| e.kind == "gouge").collect();
        assert!(sim_gouges.is_empty(), "sim gouges: {:?}", sim_gouges);
        let d = crate::sim::deviation(&sim, &part, 0.1);
        assert!(d.max_gouge < 0.05, "max_gouge={}", d.max_gouge);
    }

    #[test]
    fn waterline_on_vertical_boss_never_gouges() {
        // Reproduces Ex 05 / Ex 60 / Ex 75 vertical bosses and sharp 90° walls.
        let base = vec![vec![poly::rect([-25.0, -18.0], [25.0, 18.0])]];
        let bosses = poly::union(
            &vec![vec![poly::rect([-18.0, -10.0], [-4.0, 10.0])]],
            &vec![vec![poly::circle([12.0, 0.0], 8.0)]],
        );
        let m = extrude_layers(&[(-16.0, -8.0, base), (-8.0, 0.0, bosses)]);
        let tools: BTreeMap<_, _> = starter_library().into_iter().collect();
        let job = Job {
            part: part_in(&m),
            stock: Stock {
                min: [-28.0, -21.0, -16.0],
                max: [28.0, 21.0, 1.0],
                shape: StockShape::Box,
            },
            tools,
            operations: vec![op(
                "wl_bosses",
                "waterline",
                "std-flat-6",
                serde_json::json!({ "stepdown": 3.0, "tolerance": 0.02 }),
            )],
            clearance: 10.0,
            retract: 2.0,
            machine: Machine::default(),
            fixtures: Vec::new(),
            only: None,
        };
        let out = crate::generate(&job).expect("generate");
        let tp = &out.toolpaths[0];
        assert!(tp.moves.len() > 20, "waterline produced moves");
        let gouges: Vec<_> = tp.warnings.iter().filter(|w| w.code == "gouge").collect();
        assert!(
            gouges.is_empty(),
            "waterline gouged vertical wall: {:?}",
            gouges
        );
        let part = Part::new(&job.part);
        let mut sim = crate::sim::Sim::new(
            &job.stock,
            Some(&part),
            vec![(tp.clone(), job.tools[&tp.tool].clone())],
            0.3,
        );
        let total = sim.total;
        let f = sim.seek(total);
        let sim_gouges: Vec<_> = f.events.iter().filter(|e| e.kind == "gouge").collect();
        assert!(
            sim_gouges.is_empty(),
            "waterline sim gouges: {:?}",
            sim_gouges
        );
    }

    #[test]
    fn find_holes_rejects_rear_undercut_and_never_negative_depth() {
        // Reproduces Ex 100 rear Ø26 annular groove + top Ø10 through hole + top Ø16×4 counterbore.
        let plate = vec![vec![poly::rect([-30.0, -30.0], [30.0, 30.0])]];
        let thru = vec![vec![poly::circle([0.0, 0.0], 5.0)]];
        let top_cbore = vec![vec![poly::circle([0.0, 0.0], 8.0)]];
        let rear_groove = vec![vec![poly::circle([0.0, 0.0], 13.0)]];
        let mid = poly::difference(&plate, &thru);
        let top = poly::difference(&plate, &top_cbore);
        let bot = poly::difference(&plate, &rear_groove);
        let m = extrude_layers(&[(-10.0, -7.0, bot), (-7.0, -4.0, mid), (-4.0, 0.0, top)]);
        let part = Part::new(&part_in(&m));
        let holes = crate::job::find_holes(&part);
        // Must find the Ø10 through hole and the Ø16×4 counterbore, NOT the rear Ø26 undercut!
        assert!(
            !holes.iter().any(|h| (h.diameter - 26.0).abs() < 1.0),
            "rear undercut Ø26 should not be reported from +Z: {:?}",
            holes
        );
        assert!(
            holes
                .iter()
                .any(|h| (h.diameter - 10.0).abs() < 0.2 && h.floor.is_none()),
            "missing Ø10 through hole: {:?}",
            holes
        );
        let cb = holes
            .iter()
            .find(|h| (h.diameter - 16.0).abs() < 0.2)
            .expect("missing Ø16 counterbore");
        let depth = cb.top - cb.floor.expect("counterbore has a floor");
        assert!((depth - 4.0).abs() < 0.2, "counterbore depth={depth}");
        for h in &holes {
            if let Some(f) = h.floor {
                assert!(h.top > f, "negative hole depth: {:?}", h);
            }
        }
    }

    #[test]
    fn adaptive_feeds_use_hsm_stepdown_and_chip_thinning() {
        let tool = starter_library().remove(0).1; // Ø6 flat carbide
        let slot = crate::feeds::calculate(&crate::feeds::FeedsInput {
            material: "aluminium-6061".into(),
            tool: tool.clone(),
            stepover: 0.0,
            max_rpm: 24000.0,
            min_rpm: 0.0,
            max_feed: 5000.0,
            adaptive: false,
        })
        .expect("slot");
        let hsm = crate::feeds::calculate(&crate::feeds::FeedsInput {
            material: "aluminium-6061".into(),
            tool,
            stepover: 0.0,
            max_rpm: 24000.0,
            min_rpm: 0.0,
            max_feed: 5000.0,
            adaptive: true,
        })
        .expect("hsm");
        assert!(
            hsm.stepdown > slot.stepdown * 3.0,
            "hsm={} slot={}",
            hsm.stepdown,
            slot.stepdown
        );
        assert!(
            hsm.feed > slot.feed * 1.2,
            "hsm={} slot={}",
            hsm.feed,
            slot.feed
        );
    }
}

#[cfg(test)]
mod timings {
    use super::*;
    use crate::job::Part;

    /// Per-operation generation and simulation times on the motor plate
    /// (native, optimised test build): `cargo test -p gc-cam timings -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn plate_timings() {
        let job = plate_job();
        let out = crate::generate(&job).expect("generate");
        let part = Part::new(&job.part);
        let paths: Vec<_> = out
            .toolpaths
            .iter()
            .map(|t| (t.clone(), job.tools[&t.tool].clone()))
            .collect();
        let mut sim = crate::sim::Sim::new(&job.stock, Some(&part), paths, 0.1);
        let mut at = 0;
        for tp in &out.toolpaths {
            let t0 = crate::now_ms();
            at += tp.moves.len();
            sim.seek(at);
            eprintln!(
                "{:10} generate {:6.0} ms  simulate {:6.0} ms  {:5} moves",
                tp.op,
                tp.ms,
                crate::now_ms() - t0,
                tp.moves.len()
            );
        }
    }
}
