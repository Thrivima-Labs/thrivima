//! Post-processors: G-code from data-driven machine templates.
//!
//! A [`PostDef`] is plain data (JSON): line templates with `{placeholders}`,
//! number formats, modal rules and feature flags (arcs, canned cycles). One
//! generic engine turns toolpaths into text for any dialect, so a new
//! machine, or a user's tweak of a built-in one, is a JSON edit rather than
//! code. Built-ins live in `posts/*.json`.

use crate::geom::{dist, P2, P3};
use crate::tool::Tool;
use crate::toolpath::{
    arc_points, arc_sweep, expand_cycle, Coolant, CycleKind, Move, MoveKind, Toolpath,
};
use crate::CamError;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

const BUILTIN: &[(&str, &str)] = &[
    ("grbl", include_str!("../posts/grbl.json")),
    ("linuxcnc", include_str!("../posts/linuxcnc.json")),
    ("fanuc", include_str!("../posts/fanuc.json")),
    ("haas", include_str!("../posts/haas.json")),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineNumbers {
    #[serde(default)]
    pub enabled: bool,
    #[serde(default = "d_ten")]
    pub start: u32,
    #[serde(default = "d_ten")]
    pub step: u32,
}
fn d_ten() -> u32 {
    10
}
impl Default for LineNumbers {
    fn default() -> Self {
        Self {
            enabled: false,
            start: 10,
            step: 10,
        }
    }
}

/// Decimal places per kind of word, and how numbers are written.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Numbers {
    pub xyz: u32,
    pub xyz_inch: u32,
    pub feed: u32,
    pub feed_inch: u32,
    /// Always write a decimal point on lengths and feeds ("X10."): Fanuc
    /// reads a bare integer as the least input increment (µm), not mm.
    #[serde(default)]
    pub decimal_point: bool,
    /// Keep trailing zeros ("X10.500") instead of trimming them.
    #[serde(default)]
    pub trailing_zeros: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Modal {
    /// Leave out the motion code when it is the active one.
    #[serde(default = "yes")]
    pub motion: bool,
    /// Leave out axis words whose value does not change.
    #[serde(default = "yes")]
    pub axes: bool,
    #[serde(default = "yes")]
    pub feed: bool,
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Codes {
    pub rapid: String,
    pub linear: String,
    pub cw: String,
    pub ccw: String,
    pub mm: String,
    pub inch: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoolantCodes {
    pub flood: String,
    pub mist: String,
    pub air: String,
    pub off: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Arcs {
    pub enabled: bool,
    /// Helices (arcs with a Z change) as G2/G3; else they are linearised.
    #[serde(default = "yes")]
    pub helical: bool,
    /// Longer arcs (and full circles) are split into pieces of at most this (degrees).
    #[serde(default = "d_sweep")]
    pub max_sweep: f64,
    /// Chord tolerance when arcs are written as lines (mm).
    #[serde(default = "d_tol")]
    pub tolerance: f64,
}
fn d_sweep() -> f64 {
    180.0
}
fn d_tol() -> f64 {
    0.002
}

/// Canned drilling cycles; absent when the controller has none (they are
/// then written as G0/G1 moves).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Cycles {
    pub drill: String,
    pub dwell: String,
    pub peck: String,
    pub chip_break: String,
    pub cancel: String,
    /// Return to the initial level (G98) after each hole.
    pub retract_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PostDef {
    pub id: String,
    pub name: String,
    #[serde(default = "d_ext")]
    pub extension: String,
    /// How a comment is written: `{}` is the text.
    pub comment: String,
    /// Comment text in capitals (older ISO controls).
    #[serde(default)]
    pub uppercase_comments: bool,
    /// Comment text limited to ASCII (Ø becomes "D").
    #[serde(default = "yes")]
    pub ascii_comments: bool,
    #[serde(default)]
    pub line_numbers: LineNumbers,
    #[serde(default = "d_sep")]
    pub separator: String,
    pub numbers: Numbers,
    pub modal: Modal,
    pub codes: Codes,
    /// Templates. Placeholders: name, program, comment, units, wcs, t, h,
    /// tool_desc, s, x, y, z, clearance, coolant, blend; `{key:0N}` pads to
    /// N digits; `{!key}` drops the line when the value is empty. A line
    /// that renders empty is dropped.
    pub header: Vec<String>,
    pub tool_change: Vec<String>,
    /// After a tool change: spindle, coolant and the move to the first point
    /// at clearance (the engine assumes the tool ends there).
    pub tool_start: Vec<String>,
    /// Spindle speed change without a tool change.
    pub spindle_on: String,
    pub spindle_off: String,
    pub coolant: CoolantCodes,
    pub arcs: Arcs,
    #[serde(default)]
    pub cycles: Option<Cycles>,
    /// Dwell for expanded cycles, `{p}` in seconds or milliseconds.
    pub dwell: String,
    #[serde(default)]
    pub dwell_ms: bool,
    /// A comment with the operation's name before each toolpath.
    #[serde(default = "yes")]
    pub op_comments: bool,
    pub footer: Vec<String>,
}
fn d_ext() -> String {
    "nc".into()
}
fn d_sep() -> String {
    " ".into()
}

/// What to post: the toolpaths of one setup in order.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Program {
    #[serde(default)]
    pub name: String,
    #[serde(default = "d_prog")]
    pub number: u32,
    /// "mm" or "inch".
    #[serde(default = "d_units")]
    pub units: String,
    /// 54..59 for G54..G59.
    #[serde(default = "d_wcs")]
    pub work_offset: u32,
    pub toolpaths: Vec<Toolpath>,
    pub tools: BTreeMap<String, Tool>,
    #[serde(default)]
    pub comment: String,
    /// Clearance height (WCS, mm): where tool changes start and end.
    pub safe_z: f64,
    /// Operation names by id, for comments.
    #[serde(default)]
    pub op_names: BTreeMap<String, String>,
}
fn d_prog() -> u32 {
    1
}
fn d_units() -> String {
    "mm".into()
}
fn d_wcs() -> u32 {
    54
}

#[derive(Debug, Clone, Serialize)]
pub struct PostOutput {
    pub text: String,
    pub lines: usize,
    pub warnings: Vec<String>,
    pub extension: String,
}

/// Built-in posts: (id, name).
pub fn builtin() -> Vec<(String, String)> {
    BUILTIN
        .iter()
        .filter_map(|(id, src)| {
            let v: Value = serde_json::from_str(src).ok()?;
            Some((id.to_string(), v.get("name")?.as_str()?.to_string()))
        })
        .collect()
}

fn builtin_value(id: &str) -> Option<Value> {
    BUILTIN
        .iter()
        .find(|(i, _)| *i == id)
        .and_then(|(_, s)| serde_json::from_str(s).ok())
}

fn merge(base: &mut Value, over: &Value) {
    match (base, over) {
        (Value::Object(b), Value::Object(o)) => {
            for (k, v) in o {
                match b.get_mut(k) {
                    Some(bv) if bv.is_object() && v.is_object() => merge(bv, v),
                    _ => {
                        b.insert(k.clone(), v.clone());
                    }
                }
            }
        }
        (b, o) => *b = o.clone(),
    }
}

/// A post from a built-in id (`"grbl"`), a full definition, or a
/// customisation `{ "base": "grbl", …overrides }` merged over the base.
pub fn resolve(spec: &Value) -> Result<PostDef, CamError> {
    let v = match spec {
        Value::String(id) => {
            builtin_value(id).ok_or_else(|| CamError::Post(format!("no post called `{id}`")))?
        }
        Value::Object(o) => match o.get("base").and_then(Value::as_str) {
            Some(id) => {
                let mut b = builtin_value(id)
                    .ok_or_else(|| CamError::Post(format!("no post called `{id}`")))?;
                let mut over = spec.clone();
                if let Some(m) = over.as_object_mut() {
                    m.remove("base");
                }
                merge(&mut b, &over);
                b
            }
            None => spec.clone(),
        },
        _ => return Err(CamError::Post("a post is an id or an object".into())),
    };
    serde_json::from_value(v).map_err(|e| CamError::Post(e.to_string()))
}

/// A number as the dialect writes it.
pub fn format_number(v: f64, decimals: u32, point: bool, trailing: bool) -> String {
    let mut s = format!("{:.*}", decimals as usize, v);
    if s.contains('.') && !trailing {
        s = s.trim_end_matches('0').to_string();
        if s.ends_with('.') && !point {
            s.pop();
        }
    } else if !s.contains('.') && point {
        s.push('.');
    }
    // "-0" and "-0." read as zero but look like a sign error.
    if s.starts_with('-') && s[1..].chars().all(|c| c == '0' || c == '.') {
        s.remove(0);
    }
    s
}

fn sanitize_comment(def: &PostDef, text: &str) -> String {
    let mut s: String = text
        .replace(['Ø', 'ø'], "D")
        .replace('°', " deg")
        .replace('×', "x")
        .chars()
        .filter(|c| !matches!(c, '(' | ')' | ';' | '\n' | '\r'))
        .collect();
    if def.ascii_comments {
        s = s.chars().filter(char::is_ascii).collect();
    }
    if def.uppercase_comments {
        s = s.to_uppercase();
    }
    s.trim().to_string()
}

/// Render a template line; `None` when the line is to be dropped.
fn render(tpl: &str, vars: &BTreeMap<&str, String>) -> Result<Option<String>, CamError> {
    let mut out = String::new();
    let mut rest = tpl;
    while let Some(i) = rest.find('{') {
        out.push_str(&rest[..i]);
        let j = rest[i..]
            .find('}')
            .ok_or_else(|| CamError::Post(format!("unclosed placeholder in `{tpl}`")))?
            + i;
        let mut key = &rest[i + 1..j];
        let required = key.starts_with('!');
        if required {
            key = &key[1..];
        }
        let (name, pad) = match key.split_once(':') {
            Some((n, p)) => (n, Some(p)),
            None => (key, None),
        };
        let v = vars.get(name).ok_or_else(|| {
            CamError::Post(format!("unknown placeholder `{{{name}}}` in `{tpl}`"))
        })?;
        if required && v.is_empty() {
            return Ok(None);
        }
        match pad
            .and_then(|p| p.strip_prefix('0'))
            .and_then(|w| w.parse::<usize>().ok())
        {
            Some(w) => out.push_str(&format!("{v:0>w$}")),
            None => out.push_str(v),
        }
        rest = &rest[j + 1..];
    }
    out.push_str(rest);
    let line = out.split_whitespace().collect::<Vec<_>>().join(" ");
    Ok((!line.is_empty()).then_some(line))
}

struct Writer<'a> {
    def: &'a PostDef,
    inch: bool,
    lines: Vec<String>,
    n: u32,
    /// Last written axis words, and the position the controller reads from them (mm).
    words: [Option<String>; 3],
    pos: [Option<f64>; 3],
    motion: Option<String>,
    feed: Option<String>,
    /// The active canned cycle's code and parameters, for modal repeats.
    cycle: Option<String>,
}

impl Writer<'_> {
    fn scale(&self) -> f64 {
        if self.inch {
            1.0 / 25.4
        } else {
            1.0
        }
    }
    fn len(&self, v: f64) -> String {
        let n = &self.def.numbers;
        format_number(
            v * self.scale(),
            if self.inch { n.xyz_inch } else { n.xyz },
            n.decimal_point,
            n.trailing_zeros,
        )
    }
    /// The value a written length is read back as, in mm.
    fn snapped(&self, v: f64) -> f64 {
        self.len(v).parse::<f64>().unwrap_or(v * self.scale()) / self.scale()
    }
    fn feed_text(&self, f: f64) -> String {
        let n = &self.def.numbers;
        format_number(
            f * self.scale(),
            if self.inch { n.feed_inch } else { n.feed },
            n.decimal_point,
            n.trailing_zeros,
        )
    }
    fn emit(&mut self, line: String) {
        let numbered = self.def.line_numbers.enabled
            && !line.starts_with('%')
            && !line.starts_with('O')
            && !line.starts_with('(');
        if numbered {
            self.lines
                .push(format!("N{}{}{}", self.n, self.def.separator, line));
            self.n += self.def.line_numbers.step;
        } else {
            self.lines.push(line);
        }
    }
    fn comment(&mut self, text: &str) {
        let t = sanitize_comment(self.def, text);
        if !t.is_empty() {
            let c = self.def.comment.replace("{}", &t);
            self.emit(c);
        }
    }
    fn template(&mut self, tpls: &[String], vars: &BTreeMap<&str, String>) -> Result<(), CamError> {
        for t in tpls {
            if let Some(l) = render(t, vars)? {
                self.emit(l);
            }
        }
        Ok(())
    }
    fn cancel_cycle(&mut self) {
        if self.cycle.take().is_some() {
            if let Some(c) = &self.def.cycles {
                let l = c.cancel.clone();
                self.emit(l);
            }
            self.motion = None;
        }
    }
    /// Axis words for `p` that differ from the last written ones; updates the state.
    fn axes(&mut self, p: P3) -> Vec<String> {
        let mut w = Vec::new();
        for (k, letter) in ["X", "Y", "Z"].iter().enumerate() {
            let t = self.len(p[k]);
            if !self.def.modal.axes || self.words[k].as_deref() != Some(t.as_str()) {
                w.push(format!("{letter}{t}"));
            }
            self.words[k] = Some(t);
            self.pos[k] = Some(self.snapped(p[k]));
        }
        w
    }
    fn motion_line(&mut self, code: &str, mut words: Vec<String>, feed: Option<f64>) {
        let mut parts = Vec::new();
        if !self.def.modal.motion || self.motion.as_deref() != Some(code) {
            parts.push(code.to_string());
            self.motion = Some(code.to_string());
        }
        parts.append(&mut words);
        if let Some(f) = feed {
            let t = self.feed_text(f);
            if !self.def.modal.feed || self.feed.as_deref() != Some(t.as_str()) {
                parts.push(format!("F{t}"));
                self.feed = Some(t);
            }
        }
        let l = parts.join(&self.def.separator);
        self.emit(l);
    }
    fn current(&self) -> Option<P3> {
        Some([self.pos[0]?, self.pos[1]?, self.pos[2]?])
    }
    fn set_known(&mut self, p: P3) {
        for (k, v) in p.iter().enumerate() {
            self.words[k] = Some(self.len(*v));
            self.pos[k] = Some(self.snapped(*v));
        }
    }
    fn rapid(&mut self, p: P3) {
        let code = self.def.codes.rapid.clone();
        let w = self.axes(p);
        if !w.is_empty() {
            self.motion_line(&code, w, None);
        }
    }
    fn linear(&mut self, p: P3, feed: f64) {
        let code = self.def.codes.linear.clone();
        let w = self.axes(p);
        if !w.is_empty() {
            self.motion_line(&code, w, Some(feed));
        }
    }
    /// One arc piece (at most the dialect's sweep) from the current position.
    fn arc_piece(&mut self, to: P3, center: P2, cw: bool, feed: f64, full: bool) {
        let Some(s) = self.current() else {
            self.linear(to, feed);
            return;
        };
        let e = [self.snapped(to[0]), self.snapped(to[1])];
        let xy_same = dist([s[0], s[1]], e) < 1e-9;
        if !full && xy_same {
            // Rounding collapsed start and end XY to the same coordinates:
            // emitting G2/G3 with unchanged XY and non-zero I/J makes CNC
            // controllers cut a full 360° circle. Degrade to linear (or skip
            // if Z is also unchanged at rounded precision).
            self.linear(to, feed);
            return;
        }
        // Rounding moves the ends: put the centre on their bisector so both
        // radii agree (GRBL rejects arcs whose radii differ by > 0.005 mm).
        let c = if !xy_same {
            let m = [(s[0] + e[0]) * 0.5, (s[1] + e[1]) * 0.5];
            let n = [-(e[1] - s[1]), e[0] - s[0]];
            let nn = n[0] * n[0] + n[1] * n[1];
            let t = ((center[0] - m[0]) * n[0] + (center[1] - m[1]) * n[1]) / nn;
            [m[0] + n[0] * t, m[1] + n[1] * t]
        } else {
            center
        };
        let mut w = self.axes(to);
        let n = &self.def.numbers;
        let dec = if self.inch { n.xyz_inch } else { n.xyz };
        let sc = self.scale();
        w.push(format!(
            "I{}",
            format_number((c[0] - s[0]) * sc, dec, n.decimal_point, n.trailing_zeros)
        ));
        w.push(format!(
            "J{}",
            format_number((c[1] - s[1]) * sc, dec, n.decimal_point, n.trailing_zeros)
        ));
        let code = if cw {
            self.def.codes.cw.clone()
        } else {
            self.def.codes.ccw.clone()
        };
        self.motion_line(&code, w, Some(feed));
    }
    fn arc(&mut self, from: P3, m: &Move, center: P2, cw: bool) {
        let helix = (m.to[2] - from[2]).abs() > 1e-9;
        if !self.def.arcs.enabled || (helix && !self.def.arcs.helical) {
            for p in arc_points(from, m.to, center, cw, self.def.arcs.tolerance) {
                self.linear(p, m.feed);
            }
            return;
        }
        let a0 = (from[1] - center[1]).atan2(from[0] - center[0]);
        let a1 = (m.to[1] - center[1]).atan2(m.to[0] - center[0]);
        let full = dist([from[0], from[1]], [m.to[0], m.to[1]]) < 1e-9;
        let sweep = arc_sweep(a0, a1, cw, full);
        let max = self.def.arcs.max_sweep.clamp(1.0, 360.0).to_radians();
        let pieces = ((sweep.abs() / max) - 1e-9).ceil().max(1.0) as usize;
        let r0 = dist([from[0], from[1]], center);
        let r1 = dist([m.to[0], m.to[1]], center);
        for k in 1..=pieces {
            let t = k as f64 / pieces as f64;
            let p = if k == pieces {
                m.to
            } else {
                let a = a0 + sweep * t;
                let r = r0 + (r1 - r0) * t;
                [
                    center[0] + r * a.cos(),
                    center[1] + r * a.sin(),
                    from[2] + (m.to[2] - from[2]) * t,
                ]
            };
            self.arc_piece(p, center, cw, m.feed, full && pieces == 1);
        }
    }
}

fn coolant_code(def: &PostDef, c: Coolant) -> String {
    match c {
        Coolant::Off => String::new(),
        Coolant::Flood => def.coolant.flood.clone(),
        Coolant::Mist => def.coolant.mist.clone(),
        Coolant::Air => def.coolant.air.clone(),
    }
}

fn dwell_text(def: &PostDef, seconds: f64) -> String {
    if def.dwell_ms {
        format_number(seconds * 1000.0, 0, false, false)
    } else {
        format_number(seconds, 3, def.numbers.decimal_point, false)
    }
}

/// Write a program in a dialect.
pub fn post(def: &PostDef, program: &Program) -> Result<PostOutput, CamError> {
    let inch = match program.units.as_str() {
        "mm" => false,
        "inch" | "in" => true,
        u => return Err(CamError::Post(format!("unknown units `{u}` (mm or inch)"))),
    };
    if !(54..=59).contains(&program.work_offset) {
        return Err(CamError::Post(format!(
            "work offset G{} is not one of G54 to G59",
            program.work_offset
        )));
    }
    let mut w = Writer {
        def,
        inch,
        lines: Vec::new(),
        n: def.line_numbers.start,
        words: [None, None, None],
        pos: [None; 3],
        motion: None,
        feed: None,
        cycle: None,
    };
    let mut warnings = Vec::new();
    let mut vars: BTreeMap<&str, String> = BTreeMap::new();
    vars.insert(
        "name",
        sanitize_comment(
            def,
            if program.name.is_empty() {
                "Program"
            } else {
                &program.name
            },
        ),
    );
    vars.insert("program", program.number.to_string());
    vars.insert("comment", sanitize_comment(def, &program.comment));
    vars.insert(
        "units",
        if inch {
            def.codes.inch.clone()
        } else {
            def.codes.mm.clone()
        },
    );
    vars.insert("wcs", format!("G{}", program.work_offset));
    vars.insert("clearance", w.len(program.safe_z));
    vars.insert("blend", w.len(0.01));
    for k in ["t", "h", "tool_desc", "s", "x", "y", "z", "coolant"] {
        vars.insert(k, String::new());
    }
    w.template(&def.header, &vars)?;

    let mut tool_on: Option<u32> = None;
    let mut rpm_on: Option<f64> = None;
    let mut coolant_on = Coolant::Off;
    for (ti, tp) in program.toolpaths.iter().enumerate() {
        if tp.moves.is_empty() {
            continue;
        }
        let tool = program.tools.get(&tp.tool);
        let number = if tp.tool_number > 0 {
            tp.tool_number
        } else {
            tool.map_or(0, |t| t.number)
        };
        if tp.rpm <= 0.0 {
            warnings.push(format!("Toolpath {} has no spindle speed", ti + 1));
        }
        w.cancel_cycle();
        if def.op_comments {
            let name = program
                .op_names
                .get(&tp.op)
                .cloned()
                .unwrap_or_else(|| tp.op.clone());
            w.comment(&name);
        }
        let first = tp.moves[0].to;
        let start = [first[0], first[1], program.safe_z];
        if tool_on != Some(number) {
            let desc = tool.map_or_else(
                || format!("T{number}"),
                |t| {
                    if t.name.is_empty() {
                        t.describe()
                    } else {
                        t.name.clone()
                    }
                },
            );
            vars.insert("t", number.to_string());
            vars.insert("h", number.to_string());
            vars.insert("tool_desc", sanitize_comment(def, &desc));
            vars.insert("s", format_number(tp.rpm, 0, false, false));
            vars.insert("x", w.len(start[0]));
            vars.insert("y", w.len(start[1]));
            vars.insert("z", w.len(start[2]));
            vars.insert("coolant", coolant_code(def, tp.coolant));
            w.template(&def.tool_change, &vars)?;
            w.template(&def.tool_start, &vars)?;
            // The templates leave the tool over the first point at clearance.
            w.set_known(start);
            w.motion = None;
            w.feed = None;
            tool_on = Some(number);
            rpm_on = Some(tp.rpm);
            coolant_on = tp.coolant;
        } else {
            if rpm_on != Some(tp.rpm) {
                vars.insert("s", format_number(tp.rpm, 0, false, false));
                if let Some(l) = render(&def.spindle_on, &vars)? {
                    w.emit(l);
                }
                rpm_on = Some(tp.rpm);
            }
            if coolant_on != tp.coolant {
                let code = if tp.coolant == Coolant::Off {
                    def.coolant.off.clone()
                } else {
                    coolant_code(def, tp.coolant)
                };
                if !code.is_empty() {
                    w.emit(code);
                }
                coolant_on = tp.coolant;
            }
        }
        for (mi, m) in tp.moves.iter().enumerate() {
            let from = w.current();
            // With canned cycles, the cycle block itself rapids to the next hole at
            // the initial level and down to R: the toolpath's own travel there
            // (across at clearance, then down) is left out so the cycle stays modal.
            if def.cycles.is_some() && m.kind == MoveKind::Rapid {
                let same_xy = |n: &Move| dist([n.to[0], n.to[1]], [m.to[0], m.to[1]]) < 1e-9;
                let drill_next = tp
                    .moves
                    .get(mi + 1)
                    .is_some_and(|n| n.cycle.is_some() && same_xy(n));
                let drop_then_drill =
                    tp.moves.get(mi + 1).is_some_and(|n| {
                        n.kind == MoveKind::Rapid && same_xy(n) && n.to[2] <= m.to[2]
                    }) && tp
                        .moves
                        .get(mi + 2)
                        .is_some_and(|n| n.cycle.is_some() && same_xy(n));
                let at_level =
                    from.is_some_and(|f| (f[2] - m.to[2]).abs() < 1e-6 || m.to[2] < f[2]);
                if (drill_next || drop_then_drill) && at_level && from.is_some() {
                    continue;
                }
            }
            if m.kind != MoveKind::Drill {
                w.cancel_cycle();
            }
            match (m.cycle, m.arc) {
                (Some(c), _) => {
                    let Some(f) = from else {
                        warnings.push("A drilling cycle with no known start was skipped".into());
                        continue;
                    };
                    match &def.cycles {
                        Some(cy) => {
                            // G98 returns to the level the cycle starts from: make that the clearance.
                            if (f[2] - c.clearance).abs() > 1e-6 {
                                w.cancel_cycle();
                                w.rapid([f[0], f[1], c.clearance]);
                            }
                            let code = match c.kind {
                                CycleKind::Drill => cy.drill.clone(),
                                CycleKind::Dwell => cy.dwell.clone(),
                                CycleKind::Peck => cy.peck.clone(),
                                CycleKind::ChipBreak => cy.chip_break.clone(),
                            };
                            let mut params = vec![
                                format!("Z{}", w.len(m.to[2])),
                                format!("R{}", w.len(c.retract)),
                            ];
                            if matches!(c.kind, CycleKind::Peck | CycleKind::ChipBreak) {
                                params.push(format!("Q{}", w.len(c.peck)));
                            }
                            if c.kind == CycleKind::Dwell {
                                params.push(format!("P{}", dwell_text(def, c.dwell)));
                            }
                            params.push(format!("F{}", w.feed_text(m.feed)));
                            let key = format!("{code} {}", params.join(" "));
                            let xy = [
                                format!("X{}", w.len(m.to[0])),
                                format!("Y{}", w.len(m.to[1])),
                            ];
                            let line = if w.cycle.as_deref() == Some(key.as_str()) {
                                xy.join(&def.separator)
                            } else {
                                let mut parts = vec![cy.retract_mode.clone(), code.clone()];
                                parts.extend(xy.iter().cloned());
                                parts.extend(params);
                                parts.join(&def.separator)
                            };
                            w.emit(line);
                            w.cycle = Some(key);
                            w.motion = Some(code);
                            w.feed = None;
                            w.set_known([m.to[0], m.to[1], c.clearance]);
                        }
                        None => {
                            // No canned cycles: feed only into uncut depth, rapid everywhere else.
                            let mut deepest = c.retract;
                            for p in expand_cycle(f, m.to, &c) {
                                if p[2] < deepest - 1e-9 {
                                    w.linear(p, m.feed);
                                    deepest = p[2];
                                    if (p[2] - m.to[2]).abs() < 1e-9
                                        && c.dwell > 0.0
                                        && c.kind == CycleKind::Dwell
                                    {
                                        let mut v = BTreeMap::new();
                                        v.insert("p", dwell_text(def, c.dwell));
                                        if let Some(l) = render(&def.dwell, &v)? {
                                            w.emit(l);
                                        }
                                    }
                                } else {
                                    w.rapid(p);
                                }
                            }
                        }
                    }
                }
                (None, Some(a)) => match from {
                    Some(f) => w.arc(f, m, a.center, a.cw),
                    None => w.linear(m.to, m.feed),
                },
                (None, None) => {
                    if m.kind == MoveKind::Rapid {
                        w.rapid(m.to);
                    } else {
                        w.linear(m.to, m.feed);
                    }
                }
            }
        }
    }
    w.cancel_cycle();
    w.template(&def.footer, &vars)?;
    let lines = w.lines.len();
    let mut text = w.lines.join("\n");
    text.push('\n');
    Ok(PostOutput {
        text,
        lines,
        warnings,
        extension: def.extension.clone(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbers() {
        assert_eq!(format_number(10.0, 3, true, false), "10.");
        assert_eq!(format_number(10.0, 3, false, false), "10");
        assert_eq!(format_number(-0.0001, 3, true, false), "0.");
        assert_eq!(format_number(-0.0001, 3, false, false), "0");
        assert_eq!(format_number(1.25, 3, false, false), "1.25");
        assert_eq!(format_number(1.25, 3, false, true), "1.250");
    }

    #[test]
    fn every_builtin_resolves() {
        let ids: Vec<String> = builtin().into_iter().map(|b| b.0).collect();
        assert_eq!(ids, ["grbl", "linuxcnc", "fanuc", "haas"]);
        for id in ids {
            resolve(&Value::String(id.clone())).unwrap_or_else(|e| panic!("{id}: {e}"));
        }
        let custom = resolve(
            &serde_json::json!({ "base": "grbl", "name": "My router", "numbers": { "xyz": 2 } }),
        )
        .expect("custom");
        assert_eq!(custom.numbers.xyz, 2);
        assert_eq!(custom.numbers.feed, 0);
        assert_eq!(custom.name, "My router");
    }

    #[test]
    fn templates() {
        let mut v = BTreeMap::new();
        v.insert("h", "1".to_string());
        v.insert("c", String::new());
        assert_eq!(
            render("G43 H{h:02} {c}", &v).ok().flatten().as_deref(),
            Some("G43 H01")
        );
        assert_eq!(render("({!c})", &v).ok().flatten(), None);
        assert!(render("{nope}", &v).is_err());
    }

    #[test]
    fn micro_arc_degrades_instead_of_full_circle_while_genuine_full_circle_posts() {
        use crate::tool::starter_library;
        use crate::toolpath::{Builder, Stats};

        let make_prog = |moves: Vec<Move>| Program {
            name: "Micro arc".into(),
            number: 1,
            units: "mm".into(),
            work_offset: 54,
            toolpaths: vec![Toolpath {
                op: "op".into(),
                tool: "std-flat-6".into(),
                tool_number: 1,
                rpm: 10000.0,
                coolant: Coolant::Off,
                moves,
                warnings: Vec::new(),
                stats: Stats::default(),
                ms: 0.0,
            }],
            tools: starter_library().into_iter().collect(),
            comment: String::new(),
            safe_z: 10.0,
            op_names: BTreeMap::new(),
        };

        // 1) 0.0002 mm non-full planar arc on GRBL (3 decimals: rounds to identical XY).
        // Must NOT emit G2/G3 with unchanged XY (which would cut a 360° circle!).
        let mut b = Builder::new(10.0, 2.0, 1000.0, 300.0);
        b.travel_to([10.0, 0.0], false);
        b.plunge(-1.0);
        b.arc(
            MoveKind::Cut,
            [10.0, 0.0002, -1.0],
            [0.0, 0.0],
            false,
            1000.0,
        );
        // Also test a helical 0.0002 mm micro-arc where Z changes: must post as linear Z...
        b.arc(
            MoveKind::Cut,
            [10.0, 0.0004, -1.5],
            [0.0, 0.0],
            false,
            1000.0,
        );
        b.retract_full();

        let grbl = resolve(&Value::String("grbl".into())).unwrap();
        let out = post(&grbl, &make_prog(b.finish())).unwrap();
        assert!(
            !out.text.lines().any(|l| {
                l.split_whitespace()
                    .any(|w| w == "G2" || w == "G3" || w.starts_with('I') || w.starts_with('J'))
            }),
            "micro-arc must not post G2/G3 or I/J:\n{}",
            out.text
        );
        assert!(
            out.text.contains("Z-1.5"),
            "helical micro-arc must still emit linear Z move:\n{}",
            out.text
        );

        // 2) Genuine 360° full circle must still post cleanly on both max_sweep=180 and max_sweep=360.
        let mut b = Builder::new(10.0, 2.0, 1000.0, 300.0);
        b.travel_to([10.0, 0.0], false);
        b.plunge(-1.0);
        b.arc(MoveKind::Cut, [10.0, 0.0, -1.0], [0.0, 0.0], true, 1000.0);
        b.retract_full();
        let full_moves = b.finish();

        let out_180 = post(&grbl, &make_prog(full_moves.clone())).unwrap();
        assert!(
            out_180.text.contains("G2 X-10 I-10 J0"),
            "180°-split full circle should post cleanly:\n{}",
            out_180.text
        );

        let full_post = resolve(&serde_json::json!({
            "base": "grbl",
            "arcs": { "max_sweep": 360 }
        }))
        .unwrap();
        let out_360 = post(&full_post, &make_prog(full_moves)).unwrap();
        assert!(
            out_360.text.contains("G2 I-10 J0"),
            "single-block 360° full circle should still post G2 I J:\n{}",
            out_360.text
        );
    }
}
