//! Post-processor golden files and G-code round trips.
//!
//! `UPDATE_GOLDEN=1 cargo test -p gc-cam --test posts` rewrites the golden
//! files; review the diff against the controller's manual before keeping it.

use gc_cam::gcode;
use gc_cam::geom::P3;
use gc_cam::post::{self, Program};
use gc_cam::tool::starter_library;
use gc_cam::toolpath::{
    arc_points, expand_cycle, Builder, Coolant, Cycle, CycleKind, Move, MoveKind, Stats, Toolpath,
};
use std::collections::BTreeMap;

const POSTS: [&str; 4] = ["grbl", "linuxcnc", "fanuc", "haas"];

fn tp(op: &str, tool: &str, number: u32, rpm: f64, coolant: Coolant, moves: Vec<Move>) -> Toolpath {
    Toolpath {
        op: op.into(),
        tool: tool.into(),
        tool_number: number,
        rpm,
        coolant,
        moves,
        warnings: Vec::new(),
        stats: Stats::default(),
        ms: 0.0,
    }
}

fn drill(b: &mut Builder, at: [f64; 2], kind: CycleKind, dwell: f64) {
    b.travel_to(at, false);
    b.moves.push(Move {
        kind: MoveKind::Drill,
        to: [at[0], at[1], -8.0],
        feed: 150.0,
        arc: None,
        cycle: Some(Cycle {
            kind,
            retract: 2.0,
            clearance: 10.0,
            peck: 2.0,
            dwell,
        }),
    });
    b.pos = Some([at[0], at[1], 10.0]);
}

/// Facing raster, a contour with an arc lead-in, a full circle, a 270° arc
/// and a helix; then peck drilling at two holes after a tool change, and a
/// dwell cycle at another speed with the coolant off.
fn program(units: &str) -> Program {
    let tools: BTreeMap<_, _> = starter_library()
        .into_iter()
        .filter(|(id, _)| id == "std-flat-6" || id == "std-drill-34")
        .collect();
    let mut b = Builder::new(10.0, 2.0, 1200.0, 300.0);
    b.travel_to([-35.0, -30.0], false);
    b.plunge(-0.5);
    b.push(MoveKind::Cut, [35.0, -30.0, -0.5], 1200.0);
    b.push(MoveKind::Link, [35.0, -25.0, -0.5], 1200.0);
    b.push(MoveKind::Cut, [-35.0, -25.0, -0.5], 1200.0);
    b.travel_to([-25.0, -2.0], false);
    b.plunge(-3.0);
    b.arc(
        MoveKind::LeadIn,
        [-23.0, 0.0, -3.0],
        [-25.0, 0.0],
        false,
        1200.0,
    );
    b.arc(MoveKind::Cut, [-23.0, 0.0, -3.0], [0.0, 0.0], true, 1200.0);
    b.arc(MoveKind::Cut, [0.0, -23.0, -3.0], [0.0, 0.0], true, 1200.0);
    b.push(MoveKind::Cut, [0.0, -30.0, -3.0], 1200.0);
    b.helix([10.0, 10.0], 2.0, 0.0, -2.0, 3.0);
    b.retract_full();
    let mill = b.finish();
    let mut b = Builder::new(10.0, 2.0, 150.0, 150.0);
    drill(&mut b, [15.5, 15.5], CycleKind::Peck, 0.0);
    drill(&mut b, [-15.5, 15.5], CycleKind::Peck, 0.0);
    let pecks = b.finish();
    let mut b = Builder::new(10.0, 2.0, 150.0, 150.0);
    drill(&mut b, [-15.5, -15.5], CycleKind::Dwell, 0.5);
    let dwells = b.finish();
    Program {
        name: "Golden test".into(),
        number: 1234,
        units: units.into(),
        work_offset: 54,
        toolpaths: vec![
            tp("mill", "std-flat-6", 1, 12000.0, Coolant::Flood, mill),
            tp("peck", "std-drill-34", 11, 3000.0, Coolant::Flood, pecks),
            tp("dwell", "std-drill-34", 11, 2500.0, Coolant::Off, dwells),
        ],
        tools,
        comment: "NEMA 17 plate (test)".into(),
        safe_z: 10.0,
        op_names: [
            ("mill", "Face and contour"),
            ("peck", "Drill Ø3.4 peck"),
            ("dwell", "Drill with dwell"),
        ]
        .iter()
        .map(|(a, b)| (a.to_string(), b.to_string()))
        .collect(),
    }
}

