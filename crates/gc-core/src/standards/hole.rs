//! The Hole wizard's rules: what a hole request drills, which head it seats,
//! how deep it threads, what is wrong with it, and how it is called out.
//! The regeneration engine, the WASM dialog preview and the MCP tools all go
//! through [`resolve`], so they agree on sizes, defaults and messages.
//!
//! Modelled on SolidWorks' Hole Wizard (hole type × standard × fastener ×
//! size × fit, with the head sized from the fastener) and Fusion 360's Hole
//! (separate drill and thread depths, tap drill from the class, flat or
//! angled bottom).

use super::metric;
use super::thread::{self, ThreadSpec};
use super::trim;
use super::unified::{self, IN};
use serde::{Deserialize, Serialize};

/// Hole standards, as the Hole feature's `standard` choice names them.
pub const STANDARDS: &[(&str, &str)] = &[
    ("iso", "ISO metric"),
    ("ansi_inch", "Unified inch (UNC/UNF/UNEF)"),
    ("bsp", "BSP pipe (G, Rc, Rp)"),
    ("npt", "NPT / NPTF pipe"),
    ("ba", "BA (British Association)"),
    ("bsf", "BSF (British Standard Fine)"),
];

/// Fasteners whose head the hole seats.
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct Fastener {
    pub id: &'static str,
    pub label: &'static str,
    pub standard: &'static str,
    /// The hole style the head sits in.
    pub style: &'static str,
    /// Which hole standard it belongs to.
    pub family: &'static str,
}

pub const FASTENERS: &[Fastener] = &[
    Fastener {
        id: "iso4762",
        label: "ISO 4762 / DIN 912 socket head cap screw",
        standard: "ISO 4762",
        style: "counterbore",
        family: "iso",
    },
    Fastener {
        id: "iso7380",
        label: "ISO 7380-1 button head screw",
        standard: "ISO 7380-1",
        style: "counterbore",
        family: "iso",
    },
    Fastener {
        id: "iso10642",
        label: "ISO 10642 countersunk head screw (90°)",
        standard: "ISO 10642",
        style: "countersink",
        family: "iso",
    },
    Fastener {
        id: "iso4032",
        label: "ISO 4032 hex nut (spotface)",
        standard: "ISO 4032",
        style: "spotface",
        family: "iso",
    },
    Fastener {
        id: "asme_shcs",
        label: "ASME B18.3 socket head cap screw",
        standard: "ASME B18.3",
        style: "counterbore",
        family: "ansi_inch",
    },
    Fastener {
        id: "asme_flat82",
        label: "ASME B18.3 / B18.6.3 flat head screw (82°)",
        standard: "ASME B18.3",
        style: "countersink",
        family: "ansi_inch",
    },
];

pub fn fastener(id: &str) -> Option<&'static Fastener> {
    FASTENERS.iter().find(|f| f.id == id)
}

/// A Hole feature's parameters with lengths already evaluated (mm, degrees).
/// `None` lengths mean "auto" (from the tables).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct HoleRequest {
    pub standard: String,
    /// `drilled`, `clearance`, `tapped`, `tapered_tapped`.
    #[serde(rename = "type")]
    pub kind: String,
    pub size: String,
    pub fit: String,
    pub diameter: Option<f64>,
    /// `simple`, `counterbore`, `countersink`, `spotface`, `counterdrill`.
    pub style: String,
    pub fastener: String,
    /// `blind`, `through_all`, `up_to_face`, `up_to_next`.
    pub end: String,
    /// Drill depth for a blind hole.
    pub depth: Option<f64>,
    pub thread_depth: Option<f64>,
    pub thread_through: bool,
    pub thread_class: String,
    /// `right` or `left`.
    pub hand: String,
    pub thread_relief: bool,
    /// `cutting` or `forming` (thread-forming taps drill bigger).
    pub tap: String,
    /// `point` or `flat`.
    pub bottom: String,
    pub tip_angle: f64,
    /// Taper threads: `drill` (a straight tap drill) or `reamed` (1:16 taper).
    pub taper_bore: String,
    pub cbore_diameter: Option<f64>,
    pub cbore_depth: Option<f64>,
    pub csink_diameter: Option<f64>,
    pub csink_angle: Option<f64>,
    pub spotface_diameter: Option<f64>,
    pub spotface_depth: Option<f64>,
    pub cdrill_diameter: Option<f64>,
    pub cdrill_depth: Option<f64>,
    pub cdrill_angle: Option<f64>,
}

