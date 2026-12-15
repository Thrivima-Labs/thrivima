//! Automatic dimensions for one view: sizes, hole locations and hole
//! callouts, the way SolidWorks' auto-dimension lays them out.
//!
//! A hole seen end-on brings several circle edges (its top and bottom rims,
//! and OCCT splits a full circle at its seam), so sizes count distinct
//! centres per radius, not edges: one ⌀60 bore is "⌀60", never "4× ⌀60".
//! Labels sit outside the view's outline (sizes and callouts in rows above
//! it, locations as ordinates below and to the left), so they never cover
//! the part.

use crate::font::text_width;
use crate::geom::{ViewGeometry, P2};
use crate::model::*;
use serde::Deserialize;

/// Holes of one feature seen end-on in a view, as the server reports them
/// (`holes` from the view geometry endpoint, gc-features `view_holes`).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct HoleGroup {
    #[serde(default)]
    pub feature: String,
    pub spec: HoleSpec,
    #[serde(default = "one")]
    pub count: u32,
    /// Circle edge the callout leader points at (the drill/tap diameter).
    pub edge: String,
    /// View-local centre of the first hole.
    pub center: P2,
    /// View-local centres of every hole of the group (newer servers).
    #[serde(default)]
    pub centers: Vec<P2>,
}

fn one() -> u32 {
    1
}

/// R8-A: a cosmetic thread seen in a view: its note (`M8x1-6g × 12` on an
/// external shaft thread or `M8x1-6H ↧ 12` on a blind tapped hole) and the
/// view-local point its leader points at (on the thread's outline).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct ThreadNote {
    pub text: String,
    pub at: P2,
    /// Optional thread side (`Some(false)` external/male, `Some(true)`
    /// internal/female). When absent, inferred from the thread tolerance class
    /// (`6g`/`2A` vs `6H`/`2B`).
    #[serde(default)]
    pub internal: Option<bool>,
}

/// What Auto-dimension adds besides the view's own geometry.
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct AutoDimOptions {
    /// Lettering height (mm), for keeping labels apart.
    #[serde(default = "lettering")]
    pub font_height: f64,
    #[serde(default)]
    pub standard: Standard,
    /// Hole features seen end-on: they get callouts instead of plain
    /// diameters.
    #[serde(default)]
    pub holes: Vec<HoleGroup>,
    /// Only the hole callouts (the Hole callouts command).
    #[serde(default)]
    pub callouts_only: bool,
    /// R8-A: thread notes for cosmetic threads in the view.
    #[serde(default)]
    pub thread_notes: Vec<ThreadNote>,
    /// Decimals the drawing prints: locations that would print the same are
    /// one ordinate.
    #[serde(default = "two")]
    pub precision: u8,
    /// Where labels may go on the sheet (inside the frame, above the title
    /// block); unbounded when absent.
    #[serde(default)]
    pub area: Option<[P2; 2]>,
    /// Sheet boxes labels keep out of: the other views.
    #[serde(default)]
    pub obstacles: Vec<[P2; 2]>,
}

fn two() -> u8 {
    2
}

fn lettering() -> f64 {
    3.5
}

impl Default for AutoDimOptions {
    fn default() -> Self {
        Self {
            font_height: lettering(),
            standard: Standard::Iso,
            holes: Vec::new(),
            callouts_only: false,
            thread_notes: Vec::new(),
            precision: two(),
            area: None,
            obstacles: Vec::new(),
        }
    }
}

/// Model-mm tolerance for "same centre" and "same radius": far below any
/// drawn feature, far above the kernel's projection noise.
const TOL: f64 = 1e-3;
/// Model-mm tolerance for grouping concentric circles around a shared centre.
const CONCENTRIC_TOL: f64 = 0.1;
/// Maximum concentric diameter callouts emitted per centre by auto-dimension.
const MAX_CONCENTRIC_DIAS: usize = 4;

fn is_external_thread(head: &str, internal_hint: Option<bool>) -> bool {
    if let Some(internal) = internal_hint {
        return !internal;
    }
    if let Ok(spec) = gc_core::standards::parse_thread(head) {
        if let Some(internal) = spec.internal {
            return !internal;
        }
    }
    // Fallback for non-table sizes (e.g. M13x1.25-6g): inspect class tokens.
    for tok in head
        .split(['-', ' '])
        .map(str::trim)
        .filter(|t| !t.is_empty())
    {
        let b = tok.as_bytes();
        let iso_ext =
            |x: u8, y: u8| (b'3'..=b'9').contains(&x) && matches!(y, b'e' | b'f' | b'g' | b'h');
        if (b.len() == 2 && iso_ext(b[0], b[1]))
            || (b.len() == 4 && iso_ext(b[0], b[1]) && iso_ext(b[2], b[3]))
        {
            return true;
        }
        if b.len() == 2 && (b'1'..=b'3').contains(&b[0]) && b[1].eq_ignore_ascii_case(&b'A') {
            return true;
        }
    }
    false
}

/// Formats a thread note so external (male) threads never carry the hole-depth
/// symbol `↧` (replacing `↧ {len}` with `× {len}` / `X {len}`), while blind
/// internal tapped holes (`6H`, `2B`) keep `↧`.
pub fn format_thread_note(tn: &ThreadNote, standard: Standard) -> String {
    let sep = if tn.text.contains('↧') {
        '↧'
    } else if tn.text.contains('▽') {
        '▽'
    } else {
        return tn.text.clone();
    };
    let Some((head, tail)) = tn.text.split_once(sep) else {
        return tn.text.clone();
    };
    let head = head.trim_end();
    let tail = tail.trim_start();
    if !is_external_thread(head, tn.internal) {
        return tn.text.clone();
    }
    if tail.is_empty() {
        head.to_string()
    } else {
        let times = match standard {
            Standard::Iso => "×",
            Standard::Ansi => "X",
        };
        format!("{head} {times} {tail}")
    }
}

