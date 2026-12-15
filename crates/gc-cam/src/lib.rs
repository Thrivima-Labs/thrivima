//! gc-cam: CAM toolpaths in pure Rust.
//!
//! A [`job::Job`] is one setup: the part as a mesh (plus exact sections from
//! the server's kernel when available) in the setup's work coordinates, the
//! stock, the tools and the operations in order. [`generate`] turns it into
//! toolpaths with safety warnings; [`sim`] removes stock along them on a
//! height map; [`post`] writes G-code from data-driven machine templates and
//! [`gcode`] reads G-code back for verification.

pub mod feeds;
pub mod gcode;
pub mod geom;
pub mod job;
pub mod mesh;
pub mod ops;
pub mod poly;
pub mod post;
pub mod safety;
pub mod sim;
pub mod tool;
pub mod toolpath;

use job::{Job, OpKind, Part};
use serde::Serialize;
use thiserror::Error;
use toolpath::{stats, Toolpath, Warning};

#[derive(Debug, Error)]
pub enum CamError {
    #[error("invalid request: {0}")]
    Input(String),
    #[error("operation `{op}` uses tool `{tool}`, which is not in the library")]
    NoTool { op: String, tool: String },
    #[error("post-processor: {0}")]
    Post(String),
    #[error("G-code line {line}: {message}")]
    Gcode { line: usize, message: String },
}

#[derive(Debug, Clone, Serialize)]
pub struct Output {
    pub toolpaths: Vec<Toolpath>,
    /// Holes found in the part (drilling picks from these).
    pub holes: Vec<job::Hole>,
    /// Flat levels of the part, highest first: (Z, area).
    pub levels: Vec<(f64, f64)>,
    pub part_box: geom::Bbox,
    pub ms: f64,
    /// Seconds for the whole program, tool changes included.
    pub cycle_time: f64,
}

static CLOCK: std::sync::OnceLock<fn() -> f64> = std::sync::OnceLock::new();

/// Supplies a millisecond clock where `std::time` has none (wasm32: the
/// browser's, set by gc-wasm-cam), so per-operation timings are reported there too.
pub fn set_clock(f: fn() -> f64) {
    let _ = CLOCK.set(f);
}

/// Milliseconds since an arbitrary start.
pub fn now_ms() -> f64 {
    if let Some(f) = CLOCK.get() {
        return f();
    }
    #[cfg(not(target_arch = "wasm32"))]
    {
        use std::sync::OnceLock;
        static T0: OnceLock<std::time::Instant> = OnceLock::new();
        T0.get_or_init(std::time::Instant::now)
            .elapsed()
            .as_secs_f64()
            * 1000.0
    }
    #[cfg(target_arch = "wasm32")]
    {
        0.0
    }
}

/// Toolpaths for every operation of the job that is not suppressed (or the
/// ones in `job.only`; earlier operations still count for rest machining).
pub fn generate(job: &Job) -> Result<Output, CamError> {
    let t0 = now_ms();
    let part = Part::new(&job.part);
    let stock_top = job.stock.max[2];
    let clearance_z = stock_top + job.clearance;
    let mut prev_radii: Vec<f64> = Vec::new();
    let mut out = Vec::new();
    for op in &job.operations {
        if op.suppressed {
            continue;
        }
        let tool = job.tools.get(&op.tool).ok_or_else(|| CamError::NoTool {
            op: op.name.clone(),
            tool: op.tool.clone(),
        })?;
        let wanted = job.only.as_ref().is_none_or(|o| o.contains(&op.id));
        let clears = matches!(op.kind, OpKind::Pocket | OpKind::Adaptive | OpKind::Contour);
        if !wanted {
            if clears {
                prev_radii.push(tool.radius());
            }
            continue;
        }
        let t = now_ms();
        let mut ctx = ops::Ctx {
            job,
            part: &part,
            op,
            tool,
            stock_top,
            clearance_z,
            prev_radii: prev_radii.clone(),
            warnings: Vec::new(),
        };
        let moves = if part.is_empty() && op.kind != OpKind::Facing {
            ctx.warn("geometry", "The part has no geometry to machine");
            Vec::new()
        } else {
            match op.kind {
                OpKind::Facing => ops::facing::run(&mut ctx),
                OpKind::Contour => ops::contour::run(&mut ctx),
                OpKind::Pocket => ops::pocket::run(&mut ctx),
                OpKind::Adaptive => ops::adaptive::run(&mut ctx),
                OpKind::Drill => ops::drill::run(&mut ctx),
                OpKind::Chamfer => ops::chamfer::run(&mut ctx),
                OpKind::Parallel => ops::surface::parallel(&mut ctx),
                OpKind::Waterline => ops::surface::waterline(&mut ctx),
            }
        };
        let mut warnings = std::mem::take(&mut ctx.warnings);
        if moves.is_empty()
            && !warnings
                .iter()
                .any(|w| w.code == "empty" || w.code == "geometry")
        {
            warnings.push(Warning {
                code: "empty".into(),
                message: "This operation made no toolpath".into(),
                at: None,
            });
        }
        let t_safe = now_ms();
        warnings.extend(safety::check(job, &part, op, tool, &moves, clearance_z));
        if std::env::var("GC_CAM_DEBUG").is_ok() {
            eprintln!(
                "{}: path {:.0} ms, checks {:.0} ms",
                op.id,
                t_safe - t,
                now_ms() - t_safe
            );
        }
        let st = stats(&moves, None, job.machine.rapid_rate);
        if clears {
            prev_radii.push(tool.radius());
        }
        out.push(Toolpath {
            op: op.id.clone(),
            tool: op.tool.clone(),
            tool_number: tool.number,
            rpm: op.rpm,
            coolant: op.coolant,
            moves,
            warnings,
            stats: st,
            ms: now_ms() - t,
        });
    }
    let cycle = cycle_time(job, &out);
    Ok(Output {
        toolpaths: out,
        holes: job::find_holes(&part),
        levels: part.levels.clone(),
        part_box: part.bbox,
        ms: now_ms() - t0,
        cycle_time: cycle,
    })
}

/// Part analysis without toolpaths: holes, flat levels and the box (the
/// operation dialogs use it to offer picks and default heights).
pub fn analyze(p: &job::PartIn) -> Output {
    let part = Part::new(p);
    Output {
        toolpaths: Vec::new(),
        holes: job::find_holes(&part),
        levels: part.levels.clone(),
        part_box: part.bbox,
        ms: 0.0,
        cycle_time: 0.0,
    }
}

/// Total machining time of a program (seconds): toolpaths plus tool changes.
pub fn cycle_time(job: &Job, toolpaths: &[Toolpath]) -> f64 {
    let mut t: f64 = toolpaths.iter().map(|tp| tp.stats.time).sum();
    let mut last: Option<&str> = None;
    for tp in toolpaths {
        if last != Some(tp.tool.as_str()) {
            if last.is_some() {
                t += job.machine.tool_change_time;
            }
            last = Some(&tp.tool);
        }
    }
    t
}

#[cfg(test)]
pub mod testing;
