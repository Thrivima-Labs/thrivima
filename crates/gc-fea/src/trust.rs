//! Whether a result can be believed: what the mesh resolves, where the peak
//! sits, and how the numbers move when the mesh changes. A linear-tetrahedron
//! result on two elements through a wall is wrong by a factor, not a percent,
//! and looks exactly like a good one; this says which it is.

use crate::linalg::{norm, sub};
use crate::mesh::{MeshOptions, TetMesh};
use crate::run::{run, Run};
use crate::solve::SolveOptions;
use crate::{FeaError, MAX_TETS};
use serde::Serialize;

/// Elements a wall needs across it before bending stress is believable.
pub const WANT_LAYERS: usize = 4;
/// Elements across a wall an automatic size aims for.
const AUTO_LAYERS: usize = 6;
/// Element-size step between the two meshes of a comparison: at 2 the coarser
/// solve costs an eighth, and what changed is about what is still missing.
pub const STEP: f64 = 2.0;
/// Changes between the two meshes below which a number has settled, and
/// above which it says nothing, %.
const SETTLED_PCT: f64 = 15.0;
const LOOSE_PCT: f64 = 40.0;
/// Deflection converges a power faster than stress (a third of the change is
/// what is left), so it may move more before it means the same.
const LOOSE_DEFLECTION_PCT: f64 = 75.0;
/// Least refinement worth another solve.
const REFINE: f64 = 1.5;
/// Volume the mesh may miss or add before it is a different part, %.
pub const VOLUME_POOR_PCT: f64 = 5.0;
/// Most tetrahedra an automatic size refines to on its own.
pub const AUTO_MAX_TETS: usize = 160_000;
const DEFLECTION_LIMIT: f64 = 0.05;

#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Level {
    /// The numbers hold still between meshes and nothing undermines them.
    Good,
    /// Usable as an indication; the reasons say what to look at.
    Check,
    /// Not a basis for a decision.
    Poor,
}

#[derive(Debug, Clone, Serialize)]
pub struct Reason {
    pub code: &'static str,
    pub level: Level,
    pub text: String,
    /// What to do about it.
    pub fix: String,
}

/// The same study on a coarser mesh.
#[derive(Debug, Clone, Serialize)]
pub struct Comparison {
    pub element_size_mm: f64,
    pub safety_factor: f64,
    pub max_deflection_mm: f64,
    /// This result against the coarser one, %.
    pub safety_factor_change_pct: f64,
    pub deflection_change_pct: f64,
}

/// What `judge` needs to know about the coarser mesh besides its numbers.
pub struct Coarse {
    at: [f64; 3],
    at_support: bool,
    /// Elements across the wall at the fine run's weakest spot.
    through: usize,
}

#[derive(Debug, Clone, Serialize)]
pub struct Trust {
    pub level: Level,
    /// One sentence for a person.
    pub summary: String,
    pub reasons: Vec<Reason>,
    /// The element size that would settle it, when a finer mesh can, mm.
    pub refine_to_mm: Option<f64>,
    /// Elements across the wall at the weakest spot (the thinnest grid direction).
    pub elements_through: usize,
    pub compared: Option<Comparison>,
    /// The safety factor to decide on: the computed one, or lower when the
    /// mesh comparison says the peak is still rising.
    pub cautious_safety_factor: f64,
    /// The deflection a finer mesh would settle on, when it is still growing, mm.
    pub cautious_deflection_mm: f64,
    /// The weakest spot touches a support.
    pub at_support: bool,
    /// Lowest safety factor more than two elements away from every support.
    pub away_from_supports: Option<f64>,
}

/// Elements across the part at `p`: the shortest run of filled cells through
/// its cell along the three grid directions.
pub fn elements_through(mesh: &TetMesh, p: [f64; 3]) -> usize {
    let g = &mesh.grid;
    let c = g.cell_of(p);
    let full = |c: [usize; 3]| g.cell_tet[g.cell_index(c[0], c[1], c[2])] != u32::MAX;
    if !full(c) {
        return 0; // a snapped element whose centroid left its own cell
    }
    (0..3)
        .map(|a| {
            let mut n = 1;
            let mut q = c;
            while q[a] > 0 {
                q[a] -= 1;
                if !full(q) {
                    break;
                }
                n += 1;
            }
            q = c;
            while q[a] + 1 < g.n[a] {
                q[a] += 1;
                if !full(q) {
                    break;
                }
                n += 1;
            }
            n
        })
        .min()
        .unwrap_or(0)
}