impl Default for HoleRequest {
    fn default() -> Self {
        HoleRequest {
            standard: "iso".into(),
            kind: "clearance".into(),
            size: "M5".into(),
            fit: "normal".into(),
            diameter: Some(5.0),
            style: "simple".into(),
            fastener: "auto".into(),
            end: "through_all".into(),
            depth: Some(10.0),
            thread_depth: Some(8.0),
            thread_through: true,
            thread_class: String::new(),
            hand: "right".into(),
            thread_relief: false,
            tap: "cutting".into(),
            bottom: "point".into(),
            tip_angle: 118.0,
            taper_bore: "drill".into(),
            cbore_diameter: None,
            cbore_depth: None,
            csink_diameter: None,
            csink_angle: None,
            spotface_diameter: None,
            spotface_depth: None,
            cdrill_diameter: None,
            cdrill_depth: None,
            cdrill_angle: None,
        }
    }
}

/// A hole that cannot be made, naming the parameter to change.
#[derive(Debug, Clone, PartialEq, Serialize, thiserror::Error)]
#[error("{message}")]
pub struct HoleError {
    /// The Hole parameter at fault (`size`, `thread_depth`, …).
    pub field: &'static str,
    pub message: String,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub nearest: Vec<String>,
}

fn fail(field: &'static str, message: impl Into<String>) -> HoleError {
    HoleError {
        field,
        message: message.into(),
        nearest: Vec::new(),
    }
}

/// The head the hole seats, at the entry.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "style", rename_all = "snake_case")]
pub enum Head {
    Counterbore {
        diameter: f64,
        depth: f64,
    },
    Countersink {
        diameter: f64,
        angle: f64,
    },
    Spotface {
        diameter: f64,
        depth: f64,
    },
    Counterdrill {
        diameter: f64,
        depth: f64,
        angle: f64,
    },
}

impl Head {
    pub fn diameter(&self) -> f64 {
        match *self {
            Head::Counterbore { diameter, .. }
            | Head::Countersink { diameter, .. }
            | Head::Spotface { diameter, .. }
            | Head::Counterdrill { diameter, .. } => diameter,
        }
    }
    /// How far below the entry the head reaches (a countersink to the drill).
    pub fn depth(&self, drill: f64) -> f64 {
        match *self {
            Head::Counterbore { depth, .. } | Head::Spotface { depth, .. } => depth,
            Head::Counterdrill {
                diameter,
                depth,
                angle,
            } => depth + cone_height(diameter, drill, angle),
            Head::Countersink { diameter, angle } => cone_height(diameter, drill, angle),
        }
    }
}

/// Height of a cone of included angle `angle` between two diameters.
pub fn cone_height(d_big: f64, d_small: f64, angle: f64) -> f64 {
    ((d_big - d_small) / 2.0) / (angle.to_radians() / 2.0).tan()
}

/// A hole request resolved against the tables.
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct ResolvedHole {
    /// Drill diameter at the bottom of the head: tap drill, clearance or given.
    pub drill: f64,
    /// Where the drill diameter came from (`tap drill #7`, `ISO 273 medium`).
    pub drill_source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread: Option<ThreadSpec>,
    /// Validated internal class (empty for pipe threads without one).
    pub thread_class: String,
    /// Thread length from the bottom of the head; `None` threads the whole hole.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub thread_length: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub head: Option<Head>,
    /// The fastener whose head sized it (`iso4762`), if any.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fastener: Option<&'static str>,
    /// Drill point included angle; `None` for a flat bottom.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tip_angle: Option<f64>,
    /// Thread relief groove: diameter and length, below the thread.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub relief: Option<[f64; 2]>,
    /// Reamed taper: diameter at the head, diameter at the end, length.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub taper: Option<[f64; 3]>,
    /// Not errors, but worth knowing (a head sized by rule, a runout).
    pub warnings: Vec<String>,
    pub spec: HoleSpec,
    /// ISO-style callout, one line per row.
    pub lines: Vec<String>,
    /// The lines on one line, joined with " · ".
    pub callout: String,
}

fn nominal(req: &HoleRequest) -> Result<(f64, Option<ThreadSpec>), HoleError> {
    let size = req.size.trim();
    if size.is_empty() {
        return Err(fail("size", "choose a size, for example M5 or 1/4-20"));
    }
    match req.standard.as_str() {
        "iso" | "ansi_inch" => {}
        "bsp" | "npt" | "ba" | "bsf" => {}
        s => {
            return Err(fail(
                "standard",
                format!("unknown standard `{s}`: use iso, ansi_inch, bsp, npt, ba or bsf"),
            ))
        }
    }
    let parsed = parse_in(&req.standard, size, req.kind == "tapered_tapped");
    match parsed {
        Ok(t) => Ok((t.major, Some(t))),
        Err(e) => {
            // A clearance hole needs only the nominal size: `1/4`, `#10`.
            if req.kind == "clearance" && req.standard == "ansi_inch" {
                if let Some(r) = unified::row(size) {
                    return Ok((r.d_in * IN, None));
                }
            }
            Err(HoleError {
                field: "size",
                message: e.message,
                nearest: e.nearest,
            })
        }
    }
}

