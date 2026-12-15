//! Hole wizard (R8-A): the Hole feature's geometry. The rules (sizes, heads,
//! thread depth, classes, callouts) are `gc_core::standards::hole::resolve`,
//! shared with the dialog's preview (WASM) and the MCP tools; this module
//! turns a resolved hole into cutting tools at each location, works out
//! up-to depths and hole series along the axis, checks for breakout, and
//! registers a thread for every tapped hole (cosmetic, modeled or simplified:
//! regen/thread_model.rs).

use super::{
    add, dot, norm, occ, perr, propagate, scale, sub, BodyKind, HoleInfo, Params, Regen,
    ThreadMark, R,
};
use crate::params::{parse_ref, Ref};
use gc_core::standards::hole::{cone_height, Head, HoleRequest, ResolvedHole};
use gc_core::standards::{self, trim};
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, Frame, Shape, TopoKind};

/// Start a hair above the face so coplanar booleans are clean.
const EPS: f64 = 1e-3;

fn length_if(p: &Params<'_>, on: bool, key: &str) -> R<Option<f64>> {
    if on {
        p.length_opt(key).map_err(perr)
    } else {
        Ok(None)
    }
}

/// The Hole feature's parameters, evaluated. Only fields that are in use are
/// evaluated, so a stale hidden expression cannot fail the hole.
pub(crate) fn request(p: &Params<'_>) -> R<HoleRequest> {
    let kind = p.choice("type").to_string();
    let style = p.choice("style").to_string();
    let end = p.choice("end").to_string();
    let standard = p.choice("standard").to_string();
    let tapped = matches!(kind.as_str(), "tapped" | "tapered_tapped");
    let blind = end == "blind";
    let mut class = p.text("thread_class").trim().to_string();
    // Before R8 the class was never read and defaulted to 6H for every
    // standard: an inch or pipe hole that still says 6H takes its own default.
    if class == "6H" && standard != "iso" {
        class.clear();
    }
    Ok(HoleRequest {
        diameter: if kind == "drilled" {
            Some(p.length("diameter").map_err(perr)?)
        } else {
            None
        },
        depth: if blind {
            Some(p.length("depth").map_err(perr)?)
        } else {
            None
        },
        thread_depth: length_if(p, tapped, "thread_depth")?,
        thread_through: p.bool("thread_through"),
        thread_class: class,
        hand: p.choice("hand").to_string(),
        thread_relief: tapped && p.bool("thread_relief"),
        tap: p.choice("tap").to_string(),
        bottom: p.choice("bottom").to_string(),
        tip_angle: if blind {
            p.angle("tip_angle").map_err(perr)?
        } else {
            0.0
        },
        taper_bore: p.choice("taper_bore").to_string(),
        cbore_diameter: length_if(p, style == "counterbore", "cbore_diameter")?,
        cbore_depth: length_if(p, style == "counterbore", "cbore_depth")?,
        csink_diameter: length_if(p, style == "countersink", "csink_diameter")?,
        csink_angle: if style == "countersink" {
            p.angle_opt("csink_angle").map_err(perr)?
        } else {
            None
        },
        spotface_diameter: length_if(p, style == "spotface", "spotface_diameter")?,
        spotface_depth: length_if(p, style == "spotface", "spotface_depth")?,
        cdrill_diameter: length_if(p, style == "counterdrill", "cdrill_diameter")?,
        cdrill_depth: length_if(p, style == "counterdrill", "cdrill_depth")?,
        cdrill_angle: if style == "counterdrill" {
            p.angle_opt("cdrill_angle").map_err(perr)?
        } else {
            None
        },
        standard,
        size: p.text("size").to_string(),
        fit: p.choice("fit").to_string(),
        fastener: p.choice("fastener").to_string(),
        kind,
        style,
        end,
    })
}

/// A tapped wall to mark: the face-name prefix, the thread length on it, the thread.
type TappedWall = (String, f64, standards::ThreadSpec);

/// One cut: a tool for one body (or every body), and the hole it records.
struct Cut {
    tool: Shape,
    names: Vec<String>,
    scope: Vec<String>,
    info: HoleInfo,
    /// The tapped wall to mark: (label prefix, thread length along it).
    thread: Option<TappedWall>,
    location: usize,
}