/// Feed segments of a move list (rapids left out), arcs as fine chords and
/// canned cycles as their feeds, the way a controller runs them.
fn feeds(moves: &[Move], cur: &mut Option<P3>) -> Vec<(P3, P3)> {
    let mut out = Vec::new();
    for m in moves {
        let Some(from) = *cur else {
            *cur = Some(m.to);
            continue;
        };
        if let Some(c) = m.cycle {
            let mut deepest = c.retract;
            let mut prev = from;
            for p in expand_cycle(from, m.to, &c) {
                if p[2] < deepest - 1e-9 {
                    // Only the new depth: the re-approach inside the hole cuts nothing.
                    out.push(([prev[0], prev[1], prev[2].min(deepest)], p));
                    deepest = p[2];
                }
                prev = p;
            }
            *cur = Some([m.to[0], m.to[1], c.clearance]);
            continue;
        }
        if m.kind != MoveKind::Rapid {
            let pts = match m.arc {
                Some(a) => arc_points(from, m.to, a.center, a.cw, 0.0002),
                None => vec![m.to],
            };
            let mut prev = from;
            for p in pts {
                out.push((prev, p));
                prev = p;
            }
        }
        *cur = Some(m.to);
    }
    out
}

fn seg_dist(p: P3, a: P3, b: P3) -> f64 {
    let ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    let l2 = ab[0] * ab[0] + ab[1] * ab[1] + ab[2] * ab[2];
    let t = if l2 < 1e-24 {
        0.0
    } else {
        (((p[0] - a[0]) * ab[0] + (p[1] - a[1]) * ab[1] + (p[2] - a[2]) * ab[2]) / l2)
            .clamp(0.0, 1.0)
    };
    let q = [a[0] + ab[0] * t, a[1] + ab[1] * t, a[2] + ab[2] * t];
    ((p[0] - q[0]).powi(2) + (p[1] - q[1]).powi(2) + (p[2] - q[2]).powi(2)).sqrt()
}

/// Largest distance from a point of `a`'s path to `b`'s path (sampled every 0.05 mm).
fn one_way(a: &[(P3, P3)], b: &[(P3, P3)]) -> f64 {
    // Bucket b's segments by XY so the search stays local.
    let cell = 2.0;
    let key = |x: f64, y: f64| ((x / cell).floor() as i64, (y / cell).floor() as i64);
    let mut grid: BTreeMap<(i64, i64), Vec<usize>> = BTreeMap::new();
    for (k, (p, q)) in b.iter().enumerate() {
        let (i0, j0) = key(p[0].min(q[0]), p[1].min(q[1]));
        let (i1, j1) = key(p[0].max(q[0]), p[1].max(q[1]));
        for i in i0..=i1 {
            for j in j0..=j1 {
                grid.entry((i, j)).or_default().push(k);
            }
        }
    }
    let mut worst: f64 = 0.0;
    for (p, q) in a {
        let l = ((q[0] - p[0]).powi(2) + (q[1] - p[1]).powi(2) + (q[2] - p[2]).powi(2)).sqrt();
        let n = ((l / 0.05).ceil() as usize).max(1);
        for s in 0..=n {
            let t = s as f64 / n as f64;
            let x = [
                p[0] + (q[0] - p[0]) * t,
                p[1] + (q[1] - p[1]) * t,
                p[2] + (q[2] - p[2]) * t,
            ];
            let (ci, cj) = key(x[0], x[1]);
            let mut best = f64::INFINITY;
            for i in ci - 1..=ci + 1 {
                for j in cj - 1..=cj + 1 {
                    for &k in grid.get(&(i, j)).map(Vec::as_slice).unwrap_or(&[]) {
                        best = best.min(seg_dist(x, b[k].0, b[k].1));
                    }
                }
            }
            worst = worst.max(best);
        }
    }
    worst
}

/// Feed length with movement in XY (straight plunges differ by design:
/// an expanded peck feeds back through its own hole, a canned cycle rapids).
fn length(s: &[(P3, P3)]) -> f64 {
    s.iter()
        .filter(|(p, q)| (q[0] - p[0]).hypot(q[1] - p[1]) > 1e-9)
        .map(|(p, q)| {
            ((q[0] - p[0]).powi(2) + (q[1] - p[1]).powi(2) + (q[2] - p[2]).powi(2)).sqrt()
        })
        .sum()
}

#[test]
fn golden_files() {
    let prog = program("mm");
    let update = std::env::var("UPDATE_GOLDEN").is_ok();
    for id in POSTS {
        let def = post::resolve(&serde_json::Value::String(id.into())).expect("post");
        let out = post::post(&def, &prog).expect("posted");
        assert!(out.warnings.is_empty(), "{id}: {:?}", out.warnings);
        let path = format!("{}/tests/golden/{id}.nc", env!("CARGO_MANIFEST_DIR"));
        if update {
            std::fs::write(&path, &out.text).expect("write golden");
            continue;
        }
        let want = std::fs::read_to_string(&path)
            .unwrap_or_else(|_| panic!("{path} missing: run with UPDATE_GOLDEN=1"));
        assert_eq!(out.text, want, "{id} differs from its golden file");
    }
}