/// Parse a size within a hole standard: `M8`, `M8x1` (iso); `1/4-20`,
/// `#10-32 UNF` (ansi_inch); `1/4` → G1/4 or Rc1/4 (bsp); `1/8` → 1/8-27
/// NPT (npt). A designation from another standard names the right one.
pub fn parse_in(
    standard: &str,
    size: &str,
    tapered: bool,
) -> Result<ThreadSpec, thread::ThreadError> {
    let direct = thread::parse(size);
    let want: &[&str] = match standard {
        "iso" => &["iso_metric", "me_tpi"],
        "ansi_inch" => &["unified"],
        "bsp" => &["bspp", "bspt"],
        "npt" => &["npt", "nptf"],
        "ba" => &["ba"],
        "bsf" => &["bsf"],
        _ => &[],
    };
    match direct {
        Ok(t) if want.contains(&t.family) => Ok(t),
        Ok(t) => Err(thread::ThreadError {
            message: format!(
                "{} is {} ({}); choose that standard for it",
                t.designation,
                family_label(t.family),
                t.standard
            ),
            nearest: Vec::new(),
        }),
        Err(e) => {
            let alt = match standard {
                "bsp" if tapered => Some(format!("Rc{size}")),
                "bsp" => Some(format!("G{size}")),
                "npt" => Some(format!("NPT {size}")),
                _ => None,
            };
            match alt.map(|a| thread::parse(&a)) {
                Some(Ok(t)) => Ok(t),
                Some(Err(e2)) => Err(e2),
                None => Err(e),
            }
        }
    }
}

pub fn family_label(f: &str) -> &'static str {
    match f {
        "iso_metric" => "an ISO metric thread",
        "unified" => "a unified inch thread",
        "bspp" => "a BSP parallel thread",
        "bspt" => "a BSP taper thread",
        "npt" => "an NPT taper pipe thread",
        "nptf" => "an NPTF dryseal pipe thread",
        "ba" => "a British Association (BA) thread",
        "bsf" => "a British Standard Fine (BSF) thread",
        "me_tpi" => "a model-engineering TPI thread",
        _ => "a thread",
    }
}

fn fit_index(fit: &str) -> usize {
    match fit {
        "close" => 0,
        "loose" => 2,
        _ => 1,
    }
}

fn fit_name(fit: &str, standard: &str) -> &'static str {
    match (standard, fit_index(fit)) {
        ("iso", 0) => "ISO 273 fine",
        ("iso", 2) => "ISO 273 coarse",
        ("iso", _) => "ISO 273 medium",
        (_, 0) => "ASME B18.2.8 close",
        (_, 2) => "loose",
        _ => "ASME B18.2.8 normal",
    }
}