impl Regen {
    pub(super) fn hole(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let first_hole = self.holes.len();
        let first_mark = self.thread_marks.len();
        let req = request(p)?;
        let end = req.end.clone();
        // Everything the tables can tell before geometry, exactly as the
        // dialog and add_hole report it.
        let pre =
            standards::resolve(&req, req.depth, end == "through_all").map_err(|e| e.message)?;
        let mut warnings: Vec<String> = Vec::new();
        let series = p.bool("series");
        let flip = p.bool("flip");
        let surface_axis = p.choice("axis") == "surface";
        // Angled entry: an explicit axis, pointed into the material.
        let angled = match p.refs("direction").first() {
            Some(r) => Some(self.axis(r)?.1),
            None => None,
        };
        let up_to = if end == "up_to_face" {
            Some(Self::first_ref(p, "up_to")?.to_string())
        } else {
            None
        };
        let mut cuts: Vec<Cut> = Vec::new();
        let locations = self.hole_locations(p.required_refs("points").map_err(perr)?)?;
        for (li, loc) in locations.iter().enumerate() {
            let mut at = loc.at;
            let base = match angled {
                Some(d) => {
                    let d = norm(d);
                    if dot(d, loc.down) < 0.0 {
                        scale(d, -1.0)
                    } else {
                        d
                    }
                }
                None => loc.down,
            };
            let mut down = if flip { scale(base, -1.0) } else { base };
            let label = loc.label.clone();
            if surface_axis {
                match self.surface_entry(at, down) {
                    Some((q, n)) => {
                        at = q;
                        down = n;
                    }
                    None => warnings.push(format!(
                        "{label}: the axis meets no face, so it drills along the sketch normal"
                    )),
                }
            }
            let reach = self.through_length();
            if series {
                cuts.extend(self.series_cuts(
                    fid,
                    &req,
                    li,
                    &label,
                    at,
                    down,
                    reach,
                    &mut warnings,
                )?);
                continue;
            }
            let (depth, through) = match end.as_str() {
                "blind" => (req.depth.unwrap_or(10.0), false),
                "up_to_next" => match self.up_to_next_depth(at, down, reach, 0.5 * pre.drill) {
                    Some(v) => v,
                    None => return Err(format!("{label}: the hole meets no material along its axis — flip it, or pick another location")),
                },
                "up_to_face" => (self.depth_to(up_to.as_deref().unwrap_or(""), at, down, reach)?, false),
                _ => (reach, true),
            };
            let r = standards::resolve(&req, (!through).then_some(depth), through)
                .map_err(|e| format!("{label}: {}", e.message))?;
            warnings.extend(r.warnings.iter().map(|w| format!("{label}: {w}")));
            warnings.extend(self.breakout(&label, at, down, &r, depth, through, &[]));
            let cos = dot(norm(down), norm(loc.down)).abs().min(1.0);
            let slope = if surface_axis || cos > 1.0 - 1e-9 {
                0.0
            } else {
                (1.0 - cos * cos).sqrt() / cos.max(1e-3)
            };
            let (tool, names) = self.hole_tool(
                fid,
                &label,
                at,
                down,
                &r,
                depth,
                through,
                0.0,
                surface_axis,
                slope,
            )?;
            // A reamed taper is threaded on its cone, a drilled hole on its wall.
            let wall = if r.taper.is_some() { "taper" } else { "wall" };
            let thread = r.thread.clone().map(|t| {
                (
                    format!("{fid}.hole.{label}.{wall}"),
                    r.thread_length.map(|l| l - head_depth(&r)).unwrap_or(1e9),
                    t,
                )
            });
            if let Some((_, l, _)) = &thread {
                if *l <= 0.0 {
                    return Err(format!("{label}: thread depth {} mm ends inside the {} mm head: make it deeper than the head", trim(r.thread_length.unwrap_or(0.0)), trim(head_depth(&r))));
                }
            }
            let info = self.hole_info(fid, at, down, &req, &r, None);
            cuts.push(Cut {
                tool,
                names,
                scope: Vec::new(),
                info,
                thread,
                location: li,
            });
        }
        // A location off the part (a stray point of a whole sketch) is skipped
        // with a warning; the hole fails only when none of them meets the part.
        let count = locations.len();
        let mut missed: Vec<usize> = Vec::new();
        let mut kept: Vec<(HoleInfo, Option<TappedWall>)> = Vec::new();
        // Every hole in one boolean per part (perf/hole-patterns): a cut and
        // its volume check cost about as much for one hole as for twenty-four
        // on a part of a few hundred B-spline faces. A hole series is scoped
        // part by part, and a batch the kernel refuses is cut hole by hole.
        let batched = if cuts.len() > 1 && cuts.iter().all(|c| c.scope.is_empty()) && batch_holes()
        {
            self.cut_holes_at_once(fid, &cuts, count)?
        } else {
            None
        };
        for (k, cut) in cuts.into_iter().enumerate() {
            if missed.contains(&cut.location) {
                continue;
            }
            if let Some(hit) = batched.as_ref().map(|b| b[k]) {
                if hit {
                    kept.push((cut.info, cut.thread));
                } else {
                    missed.push(cut.location);
                }
                continue;
            }
            match self.apply_op(fid, "remove", cut.tool, cut.names, &cut.scope) {
                Ok(()) => kept.push((cut.info, cut.thread)),
                Err(e) if count > 1 && e.starts_with(super::booleans::NO_TOUCH) => {
                    missed.push(cut.location)
                }
                Err(e) => return Err(e),
            }
        }
        if !missed.is_empty() && missed.len() == count {
            return Err(super::booleans::NO_TOUCH.into());
        }
        let mut idx = Vec::new();
        for (info, thread) in kept {
            if let Some((prefix, length, t)) = thread {
                self.mark_tapped(fid, &prefix, length, &t, info.axis);
            }
            idx.push(self.holes.len());
            self.holes.push(info);
        }
        self.holes_by_feature.insert(fid.to_string(), idx);
        let new_marks = first_mark..self.thread_marks.len();
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({
                "holes": self.holes[first_hole..].iter().map(|h| serde_json::json!({ "body": h.body, "callout": h.callout, "lines": h.callout_lines })).collect::<Vec<_>>(),
                "warnings": warnings,
                "thread_marks": new_marks.len(),
            }),
        );
        // R8-B: the marks take the hole's representation (cosmetic, modeled, simplified).
        self.model_hole_threads(f, new_marks);
        if !missed.is_empty() {
            warnings.insert(
                0,
                format!(
                    "{} of {} locations miss the part and have no hole",
                    missed.len(),
                    count
                ),
            );
        }
        Ok((!warnings.is_empty()).then(|| warnings.join("; ")))
    }

    /// Cuts every hole's tool into the parts its box reaches, one boolean per
    /// part, and returns per cut whether it reached a part. The result is the
    /// one cutting hole by hole gives: the same solid, faces named from the
    /// same tools (each hole's tool faces carry its own label). `None`, with
    /// nothing changed, when the kernel fails the batch or its result breaks
    /// volume conservation: then the caller cuts hole by hole, as before, and
    /// reports the failing hole on its own.
    fn cut_holes_at_once(&mut self, fid: &str, cuts: &[Cut], count: usize) -> R<Option<Vec<bool>>> {
        let reach: Vec<Vec<usize>> = cuts
            .iter()
            .map(|c| {
                (0..self.bodies.len())
                    .filter(|&i| {
                        self.bodies[i].kind != BodyKind::Surface
                            && super::bbox_overlap(&self.bodies[i].shape, &c.tool)
                    })
                    .collect()
            })
            .collect();
        let hit: Vec<bool> = reach.iter().map(|r| !r.is_empty()).collect();
        if count <= 1 || !hit.iter().any(|&h| h) {
            // One location, or none that reaches a part: the per-hole path words the error.
            return Ok(None);
        }
        let tool_volumes: Vec<Option<f64>> = cuts.iter().map(|c| c.tool.volume().ok()).collect();
        let opts = BooleanOptions::default();
        let mut results = Vec::new();
        for i in 0..self.bodies.len() {
            let mine: Vec<usize> = (0..cuts.len()).filter(|&k| reach[k].contains(&i)).collect();
            if mine.is_empty() {
                continue;
            }
            let before = self.body_volume(i);
            let shapes: Vec<Shape> = mine.iter().map(|&k| cuts[k].tool.clone()).collect();
            let Ok(res) = self.bodies[i].shape.boolean(BooleanOp::Cut, &shapes, &opts) else {
                return Ok(None);
            };
            let after = res.shape.volume().ok();
            let tools: Option<f64> = mine.iter().map(|&k| tool_volumes[k]).sum();
            if let (Some(b), Some(a), Some(t)) = (before, after, tools) {
                if super::booleans::check_conservation("remove", b, a, t).is_err() {
                    return Ok(None);
                }
            }
            let mut inputs: Vec<&[String]> = vec![&self.bodies[i].faces];
            inputs.extend(mine.iter().map(|&k| cuts[k].names.as_slice()));
            let names = propagate(&res, &inputs, &[], fid, "gen");
            // Merged as a single cut's result is (apply_op), so batched and one-by-one holes match.
            let (shape, names, aliases) = super::merge::unify_named(&res.shape, &names, fid)?;
            self.r6.aliases.extend(aliases);
            results.push((i, shape, names, before, after));
        }
        // As apply_op does per hole: every tool is kept for patterns of this
        // feature, a location that missed too.
        self.tools
            .entry(fid.to_string())
            .or_default()
            .extend(cuts.iter().map(|c| c.tool.clone()));
        let (mut before_all, mut after_all) = (Some(0.0), Some(0.0));
        for (i, shape, names, before, after) in results {
            before_all = before_all.zip(before).map(|(s, v)| s + v);
            after_all = after_all.zip(after).map(|(s, v)| s + v);
            let id = self.bodies[i].id.clone();
            self.result_volume(&id, &shape, after);
            self.bodies[i].shape = shape;
            self.bodies[i].faces = names;
        }
        let tools_all: Option<f64> = (0..cuts.len())
            .filter(|&k| hit[k])
            .map(|k| tool_volumes[k])
            .sum();
        self.note_effect(fid, "remove", before_all, after_all, tools_all, String::new);
        self.bodies.retain(|b| b.shape.count(TopoKind::Face) > 0);
        Ok(Some(hit))
    }

    fn hole_info(
        &self,
        fid: &str,
        at: [f64; 3],
        down: [f64; 3],
        req: &HoleRequest,
        r: &ResolvedHole,
        body: Option<String>,
    ) -> HoleInfo {
        HoleInfo {
            feature: fid.to_string(),
            point: at,
            axis: down,
            standard: req.standard.clone(),
            size: req.size.trim().to_string(),
            kind: req.kind.clone(),
            callout: r.callout.clone(),
            spec: serde_json::to_value(&r.spec).unwrap_or_default(),
            callout_lines: r.lines.clone(),
            body,
            thread: r.thread.as_ref().map(|t| t.with_class(&r.thread_class)),
            drill: r.drill,
        }
    }

    /// The cutting tool for one hole: drill (with point or taper), head,
    /// thread relief. `ext` lifts the head above a curved entry face.
    #[allow(clippy::too_many_arguments)]
    fn hole_tool(
        &self,
        fid: &str,
        label: &str,
        at: [f64; 3],
        down: [f64; 3],
        r: &ResolvedHole,
        depth: f64,
        through: bool,
        start: f64,
        curved: bool,
        slope: f64,
    ) -> R<(Shape, Vec<String>)> {
        let frame = |origin: [f64; 3]| Frame::new(origin, down);
        let at_depth = |t: f64| add(at, scale(down, t));
        // An angled entry (slope = tan of the angle to the face normal) starts
        // the drill above the face far enough that its rim clears it.
        let drill_lift = r.drill / 2.0 * slope;
        let top = at_depth(start - EPS - drill_lift);
        let len = depth - start + EPS + drill_lift;
        let mut parts: Vec<(Shape, &str)> = vec![(
            occ(Shape::cylinder(r.drill / 2.0, len, Some(&frame(top))))?,
            "wall",
        )];
        if let (false, Some(tip)) = (through, r.tip_angle) {
            let h = (r.drill / 2.0) / (tip.to_radians() / 2.0).tan();
            parts.push((
                occ(Shape::cone(
                    r.drill / 2.0,
                    0.0,
                    h,
                    Some(&frame(at_depth(depth))),
                ))?,
                "tip",
            ));
        }
        let hd = head_depth(r);
        if let Some([d_top, d_bot, l]) = r.taper {
            parts.push((
                occ(Shape::cone(
                    d_top / 2.0,
                    d_bot / 2.0,
                    l - hd,
                    Some(&frame(at_depth(start + hd))),
                ))?,
                "taper",
            ));
        }
        // On a curved entry, the head's cylinder continues above the axis
        // point far enough to clear the face, so its floor seats at depth.
        let lift = if curved {
            r.head.as_ref().map(|h| h.diameter()).unwrap_or(0.0)
        } else {
            r.head
                .as_ref()
                .map(|h| h.diameter() / 2.0 * slope)
                .unwrap_or(0.0)
        };
        let head_top = at_depth(start - EPS - lift);
        match &r.head {
            Some(Head::Counterbore { diameter, depth: h })
            | Some(Head::Spotface { diameter, depth: h }) => {
                parts.push((
                    occ(Shape::cylinder(
                        diameter / 2.0,
                        h + EPS + lift,
                        Some(&frame(head_top)),
                    ))?,
                    "cbore",
                ));
            }
            Some(Head::Countersink { diameter, angle }) => {
                let h = cone_height(*diameter, r.drill, *angle);
                parts.push((
                    occ(Shape::cone(
                        diameter / 2.0 + EPS,
                        r.drill / 2.0,
                        h + EPS,
                        Some(&frame(at_depth(start - EPS))),
                    ))?,
                    "csink",
                ));
                if lift > 0.0 {
                    parts.push((
                        occ(Shape::cylinder(
                            diameter / 2.0 + EPS,
                            lift,
                            Some(&frame(head_top)),
                        ))?,
                        "lift",
                    ));
                }
            }
            Some(Head::Counterdrill {
                diameter,
                depth: h,
                angle,
            }) => {
                parts.push((
                    occ(Shape::cylinder(
                        diameter / 2.0,
                        h + EPS + lift,
                        Some(&frame(head_top)),
                    ))?,
                    "cdrill",
                ));
                let ch = cone_height(*diameter, r.drill, *angle);
                parts.push((
                    occ(Shape::cone(
                        diameter / 2.0,
                        r.drill / 2.0,
                        ch,
                        Some(&frame(at_depth(start + h))),
                    ))?,
                    "cdrill_cone",
                ));
            }
            None => {}
        }
        if let (Some([rd, rl]), Some(tl)) = (r.relief, r.thread_length) {
            parts.push((
                occ(Shape::cylinder(
                    rd / 2.0,
                    rl,
                    Some(&frame(at_depth(start + tl))),
                ))?,
                "relief",
            ));
        }
        let mut tool = parts[0].0.clone();
        let mut tnames: Vec<String> = (0..tool.count(TopoKind::Face))
            .map(|i| format!("{fid}.hole.{label}.wall{i}"))
            .collect();
        for (s, part) in parts.iter().skip(1) {
            let s_names: Vec<String> = (0..s.count(TopoKind::Face))
                .map(|i| format!("{fid}.hole.{label}.{part}{i}"))
                .collect();
            let res = occ(tool.boolean(
                BooleanOp::Fuse,
                std::slice::from_ref(s),
                &BooleanOptions::default(),
            ))?;
            tnames = propagate(&res, &[&tnames, &s_names], &[], fid, "gen");
            tool = res.shape;
        }
        Ok((tool, tnames))
    }

    /// Hole series (SolidWorks' Hole Series): one axis through every part it
    /// meets. The first part gets the head and the clearance hole, middle
    /// parts the clearance hole, the last the hole's own type.
    #[allow(clippy::too_many_arguments)]
    fn series_cuts(
        &self,
        fid: &str,
        req: &HoleRequest,
        li: usize,
        label: &str,
        at: [f64; 3],
        down: [f64; 3],
        reach: f64,
        warnings: &mut Vec<String>,
    ) -> R<Vec<Cut>> {
        // Parts in the order the axis meets them.
        let mut segs: Vec<(usize, f64, f64)> = Vec::new();
        for (bi, t0, t1) in self.material_runs(at, down, reach, None) {
            match segs.iter_mut().find(|s| s.0 == bi) {
                Some(s) => s.2 = t1,
                None => segs.push((bi, t0, t1)),
            }
        }
        if segs.is_empty() {
            return Err(format!("{label}: the hole series meets no part along its axis — flip it, or pick another location"));
        }
        if segs.len() == 1 {
            warnings.push(format!("{label}: the hole series meets only one part"));
        }
        let n = segs.len();
        let mut out = Vec::new();
        for (i, &(bi, t0, t1)) in segs.iter().enumerate() {
            let last = i + 1 == n;
            let mut sreq = req.clone();
            if !last {
                if matches!(req.kind.as_str(), "tapped" | "tapered_tapped") {
                    sreq.kind = "clearance".into();
                }
                sreq.end = "through_all".into();
            }
            if i > 0 {
                sreq.style = "simple".into();
            }
            let body = self.bodies[bi].id.clone();
            let seg_label = if i == 0 {
                label.to_string()
            } else {
                format!("{label}.s{i}")
            };
            let (start, depth, through) = if last {
                match req.end.as_str() {
                    "blind" => (t0, t0 + req.depth.unwrap_or(10.0), false),
                    _ => (t0, reach, true),
                }
            } else {
                (t0, reach, true)
            };
            // Depths in the request are from this part's entry.
            let local_depth = depth - start;
            let r = standards::resolve(&sreq, (!through).then_some(local_depth), through)
                .map_err(|e| format!("{label} (part {}): {}", i + 1, e.message))?;
            warnings.extend(r.warnings.iter().map(|w| format!("{seg_label}: {w}")));
            let seg_at = add(at, scale(down, start));
            warnings.extend(self.breakout(
                &seg_label,
                seg_at,
                down,
                &r,
                local_depth.min(t1 - start),
                through,
                &[bi],
            ));
            let (tool, names) = self.hole_tool(
                fid,
                &seg_label,
                seg_at,
                down,
                &r,
                local_depth,
                through,
                0.0,
                false,
                0.0,
            )?;
            let wall = if r.taper.is_some() { "taper" } else { "wall" };
            let thread = r.thread.clone().map(|t| {
                (
                    format!("{fid}.hole.{seg_label}.{wall}"),
                    r.thread_length.map(|l| l - head_depth(&r)).unwrap_or(1e9),
                    t,
                )
            });
            let info = self.hole_info(fid, seg_at, down, &sreq, &r, Some(body.clone()));
            out.push(Cut {
                tool,
                names,
                scope: vec![format!("body:{body}")],
                info,
                thread,
                location: li,
            });
        }
        Ok(out)
    }

    /// Runs of material along a ray: (body, entry, exit), by entry. Sampled
    /// with the solid classifier (batched per body) and refined by bisection
    /// to 1e-5 mm.
    pub(super) fn material_runs(
        &self,
        at: [f64; 3],
        dir: [f64; 3],
        len: f64,
        only: Option<&[usize]>,
    ) -> Vec<(usize, f64, f64)> {
        self.material_runs_many(&[(at, dir, len)], only)
            .pop()
            .unwrap_or_default()
    }

    /// Batched version of [`Self::material_runs`] across multiple rays: loads
    /// each solid's `BRepClass3d_SolidClassifier` once per coarse scan /
    /// refinement round instead of once per sample point (hundreds of times
    /// faster on complex solids).
    fn material_runs_many(
        &self,
        rays: &[([f64; 3], [f64; 3], f64)],
        only: Option<&[usize]>,
    ) -> Vec<Vec<(usize, f64, f64)>> {
        let mut out: Vec<Vec<(usize, f64, f64)>> = vec![Vec::new(); rays.len()];
        if rays.is_empty() {
            return out;
        }
        struct RaySpan {
            ri: usize,
            ts: Vec<f64>,
            offset: usize,
        }
        struct Transition {
            ri: usize,
            a: f64,
            c: f64,
            a_in: bool,
        }
        for (bi, b) in self.bodies.iter().enumerate() {
            if b.kind == BodyKind::Surface || only.is_some_and(|o| !o.contains(&bi)) {
                continue;
            }
            let bb = b.shape.bounding_box_fast().ok().flatten();
            let mut spans: Vec<RaySpan> = Vec::new();
            let mut coarse_pts: Vec<[f64; 3]> = Vec::new();
            for (ri, &(at, dir, len)) in rays.iter().enumerate() {
                if len <= 0.0 {
                    continue;
                }
                let (t_lo, t_hi) = match &bb {
                    Some(box3) => match segment_box_interval(at, dir, len, box3.min, box3.max) {
                        Some(iv) => iv,
                        None => continue,
                    },
                    None => (0.0, len),
                };
                let step = (len / 600.0).clamp(0.02, 0.5);
                let t_start = (t_lo - step).max(0.0);
                let t_end = (t_hi + step).min(len);
                let span_len = (t_end - t_start).max(0.0);
                let n = (span_len / step).ceil().max(1.0) as usize;
                let mut ts = Vec::with_capacity(n + 1);
                let offset = coarse_pts.len();
                for k in 0..=n {
                    let t = if k == n {
                        t_end
                    } else {
                        (t_start + k as f64 * step).min(t_end)
                    };
                    ts.push(t);
                    coarse_pts.push(add(at, scale(dir, t)));
                }
                spans.push(RaySpan { ri, ts, offset });
            }
            if coarse_pts.is_empty() {
                continue;
            }
            let states = match b.shape.classify_points(&coarse_pts) {
                Ok(s) if s.len() == coarse_pts.len() => s,
                _ => continue,
            };
            // Collect coarse transitions and refine every bracket on this body
            // together in batched bisection rounds.
            let mut transitions: Vec<Transition> = Vec::new();
            let mut starts_inside: Vec<(usize, f64)> = Vec::new();
            let mut ends_inside: Vec<(usize, f64)> = Vec::new();
            for sp in &spans {
                let sl = &states[sp.offset..sp.offset + sp.ts.len()];
                let mut prev = sl[0] >= 0;
                if prev {
                    starts_inside.push((sp.ri, sp.ts[0]));
                }
                for (k, &state) in sl.iter().enumerate().skip(1) {
                    let now = state >= 0;
                    if now != prev {
                        transitions.push(Transition {
                            ri: sp.ri,
                            a: sp.ts[k - 1],
                            c: sp.ts[k],
                            a_in: prev,
                        });
                    }
                    prev = now;
                }
                if prev {
                    ends_inside.push((sp.ri, *sp.ts.last().unwrap_or(&0.0)));
                }
            }
            for _ in 0..40 {
                let mut active: Vec<usize> = Vec::new();
                let mut mids: Vec<[f64; 3]> = Vec::new();
                for (ti, tr) in transitions.iter().enumerate() {
                    if tr.c - tr.a >= 1e-5 {
                        let m = 0.5 * (tr.a + tr.c);
                        let (at, dir, _) = rays[tr.ri];
                        active.push(ti);
                        mids.push(add(at, scale(dir, m)));
                    }
                }
                if mids.is_empty() {
                    break;
                }
                let Ok(ms) = b.shape.classify_points(&mids) else {
                    break;
                };
                if ms.len() != active.len() {
                    break;
                }
                for (ti, st) in active.into_iter().zip(ms) {
                    let tr = &mut transitions[ti];
                    let m = 0.5 * (tr.a + tr.c);
                    if (st >= 0) == tr.a_in {
                        tr.a = m;
                    } else {
                        tr.c = m;
                    }
                }
            }
            // Assemble (bi, entry, exit) runs per ray in transition order.
            let mut open: Vec<Option<f64>> = vec![None; rays.len()];
            for (ri, t0) in starts_inside {
                open[ri] = Some(t0);
            }
            for tr in transitions {
                let edge = 0.5 * (tr.a + tr.c);
                if !tr.a_in {
                    open[tr.ri] = Some(edge);
                } else if let Some(s) = open[tr.ri].take() {
                    out[tr.ri].push((bi, s, edge));
                }
            }
            for (ri, t_end) in ends_inside {
                if let Some(s) = open[ri].take() {
                    out[ri].push((bi, s, t_end));
                }
            }
        }
        for runs in &mut out {
            runs.retain(|r| r.2 - r.1 > 1e-4);
            runs.sort_by(|a, b| a.1.total_cmp(&b.1));
        }
        out
    }

    /// Depth and through-flag for `up_to_next`, sampling both the centreline
    /// and points near the drill perimeter so concentric pilot holes still
    /// find the wall and curved cross-bores are pierced cleanly.
    fn up_to_next_depth(
        &self,
        at: [f64; 3],
        down: [f64; 3],
        reach: f64,
        radius: f64,
    ) -> Option<(f64, bool)> {
        let (u, v) = basis(down);
        let r = radius * 0.9;
        let rays = [
            (at, down, reach),
            (add(at, scale(u, r)), down, reach),
            (add(at, scale(u, -r)), down, reach),
            (add(at, scale(v, r)), down, reach),
            (add(at, scale(v, -r)), down, reach),
        ];
        let all_runs = self.material_runs_many(&rays, None);
        let center_runs = &all_runs[0];
        let first_hits: Vec<_> = all_runs
            .iter()
            .filter_map(|rs| rs.first().copied())
            .collect();
        let t0_min = first_hits.iter().map(|r| r.1).reduce(f64::min)?;
        let center_t1 = center_runs.first().map(|r| r.2);
        let next_t0 = all_runs
            .iter()
            .filter_map(|rs| rs.get(1).map(|r| r.1))
            .reduce(f64::min);
        let max_entry = next_t0.unwrap_or(t0_min + 2.0 * radius + 1.0);
        let max_t1 = first_hits
            .iter()
            .filter(|r| r.1 < max_entry - 1e-3)
            .map(|r| r.2)
            .reduce(f64::max)?;
        let depth = match (center_t1, next_t0) {
            // Curved exit face (perimeter exits slightly deeper than centre): add a
            // small breakthrough margin when safely short of the far wall.
            (Some(ct1), Some(nt0)) if max_t1 > ct1 + 1e-3 && max_t1 + 0.05 < nt0 - 0.05 => {
                max_t1 + 0.05
            }
            (Some(ct1), None) if max_t1 > ct1 + 1e-3 => max_t1 + 0.05,
            _ => max_t1,
        };
        // `all_runs` already scanned each ray across `reach` (the full model
        // span), so any material past `depth + 1e-3` appears right there.
        let through = all_runs
            .iter()
            .all(|rs| rs.iter().all(|r| r.2 <= depth + 1e-3 + 1e-4));
        Some((depth, through))
    }

    /// Where an axis first enters material, and the inward normal there.
    fn surface_entry(&self, at: [f64; 3], down: [f64; 3]) -> Option<([f64; 3], [f64; 3])> {
        let reach = self.through_length();
        let at_inside = self.bodies.iter().any(|b| {
            b.kind != BodyKind::Surface
                && b.shape.classify_point(at).map(|c| c >= 0).unwrap_or(false)
        });
        let (bi, q) = if !at_inside {
            if let Some(&(bi, t0, _)) = self.material_runs(at, down, reach, None).first() {
                (bi, add(at, scale(down, t0)))
            } else {
                let back = scale(down, -reach * 0.5);
                let from = add(at, back);
                let (bi, t0, _) = *self.material_runs(from, down, reach * 1.5, None).first()?;
                (bi, add(from, scale(down, t0)))
            }
        } else {
            // Look a little behind the sketch point too: it may sit inside the bulge.
            let back = scale(down, -reach * 0.5);
            let from = add(at, back);
            let (bi, t0, _) = *self.material_runs(from, down, reach * 1.5, None).first()?;
            (bi, add(from, scale(down, t0)))
        };
        let nr = self.bodies[bi].shape.nearest_with_normal(q).ok()??;
        let n = norm(nr.normal);
        // The outward normal points against the drill.
        let inward = if dot(n, down) > 0.0 {
            n
        } else {
            scale(n, -1.0)
        };
        Some((nr.point, inward))
    }

    /// Depth along the axis to a face (`face:`) or through a part (`body:`).
    fn depth_to(&self, target: &str, at: [f64; 3], down: [f64; 3], reach: f64) -> R<f64> {
        match parse_ref(target) {
            Ref::Body(b) => {
                let bi = self
                    .body_index(b)
                    .ok_or_else(|| format!("part `{b}` no longer exists — reselect Up to"))?;
                let runs = self.material_runs(at, down, reach, Some(&[bi]));
                runs.last().map(|r| r.2).ok_or_else(|| format!("the hole's axis does not pass through `{b}`: pick a part on the axis, or flip the hole"))
            }
            Ref::Face(raw) => {
                let name = raw.strip_prefix("face:").unwrap_or(raw);
                let (bi, fi) = self
                    .find_face(name)
                    .ok_or_else(|| format!("face `{name}` no longer exists — reselect Up to"))?;
                let faces = occ(self.bodies[bi].shape.faces())?;
                let fd = &faces[fi as usize];
                if let (gc_occt::SurfaceType::Plane, Some(n)) = (fd.surface, fd.normal) {
                    let den = dot(down, n);
                    if den.abs() < 1e-9 {
                        return Err(format!(
                            "face `{name}` is parallel to the hole: pick a face the axis crosses"
                        ));
                    }
                    let t = dot(sub(fd.centroid, at), n) / den;
                    if t <= 1e-6 {
                        return Err(format!("face `{name}` is behind the hole's start: flip the hole, or pick a face ahead of it"));
                    }
                    return Ok(t);
                }
                // A curved face: walk the axis to where it meets the face.
                let shape = &self.bodies[bi].shape;
                let n = 2000;
                let step = reach / n as f64;
                let dist = |t: f64| {
                    shape
                        .face_distance_to_point(fi, add(at, scale(down, t)))
                        .map(|d| d.distance)
                        .unwrap_or(f64::INFINITY)
                };
                let mut best = (f64::INFINITY, 0.0);
                for k in 1..=n {
                    let t = k as f64 * step;
                    let d = dist(t);
                    if d < best.0 {
                        best = (d, t);
                    }
                    if d < step * 0.5 {
                        break;
                    }
                }
                if best.0 > step {
                    return Err(format!("the hole's axis does not meet face `{name}`: pick a face on the axis, or flip the hole"));
                }
                Ok(best.1)
            }
            _ => Err("Up to takes a face or a part".into()),
        }
    }

    /// Head or drill wall breaking out of the part: sample a ring just outside
    /// each, where the axis itself is in material.
    #[allow(clippy::too_many_arguments)]
    fn breakout(
        &self,
        label: &str,
        at: [f64; 3],
        down: [f64; 3],
        r: &ResolvedHole,
        depth: f64,
        through: bool,
        only: &[usize],
    ) -> Vec<String> {
        let bodies: Vec<&Shape> = self
            .bodies
            .iter()
            .enumerate()
            .filter(|(i, b)| b.kind != BodyKind::Surface && (only.is_empty() || only.contains(i)))
            .map(|(_, b)| &b.shape)
            .collect();
        let (u, v) = basis(down);
        // Each ring: its centre, then 12 points around it.
        let ring_points = |t: f64, radius: f64| -> Vec<[f64; 3]> {
            let c = add(at, scale(down, t));
            std::iter::once(c)
                .chain((0..12).map(|k| {
                    let a = k as f64 * std::f64::consts::TAU / 12.0;
                    add(
                        c,
                        add(scale(u, radius * a.cos()), scale(v, radius * a.sin())),
                    )
                }))
                .collect()
        };
        let margin = 0.3;
        let head_floor = r
            .head
            .as_ref()
            .map(|h| (h.depth(r.drill) - 0.05, h.diameter() / 2.0 + margin))
            .filter(|(floor, _)| *floor > 0.0);
        let start = r.head.as_ref().map(|h| h.depth(r.drill)).unwrap_or(0.0);
        let end = if through {
            depth.min(start + 100.0)
        } else {
            depth
        };
        let drill_rings: Vec<f64> = if end > start + 0.2 {
            (1..=3)
                .map(|k| start + (end - start) * k as f64 / 4.0)
                .collect()
        } else {
            Vec::new()
        };
        let mut points: Vec<[f64; 3]> = Vec::new();
        if let Some((floor, radius)) = head_floor {
            points.extend(ring_points(floor, radius));
        }
        for &t in &drill_rings {
            points.extend(ring_points(t, r.drill / 2.0 + margin));
        }
        // One classifier per part for all the points (building it is most of
        // a classification on a part of many faces); the answers are the same.
        let mut inside = vec![false; points.len()];
        for s in bodies.iter().filter(|_| !points.is_empty()) {
            if let Ok(states) = s.classify_points(&points) {
                for (i, c) in states.into_iter().enumerate() {
                    inside[i] |= c > 0;
                }
            }
        }
        // A ring breaks out where its centre is in material and a point around it is not.
        let ring_ok = |n: usize| -> bool {
            let p = &inside[n * 13..(n + 1) * 13];
            !p[0] || p[1..].iter().all(|&x| x)
        };
        let mut out = Vec::new();
        let drill_first = usize::from(head_floor.is_some());
        if let Some(h) = &r.head {
            if head_floor.is_some() && !ring_ok(0) {
                let what = match h {
                    Head::Counterbore { .. } => "counterbore",
                    Head::Countersink { .. } => "countersink",
                    Head::Spotface { .. } => "spotface",
                    Head::Counterdrill { .. } => "counterdrill",
                };
                out.push(format!("{label}: the {what} (Ø {} mm) breaks out of the part — move the hole further from the edge, or use a smaller head", trim(h.diameter())));
            }
        }
        if !drill_rings.is_empty() {
            let broke = (0..drill_rings.len()).any(|k| !ring_ok(drill_first + k));
            if broke {
                out.push(format!("{label}: the Ø {} mm drill breaks out of the side of the part — move the hole, or make it smaller", trim(r.drill)));
            }
        }
        out
    }

    /// A tapped hole's cosmetic thread: on the drilled wall the tool named.
    fn mark_tapped(
        &mut self,
        fid: &str,
        prefix: &str,
        length: f64,
        t: &standards::ThreadSpec,
        dir: [f64; 3],
    ) {
        let found = self.bodies.iter().find_map(|b| {
            let faces = b.shape.faces().ok()?;
            b.faces.iter().zip(&faces).find_map(|(name, fd)| {
                // A cone is a reamed taper thread: cosmetic threads on cones are R8-B's.
                (name.starts_with(prefix)
                    && matches!(
                        fd.surface,
                        gc_occt::SurfaceType::Cylinder | gc_occt::SurfaceType::Cone
                    ))
                .then(|| (b.id.clone(), name.clone()))
            })
        });
        let Some((body, face)) = found else { return };
        self.thread_marks.push(ThreadMark {
            feature: fid.to_string(),
            body,
            face,
            length,
            designation: t.designation.clone(),
            class: t.class.clone(),
            nominal: t.major,
            pitch: t.pitch,
            class_internal: t.internal_class,
            class_external: t.external_class,
            dir: Some(dir),
            hand: t.hand,
            family: t.family,
            ..Default::default() // R8-B: `model` is set by model_hole_threads
        });
    }
}