/// Limits concentric full-circle rings sharing a centre (within
/// [`CONCENTRIC_TOL`]) to at most [`MAX_CONCENTRIC_DIAS`] radii: outermost,
/// innermost bore, and up to two well-separated major intermediate steps,
/// skipping tiny bevel/rib micro-steps that belong on a side or section view.
fn filter_concentric<'a>(rings: &[&'a Ring]) -> Vec<&'a Ring> {
    let mut groups: Vec<(P2, Vec<&'a Ring>)> = Vec::new();
    for &g in rings {
        if let Some((_, list)) = groups
            .iter_mut()
            .find(|(c, _)| (c[0] - g.centre[0]).hypot(c[1] - g.centre[1]) <= CONCENTRIC_TOL)
        {
            list.push(g);
        } else {
            groups.push((g.centre, vec![g]));
        }
    }
    let mut kept: Vec<&'a Ring> = Vec::new();
    for (_, mut list) in groups {
        list.sort_by(|a, b| a.r.total_cmp(&b.r));
        let mut distinct: Vec<&'a Ring> = Vec::new();
        for g in list {
            if distinct
                .last()
                .is_none_or(|prev| (g.r - prev.r).abs() >= TOL)
            {
                distinct.push(g);
            }
        }
        if distinct.len() <= MAX_CONCENTRIC_DIAS {
            kept.extend(distinct);
            continue;
        }
        let lo = distinct[0];
        let hi = distinct[distinct.len() - 1];
        let span = hi.r - lo.r;
        let min_gap = (0.08 * span).max(0.5);
        let mut picked: Vec<&'a Ring> = vec![lo, hi];
        let middle = &distinct[1..distinct.len() - 1];
        while picked.len() < MAX_CONCENTRIC_DIAS {
            let next = middle
                .iter()
                .copied()
                .filter(|cand| picked.iter().all(|p| (cand.r - p.r).abs() >= min_gap))
                .max_by(|a, b| {
                    let da = picked
                        .iter()
                        .map(|p| (a.r - p.r).abs())
                        .fold(f64::INFINITY, f64::min);
                    let db = picked
                        .iter()
                        .map(|p| (b.r - p.r).abs())
                        .fold(f64::INFINITY, f64::min);
                    da.total_cmp(&db).then_with(|| a.r.total_cmp(&b.r))
                });
            let Some(cand) = next else { break };
            picked.push(cand);
        }
        picked.sort_by(|a, b| a.r.total_cmp(&b.r));
        kept.extend(picked);
    }
    kept
}

/// One circle (or arc) of the view: every edge with this centre and radius.
#[derive(Debug, Clone)]
struct Ring {
    centre: P2,
    r: f64,
    ids: Vec<String>,
    full: bool,
}

fn close(a: P2, b: P2) -> bool {
    (a[0] - b[0]).hypot(a[1] - b[1]) < TOL
}

/// Angle swept by the visible polylines of `ids` around `c`; 0 when the
/// provider sent none (then the circle counts as full).
fn swept(geom: &ViewGeometry, ids: &[String], c: P2) -> f64 {
    use std::f64::consts::{PI, TAU};
    let mut total = 0.0;
    for (id, pl) in &geom.edges {
        if !ids.contains(id) {
            continue;
        }
        for w in pl.windows(2) {
            let a = (w[0][1] - c[1]).atan2(w[0][0] - c[0]);
            let b = (w[1][1] - c[1]).atan2(w[1][0] - c[0]);
            let mut d = b - a;
            while d > PI {
                d -= TAU;
            }
            while d < -PI {
                d += TAU;
            }
            total += d.abs();
        }
    }
    total
}

fn rings(geom: &ViewGeometry) -> Vec<Ring> {
    let mut out: Vec<Ring> = Vec::new();
    for (id, c, r) in &geom.circles {
        match out
            .iter_mut()
            .find(|g| (g.r - r).abs() < TOL && close(g.centre, *c))
        {
            Some(g) => g.ids.push(id.clone()),
            None => out.push(Ring {
                centre: *c,
                r: *r,
                ids: vec![id.clone()],
                full: true,
            }),
        }
    }
    for g in &mut out {
        let s = swept(geom, &g.ids, g.centre);
        // An arc (a rounded end, a fillet) gets a radius, not a diameter.
        g.full = s == 0.0 || s >= std::f64::consts::TAU * 0.97;
    }
    out
}

/// For each of `geom.circles`, whether its edges at that centre and radius
/// make a whole circle in this view (a hole, a boss) rather than an arc (a
/// rounded end, a fillet): judged from the angle their visible polylines
/// sweep. Without visible polylines a circle counts as whole.
pub fn whole_circles(geom: &ViewGeometry) -> Vec<bool> {
    let rs = rings(geom);
    geom.circles
        .iter()
        .map(|(id, _, _)| {
            rs.iter()
                .find(|g| g.ids.contains(id))
                .is_none_or(|g| g.full)
        })
        .collect()
}

/// Distinct values, each kept once (within `tol`), ascending.
fn distinct(mut v: Vec<f64>, tol: f64) -> Vec<f64> {
    v.sort_by(f64::total_cmp);
    v.dedup_by(|a, b| (*a - *b).abs() < tol);
    v
}