/// Resolve a hole. `depth` is the drill depth when known (blind, or measured
/// by the kernel for up-to terminations); `through` says the hole goes all
/// the way.
pub fn resolve(
    req: &HoleRequest,
    depth: Option<f64>,
    through: bool,
) -> Result<ResolvedHole, HoleError> {
    let mut warnings = Vec::new();
    let kind = req.kind.as_str();
    if !matches!(kind, "drilled" | "clearance" | "tapped" | "tapered_tapped") {
        return Err(fail(
            "type",
            format!("unknown hole type `{kind}`: use drilled, clearance, tapped or tapered_tapped"),
        ));
    }
    // Drill diameter.
    let (mut drill, mut source, mut thread, nominal_d) = match kind {
        "drilled" => {
            let d = req
                .diameter
                .ok_or_else(|| fail("diameter", "enter the drill diameter"))?;
            // A drilled hole's head is sized from the (hidden) size when it
            // parses, as before R8; else from the drill itself.
            let nom = parse_in(&req.standard, req.size.trim(), false)
                .map(|t| t.major)
                .unwrap_or(d);
            (d, "given".to_string(), None, nom)
        }
        "clearance" => {
            let (nom, t) = nominal(req)?;
            let clr = match &t {
                Some(t) => t.clearance,
                None => unified::row(&req.size).map(|r| r.clearance.map(|c| c * IN)),
            };
            let Some(clr) = clr else {
                return Err(fail("type", format!("{} is a pipe thread: a clearance hole is for a screw (ISO metric or unified inch)", req.size.trim())));
            };
            let d = clr[fit_index(&req.fit)];
            (d, fit_name(&req.fit, &req.standard).to_string(), t, nom)
        }
        _ => {
            let (nom, t) = nominal(req)?;
            let t = t.expect("tapped sizes parse to a thread");
            let tapered = t.taper > 0.0;
            if kind == "tapered_tapped" && !tapered {
                return Err(fail("size", format!("{} is a parallel thread: a tapered tapped hole takes Rc (ISO 7-1) or NPT/NPTF sizes; use type tapped for it", t.designation)));
            }
            if kind == "tapped" && tapered {
                return Err(fail(
                    "type",
                    format!(
                        "{} is a taper thread: set type to tapered_tapped",
                        t.designation
                    ),
                ));
            }
            if t.internal == Some(false) {
                return Err(fail(
                    "size",
                    format!(
                        "{} is an external (bolt) thread; a tapped hole takes the internal form{}",
                        t.with_class(&t.class),
                        if t.family == "bspt" { ", Rc or Rp" } else { "" }
                    ),
                ));
            }
            let mut d = t.tap_drill;
            let mut src = format!("tap drill {}", t.tap_drill_label);
            if req.tap == "forming" {
                if !matches!(t.family, "iso_metric" | "unified") {
                    return Err(fail(
                        "tap",
                        "thread-forming taps are for ISO metric and unified threads",
                    ));
                }
                // Forming taps displace material: drill near the pitch diameter.
                d = ((t.major - 0.5 * t.pitch) * 20.0).round() / 20.0;
                src = format!("forming tap drill {}", trim(d));
            }
            (d, src, Some(t), nom)
        }
    };
    let tapped = matches!(kind, "tapped" | "tapered_tapped");
    if drill <= 0.0 {
        return Err(fail("diameter", "the hole diameter must be positive"));
    }
    // Class and hand.
    let mut thread_class = String::new();
    if let (true, Some(t)) = (tapped, thread.as_mut()) {
        let given = if req.thread_class.trim().is_empty()
            || req.thread_class.trim().eq_ignore_ascii_case("auto")
        {
            t.class.clone()
        } else {
            req.thread_class.clone()
        };
        thread_class = t.resolve_class(&given, true).map_err(|e| HoleError {
            field: "thread_class",
            message: e.message,
            nearest: e.nearest,
        })?;
        t.class = thread_class.clone();
        if req.hand == "left" {
            t.hand = "left";
        }
    }
    // Thread length and reamed taper.
    let mut thread_length = None;
    let mut relief = None;
    let mut taper = None;
    if let (true, Some(t)) = (tapped, thread.as_ref()) {
        let full_length = through || matches!(req.end.as_str(), "up_to_next" | "up_to_face");
        let td = if full_length && req.thread_through {
            None
        } else {
            let td = req
                .thread_depth
                .unwrap_or_else(|| t.thread_length.unwrap_or(1.5 * t.major));
            if td <= 0.0 {
                return Err(fail("thread_depth", "thread depth must be positive"));
            }
            Some(td)
        };
        if req.thread_relief {
            if td.is_none() {
                return Err(fail("thread_relief", "a thread relief sits below a blind thread: turn off Through thread, or turn off the relief"));
            }
            // DIN 76-1 internal undercut (approximation): d + 0.3 mm, 3 P long.
            relief = Some([t.major + 0.3, 3.0 * t.pitch]);
        }
        if let (Some(td), Some(dd), false) = (td, depth, through) {
            let r = relief.map(|r| r[1]).unwrap_or(0.0);
            if td > dd - r + 1e-9 {
                let fix = dd - r;
                return Err(fail(
                    "thread_depth",
                    if r > 0.0 {
                        format!("thread depth {} mm is deeper than the drill depth {} mm minus the {} mm thread relief: set thread depth to {} mm or less, or drill deeper (at least {} mm)", trim(td), trim(dd), trim(r), trim(fix.max(0.0)), trim(td + r))
                    } else {
                        format!("thread depth {} mm is deeper than the drill depth {} mm: set thread depth to {} mm or less, or drill deeper", trim(td), trim(dd), trim(dd))
                    },
                ));
            }
        }
        if t.taper > 0.0 && req.taper_bore == "reamed" {
            let len = td.or(depth).unwrap_or(t.thread_length.unwrap_or(10.0));
            let top = t.minor_internal;
            let bottom = top - t.taper * len;
            taper = Some([top, bottom, len]);
            drill = bottom;
            source = "reamed 1:16 taper".to_string();
        }
        thread_length = td;
    }
    // Head.
    let (head, fastener_id) = head(req, drill, nominal_d, &mut warnings)?;
    if let Some(h) = &head {
        if h.diameter() <= drill + 1e-9 {
            let what = match h {
                Head::Counterbore { .. } => "counterbore",
                Head::Countersink { .. } => "countersink",
                Head::Spotface { .. } => "spotface",
                Head::Counterdrill { .. } => "counterdrill",
            };
            return Err(fail(
                head_field(h),
                format!(
                    "the {what} Ø {} mm must be larger than the hole Ø {} mm",
                    trim(h.diameter()),
                    trim(drill)
                ),
            ));
        }
        if let (Some(dd), false) = (depth, through) {
            let hd = h.depth(drill);
            if hd >= dd - 1e-9 {
                return Err(fail(
                    "depth",
                    format!(
                        "the head is {} mm deep but the hole only {} mm: drill deeper than {} mm",
                        trim(hd),
                        trim(dd),
                        trim(hd)
                    ),
                ));
            }
        }
    }
    if let (Some(h), Some(td)) = (&head, thread_length) {
        let hd = h.depth(drill);
        if td <= hd + 1e-9 {
            return Err(fail("thread_depth", format!("thread depth {} mm ends inside the {} mm deep head: thread depth is measured from the entry face, so make it more than {} mm", trim(td), trim(hd), trim(hd))));
        }
    }
    let tip_angle = match req.bottom.as_str() {
        "flat" => None,
        _ if req.tip_angle > 0.0 && req.tip_angle < 180.0 => Some(req.tip_angle),
        _ => None,
    };
    let spec = to_spec(
        req,
        drill,
        thread.as_ref(),
        &thread_class,
        thread_length,
        depth,
        through,
        head.as_ref(),
    );
    let lines = callout_lines(&spec, 1, CalloutStyle::Iso);
    let callout = lines.join(" · ");
    Ok(ResolvedHole {
        drill,
        drill_source: source,
        thread: if tapped { thread } else { None },
        thread_class,
        thread_length,
        head,
        fastener: fastener_id,
        tip_angle,
        relief,
        taper,
        warnings,
        spec,
        lines,
        callout,
    })
}

