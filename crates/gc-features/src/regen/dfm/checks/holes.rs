//! R8-A: DFM checks for holes and threads. They read what each Hole feature
//! recorded (`Regen::holes`: the gc-core `HoleSpec` with the thread, drill and
//! head) rather than re-recognising the geometry, and measure the material
//! around it with the solid classifier: the wall around a tapped hole, the
//! thread's engagement against the material's rule, the floor under a blind
//! hole's drill point, the wall around a counterbore or countersink, and the
//! tap's runout below a blind thread.

use super::super::super::R;
use super::Resolved;
use super::{add_s, cross, dot, fmt, len, sub, unit, Ctx, Found, Outcome, V};
use crate::params::Params;
use crate::regen::HoleInfo;
use serde_json::{json, Value};

/// Up to the next 0.5 mm (thread and drill depths people type).
fn up05(x: f64) -> f64 {
    ((x - 1e-9) * 2.0).ceil() / 2.0
}
/// To 0.01 mm, for messages.
fn r2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}
/// Down to the 0.05 mm below.
fn down005(x: f64) -> f64 {
    ((x + 1e-9) * 20.0).floor() / 20.0
}

/// A hole of this body as the Hole feature recorded it.
struct HoleView<'h> {
    info: &'h HoleInfo,
    at: V,
    axis: V,
    tapped: bool,
    tapered: bool,
    /// Thread major diameter and pitch (screw threads).
    major: Option<f64>,
    pitch: Option<f64>,
    drill: f64,
    /// Thread length from the entry; `None` threads the whole hole.
    thread_len: Option<f64>,
    /// Drill depth from the entry of a blind hole; `None` when it goes through.
    drill_depth: Option<f64>,
    /// Head: Ø at the entry and how deep it reaches; its name.
    head: Option<(f64, f64, &'static str)>,
    /// Height of the drill point (0 for a flat bottom).
    tip: f64,
    relief: bool,
    faces: Vec<String>,
}

fn num(v: &Value, k: &str) -> Option<f64> {
    v.get(k).and_then(Value::as_f64)
}