fn trim(v: f64) -> String {
    let s = format!("{v:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// Room (sheet mm) above, below, left and right of the box `sb` before the
/// edge of `area` or another view.
fn free_space(sb: [P2; 2], opts: &AutoDimOptions) -> [f64; 4] {
    const FAR: f64 = 1e6;
    let a = opts.area.unwrap_or([[-FAR, -FAR], [FAR, FAR]]);
    let mut room = [
        a[1][1] - sb[1][1],
        sb[0][1] - a[0][1],
        sb[0][0] - a[0][0],
        a[1][0] - sb[1][0],
    ];
    let across = |o: &[P2; 2], k: usize| o[0][k] < sb[1][k] + 5.0 && o[1][k] > sb[0][k] - 5.0;
    for o in &opts.obstacles {
        if across(o, 0) && o[0][1] >= sb[1][1] {
            room[0] = room[0].min(o[0][1] - sb[1][1]);
        }
        if across(o, 0) && o[1][1] <= sb[0][1] {
            room[1] = room[1].min(sb[0][1] - o[1][1]);
        }
        if across(o, 1) && o[1][0] <= sb[0][0] {
            room[2] = room[2].min(sb[0][0] - o[1][0]);
        }
        if across(o, 1) && o[0][0] >= sb[1][0] {
            room[3] = room[3].min(o[0][0] - sb[1][0]);
        }
    }
    room.map(|r| r.max(0.0))
}

/// A size label waiting for its place above (or below) the view.
struct Label {
    /// Sheet x of the circle centre the leader points at.
    cx: f64,
    width: f64,
    lines: usize,
    ann: Annotation,
}

/// Overall size, hole sizes (one per distinct size, counted by distinct
/// centres), hole callouts, one centre mark per hole and ordinate location
/// dimensions from the view's lower-left corner.
pub fn auto_dimension_with(
    view: &View,
    geom: &ViewGeometry,
    opts: &AutoDimOptions,
) -> Vec<Annotation> {
    let b = geom.bounds();
    let h = if opts.font_height > 0.0 {
        opts.font_height
    } else {
        lettering()
    };
    let sb = [view.to_sheet(b[0]), view.to_sheet(b[1])];
    let room = free_space(sb, opts);
    // Sizes go on the side the X locations leave free: (below, depth) of those.
    let mut ordinates: Option<(bool, f64)> = None;
    let vid = view.id.as_str();
    let point = |p: P2| GeomRef {
        view: vid.to_string(),
        target: GeomTarget::Point(p),
    };
    let edge = |id: &str| GeomRef {
        view: vid.to_string(),
        target: GeomTarget::Edge(id.to_string()),
    };
    let dim = |id: String, kind: DimKind, refs: Vec<GeomRef>, at: P2, prefix: String| Dimension {
        id,
        kind,
        refs,
        text_position: at,
        override_text: None,
        tolerance: Tolerance::None,
        precision: None,
        prefix,
        suffix: String::new(),
    };
    let times = match opts.standard {
        Standard::Iso => "×",
        Standard::Ansi => "X",
    };
    let all = rings(geom);
    let full: Vec<&Ring> = all.iter().filter(|g| g.full).collect();

    // Holes that get a callout: their rims need no plain diameter.
    let mut covered: Vec<P2> = Vec::new();
    for hg in &opts.holes {
        if !hg.centers.is_empty() {
            covered.extend(&hg.centers);
        } else if let Some((_, r)) = geom.circle(&hg.edge) {
            // Older servers send one centre per group: every rim of the
            // drill size is one of its holes.
            covered.extend(
                full.iter()
                    .filter(|g| (g.r - r).abs() < TOL)
                    .map(|g| g.centre),
            );
            covered.push(hg.center);
        } else {
            covered.push(hg.center);
        }
    }
    let is_covered = |c: P2| covered.iter().any(|k| close(*k, c));

    let mut out = Vec::new();
    let mut labels: Vec<Label> = Vec::new();
    for (k, hg) in opts.holes.iter().enumerate() {
        let lines = crate::render::hole_callout_lines(&hg.spec, hg.count, opts.standard);
        let width = lines.iter().map(|l| text_width(l, h)).fold(0.0, f64::max) + 2.0;
        labels.push(Label {
            cx: view.to_sheet(hg.center)[0],
            width,
            lines: lines.len(),
            ann: Annotation::HoleCallout(HoleCallout {
                id: format!("{vid}_auto_hc{k}"),
                view: vid.to_string(),
                edge: Some(hg.edge.clone()),
                hole: hg.spec.clone(),
                count: hg.count,
                position: [0.0, 0.0],
            }),
        });
    }

    // R8-A: thread notes, placed like callouts, with a leader to the thread.
    for (k, tn) in opts.thread_notes.iter().enumerate() {
        let at = view.to_sheet(tn.at);
        let note_text = format_thread_note(tn, opts.standard);
        labels.push(Label {
            cx: at[0],
            width: text_width(&note_text, h) + 2.0,
            lines: 1,
            ann: Annotation::Note(Note {
                id: format!("{vid}_auto_tn{k}"),
                text: note_text,
                position: [0.0, 0.0],
                leader: Some(vec![at]),
                height: None,
                attach: Some(Attach {
                    view: vid.to_string(),
                    target: GeomTarget::Point(tn.at),
                    offset: [0.0, 0.0],
                }),
            }),
        });
    }

    let outline = full.iter().any(|g| {
        (2.0 * g.r - (b[1][0] - b[0][0])).abs() < TOL
            && (2.0 * g.r - (b[1][1] - b[0][1])).abs() < TOL
    });
    let centres: Vec<P2> = full.iter().fold(Vec::new(), |mut acc, g| {
        if !acc.iter().any(|c| close(*c, g.centre)) {
            acc.push(g.centre);
        }
        acc
    });

    // Holes on a pitch circle are located by its diameter and angles, not ordinates.
    let pitch = if opts.callouts_only {
        Vec::new()
    } else {
        let holes: Vec<(P2, f64)> = centres
            .iter()
            .filter_map(|c| {
                full.iter()
                    .filter(|g| close(g.centre, *c))
                    .map(|g| g.r)
                    .min_by(f64::total_cmp)
                    .map(|r| (*c, r))
            })
            .collect();
        crate::boltcircle::find(&holes, &centres, outline)
    };
    let on_pitch = |c: P2| {
        pitch
            .iter()
            .any(|pc| pc.members.iter().any(|m| close(*m, c)))
    };

    if !opts.callouts_only {
        // Sizes: one label per distinct radius, counted by distinct centres.
        // Concentric end-on groups with > 4 circles are capped to outermost,
        // innermost and up to two major intermediate steps.
        let uncovered_full: Vec<&Ring> = full
            .iter()
            .copied()
            .filter(|g| !is_covered(g.centre))
            .collect();
        let kept_full = filter_concentric(&uncovered_full);
        let arcs: Vec<&Ring> = all.iter().filter(|g| !g.full).collect();
        for (diameter, rs) in [(true, &kept_full), (false, &arcs)] {
            let mut sizes: Vec<(f64, P2, &str, Vec<P2>)> = Vec::new();
            for g in rs.iter() {
                match sizes.iter_mut().find(|e| (e.0 - g.r).abs() < TOL) {
                    Some(e) => {
                        if !e.3.iter().any(|c| close(*c, g.centre)) {
                            e.3.push(g.centre);
                        }
                    }
                    None => sizes.push((g.r, g.centre, &g.ids[0], vec![g.centre])),
                }
            }
            for (k, (r, c, id, cs)) in sizes.iter().enumerate() {
                let n = cs.len();
                let prefix = if n > 1 {
                    format!("{n}{times} ")
                } else {
                    String::new()
                };
                let value = if diameter { 2.0 * r } else { *r };
                let text = format!(
                    "{prefix}{}{}",
                    if diameter { "⌀" } else { "R" },
                    trim(value)
                );
                let tag = if diameter { "dia" } else { "rad" };
                labels.push(Label {
                    cx: view.to_sheet(*c)[0],
                    width: text_width(&text, h) + 4.0,
                    lines: 1,
                    ann: Annotation::Dimension(dim(
                        format!("{vid}_auto_{tag}{k}"),
                        if diameter {
                            DimKind::Diameter
                        } else {
                            DimKind::Radius
                        },
                        vec![edge(id)],
                        [0.0, 0.0],
                        prefix,
                    )),
                });
            }
        }

        // Locations: ordinates from the lower-left corner to each distinct
        // hole centre, ending at the far extent (so they carry the overall
        // size too). A round part is located by its own diameter instead.
        let interior: Vec<P2> = centres
            .iter()
            .copied()
            .chain(pitch.iter().map(|pc| pc.center))
            .filter(|c| !on_pitch(*c))
            .fold(Vec::new(), |mut acc: Vec<P2>, c| {
                if !acc.iter().any(|k| close(*k, c)) {
                    acc.push(c);
                }
                acc
            })
            .into_iter()
            .filter(|c| c[0] > b[0][0] + TOL && c[1] > b[0][1] + TOL)
            .collect();
        let located = !outline && !interior.is_empty();
        if located {
            // Half a printed digit (in model mm: ordinates print model size).
            let same = (0.5 * 10f64.powi(-i32::from(opts.precision))).max(TOL);
            let xs = distinct(
                interior.iter().map(|c| c[0]).chain([b[1][0]]).collect(),
                same,
            );
            let ys = distinct(
                interior.iter().map(|c| c[1]).chain([b[1][1]]).collect(),
                same,
            );
            let at = |x: f64, axis: usize| {
                interior
                    .iter()
                    .copied()
                    .find(|c| (c[axis] - x).abs() < TOL)
                    .unwrap_or(if axis == 0 {
                        [x, b[0][1]]
                    } else {
                        [b[0][0], x]
                    })
            };
            // The values read along their leaders, so each side needs room for the longest.
            let longest = |vs: &[f64], o: f64| {
                vs.iter()
                    .map(|v| text_width(&trim(v - o), h))
                    .fold(0.0, f64::max)
                    + 8.0
            };
            let need_x = longest(&xs, b[0][0]);
            let need_y = longest(&ys, b[0][1]);
            let ordinates_below = room[1] >= need_x || room[1] >= room[0];
            ordinates = Some((ordinates_below, need_x));
            let left = room[2] >= need_y || room[2] >= room[3];
            out.push(Annotation::Dimension(dim(
                format!("{vid}_auto_ordx"),
                DimKind::Ordinate {
                    origin: point(b[0]),
                    vertical: false,
                },
                xs.iter().map(|x| point(at(*x, 0))).collect(),
                if ordinates_below {
                    [sb[0][0], sb[0][1] - 6.0]
                } else {
                    [sb[0][0], sb[1][1] + 6.0]
                },
                String::new(),
            )));
            out.push(Annotation::Dimension(dim(
                format!("{vid}_auto_ordy"),
                DimKind::Ordinate {
                    origin: point(b[0]),
                    vertical: true,
                },
                ys.iter().map(|y| point(at(*y, 1))).collect(),
                if left {
                    [sb[0][0] - 6.0, sb[0][1]]
                } else {
                    [sb[1][0] + 6.0, sb[0][1]]
                },
                String::new(),
            )));
        } else if !outline {
            if b[1][0] - b[0][0] > 1e-9 {
                out.push(Annotation::Dimension(dim(
                    format!("{vid}_auto_width"),
                    DimKind::Linear {
                        orientation: LinearOrientation::Horizontal,
                    },
                    vec![point(b[0]), point([b[1][0], b[0][1]])],
                    [(sb[0][0] + sb[1][0]) / 2.0, sb[0][1] - 12.0],
                    String::new(),
                )));
            }
            if b[1][1] - b[0][1] > 1e-9 {
                out.push(Annotation::Dimension(dim(
                    format!("{vid}_auto_height"),
                    DimKind::Linear {
                        orientation: LinearOrientation::Vertical,
                    },
                    vec![point(b[0]), point([b[0][0], b[1][1]])],
                    [sb[0][0] - 12.0, (sb[0][1] + sb[1][1]) / 2.0],
                    String::new(),
                )));
            }
        }

        bolt_circles(&mut out, &mut labels, view, &pitch, h, times);

        // One centre mark per hole, on its largest rim so the cross reaches past
        // it; holes on a pitch circle have its centre lines instead.
        for (k, c) in centres.iter().enumerate() {
            if on_pitch(*c) {
                continue;
            }
            let Some(g) = full
                .iter()
                .filter(|g| close(g.centre, *c))
                .max_by(|a, b| a.r.total_cmp(&b.r))
            else {
                continue;
            };
            out.push(Annotation::CenterMark(CenterMark {
                id: format!("{vid}_auto_cm{k}"),
                view: vid.to_string(),
                circle: g.ids[0].clone(),
            }));
        }
    }

    place_labels(&mut labels, sb, h, ordinates, room);
    out.extend(labels.into_iter().map(|l| l.ann));
    out
}

/// Per pitch circle: its centre lines, the pitch diameter (a size label) and
/// the angular locations: "6× 60°" for an equal pattern, one angle per gap
/// otherwise, and the first hole's angle from the horizontal when it is off
/// the axes.
fn bolt_circles(
    out: &mut Vec<Annotation>,
    labels: &mut Vec<Label>,
    view: &View,
    pitch: &[crate::boltcircle::PitchCircle],
    h: f64,
    times: &str,
) {
    let vid = view.id.as_str();
    let point = |p: P2| GeomRef {
        view: vid.to_string(),
        target: GeomTarget::Point(p),
    };
    let s = view.effective_scale();
    for (k, pc) in pitch.iter().enumerate() {
        out.push(Annotation::BoltCircle(BoltCircle {
            id: format!("{vid}_auto_bc{k}"),
            view: vid.to_string(),
            center: pc.center,
            holes: pc.members.clone(),
        }));
        let text = format!("⌀{}", trim(2.0 * pc.radius));
        labels.push(Label {
            cx: view.to_sheet(pc.center)[0],
            width: text_width(&text, h) + 4.0,
            lines: 1,
            ann: Annotation::Dimension(Dimension {
                id: format!("{vid}_auto_pcd{k}"),
                kind: DimKind::Diameter,
                refs: vec![point(pc.center), point(pc.members[0])],
                text_position: [0.0, 0.0],
                override_text: None,
                tolerance: Tolerance::None,
                precision: None,
                prefix: String::new(),
                suffix: String::new(),
            }),
        });
        let c = view.to_sheet(pc.center);
        let reach = pc.radius * s + 1.5 * h;
        let angle = |id: String, a: P2, b: P2, prefix: String| {
            let ua = crate::geom::norm_or(crate::geom::sub(a, pc.center), [1.0, 0.0]);
            let ub = crate::geom::norm_or(crate::geom::sub(b, pc.center), [0.0, 1.0]);
            let bis = crate::geom::norm_or(crate::geom::add(ua, ub), crate::geom::perp(ua));
            Annotation::Dimension(Dimension {
                id,
                kind: DimKind::Angle,
                refs: vec![point(pc.center), point(a), point(b)],
                text_position: crate::geom::add(c, crate::geom::mul(bis, reach)),
                override_text: None,
                tolerance: Tolerance::None,
                precision: None,
                prefix,
                suffix: String::new(),
            })
        };
        let n = pc.members.len();
        let m = &pc.members;
        if pc.equal {
            let count = if pc.full { n } else { n - 1 };
            out.push(angle(
                format!("{vid}_auto_bca{k}"),
                m[0],
                m[1],
                format!("{count}{times} "),
            ));
        } else {
            for i in 0..n - 1 {
                out.push(angle(
                    format!("{vid}_auto_bca{k}_{i}"),
                    m[i],
                    m[i + 1],
                    String::new(),
                ));
            }
        }
        let a0 = pc.angle_of(m[0]);
        if (a0 / 90.0 - (a0 / 90.0).round()).abs() * 90.0 > 0.05 {
            // From the nearer horizontal: the angle reads under 90°.
            let left = a0 > 90.0 && a0 < 270.0;
            let axis = [
                pc.center[0] + if left { -pc.radius } else { pc.radius },
                pc.center[1],
            ];
            out.push(angle(
                format!("{vid}_auto_bcr{k}"),
                axis,
                m[0],
                String::new(),
            ));
        }
    }
}

/// Rows of labels above (or below) the view's outline, in the room there:
/// each label starts just right of its circle's centre (its leader then runs
/// onto the rim and the text reads to the right), in the row nearest the
/// view where it clears its neighbours.
fn place_labels(
    labels: &mut [Label],
    sb: [P2; 2],
    h: f64,
    ordinates: Option<(bool, f64)>,
    room: [f64; 4],
) {
    const MAX_ROWS: usize = 6;
    if labels.is_empty() {
        return;
    }
    labels.sort_by(|a, b| a.cx.total_cmp(&b.cx));
    let lines = labels.iter().map(|l| l.lines).max().unwrap_or(1);
    // Callout lines run down from the shoulder: room under it for them, and above it for one line.
    let under = (1.6 * h * (lines as f64 - 1.0) + 0.3 * h).max(0.5 * h);
    let over = 1.4 * h;
    let row_h = under + over + 2.5;
    // Opposite the X ordinates when a row fits there, else beyond them.
    let (above, gap) = match ordinates {
        Some((below, _)) if room[usize::from(!below)] >= row_h + 4.0 => (below, 4.0),
        Some((below, depth)) => (!below, depth + 2.0),
        None => (room[0] >= row_h + 4.0 || room[0] >= room[1], 4.0),
    };
    let space = if above { room[0] } else { room[1] } - gap;
    let rows = ((space / row_h).floor() as usize).clamp(1, MAX_ROWS);
    let right = sb[1][0] + room[3].min(60.0);
    let mut cursor = vec![f64::MIN; rows];
    for l in labels.iter_mut() {
        let start = l.cx + 1.5;
        let row = (0..rows)
            .find(|&r| start.max(cursor[r]) + l.width <= right)
            .unwrap_or_else(|| {
                (0..rows)
                    .min_by(|a, b| cursor[*a].total_cmp(&cursor[*b]))
                    .unwrap_or(0)
            });
        let x = start.max(cursor[row]);
        cursor[row] = x + l.width + 3.0;
        let k = row as f64;
        let at = if above {
            [x, sb[1][1] + gap + under + k * row_h]
        } else {
            [x, sb[0][1] - gap - over - k * row_h]
        };
        match &mut l.ann {
            Annotation::Dimension(d) => d.text_position = at,
            Annotation::HoleCallout(c) => c.position = at,
            // A note's position is the top-left of its text (the renderer
            // starts its leader at the text's near side).
            Annotation::Note(n) => {
                let pos = [at[0], at[1] + h];
                n.position = pos;
                if let Some(attach) = &mut n.attach {
                    if let Some(lead) = n.leader.as_ref().and_then(|l| l.first()) {
                        attach.offset = [pos[0] - lead[0], pos[1] - lead[1]];
                    }
                }
            }
            _ => {}
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::TAU;

    fn ring(c: P2, r: f64, from: f64, to: f64) -> Vec<P2> {
        (0..=36)
            .map(|i| {
                let t = from + (to - from) * i as f64 / 36.0;
                [c[0] + r * t.cos(), c[1] + r * t.sin()]
            })
            .collect()
    }

    /// A 120 × 80 plate: a ⌀60 bore and four ⌀6.5 holes, each seen as its
    /// top and bottom rim; the bore's rims are also split at the seam.
    fn plate() -> (View, ViewGeometry) {
        let mut g = ViewGeometry {
            visible: vec![vec![
                [0.0, 0.0],
                [120.0, 0.0],
                [120.0, 80.0],
                [0.0, 80.0],
                [0.0, 0.0],
            ]],
            ..ViewGeometry::default()
        };
        for (i, half) in ["a", "b"].iter().enumerate() {
            let from = i as f64 * TAU / 2.0;
            for rim in ["top", "bot"] {
                let id = format!("bore_{rim}_{half}");
                g.circles.push((id.clone(), [60.0, 40.0], 30.0));
                if rim == "top" {
                    g.edges
                        .push((id, ring([60.0, 40.0], 30.0, from, from + TAU / 2.0)));
                }
            }
        }
        for (k, c) in [[10.0, 10.0], [110.0, 10.0], [10.0, 70.0], [110.0, 70.0]]
            .iter()
            .enumerate()
        {
            for rim in ["top", "bot"] {
                let id = format!("h{k}_{rim}");
                g.circles.push((id.clone(), *c, 3.25));
                if rim == "top" {
                    g.edges.push((id, ring(*c, 3.25, 0.0, TAU)));
                }
            }
        }
        let v = View::new(
            "v_front",
            ViewKind::Base {
                source: SourceRef {
                    document: "d".into(),
                    tab: "t".into(),
                    part: None,
                    configuration: None,
                    version: None,
                    flat: false,
                    display_state: None,
                },
                orientation: Orientation::Front,
            },
            [200.0, 150.0],
            1.0,
        );
        (v, g)
    }

    fn texts(anns: &[Annotation], kind: fn(&DimKind) -> bool) -> Vec<(String, usize)> {
        anns.iter()
            .filter_map(|a| match a {
                Annotation::Dimension(d) if kind(&d.kind) => Some((d.prefix.clone(), d.refs.len())),
                _ => None,
            })
            .collect()
    }

    #[test]
    fn counts_distinct_holes_not_edges() {
        let (v, g) = plate();
        let anns = auto_dimension_with(&v, &g, &AutoDimOptions::default());
        let dias: Vec<_> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::Dimension(d) if d.kind == DimKind::Diameter => {
                    let (_, r) = g.circle(match &d.refs[0].target {
                        GeomTarget::Edge(e) => e,
                        _ => unreachable!(),
                    })?;
                    Some(format!("{}⌀{}", d.prefix, trim(2.0 * r)))
                }
                _ => None,
            })
            .collect();
        assert_eq!(dias.len(), 2, "{dias:?}");
        assert!(dias.contains(&"⌀60".to_string()), "{dias:?}");
        assert!(dias.contains(&"4× ⌀6.5".to_string()), "{dias:?}");
        let marks = anns
            .iter()
            .filter(|a| matches!(a, Annotation::CenterMark(_)))
            .count();
        assert_eq!(marks, 5, "one centre mark per hole");
    }

    #[test]
    fn locates_holes_with_ordinates_outside_the_view() {
        let (v, g) = plate();
        let anns = auto_dimension_with(&v, &g, &AutoDimOptions::default());
        let ords: Vec<&Dimension> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::Dimension(d) if matches!(d.kind, DimKind::Ordinate { .. }) => Some(d),
                _ => None,
            })
            .collect();
        assert_eq!(ords.len(), 2);
        let values = |d: &Dimension, axis: usize| -> Vec<f64> {
            d.refs
                .iter()
                .map(|r| match r.target {
                    GeomTarget::Point(p) => p[axis],
                    _ => f64::NAN,
                })
                .collect()
        };
        let (x, y) = if matches!(
            ords[0].kind,
            DimKind::Ordinate {
                vertical: false,
                ..
            }
        ) {
            (ords[0], ords[1])
        } else {
            (ords[1], ords[0])
        };
        // One per distinct x / y of the hole centres, then the far extent.
        assert_eq!(values(x, 0), vec![10.0, 60.0, 110.0, 120.0]);
        assert_eq!(values(y, 1), vec![10.0, 40.0, 70.0, 80.0]);
        // Text below and left of the outline (sheet: view at 200,150; outline 200..320 × 150..230).
        assert!(x.text_position[1] < 150.0, "{:?}", x.text_position);
        assert!(y.text_position[0] < 200.0, "{:?}", y.text_position);
        // The ordinates carry the overall size: no separate width/height.
        assert!(!anns.iter().any(|a| a.id().ends_with("_auto_width")));
        // Size labels sit above the outline and do not overlap each other.
        let mut boxes: Vec<(f64, f64, f64)> = Vec::new();
        for a in &anns {
            if let Annotation::Dimension(d) = a {
                if d.kind == DimKind::Diameter {
                    assert!(d.text_position[1] > 230.0, "{:?}", d.text_position);
                    boxes.push((d.text_position[0], d.text_position[1], 20.0));
                }
            }
        }
        for (i, a) in boxes.iter().enumerate() {
            for b in &boxes[i + 1..] {
                assert!(
                    (a.1 - b.1).abs() > 1.0 || (a.0 - b.0).abs() > 10.0,
                    "{a:?} {b:?}"
                );
            }
        }
    }

    #[test]
    fn labels_and_ordinates_use_the_free_side() {
        // Another view 10 mm below the plate (200..320 × 150..230), the frame 70 mm above it.
        let (v, g) = plate();
        let opts = AutoDimOptions {
            area: Some([[20.0, 20.0], [400.0, 300.0]]),
            obstacles: vec![[[200.0, 100.0], [320.0, 140.0]]],
            ..AutoDimOptions::default()
        };
        let anns = auto_dimension_with(&v, &g, &opts);
        let pos = |id: &str| match anns.iter().find(|a| a.id().ends_with(id)) {
            Some(Annotation::Dimension(d)) => d.text_position,
            _ => panic!("{id}"),
        };
        // No room for the X ordinates below: they go above, and the sizes beyond them.
        assert!(pos("_auto_ordx")[1] > 230.0);
        let ord_top = pos("_auto_ordx")[1];
        for a in &anns {
            if let Annotation::Dimension(d) = a {
                if d.kind == DimKind::Diameter {
                    assert!(d.text_position[1] > ord_top + 5.0, "{:?}", d.text_position);
                    assert!(
                        d.text_position[1] < 300.0,
                        "inside the frame: {:?}",
                        d.text_position
                    );
                }
            }
        }
        // With room below (no neighbour), ordinates below and sizes above, as before.
        let open = auto_dimension_with(
            &v,
            &g,
            &AutoDimOptions {
                obstacles: vec![],
                ..opts
            },
        );
        let below = open.iter().find_map(|a| match a {
            Annotation::Dimension(d) if d.id.ends_with("_auto_ordx") => Some(d.text_position[1]),
            _ => None,
        });
        assert!(below.is_some_and(|y| y < 150.0));
    }

    #[test]
    fn arcs_get_a_radius_and_no_location() {
        // A 100 × 60 plate with a rounded right end (R30, top and bottom rims, half visible).
        let mut g = ViewGeometry {
            visible: vec![
                vec![[0.0, 0.0], [70.0, 0.0]],
                vec![[0.0, 60.0], [70.0, 60.0]],
                vec![[0.0, 0.0], [0.0, 60.0]],
            ],
            ..ViewGeometry::default()
        };
        let arc = ring([70.0, 30.0], 30.0, -TAU / 4.0, TAU / 4.0);
        g.visible.push(arc.clone());
        g.circles.push(("end_top".into(), [70.0, 30.0], 30.0));
        g.circles.push(("end_bot".into(), [70.0, 30.0], 30.0));
        g.edges.push(("end_top".into(), arc));
        let (v, _) = plate();
        let anns = auto_dimension_with(&v, &g, &AutoDimOptions::default());
        assert_eq!(
            texts(&anns, |k| *k == DimKind::Radius),
            vec![(String::new(), 1)]
        );
        assert!(texts(&anns, |k| *k == DimKind::Diameter).is_empty());
        assert!(!anns.iter().any(|a| matches!(a, Annotation::CenterMark(_))));
        assert!(anns.iter().any(|a| a.id().ends_with("_auto_width")));
    }

    #[test]
    fn thread_notes_get_a_leader_to_the_thread() {
        let (v, g) = plate();
        let opts = AutoDimOptions {
            thread_notes: vec![
                ThreadNote {
                    text: "M8x1-6g ↧ 12".into(),
                    at: [60.0, 40.0],
                    internal: None,
                },
                ThreadNote {
                    text: "M8x1-6H ↧ 12".into(),
                    at: [10.0, 10.0],
                    internal: None,
                },
            ],
            ..AutoDimOptions::default()
        };
        let anns = auto_dimension_with(&v, &g, &opts);
        // External male thread (6g) strips hole-depth `↧` and formats as `× 12`.
        let note = anns
            .iter()
            .find_map(|a| match a {
                Annotation::Note(n) if n.id.ends_with("_auto_tn0") => Some(n),
                _ => None,
            })
            .expect("external thread note");
        assert_eq!(note.text, "M8x1-6g × 12");
        assert!(!note.text.contains('↧'));
        // Internal tapped hole (6H) keeps `↧ 12`.
        let internal_note = anns
            .iter()
            .find_map(|a| match a {
                Annotation::Note(n) if n.id.ends_with("_auto_tn1") => Some(n),
                _ => None,
            })
            .expect("internal thread note");
        assert_eq!(internal_note.text, "M8x1-6H ↧ 12");
        let target = note
            .leader
            .as_ref()
            .and_then(|l| l.last())
            .copied()
            .unwrap();
        assert!(note.id.ends_with("_auto_tn0"));
        // The leader ends on the thread (the view's point, on the sheet), the text sits outside the outline.
        assert!(
            (target[0] - v.to_sheet([60.0, 40.0])[0]).abs() < 1e-9
                && (target[1] - v.to_sheet([60.0, 40.0])[1]).abs() < 1e-9
        );
        assert!(note.position != [0.0, 0.0]);
        let att = note
            .attach
            .as_ref()
            .expect("thread note must be attached to parent view");
        assert_eq!(att.view, v.id);
        assert_eq!(att.target, GeomTarget::Point([60.0, 40.0]));
        assert!(
            (target[0] + att.offset[0] - note.position[0]).abs() < 1e-9
                && (target[1] + att.offset[1] - note.position[1]).abs() < 1e-9
        );
    }

    #[test]
    fn hole_features_get_callouts_instead_of_diameters() {
        let (v, g) = plate();
        let spec: HoleSpec = serde_json::from_value(serde_json::json!({
            "standard": "iso", "size": "M3", "kind": "clearance", "fit": "normal",
            "depth": null, "through": true, "diameter": 3.4,
            "cbore": { "diameter": 6.5, "depth": 3.0 }, "csink": null,
        }))
        .unwrap();
        let opts = AutoDimOptions {
            holes: vec![HoleGroup {
                feature: "hole1".into(),
                spec,
                count: 4,
                edge: "h0_top".into(),
                center: [10.0, 10.0],
                centers: vec![[10.0, 10.0], [110.0, 10.0], [10.0, 70.0], [110.0, 70.0]],
            }],
            ..AutoDimOptions::default()
        };
        let anns = auto_dimension_with(&v, &g, &opts);
        let callouts: Vec<&HoleCallout> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::HoleCallout(c) => Some(c),
                _ => None,
            })
            .collect();
        assert_eq!(callouts.len(), 1);
        assert_eq!(callouts[0].count, 4);
        assert!(callouts[0].position[1] > 230.0, "above the outline");
        let lines = crate::render::hole_callout_lines(&callouts[0].hole, 4, Standard::Iso);
        assert_eq!(lines, vec!["4× ⌀3.4 THRU", "⌴ ⌀6.5 ↧ 3"]);
        let ansi = crate::render::hole_callout_lines(&callouts[0].hole, 4, Standard::Ansi);
        assert_eq!(ansi, vec!["4X ⌀3.4 THRU", "⌴ ⌀6.5 ↧ 3"]);
        // The callout replaces "4× ⌀6.5"; the bore keeps its diameter.
        let dias = texts(&anns, |k| *k == DimKind::Diameter);
        assert_eq!(dias, vec![(String::new(), 1)]);
        // Locations and centre marks still cover every hole.
        assert_eq!(
            anns.iter()
                .filter(|a| matches!(a, Annotation::CenterMark(_)))
                .count(),
            5
        );
        let only = auto_dimension_with(
            &v,
            &g,
            &AutoDimOptions {
                callouts_only: true,
                ..opts
            },
        );
        assert_eq!(only.len(), 1);
    }

    #[test]
    fn round_part_seen_end_on_has_no_ordinates() {
        let mut g = ViewGeometry::default();
        g.circles.push(("rim".into(), [0.0, 0.0], 30.0));
        g.circles.push(("bore".into(), [0.0, 0.0], 5.0));
        g.visible.push(ring([0.0, 0.0], 30.0, 0.0, TAU));
        let (v, _) = plate();
        let anns = auto_dimension_with(&v, &g, &AutoDimOptions::default());
        assert_eq!(texts(&anns, |k| *k == DimKind::Diameter).len(), 2);
        assert!(texts(&anns, |k| matches!(k, DimKind::Ordinate { .. })).is_empty());
        assert!(!anns.iter().any(|a| a.id().ends_with("_auto_width")));
        assert_eq!(
            anns.iter()
                .filter(|a| matches!(a, Annotation::CenterMark(_)))
                .count(),
            1
        );
    }

    #[test]
    fn flange_holes_get_a_bolt_circle_and_angles() {
        // ⌀100 flange, ⌀24 bore, six ⌀6.6 holes on a ⌀70 pitch circle from 30°.
        let mut g = ViewGeometry::default();
        g.circles.push(("rim".into(), [0.0, 0.0], 50.0));
        g.visible.push(ring([0.0, 0.0], 50.0, 0.0, TAU));
        g.circles.push(("bore".into(), [0.0, 0.0], 12.0));
        for k in 0..6 {
            let a = (30.0 + 60.0 * k as f64).to_radians();
            let c = [35.0 * a.cos(), 35.0 * a.sin()];
            for rim in ["top", "bot"] {
                g.circles.push((format!("h{k}_{rim}"), c, 3.3));
            }
        }
        let (v, _) = plate();
        let anns = auto_dimension_with(&v, &g, &AutoDimOptions::default());
        let bc: Vec<&BoltCircle> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::BoltCircle(b) => Some(b),
                _ => None,
            })
            .collect();
        assert_eq!(bc.len(), 1);
        assert_eq!(bc[0].holes.len(), 6);
        // Pitch diameter from the centre and a hole; angles from the centre.
        let pcd = anns.iter().find(|a| a.id().ends_with("_auto_pcd0"));
        assert!(
            matches!(pcd, Some(Annotation::Dimension(d)) if d.kind == DimKind::Diameter && d.refs.len() == 2)
        );
        let angles: Vec<&Dimension> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::Dimension(d) if d.kind == DimKind::Angle => Some(d),
                _ => None,
            })
            .collect();
        assert_eq!(angles.len(), 2, "6× 60° and 30° from the horizontal");
        assert!(angles.iter().any(|d| d.prefix == "6× "));
        // No ordinates for the holes, no plain "6× ⌀6.6" counted twice, and centre marks only on the bore.
        assert!(texts(&anns, |k| matches!(k, DimKind::Ordinate { .. })).is_empty());
        assert_eq!(
            anns.iter()
                .filter(|a| matches!(a, Annotation::CenterMark(_)))
                .count(),
            1
        );
        // Rendered: "⌀70" and "6× 60°" on the sheet.
        let mut sheet = Sheet::new("s", SheetSize::A3, Projection::FirstAngle);
        sheet.views.push(v.clone());
        sheet.annotations = anns;
        let d = Drawing {
            sheets: vec![sheet],
            ..Drawing::default()
        };
        let geoms = std::collections::HashMap::from([(v.id.clone(), g)]);
        let dl = crate::render_sheet(&d, "s", &geoms, &Default::default()).unwrap();
        let t: Vec<&str> = dl.texts().collect();
        assert!(t.contains(&"⌀70"), "{t:?}");
        assert!(t.iter().any(|x| x.starts_with("6× 60")), "{t:?}");
        assert!(t.iter().any(|x| x.starts_with("30")), "{t:?}");
        assert!(dl.warnings.is_empty(), "{:?}", dl.warnings);
    }

    #[test]
    fn concentric_revolved_end_view_caps_diameters_and_formats_external_threads() {
        // Revolved end view (e.g. Spark Plug top view) with 15 concentric circles.
        let radii = [
            1.0, 1.3, 2.0, 2.4, 3.5, 4.0, 4.3, 5.5, 6.0, 6.4, 7.5, 8.2, 9.0, 9.6, 10.0,
        ];
        let mut g = ViewGeometry::default();
        for (i, &r) in radii.iter().enumerate() {
            let id = format!("c{i}");
            g.circles.push((id.clone(), [0.0, 0.0], r));
            let pl = ring([0.0, 0.0], r, 0.0, TAU);
            g.visible.push(pl.clone());
            g.edges.push((id, pl));
        }
        let (v, _) = plate();
        let opts = AutoDimOptions {
            thread_notes: vec![
                ThreadNote {
                    text: "M14x1.5-6g ↧ 21.5".into(),
                    at: [7.0, 0.0],
                    internal: None,
                },
                ThreadNote {
                    text: "M6x1-6H ↧ 10".into(),
                    at: [3.0, 0.0],
                    internal: None,
                },
                ThreadNote {
                    text: "G1/4 ↧ 15".into(),
                    at: [5.0, 0.0],
                    internal: Some(false),
                },
            ],
            ..AutoDimOptions::default()
        };
        let anns = auto_dimension_with(&v, &g, &opts);
        let dia_radii: Vec<f64> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::Dimension(d) if d.kind == DimKind::Diameter => {
                    let GeomTarget::Edge(id) = &d.refs[0].target else {
                        return None;
                    };
                    g.circle(id).map(|(_, r)| r)
                }
                _ => None,
            })
            .collect();
        assert!(
            dia_radii.len() <= 4,
            "expected <= 4 concentric diameters, got {}: {dia_radii:?}",
            dia_radii.len()
        );
        assert!(
            dia_radii.contains(&1.0),
            "innermost bore kept: {dia_radii:?}"
        );
        assert!(
            dia_radii.contains(&10.0),
            "outermost OD kept: {dia_radii:?}"
        );

        let note_texts: Vec<&str> = anns
            .iter()
            .filter_map(|a| match a {
                Annotation::Note(n) => Some(n.text.as_str()),
                _ => None,
            })
            .collect();
        assert!(
            note_texts.contains(&"M14x1.5-6g × 21.5"),
            "external metric thread must not use ↧: {note_texts:?}"
        );
        assert!(
            note_texts.contains(&"M6x1-6H ↧ 10"),
            "internal tapped thread keeps ↧: {note_texts:?}"
        );
        assert!(
            note_texts.contains(&"G1/4 × 15"),
            "explicit external thread must not use ↧: {note_texts:?}"
        );
        // ANSI external Unified thread uses `X`, internal `2B` keeps `↧`.
        assert_eq!(
            format_thread_note(
                &ThreadNote {
                    text: "1/4-20 UNC-2A ↧ 12".into(),
                    at: [0.0, 0.0],
                    internal: None,
                },
                Standard::Ansi
            ),
            "1/4-20 UNC-2A X 12"
        );
        assert_eq!(
            format_thread_note(
                &ThreadNote {
                    text: "1/4-20 UNC-2B ↧ 12".into(),
                    at: [0.0, 0.0],
                    internal: None,
                },
                Standard::Ansi
            ),
            "1/4-20 UNC-2B ↧ 12"
        );
    }
}