fn head_field(h: &Head) -> &'static str {
    match h {
        Head::Counterbore { .. } => "cbore_diameter",
        Head::Countersink { .. } => "csink_diameter",
        Head::Spotface { .. } => "spotface_diameter",
        Head::Counterdrill { .. } => "cdrill_diameter",
    }
}

fn head(
    req: &HoleRequest,
    drill: f64,
    nominal_d: f64,
    warnings: &mut Vec<String>,
) -> Result<(Option<Head>, Option<&'static str>), HoleError> {
    let style = req.style.as_str();
    if style == "simple" || style.is_empty() {
        return Ok((None, None));
    }
    if !matches!(
        style,
        "counterbore" | "countersink" | "spotface" | "counterdrill"
    ) {
        return Err(fail("style", format!("unknown style `{style}`: use simple, counterbore, countersink, spotface or counterdrill")));
    }
    let metric_row = (req.standard == "iso")
        .then(|| metric::row(nominal_d))
        .flatten();
    let unified_row = (req.standard == "ansi_inch")
        .then(|| {
            unified::UNIFIED
                .iter()
                .find(|r| (r.d_in * IN - nominal_d).abs() < 1e-6)
        })
        .flatten();
    let size = if let Some(r) = metric_row {
        r.size.to_string()
    } else if let Some(r) = unified_row {
        r.size.to_string()
    } else {
        req.size.trim().to_string()
    };
    // Which fastener sizes the head.
    let fid: Option<&'static str> = match req.fastener.as_str() {
        "" | "auto" | "none" => match (style, req.standard.as_str()) {
            ("counterbore", "iso") => Some("iso4762"),
            ("counterbore", "ansi_inch") => Some("asme_shcs"),
            ("countersink", "iso") => Some("iso10642"),
            ("countersink", "ansi_inch") => Some("asme_flat82"),
            ("spotface", "iso") => Some("iso4032"),
            _ => None,
        },
        id => {
            let f = fastener(id).ok_or_else(|| {
                fail(
                    "fastener",
                    format!(
                        "unknown fastener `{id}`: use auto, {}",
                        FASTENERS
                            .iter()
                            .map(|f| f.id)
                            .collect::<Vec<_>>()
                            .join(", ")
                    ),
                )
            })?;
            if f.style != style {
                return Err(fail(
                    "fastener",
                    format!(
                        "a {} sits in a {}: set style to {}, or choose a fastener for a {style}",
                        f.label, f.style, f.style
                    ),
                ));
            }
            if f.family != req.standard {
                return Err(fail(
                    "fastener",
                    format!(
                        "{} is for {} holes; this hole is {}",
                        f.standard,
                        if f.family == "iso" {
                            "ISO metric"
                        } else {
                            "unified inch"
                        },
                        req.standard
                    ),
                ));
            }
            Some(f.id)
        }
    };
    let auto = matches!(req.fastener.as_str(), "" | "auto" | "none");
    let label = fid
        .and_then(fastener)
        .map(|f| f.standard)
        .unwrap_or("the tables");
    // Table values for the fastener; zero where the standard has none.
    let table: (f64, f64, f64) = match (fid, metric_row, unified_row) {
        (Some("iso4762"), Some(r), _) => (r.cbore_4762[0], r.cbore_4762[1], 0.0),
        (Some("iso7380"), Some(r), _) => (r.cbore_7380[0], r.cbore_7380[1], 0.0),
        (Some("iso10642"), Some(r), _) => (r.csink_10642, 0.0, 90.0),
        (Some("iso4032"), Some(r), _) if r.nut_4032[1] > 0.0 => {
            ((r.nut_4032[1] + 2.0).ceil(), 1.0, 0.0)
        }
        (Some("asme_shcs"), _, Some(r)) => (r.cbore[0] * IN, r.cbore[1] * IN, 0.0),
        (Some("asme_flat82"), _, Some(r)) => (r.csink * IN, 0.0, 82.0),
        _ => (0.0, 0.0, 0.0),
    };
    let missing = |what: &str, field: &'static str| -> HoleError {
        fail(
            field,
            format!(
                "{label} has no {size} {what}: enter the {} or pick another fastener",
                match field {
                    "cbore_diameter" => "counterbore Ø and depth",
                    "csink_diameter" => "countersink Ø",
                    _ => "spotface Ø",
                }
            ),
        )
    };
    // When the fastener table has no row: an explicit fastener is an error;
    // auto falls back to the pre-R8 rule of thumb and says so.
    let rule = |v: f64, what: &str, warnings: &mut Vec<String>| {
        warnings.push(format!(
            "no {label} {what} for {size}: sized by rule (Ø {} mm); enter it to override",
            trim(v)
        ));
        v
    };
    let head = match style {
        "counterbore" => {
            let d = match (req.cbore_diameter, table.0 > 0.0) {
                (Some(d), _) => d,
                (None, true) => table.0,
                (None, false) if auto => rule(drill * 1.8, "counterbore", warnings),
                _ => return Err(missing("counterbore", "cbore_diameter")),
            };
            let h = match (req.cbore_depth, table.1 > 0.0) {
                (Some(h), _) => h,
                (None, true) => table.1,
                (None, false) if auto || req.cbore_diameter.is_some() => drill,
                _ => return Err(missing("counterbore", "cbore_diameter")),
            };
            if h <= 0.0 {
                return Err(fail("cbore_depth", "counterbore depth must be positive"));
            }
            Head::Counterbore {
                diameter: d,
                depth: h,
            }
        }
        "countersink" => {
            let d = match (req.csink_diameter, table.0 > 0.0) {
                (Some(d), _) => d,
                (None, true) => table.0,
                (None, false) if auto => rule(drill * 2.0, "countersink", warnings),
                _ => return Err(missing("countersink", "csink_diameter")),
            };
            // Auto angle: the fastener's, else 90°.
            let a = req
                .csink_angle
                .unwrap_or(if table.2 > 0.0 { table.2 } else { 90.0 });
            if !(30.0..=150.0).contains(&a) {
                return Err(fail(
                    "csink_angle",
                    format!(
                        "countersink angle {}° is out of range: use 60°, 82°, 90°, 100° or 120°",
                        trim(a)
                    ),
                ));
            }
            Head::Countersink {
                diameter: d,
                angle: a,
            }
        }
        "spotface" => {
            let d = match (req.spotface_diameter, table.0 > 0.0) {
                (Some(d), _) => d,
                (None, true) => table.0,
                (None, false) => {
                    if !auto {
                        return Err(missing("nut", "spotface_diameter"));
                    }
                    rule((2.0 * nominal_d.max(drill)).ceil(), "spotface", warnings)
                }
            };
            let h = req.spotface_depth.unwrap_or(1.0);
            if h <= 0.0 {
                return Err(fail("spotface_depth", "spotface depth must be positive"));
            }
            Head::Spotface {
                diameter: d,
                depth: h,
            }
        }
        _ => {
            let d = req
                .cdrill_diameter
                .ok_or_else(|| fail("cdrill_diameter", "enter the counterdrill Ø"))?;
            let h = req
                .cdrill_depth
                .ok_or_else(|| fail("cdrill_depth", "enter the counterdrill depth"))?;
            Head::Counterdrill {
                diameter: d,
                depth: h,
                angle: req.cdrill_angle.unwrap_or(118.0),
            }
        }
    };
    Ok((Some(head), fid))
}