/// `GC_HOLE_BATCH=off` cuts hole by hole, as before perf/hole-patterns: a
/// kill switch, and the reference the batched cut is tested against. Read on
/// every Hole feature so a test can compare both in one process.
fn batch_holes() -> bool {
    std::env::var("GC_HOLE_BATCH")
        .map(|v| v != "off")
        .unwrap_or(true)
}

fn head_depth(r: &ResolvedHole) -> f64 {
    r.head.as_ref().map(|h| h.depth(r.drill)).unwrap_or(0.0)
}

fn basis(n: [f64; 3]) -> ([f64; 3], [f64; 3]) {
    let a = if n[0].abs() < 0.9 {
        [1.0, 0.0, 0.0]
    } else {
        [0.0, 1.0, 0.0]
    };
    let u = norm(super::cross(n, a));
    (u, super::cross(n, u))
}

/// Interval `[t0, t1]` inside `[0, len]` where the segment meets an
/// axis-aligned box (slab test, padded).
fn segment_box_interval(
    at: [f64; 3],
    dir: [f64; 3],
    len: f64,
    min: [f64; 3],
    max: [f64; 3],
) -> Option<(f64, f64)> {
    let (mut t0, mut t1) = (0.0_f64, len);
    for i in 0..3 {
        let (lo, hi) = (min[i] - 1e-3, max[i] + 1e-3);
        if dir[i].abs() < 1e-12 {
            if at[i] < lo || at[i] > hi {
                return None;
            }
            continue;
        }
        let (a, b) = ((lo - at[i]) / dir[i], (hi - at[i]) / dir[i]);
        t0 = t0.max(a.min(b));
        t1 = t1.min(a.max(b));
        if t0 > t1 {
            return None;
        }
    }
    Some((t0, t1))
}