impl Ctx<'_> {
    fn inside(&self, p: V) -> bool {
        self.b
            .shape
            .classify_point(p)
            .map(|c| c > 0)
            .unwrap_or(false)
    }

    /// Material ahead of `from` along `dir`: the distance to where it ends
    /// (0 when `from` is not in material), up to `max`.
    fn run_along(&self, from: V, dir: V, max: f64) -> f64 {
        if !self.inside(add_s(from, dir, 0.01)) {
            return 0.0;
        }
        let step = (max / 40.0).clamp(0.05, 1.0);
        let mut t = 0.01;
        while t < max {
            let next = (t + step).min(max);
            if !self.inside(add_s(from, dir, next)) {
                let (mut a, mut b) = (t, next);
                for _ in 0..30 {
                    let m = 0.5 * (a + b);
                    if self.inside(add_s(from, dir, m)) {
                        a = m;
                    } else {
                        b = m;
                    }
                    if b - a < 1e-4 {
                        break;
                    }
                }
                return 0.5 * (a + b);
            }
            t = next;
        }
        max
    }

    /// The thinnest material outside radius `r0` around the axis at `c`, in
    /// 12 directions, up to `max`; a direction with no material at the
    /// radius (breakout) counts 0. `None` when there is no material at that
    /// depth at all (the axis is in a gap there).
    fn radial_wall(&self, c: V, axis: V, r0: f64, max: f64) -> Option<(f64, V)> {
        let a = if axis[0].abs() < 0.9 {
            [1.0, 0.0, 0.0]
        } else {
            [0.0, 1.0, 0.0]
        };
        let u = unit(cross(axis, a))?;
        let v = cross(axis, u);
        let mut best: Option<(f64, V)> = None;
        let mut any = false;
        for k in 0..12 {
            let t = k as f64 * std::f64::consts::TAU / 12.0;
            let d = add_s(add_s([0.0; 3], u, t.cos()), v, t.sin());
            let start = add_s(c, d, r0);
            let w = self.run_along(start, d, max);
            any |= w > 0.0;
            if best.is_none_or(|b| w < b.0) {
                best = Some((w, add_s(start, d, w * 0.5)));
            }
        }
        any.then_some(best).flatten()
    }

    /// Holes of this body: a hole series segment names its part; any other
    /// hole belongs where there is material around it.
    fn hole_views(&self) -> Vec<HoleView<'_>> {
        let mut out = Vec::new();
        for h in &self.rg.holes {
            let Some(axis) = unit(h.axis) else { continue };
            let s = &h.spec;
            let kind = s["kind"].as_str().unwrap_or("");
            let tapped = matches!(kind, "tapped" | "tapered_tapped");
            let through = s["through"].as_bool().unwrap_or(false);
            let drill = if h.drill > 0.0 {
                h.drill
            } else {
                num(s, "diameter").unwrap_or(0.0)
            };
            if drill <= 0.0 {
                continue;
            }
            let thread_len = if tapped && !through {
                num(s, "depth")
            } else {
                None
            };
            let drill_depth = if tapped {
                num(s, "drill_depth")
            } else if through {
                None
            } else {
                num(s, "depth")
            };
            let head = if let Some(c) = s.get("cbore").filter(|c| !c.is_null()) {
                num(c, "diameter").map(|d| (d, num(c, "depth").unwrap_or(0.0), "counterbore"))
            } else if let Some(c) = s.get("spotface").filter(|c| !c.is_null()) {
                num(c, "diameter").map(|d| (d, num(c, "depth").unwrap_or(0.0), "spotface"))
            } else if let Some(c) = s.get("csink").filter(|c| !c.is_null()) {
                num(c, "diameter").map(|d| {
                    (
                        d,
                        gc_core::standards::hole::cone_height(
                            d,
                            drill,
                            num(c, "angle").unwrap_or(90.0),
                        ),
                        "countersink",
                    )
                })
            } else if let Some(c) = s.get("counterdrill").filter(|c| !c.is_null()) {
                num(c, "diameter").map(|d| {
                    (
                        d,
                        num(c, "depth").unwrap_or(0.0)
                            + gc_core::standards::hole::cone_height(
                                d,
                                drill,
                                num(c, "angle").unwrap_or(118.0),
                            ),
                        "counterdrill",
                    )
                })
            } else {
                None
            };
            let parsed = tapped
                .then(|| {
                    gc_core::standards::hole::parse_in(
                        s["standard"].as_str().unwrap_or("iso"),
                        s["size"].as_str().unwrap_or(""),
                        kind == "tapered_tapped",
                    )
                    .ok()
                })
                .flatten();
            let feature = self.features().and_then(|fs| fs.get(&h.feature));
            let (mut tip, mut relief) = (0.0, false);
            if let Some(f) = feature {
                if let Some(def) = gc_core::features::find(&f.kind) {
                    let p = Params {
                        feature: f,
                        def: &def,
                        vars: &self.rg.vars,
                    };
                    relief = p.bool("thread_relief");
                    if p.choice("bottom") != "flat" {
                        if let Ok(a) = p.angle("tip_angle") {
                            if a > 0.0 && a < 180.0 {
                                tip = (drill / 2.0) / (a.to_radians() / 2.0).tan();
                            }
                        }
                    }
                }
            }
            if drill_depth.is_none() {
                tip = 0.0;
            }
            // Ownership: the series segment's part, else material just
            // outside the hole (and its head) along its length.
            let owned = match &h.body {
                Some(b) => *b == self.b.id,
                None => {
                    let r = head.map(|x| x.0).unwrap_or(drill).max(drill) / 2.0 + 0.3;
                    let reach = drill_depth.unwrap_or(5.0 * drill).max(1.0);
                    let a = if axis[0].abs() < 0.9 {
                        [1.0, 0.0, 0.0]
                    } else {
                        [0.0, 1.0, 0.0]
                    };
                    unit(cross(axis, a)).is_some_and(|u| {
                        let v = cross(axis, u);
                        [0.25, 0.5, 0.75].iter().any(|f| {
                            [u, v, [-u[0], -u[1], -u[2]], [-v[0], -v[1], -v[2]]]
                                .iter()
                                .any(|d| self.inside(add_s(add_s(h.point, axis, reach * f), *d, r)))
                        })
                    })
                }
            };
            if !owned {
                continue;
            }
            let prefix = format!("{}.hole.", h.feature);
            let faces: Vec<String> = self
                .b
                .faces
                .iter()
                .zip(&self.descs)
                .filter(|(n, d)| {
                    n.starts_with(&prefix)
                        && d.axis.as_ref().is_some_and(|ax| {
                            let w = sub(h.point, ax.origin);
                            len(cross(w, ax.dir)) < 1e-3 * len(ax.dir).max(1e-9)
                                && dot(unit(ax.dir).unwrap_or([0.0; 3]), axis).abs() > 0.999
                        })
                })
                .map(|(n, _)| format!("face:{n}"))
                .collect();
            out.push(HoleView {
                info: h,
                at: h.point,
                axis,
                tapped,
                tapered: parsed.as_ref().is_some_and(|t| t.taper > 0.0),
                major: parsed.as_ref().map(|t| t.major),
                pitch: parsed.as_ref().map(|t| t.pitch),
                drill,
                thread_len,
                drill_depth,
                head,
                tip,
                relief,
                faces,
            });
        }
        out
    }

    /// Where the hole's head ends (the thread starts below it).
    fn head_depth(h: &HoleView) -> f64 {
        h.head.map(|x| x.1).unwrap_or(0.0)
    }

    /// The length the thread engages: blind to its depth, else the part's
    /// thickness along the axis beside the hole.
    fn engaged(&self, h: &HoleView) -> f64 {
        let hd = Self::head_depth(h);
        match h.thread_len {
            Some(l) => (l - hd).max(0.0),
            None => {
                let r = h
                    .head
                    .map(|x| x.0)
                    .unwrap_or(0.0)
                    .max(h.major.unwrap_or(h.drill))
                    / 2.0
                    + 0.3;
                let a = if h.axis[0].abs() < 0.9 {
                    [1.0, 0.0, 0.0]
                } else {
                    [0.0, 1.0, 0.0]
                };
                let u = unit(cross(h.axis, a)).unwrap_or([1.0, 0.0, 0.0]);
                let total = self.run_along(add_s(h.at, u, r), h.axis, 10_000.0);
                (total - hd).max(0.0)
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    fn found(
        &self,
        h: &HoleView,
        rule: &'static str,
        rs: &Resolved,
        title: String,
        message: String,
        measured: f64,
        limit: f64,
        unit: &'static str,
        bound: &'static str,
        fix: Value,
    ) -> Found {
        Found {
            severity: rs.severity(rule),
            rule,
            title,
            message,
            measured: Some(measured),
            limit: Some(limit),
            unit,
            bound,
            refs: h.faces.clone(),
            at: Some(h.at),
            features: vec![h.info.feature.clone()],
            fix: Some(fix),
            ..Found::default()
        }
    }

    fn label(h: &HoleView) -> String {
        h.info.thread.clone().unwrap_or_else(|| {
            h.info
                .callout_lines
                .first()
                .cloned()
                .unwrap_or_else(|| format!("Ø{}", fmt(h.drill)))
        })
    }

    pub(super) fn tap_wall(&self, rs: &Resolved) -> R<Outcome> {
        let k = rs.get("tap_wall_ratio").unwrap_or(0.5);
        let holes: Vec<HoleView> = self
            .hole_views()
            .into_iter()
            .filter(|h| h.tapped && h.major.is_some())
            .collect();
        if holes.is_empty() {
            return Ok(Outcome::NotApplicable("No tapped holes.".into()));
        }
        let mut found = Vec::new();
        for h in &holes {
            let d = h.major.unwrap_or(h.drill);
            let limit = k * d;
            let hd = Self::head_depth(h);
            let l = self.engaged(h);
            let walls: Vec<(f64, V)> = [0.15, 0.5, 0.85]
                .iter()
                .filter_map(|f| {
                    self.radial_wall(
                        add_s(h.at, h.axis, hd + l * f),
                        h.axis,
                        d / 2.0,
                        limit + 0.5,
                    )
                })
                .collect();
            let Some(&(w, at)) = walls.iter().min_by(|a, b| a.0.total_cmp(&b.0)) else {
                continue;
            };
            if w + 1e-6 >= limit {
                continue;
            }
            let mut f = self.found(
                h,
                "tap_wall_ratio",
                rs,
                format!("{} wall {} mm (min {} mm)", Self::label(h), fmt(r2(w)), fmt(limit)),
                format!("The material around the {} thread is {} mm at its thinnest, under {}× d = {} mm: the thread can strip or the wall burst.", Self::label(h), fmt(r2(w)), fmt(k), fmt(limit)),
                w,
                limit,
                "mm",
                "min",
                json!({ "kind": "advice", "text": "Move the hole away from the edge, use a smaller thread, or add a boss around it." }),
            );
            f.at = Some(at);
            found.push(f);
        }
        Ok(Outcome::Done(found))
    }

    pub(super) fn thread_engagement(&self, rs: &Resolved) -> R<Outcome> {
        let holes: Vec<HoleView> = self
            .hole_views()
            .into_iter()
            .filter(|h| h.tapped && !h.tapered && h.major.is_some())
            .collect();
        if holes.is_empty() {
            return Ok(Outcome::NotApplicable(
                "No tapped holes with a parallel thread.".into(),
            ));
        }
        // The rule by material: steel-like takes 1× d, softer metals and plastics about 2× d.
        let material = self.cx.materials.get(&self.b.id).map(|m| m.to_lowercase());
        let (rule, what): (&'static str, String) =
            if rs.pack.rules.contains_key("thread_engagement_steel") {
                let soft = match &material {
                    Some(m) => !["steel", "titanium", "iron", "inconel", "stainless"]
                        .iter()
                        .any(|x| m.contains(x)),
                    None => false,
                };
                if soft {
                    (
                        "thread_engagement_soft",
                        material.clone().unwrap_or_default(),
                    )
                } else {
                    (
                        "thread_engagement_steel",
                        material
                            .clone()
                            .unwrap_or_else(|| "steel (no material set)".into()),
                    )
                }
            } else {
                (
                    "thread_engagement_ratio",
                    material.clone().unwrap_or_else(|| "plastic".into()),
                )
            };
        let k = rs.get(rule).unwrap_or(1.0);
        let mut found = Vec::new();
        for h in &holes {
            let (d, p) = (h.major.unwrap_or(h.drill), h.pitch.unwrap_or(1.0));
            let limit = k * d;
            let l = self.engaged(h);
            if l + 1e-6 >= limit {
                continue;
            }
            let hd = Self::head_depth(h);
            let fix = match (h.thread_len, h.drill_depth) {
                (Some(_), Some(dd)) => {
                    let td = up05(hd + limit);
                    let mut fix = json!({ "kind": "set_param", "feature": h.info.feature, "key": "thread_depth", "value": format!("{} mm", fmt(td)), "label": format!("Thread {} to {} mm", Self::label(h), fmt(td)) });
                    let need = td + if h.relief { 3.0 * p } else { 2.0 * p };
                    if need > dd + 1e-9 {
                        fix["params"] = json!({ "depth": format!("{} mm", fmt(up05(need))) });
                    }
                    fix
                }
                _ => {
                    json!({ "kind": "advice", "text": format!("The part is too thin for {} mm of thread here: thicken it, add a boss, or use a through bolt with a nut.", fmt(limit)) })
                }
            };
            found.push(self.found(
                h,
                rule,
                rs,
                format!(
                    "{} engages {} mm (min {} mm)",
                    Self::label(h),
                    fmt((l * 100.0).round() / 100.0),
                    fmt(limit)
                ),
                format!(
                    "The {} thread engages {} mm; in {what} the rule is {}× d = {} mm.",
                    Self::label(h),
                    fmt((l * 100.0).round() / 100.0),
                    fmt(k),
                    fmt(limit)
                ),
                l,
                limit,
                "mm",
                "min",
                fix,
            ));
        }
        Ok(Outcome::Done(found))
    }

    pub(super) fn drill_floor(&self, rs: &Resolved) -> R<Outcome> {
        let holes: Vec<HoleView> = self
            .hole_views()
            .into_iter()
            .filter(|h| h.drill_depth.is_some())
            .collect();
        if holes.is_empty() {
            return Ok(Outcome::NotApplicable("No blind holes.".into()));
        }
        let limit = rs.get("wall_min").unwrap_or(1.0);
        let mut found = Vec::new();
        for h in &holes {
            let dd = h.drill_depth.unwrap_or(0.0);
            let apex = add_s(h.at, h.axis, dd + h.tip);
            let floor = self.run_along(apex, h.axis, limit + 0.5);
            if floor + 1e-6 >= limit {
                continue;
            }
            let new = down005(dd - (limit - floor));
            let hd = Self::head_depth(h);
            // A tapped hole keeps its tap runout below the thread: a shallower
            // drill takes a shallower thread with it.
            let runout = if h.relief { 3.0 } else { 2.0 } * h.pitch.unwrap_or(0.0);
            let mut fix = json!({ "kind": "set_param", "feature": h.info.feature, "key": "depth", "value": format!("{} mm", fmt(new)), "label": format!("Drill {} to {} mm", Self::label(h), fmt(new)) });
            let ok = match h.thread_len {
                Some(tl) if tl + runout > new + 1e-9 => {
                    let td = ((new - runout + 1e-9) * 2.0).floor() / 2.0;
                    fix["params"] = json!({ "thread_depth": format!("{} mm", fmt(td)) });
                    td > hd + 0.5
                }
                _ => new > hd + 0.5,
            };
            if !ok {
                fix = json!({ "kind": "advice", "text": "Too little room for a shallower hole: make it through, or thicken the part under it." });
            }
            let mut f = self.found(
                h,
                "wall_min",
                rs,
                format!("{} floor {} mm (min {} mm)", Self::label(h), fmt(r2(floor)), fmt(limit)),
                format!("The drill point of the {} mm deep hole ({}) is {} mm from the far side, under the {} mm minimum wall: it may break through.", fmt(dd), Self::label(h), fmt(r2(floor)), fmt(limit)),
                floor,
                limit,
                "mm",
                "min",
                fix,
            );
            f.at = Some(apex);
            found.push(f);
        }
        Ok(Outcome::Done(found))
    }

    pub(super) fn head_wall(&self, rs: &Resolved) -> R<Outcome> {
        let holes: Vec<HoleView> = self
            .hole_views()
            .into_iter()
            .filter(|h| h.head.is_some())
            .collect();
        if holes.is_empty() {
            return Ok(Outcome::NotApplicable(
                "No counterbores, countersinks or spotfaces.".into(),
            ));
        }
        let limit = rs.get("wall_min").unwrap_or(1.0);
        let mut found = Vec::new();
        for h in &holes {
            let (d, depth, what) = h.head.unwrap_or((0.0, 0.0, "head"));
            // A countersink is widest at the top; a counterbore all the way down.
            let samples: Vec<(f64, f64)> = if what == "countersink" {
                vec![(0.1, d / 2.0 - 0.1 * (d - h.drill) / 2.0 / depth.max(1e-6))]
            } else {
                vec![(0.1, d / 2.0), ((depth - 0.1).max(0.1), d / 2.0)]
            };
            let walls: Vec<(f64, V)> = samples
                .iter()
                .filter_map(|(t, r)| {
                    self.radial_wall(add_s(h.at, h.axis, *t), h.axis, *r, limit + 0.5)
                })
                .collect();
            let Some(&(w, at)) = walls.iter().min_by(|a, b| a.0.total_cmp(&b.0)) else {
                continue;
            };
            if w + 1e-6 >= limit {
                continue;
            }
            let broke = w < 1e-3;
            let mut f = self.found(
                h,
                "wall_min",
                rs,
                if broke { format!("{what} Ø{} breaks out", fmt(d)) } else { format!("{what} Ø{} wall {} mm (min {} mm)", fmt(d), fmt(r2(w)), fmt(limit)) },
                if broke {
                    format!("The {what} Ø{} mm of {} breaks out of the part.", fmt(d), Self::label(h))
                } else {
                    format!("The {what} Ø{} mm of {} leaves {} mm of material, under the {} mm minimum wall.", fmt(d), Self::label(h), fmt(r2(w)), fmt(limit))
                },
                w,
                limit,
                "mm",
                "min",
                json!({ "kind": "advice", "text": "Move the hole further from the edge, or pick a fastener with a smaller head (the Hole's Fastener)." }),
            );
            f.severity = "error";
            f.at = Some(at);
            found.push(f);
        }
        Ok(Outcome::Done(found))
    }

    pub(super) fn tap_runout(&self, rs: &Resolved) -> R<Outcome> {
        let holes: Vec<HoleView> = self
            .hole_views()
            .into_iter()
            .filter(|h| h.tapped && !h.tapered && h.thread_len.is_some() && h.drill_depth.is_some())
            .collect();
        if holes.is_empty() {
            return Ok(Outcome::NotApplicable("No blind tapped holes.".into()));
        }
        let n = rs.get("tap_runout_pitches").unwrap_or(2.0);
        let mut found = Vec::new();
        for h in holes.iter().filter(|h| !h.relief) {
            let (tl, dd, p) = (
                h.thread_len.unwrap_or(0.0),
                h.drill_depth.unwrap_or(0.0),
                h.pitch.unwrap_or(1.0),
            );
            let limit = n * p;
            let runout = dd - tl;
            if runout + 1e-6 >= limit {
                continue;
            }
            let depth = ((tl + limit - 1e-9) * 10.0).ceil() / 10.0;
            let mut fix = json!({ "kind": "set_param", "feature": h.info.feature, "key": "depth", "value": format!("{} mm", fmt(depth)), "label": format!("Drill {} to {} mm", Self::label(h), fmt(depth)) });
            fix["alternatives"] = json!([{ "params": { "thread_relief": true } }]);
            found.push(self.found(
                h,
                "tap_runout_pitches",
                rs,
                format!("{} runout {} mm (min {} mm)", Self::label(h), fmt((runout * 100.0).round() / 100.0), fmt(limit)),
                format!("The {} thread ends {} mm above the drill bottom; a tap needs about {}× P = {} mm below the full thread.", Self::label(h), fmt((runout * 100.0).round() / 100.0), fmt(n), fmt(limit)),
                runout,
                limit,
                "mm",
                "min",
                fix,
            ));
        }
        Ok(Outcome::Done(found))
    }
}