// ------------------------------------------------------------------ callouts

/// The hole as drawings and PMI see it (a drawing's `HoleSpec`). Older
/// drawings store only the first nine fields; the rest default.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct HoleSpec {
    /// `iso`, `ansi_inch`, `bsp` or `npt`.
    #[serde(default)]
    pub standard: String,
    #[serde(default)]
    pub size: String,
    /// `tapped`, `tapered_tapped`, `clearance` or `simple`.
    pub kind: String,
    /// `close`, `normal` or `loose` (clearance holes).
    #[serde(default = "normal_fit")]
    pub fit: String,
    /// Depth of the hole, or of the thread for a tapped hole.
    #[serde(default)]
    pub depth: Option<f64>,
    #[serde(default)]
    pub through: bool,
    /// Drill diameter (the tap drill for a tapped hole).
    #[serde(default)]
    pub diameter: Option<f64>,
    #[serde(default)]
    pub cbore: Option<Counterbore>,
    #[serde(default)]
    pub csink: Option<Countersink>,
    /// R8: spotface, counterdrill, the thread as written, the drill depth of a
    /// blind tapped hole, and the fastener the head is for.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub spotface: Option<Counterbore>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub counterdrill: Option<Counterdrill>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub thread: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub drill_depth: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fastener: Option<String>,
}