#[test]
fn round_trip_every_post() {
    for units in ["mm", "inch"] {
        let prog = program(units);
        let mut cur = None;
        let want: Vec<(P3, P3)> = prog
            .toolpaths
            .iter()
            .flat_map(|t| feeds(&t.moves, &mut cur))
            .collect();
        // Written digits: 0.001 mm or 0.0001 in, plus chords of 0.0002 mm.
        let tol = if units == "mm" { 0.0015 } else { 0.003 };
        for id in POSTS {
            let def = post::resolve(&serde_json::Value::String(id.into())).expect("post");
            let out = post::post(&def, &prog).expect("posted");
            let parsed = gcode::parse(&out.text).unwrap_or_else(|e| panic!("{id} {units}: {e}"));
            assert_eq!(
                parsed.segments.len(),
                2,
                "{id} {units}: one segment per tool"
            );
            assert_eq!(parsed.segments[0].tool, 1);
            assert_eq!(parsed.segments[1].tool, 11);
            assert!((parsed.segments[0].rpm - 12000.0).abs() < 1e-9);
            let mut cur = None;
            let got: Vec<(P3, P3)> = parsed
                .segments
                .iter()
                .flat_map(|s| feeds(&s.moves, &mut cur))
                .collect();
            let (a, b) = (one_way(&want, &got), one_way(&got, &want));
            assert!(
                a <= tol && b <= tol,
                "{id} {units}: paths differ by {a:.5} / {b:.5} mm"
            );
            let (lw, lg) = (length(&want), length(&got));
            assert!(
                (lw - lg).abs() <= lw * 1e-4,
                "{id} {units}: feed length {lw} vs {lg}"
            );
        }
    }
}

#[test]
fn arcs_split_and_grbl_expands_cycles() {
    let prog = program("mm");
    let def = post::resolve(&serde_json::Value::String("grbl".into())).expect("post");
    let text = post::post(&def, &prog).expect("posted").text;
    assert!(
        !text.contains("G83") && !text.contains("G82") && !text.contains("G81"),
        "GRBL has no canned cycles"
    );
    // Pecks to -2, -4, -6, -8 at each of two holes, plus one dwell hole: feeds below R.
    let parsed = gcode::parse(&text).expect("parse");
    let mut cur = None;
    let drilling: Vec<(P3, P3)> = feeds(&parsed.segments[1].moves, &mut cur);
    let bottoms = drilling
        .iter()
        .filter(|(_, q)| (q[2] + 8.0).abs() < 1e-9)
        .count();
    assert_eq!(bottoms, 3);
    assert!(text.contains("G4 P0.5"), "dwell at the bottom");
    // Every arc written is at most a half circle.
    let mut cur: Option<P3> = None;
    let mut arcs = 0;
    for m in &parsed.segments[0].moves {
        if let (Some(a), Some(f)) = (m.arc, cur) {
            arcs += 1;
            let a0 = (f[1] - a.center[1]).atan2(f[0] - a.center[0]);
            let a1 = (m.to[1] - a.center[1]).atan2(m.to[0] - a.center[0]);
            let full = ((f[0] - m.to[0]).hypot(f[1] - m.to[1])) < 1e-9;
            let sweep = gc_cam::toolpath::arc_sweep(a0, a1, a.cw, full);
            assert!(sweep.abs() <= std::f64::consts::PI + 1e-6, "{sweep}");
            let (r0, r1) = (
                (f[0] - a.center[0]).hypot(f[1] - a.center[1]),
                (m.to[0] - a.center[0]).hypot(m.to[1] - a.center[1]),
            );
            assert!((r0 - r1).abs() < 0.002, "radii {r0} {r1}");
        }
        cur = Some(m.to);
    }
    // Lead-in (1) + full circle (2) + 270° (2) + helix halves (2 per turn, 1 flat turn).
    assert!(arcs >= 9, "{arcs} arcs");
}

#[test]
fn linuxcnc_tool_change_uses_machine_z_before_g43_and_wcs_clearance_after() {
    let prog = program("mm");
    let def = post::resolve(&serde_json::Value::String("linuxcnc".into())).expect("post");
    let text = post::post(&def, &prog).expect("posted").text;
    let lines: Vec<&str> = text.lines().collect();

    // Find G49 in header and verify no WCS Z rapid occurs before G43 H1.
    let g49 = lines
        .iter()
        .position(|l| l.contains("G49"))
        .expect("G49 in header");
    let m6 = lines
        .iter()
        .position(|l| l.contains("M6"))
        .expect("M6 tool change");
    let g43 = lines
        .iter()
        .position(|l| l.contains("G43 H"))
        .expect("G43 tool length offset");
    assert!(g49 < m6 && m6 < g43, "expected G49 < M6 < G43");

    // Between G49 and G43, any Z move must use G53 (machine coordinates).
    let between = &lines[g49 + 1..g43];
    assert!(
        between.contains(&"G53 G0 Z0"),
        "expected safe machine-coordinate retract G53 G0 Z0 before tool change:\n{text}"
    );
    for l in between {
        if l.contains('Z') {
            assert!(
                l.contains("G53"),
                "unsafe WCS Z move `{l}` emitted while G49 active (before G43):\n{text}"
            );
        }
    }
    // After G43 H..., the tool must rapid to WCS clearance Z (10).
    let after_g43 = &lines[g43 + 1..g43 + 6];
    assert!(
        after_g43.contains(&"G0 Z10"),
        "expected WCS clearance rapid G0 Z10 after G43:\n{text}"
    );
}