/// Distance from each element's centroid to the nearest held node, compared with `reach`.
fn near_support(r: &Run, reach: f64) -> Vec<bool> {
    use std::collections::HashMap;
    let key = |p: [f64; 3]| p.map(|x| (x / reach).floor() as i64);
    let mut held: HashMap<[i64; 3], Vec<u32>> = HashMap::new();
    let mut seen = vec![false; r.mesh.nodes.len()];
    for b in &r.mesh.boundary {
        if r.study.fixtures.iter().any(|f| f.faces.contains(&b.face)) {
            for &v in &b.nodes {
                if !std::mem::replace(&mut seen[v as usize], true) {
                    held.entry(key(r.mesh.nodes[v as usize]))
                        .or_default()
                        .push(v);
                }
            }
        }
    }
    (0..r.mesh.tets.len())
        .map(|t| {
            let c = r.mesh.centroid(t);
            let k = key(c);
            (-1..=1).any(|x| {
                (-1..=1).any(|y| {
                    (-1..=1).any(|z| {
                        held.get(&[k[0] + x, k[1] + y, k[2] + z]).is_some_and(|vs| {
                            vs.iter()
                                .any(|&v| norm(sub(r.mesh.nodes[v as usize], c)) <= reach)
                        })
                    })
                })
            })
        })
        .collect()
}

fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// Compare with the same study on a coarser mesh. `None` when the coarser
/// mesh cannot carry the study at all (a face or wall it cannot see).
pub fn compare(
    domain: &dyn crate::mesh::Domain,
    fine: &Run,
    mo: &MeshOptions,
    so: &SolveOptions,
) -> Result<Option<(Comparison, Coarse)>, FeaError> {
    let mo = MeshOptions {
        element_size: mo.element_size * STEP,
        ..mo.clone()
    };
    let coarse = match run(domain, fine.study.clone(), &mo, so) {
        Ok(c) => c,
        Err(FeaError::Cancelled) => return Err(FeaError::Cancelled),
        Err(_) => return Ok(None),
    };
    let pct = |a: f64, b: f64| (a - b) / b.max(1e-12) * 100.0;
    let (df, dc) = (fine.max_deflection().1, coarse.max_deflection().1);
    let (sf, sc) = (fine.eval.min_safety_factor, coarse.eval.min_safety_factor);
    let crit = fine.eval.critical.at;
    Ok(Some((
        Comparison {
            element_size_mm: r2(mo.element_size),
            safety_factor: r2(sc),
            max_deflection_mm: dc,
            safety_factor_change_pct: (pct(sf, sc) * 10.0).round() / 10.0,
            deflection_change_pct: (pct(df, dc) * 10.0).round() / 10.0,
        },
        Coarse {
            at: coarse.eval.critical.at,
            at_support: near_support(&coarse, 2.0 * mo.element_size)[coarse.eval.critical.element],
            through: elements_through(&coarse.mesh, crit),
        },
    )))
}