fn normal_fit() -> String {
    "normal".into()
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Counterbore {
    #[serde(default)]
    pub diameter: Option<f64>,
    #[serde(default)]
    pub depth: Option<f64>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Countersink {
    #[serde(default)]
    pub diameter: Option<f64>,
    #[serde(default = "ninety")]
    pub angle: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Counterdrill {
    pub diameter: f64,
    pub depth: f64,
    #[serde(default = "one_eighteen")]
    pub angle: f64,
}

fn ninety() -> f64 {
    90.0
}
fn one_eighteen() -> f64 {
    118.0
}

#[allow(clippy::too_many_arguments)]
fn to_spec(
    req: &HoleRequest,
    drill: f64,
    thread: Option<&ThreadSpec>,
    class: &str,
    thread_length: Option<f64>,
    depth: Option<f64>,
    through: bool,
    head: Option<&Head>,
) -> HoleSpec {
    let tapped = matches!(req.kind.as_str(), "tapped" | "tapered_tapped");
    let kind = match req.kind.as_str() {
        "drilled" => "simple",
        k => k,
    };
    let depth_out = if through {
        None
    } else if tapped {
        thread_length.or(depth)
    } else {
        depth
    };
    HoleSpec {
        standard: req.standard.clone(),
        size: req.size.trim().to_string(),
        kind: kind.to_string(),
        fit: if req.fit.is_empty() {
            "normal".into()
        } else {
            req.fit.clone()
        },
        depth: depth_out,
        through: through && (!tapped || thread_length.is_none()),
        diameter: Some(drill),
        cbore: match head {
            Some(Head::Counterbore { diameter, depth }) => Some(Counterbore {
                diameter: Some(*diameter),
                depth: Some(*depth),
            }),
            _ => None,
        },
        csink: match head {
            Some(Head::Countersink { diameter, angle }) => Some(Countersink {
                diameter: Some(*diameter),
                angle: *angle,
            }),
            _ => None,
        },
        spotface: match head {
            Some(Head::Spotface { diameter, depth }) => Some(Counterbore {
                diameter: Some(*diameter),
                depth: Some(*depth),
            }),
            _ => None,
        },
        counterdrill: match head {
            Some(Head::Counterdrill {
                diameter,
                depth,
                angle,
            }) => Some(Counterdrill {
                diameter: *diameter,
                depth: *depth,
                angle: *angle,
            }),
            _ => None,
        },
        thread: thread.filter(|_| tapped).map(|t| t.with_class(class)),
        drill_depth: if tapped && (!through || thread_length.is_some()) {
            if through {
                None
            } else {
                depth
            }
        } else {
            None
        },
        fastener: Some(req.fastener.clone()),
    }
    .tidy(through)
}

impl HoleSpec {
    fn tidy(mut self, _through: bool) -> Self {
        if self
            .fastener
            .as_deref()
            .is_some_and(|f| f.is_empty() || f == "auto")
        {
            self.fastener = None;
        }
        self
    }
}

/// ISO (ISO 129-1 / ISO 15786 symbols) or ASME Y14.5 conventions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CalloutStyle {
    Iso,
    Asme,
}

/// Depth symbol (ISO 129-1:2018 and ASME Y14.5 share it).
pub const DEPTH: &str = "↧";

/// Callout lines for a hole: the thread (ISO) or the drill (ASME) first, then
/// the other, then the counterbore, countersink, spotface or counterdrill.
/// `count` > 1 prefixes the first line (`4× `). The one formatter: the Hole
/// feature, drawings and PMI all call it.
pub fn callout_lines(spec: &HoleSpec, count: u32, style: CalloutStyle) -> Vec<String> {
    let x = match style {
        CalloutStyle::Iso => "×",
        CalloutStyle::Asme => "X",
    };
    let depth_txt = |through: bool, d: Option<f64>| match (through, d) {
        (true, _) => " THRU".to_string(),
        (false, Some(d)) => format!(" {DEPTH} {}", trim(d)),
        _ => String::new(),
    };
    let tapped = matches!(spec.kind.as_str(), "tapped" | "tapered_tapped");
    // Older drawings carry only size and kind: derive what is missing.
    let parsed = if tapped || spec.kind == "clearance" {
        parse_in(&spec.standard, &spec.size, spec.kind == "tapered_tapped").ok()
    } else {
        None
    };
    let mut lines = Vec::new();
    if tapped {
        let thread = spec
            .thread
            .clone()
            .or_else(|| parsed.as_ref().map(|t| t.with_class(t.internal_class)))
            .unwrap_or_else(|| spec.size.clone());
        let thread_line = format!("{thread}{}", depth_txt(spec.through, spec.depth));
        let drill_line = match (spec.diameter, spec.drill_depth) {
            (Some(d), Some(dd)) if !spec.through => {
                Some(format!("⌀{} {DEPTH} {}", trim(d), trim(dd)))
            }
            (Some(d), None) if !spec.through && spec.depth.is_some() && spec.thread.is_some() => {
                Some(format!("⌀{} THRU", trim(d)))
            }
            _ => None,
        };
        match (style, drill_line) {
            (CalloutStyle::Asme, Some(dl)) => {
                lines.push(dl);
                lines.push(thread_line);
            }
            (_, dl) => {
                lines.push(thread_line);
                lines.extend(dl);
            }
        }
    } else {
        let d = spec
            .diameter
            .or_else(|| {
                parsed
                    .as_ref()
                    .and_then(|t| t.clearance)
                    .map(|c| c[fit_index(&spec.fit)])
            })
            .unwrap_or(0.0);
        lines.push(format!(
            "⌀{}{}",
            trim(d),
            depth_txt(spec.through, spec.depth)
        ));
    }
    let table_head = |f: &dyn Fn(&metric::MetricRow) -> f64,
                      g: &dyn Fn(&unified::UnifiedRow) -> f64|
     -> Option<f64> {
        let t = parsed.as_ref()?;
        match t.family {
            "iso_metric" => metric::row(t.major).map(f).filter(|v| *v > 0.0),
            "unified" => unified::row(&t.size).map(g).filter(|v| *v > 0.0),
            _ => None,
        }
    };
    if let Some(cb) = &spec.cbore {
        let d = cb
            .diameter
            .or_else(|| table_head(&|r| r.cbore_4762[0], &|r| r.cbore[0] * IN));
        let h = cb
            .depth
            .or_else(|| table_head(&|r| r.cbore_4762[1], &|r| r.cbore[1] * IN));
        let mut s = String::from("⌴");
        if let Some(d) = d {
            s.push_str(&format!(" ⌀{}", trim(d)));
        }
        if let Some(h) = h {
            s.push_str(&format!(" {DEPTH} {}", trim(h)));
        }
        lines.push(s);
    }
    if let Some(cs) = &spec.csink {
        let d = cs
            .diameter
            .or_else(|| table_head(&|r| r.csink_10642, &|r| r.csink * IN));
        let mut s = String::from("⌵");
        if let Some(d) = d {
            s.push_str(&format!(" ⌀{}", trim(d)));
        }
        s.push_str(&format!(" {x} {}°", trim(cs.angle)));
        lines.push(s);
    }
    if let Some(sf) = &spec.spotface {
        let mut s = String::from("SF");
        if let Some(d) = sf.diameter {
            s.push_str(&format!(" ⌀{}", trim(d)));
        }
        if let Some(h) = sf.depth {
            s.push_str(&format!(" {DEPTH} {}", trim(h)));
        }
        lines.push(s);
    }
    if let Some(cd) = &spec.counterdrill {
        lines.push(format!(
            "⌀{} {DEPTH} {} {x} {}°",
            trim(cd.diameter),
            trim(cd.depth),
            trim(cd.angle)
        ));
    }
    if count > 1 {
        if let Some(first) = lines.first_mut() {
            *first = format!("{count}{x} {first}");
        }
    }
    lines
}

/// A cosmetic thread's note: `M6x1-6H ↧ 10`.
pub fn thread_note(designation_with_class: &str, length: Option<f64>, through: bool) -> String {
    match (through, length) {
        (true, _) => format!("{designation_with_class} THRU"),
        (false, Some(l)) => format!("{designation_with_class} {DEPTH} {}", trim(l)),
        _ => designation_with_class.to_string(),
    }
}