/// Judge a run, with the coarser run it was compared with when there is one.
pub fn judge(r: &Run, cmp: Option<(Comparison, Coarse)>) -> Trust {
    let h = r
        .mesh
        .report
        .element_size
        .iter()
        .cloned()
        .fold(0.0, f64::max);
    let crit = r.eval.critical.at;
    let sf = r.eval.min_safety_factor;
    let through = elements_through(&r.mesh, crit).max(1);
    let near = near_support(r, 2.0 * h);
    let at_support = near[r.eval.critical.element];
    let away = r
        .eval
        .per_element
        .iter()
        .zip(&near)
        .filter(|(_, n)| !**n)
        .map(|(e, _)| e.u)
        .fold(None::<f64>, |m, u| Some(m.map_or(u, |x| x.max(u))))
        .map(|u| r2(1.0 / u.max(1.0 / crate::print::SF_CAP)));
    let finer =
        r2(r.mesh.report.asked_element_size
            * (through as f64 / WANT_LAYERS as f64).min(1.0 / REFINE));
    let mut reasons = Vec::new();
    let mut cautious = sf;
    let mut likely = r.max_deflection().1;

    let rep = &r.mesh.report;
    let body = rep.body_volume.unwrap_or(rep.mesh_volume).max(1e-12);
    let lost = rep.dropped_volume / body * 100.0;
    let err = rep.volume_error_pct.unwrap_or(0.0);
    if err.abs() > VOLUME_POOR_PCT || lost > 1.0 {
        reasons.push(Reason {
            code: "mesh_misses_shape",
            level: Level::Poor,
            text: format!("The mesh holds {err:+.1} % of the part's volume too much or too little: walls thinner than an element are missing from it."),
            fix: format!("Use an element size of {finer} mm or less."),
        });
    }
    for c in &r.sol.coverage {
        if let Some(p) = c.held_pct.filter(|p| *p >= 25.0) {
            reasons.push(Reason {
                code: "load_on_support",
                level: Level::Check,
                text: format!("{p:.0} % of load `{}` lands on held faces and goes straight into the support without stressing the part.", c.label),
                fix: "Move the load to faces that are not held.".into(),
            });
        }
    }
    let diag = norm([0, 1, 2].map(|a| r.mesh.grid.h[a] * r.mesh.grid.n[a] as f64));
    let (_, dmax) = r.max_deflection();
    if dmax > DEFLECTION_LIMIT * diag {
        reasons.push(Reason {
            code: "large_deflection",
            level: Level::Check,
            text: format!("The part moves {:.0} % of its own size, outside the small-deflection theory this analysis uses.", dmax / diag * 100.0),
            fix: "Read it as \"far too flexible\", not as exact numbers; stiffen the part and run again.".into(),
        });
    }

    let mut settled = false;
    let compared = cmp.map(|(c, coarse)| {
        let dsf = -c.safety_factor_change_pct; // positive: the finer mesh found a lower one
        let dd = c.deflection_change_pct.abs();
        let same_spot = (at_support && coarse.at_support)
            || norm(sub(coarse.at, crit)) <= 2.0 * STEP * h;
        // Symmetric parts peak at any of several like corners of the support.
        // Stress in linear tetrahedra is first order: from 2 h to h, what is still
        // missing at h is about the change just seen (Richardson).
        let (u, uc) = (1.0 / sf.max(1e-12), 1.0 / c.safety_factor.max(1e-12));
        if u > uc {
            cautious = 1.0 / (u + (u - uc));
        }
        likely += ((likely - c.max_deflection_mm) / 3.0).max(0.0);
        // Both runs at the cap: nothing is loaded enough for the change to mean anything.
        let idle = sf >= crate::print::SF_CAP && c.safety_factor >= crate::print::SF_CAP;
        // A grid fitted to a thin plate can keep the same count across it at both
        // sizes: nothing was compared where it matters.
        let compared_wall = coarse.through < through;
        // Plain bending across n elements changes by about 1 / (n − 1) on its own;
        // a peak that moves clearly more than that is a singular one.
        let bending = 100.0 / (through.max(2) - 1) as f64;
        if idle || (dsf.abs() <= SETTLED_PCT && dd <= SETTLED_PCT) {
            settled = idle || compared_wall;
        } else if dd <= SETTLED_PCT && dsf > SETTLED_PCT.max(1.5 * bending) && same_spot {
            settled = true;
            reasons.push(Reason {
                code: if at_support { "peak_at_support" } else { "peak_at_corner" },
                level: Level::Check,
                text: format!(
                    "The stress peak at ({:.1}, {:.1}, {:.1}) mm keeps rising as the mesh gets finer ({:.0} % lower safety factor than on {} mm elements) while the deflection has settled: that is a sharp {}, where the calculated stress has no limit.",
                    crit[0], crit[1], crit[2], dsf, c.element_size_mm,
                    if at_support { "support edge" } else { "inside corner or load edge" }
                ),
                fix: match (at_support, away) {
                    (true, Some(a)) => format!("Away from the supports the safety factor is {a:.2}; a real mounting spreads the peak. Hold a more realistic area (the bolt holes, not a whole face), or round that edge."),
                    _ => "Add a fillet there and run again; the peak then settles.".into(),
                },
            });
        } else {
            let poor = dd > LOOSE_DEFLECTION_PCT || dsf.abs() > LOOSE_PCT;
            reasons.push(Reason {
                code: "not_converged_mesh",
                level: if poor { Level::Poor } else { Level::Check },
                text: format!(
                    "The answer still depends on the mesh: from {} mm to {} mm elements the safety factor went {:.2} → {:.2} and the deflection changed {:+.0} %.",
                    c.element_size_mm, r2(rep.asked_element_size), c.safety_factor, sf, c.deflection_change_pct + 0.0
                ),
                fix: format!("Use an element size of {finer} mm or less."),
            });
        }
        c
    });
    // Two meshes agreeing while the count across the wall stayed the same prove nothing.
    if through < WANT_LAYERS && !settled {
        reasons.push(Reason {
            code: "thin_wall",
            // One or two elements across a bent wall under-read the stress by half or more.
            level: if through <= 2 { Level::Poor } else { Level::Check },
            text: format!("Only {through} element{} across the wall at the weakest spot; bending needs at least {WANT_LAYERS}, and fewer make the part look stronger than it is.", if through == 1 { "" } else { "s" }),
            fix: format!("Use an element size of {finer} mm or less."),
        });
    }
    // Advice must be a size the limit accepts.
    let finest = r2(crate::mesh::size_for_volume(body, MAX_TETS) * 1.05 + 0.005);
    if finer < finest {
        let asked = rep.asked_element_size;
        for x in reasons
            .iter_mut()
            .filter(|x| x.fix.starts_with("Use an element size"))
        {
            x.fix = if finest <= 0.85 * asked {
                format!(
                    "Use an element size of {finest} mm, the finest this part can be meshed at."
                )
            } else if through < WANT_LAYERS {
                "The part is too thin for its size to be meshed finely enough here: check it by hand calculation, or analyse a smaller piece of it.".into()
            } else {
                format!(
                    "The mesh is already about as fine as it can be for this part: decide on the cautious safety factor, {:.2}.",
                    r2(cautious)
                )
            };
        }
    }
    let refine_to_mm = reasons
        .iter()
        .any(|x| x.fix.starts_with("Use an element size"))
        .then_some(finer.max(finest));
    reasons.sort_by_key(|x| std::cmp::Reverse(x.level));
    let level = reasons.iter().map(|x| x.level).max().unwrap_or(if settled {
        Level::Good
    } else {
        Level::Check
    });
    let summary = match (level, reasons.first()) {
        (Level::Good, _) => {
            "Mesh check passed: the numbers barely move between two mesh sizes.".to_string()
        }
        (Level::Check, None) => {
            "Not compared with a second mesh, so the accuracy is unknown.".into()
        }
        (Level::Check, Some(x)) => format!("Use with care. {}", x.text),
        (Level::Poor, Some(x)) => format!("Do not rely on this number. {}", x.text),
        (Level::Poor, None) => "Do not rely on this number.".into(),
    };
    Trust {
        level,
        summary,
        reasons,
        refine_to_mm,
        elements_through: through,
        compared,
        cautious_safety_factor: r2(cautious),
        cautious_deflection_mm: (likely * 1e4).round() / 1e4,
        at_support,
        away_from_supports: away,
    }
}

/// Run at an automatic size: start at `size` and refine, within
/// `AUTO_MAX_TETS`, while the mesh loses walls or has too few elements across
/// the weakest one.
pub fn run_auto(
    domain: &dyn crate::mesh::Domain,
    study: &crate::solve::Study,
    size: f64,
    mo: &MeshOptions,
    so: &SolveOptions,
) -> Result<(Run, f64), FeaError> {
    let round = |s: f64| {
        let d = 10f64.powi(s.log10().floor() as i32 - 1);
        ((s / d).round() * d).max(0.1)
    };
    let floor = crate::mesh::size_for(domain, AUTO_MAX_TETS);
    // Rounded up, so the finest automatic mesh stays inside the limit.
    let floor = {
        let d = 10f64.powi(floor.log10().floor() as i32 - 1);
        ((floor / d).ceil() * d).max(0.1)
    };
    let mut h = round(size);
    let mut best: Option<(Run, f64)> = None;
    loop {
        let m = MeshOptions {
            element_size: h,
            ..mo.clone()
        };
        let next = match run(domain, study.clone(), &m, so) {
            Ok(r) => {
                let t = elements_through(&r.mesh, r.eval.critical.at).max(1);
                let bad = r
                    .mesh
                    .report
                    .volume_error_pct
                    .is_some_and(|e| e.abs() > VOLUME_POOR_PCT);
                best = Some((r, h));
                if t >= AUTO_LAYERS && !bad {
                    break;
                }
                h * (t as f64 / AUTO_LAYERS as f64).min(1.0 / REFINE)
            }
            Err(e @ (FeaError::EmptyFace { .. } | FeaError::FellApart { .. })) => {
                if h <= floor {
                    return Err(e);
                }
                h / 2.0
            }
            // A refinement that runs out of time must not lose the answer already there.
            Err(FeaError::Timeout { .. } | FeaError::NotConverged { .. }) if best.is_some() => {
                break
            }
            Err(e) => return Err(e),
        };
        let next = round(next).max(floor);
        if next >= h {
            break;
        }
        h = next;
    }
    best.ok_or(FeaError::Timeout {
        phase: "choosing an element size".into(),
    })
}
