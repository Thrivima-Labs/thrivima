//! Direct KiCad 6/7/8 `.kicad_pcb` S-expression parser into [`crate::board::Board`].
//!
//! Pure Rust with zero additional dependencies. Extracts:
//! - Board thickness from `(general (thickness ...))` (default 1.6 mm)
//! - Board outline from `Edge.Cuts` (`gr_line`, `gr_arc`, `gr_rect`, `gr_poly`, `gr_circle`),
//!   flipped from KiCad's Y-down canvas into mechanical Y-up coordinates
//! - Mounting holes from `np_thru_hole` / `thru_hole` pads (`drill >= 1.5 mm` or
//!   `MountingHole*` footprints) and interior `Edge.Cuts` circles
//! - Edge connectors (USB-C, Micro-USB, USB, HDMI, RJ45, Barrel Jack, Pin Header/JST)
//!   and board components from `(footprint ...)` (and legacy `(module ...)`)
//! - Keepout zones from `(zone ... (keepout ...))`

use crate::board::{Board, BoardError, Component, Connector, Edge, Hole};
use crate::geom::{self, P2};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;

/// A keepout polygon extracted from a KiCad `(zone ... (keepout ...))` block (mechanical Y-up mm).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KeepoutZone {
    pub layers: Vec<String>,
    pub outline: Vec<P2>,
    pub no_copper: bool,
    pub no_vias: bool,
    pub no_tracks: bool,
    pub no_footprints: bool,
}

/// Full parsed output of a `.kicad_pcb` file: the validated [`Board`] plus keepout zones.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct KicadPcbInfo {
    pub board: Board,
    pub keepouts: Vec<KeepoutZone>,
}

// ---------------------------------------------------------------------------
// S-expression tokenizer & AST parser
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, PartialEq)]
enum SExpr {
    Atom(String),
    List(Vec<SExpr>),
}

impl SExpr {
    fn as_atom(&self) -> Option<&str> {
        match self {
            SExpr::Atom(s) => Some(s.as_str()),
            SExpr::List(_) => None,
        }
    }

    fn as_f64(&self) -> Option<f64> {
        self.as_atom()?.parse::<f64>().ok().filter(|v| v.is_finite())
    }

    fn as_list(&self) -> Option<&[SExpr]> {
        match self {
            SExpr::List(v) => Some(v.as_slice()),
            SExpr::Atom(_) => None,
        }
    }

    fn head(&self) -> Option<&str> {
        self.as_list()?.first()?.as_atom()
    }

    fn find_child(&self, name: &str) -> Option<&[SExpr]> {
        self.as_list()?
            .iter()
            .skip(1)
            .find(|c| c.head() == Some(name))
            .and_then(SExpr::as_list)
    }

    fn children_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a [SExpr]> + 'a {
        self.as_list()
            .into_iter()
            .flatten()
            .skip(1)
            .filter(move |c| c.head() == Some(name))
            .filter_map(SExpr::as_list)
    }
}

#[derive(Debug, Clone, PartialEq)]
enum Token {
    LParen,
    RParen,
    Atom(String),
}

fn tokenize(src: &str) -> Result<Vec<Token>, String> {
    let mut tokens = Vec::new();
    let mut chars = src.chars().peekable();
    while let Some(&c) = chars.peek() {
        match c {
            ' ' | '\t' | '\r' | '\n' => {
                chars.next();
            }
            ';' => {
                for ch in chars.by_ref() {
                    if ch == '\n' {
                        break;
                    }
                }
            }
            '(' => {
                chars.next();
                tokens.push(Token::LParen);
            }
            ')' => {
                chars.next();
                tokens.push(Token::RParen);
            }
            '"' => {
                chars.next();
                let mut s = String::new();
                let mut closed = false;
                while let Some(ch) = chars.next() {
                    if ch == '"' {
                        closed = true;
                        break;
                    }
                    if ch == '\\' {
                        match chars.next() {
                            Some('n') => s.push('\n'),
                            Some('r') => s.push('\r'),
                            Some('t') => s.push('\t'),
                            Some(other) => s.push(other),
                            None => break,
                        }
                    } else {
                        s.push(ch);
                    }
                }
                if !closed {
                    return Err("unterminated quoted string in .kicad_pcb".into());
                }
                tokens.push(Token::Atom(s));
            }
            _ => {
                let mut s = String::new();
                while let Some(&ch) = chars.peek() {
                    if ch.is_whitespace() || ch == '(' || ch == ')' {
                        break;
                    }
                    s.push(ch);
                    chars.next();
                }
                tokens.push(Token::Atom(s));
            }
        }
    }
    Ok(tokens)
}

fn parse_sexpr(src: &str) -> Result<SExpr, String> {
    let tokens = tokenize(src)?;
    let mut stack: Vec<Vec<SExpr>> = Vec::new();
    let mut roots: Vec<SExpr> = Vec::new();

    for tok in tokens {
        match tok {
            Token::LParen => stack.push(Vec::new()),
            Token::RParen => {
                let list = stack
                    .pop()
                    .ok_or_else(|| "unexpected `)` in .kicad_pcb".to_string())?;
                let expr = SExpr::List(list);
                if let Some(top) = stack.last_mut() {
                    top.push(expr);
                } else {
                    roots.push(expr);
                }
            }
            Token::Atom(a) => {
                let expr = SExpr::Atom(a);
                if let Some(top) = stack.last_mut() {
                    top.push(expr);
                } else {
                    roots.push(expr);
                }
            }
        }
    }
    if !stack.is_empty() {
        return Err("unclosed `(` in .kicad_pcb".into());
    }
    roots
        .into_iter()
        .find(|r| r.head() == Some("kicad_pcb"))
        .ok_or_else(|| "missing root `(kicad_pcb ...)` S-expression".to_string())
}

// ---------------------------------------------------------------------------
// Geometry helpers (KiCad Y-down -> mechanical Y-up)
// ---------------------------------------------------------------------------

const JOIN_TOL: f64 = 0.05;
const ARC_TOL: f64 = 0.02;

#[inline]
fn kicad_to_mech(x: f64, y: f64) -> P2 {
    [x, -y]
}

fn xy_of(list: &[SExpr]) -> Option<P2> {
    let x = list.get(1)?.as_f64()?;
    let y = list.get(2)?.as_f64()?;
    Some(kicad_to_mech(x, y))
}

fn layer_of(expr: &SExpr) -> Option<&str> {
    expr.find_child("layer")?.get(1)?.as_atom()
}

fn tessellate_arc(center: P2, r: f64, a0: f64, sweep: f64) -> Vec<P2> {
    let step = if r <= ARC_TOL {
        std::f64::consts::FRAC_PI_2
    } else {
        2.0 * (1.0 - ARC_TOL / r).clamp(-1.0, 1.0).acos()
    }
    .max(1e-3);
    let n = (sweep.abs() / step).ceil().max(2.0) as usize;
    (0..=n)
        .map(|i| {
            let a = a0 + sweep * i as f64 / n as f64;
            [center[0] + r * a.cos(), center[1] + r * a.sin()]
        })
        .collect()
}

/// Tessellate a circular arc passing through three mechanical-space points `a -> m -> b`.
fn arc_through_three_points(a: P2, m: P2, b: P2) -> Vec<P2> {
    let ax = a[0];
    let ay = a[1];
    let bx = b[0];
    let by = b[1];
    let mx = m[0];
    let my = m[1];
    let d = 2.0 * (ax * (my - by) + mx * (by - ay) + bx * (ay - my));
    if d.abs() < 1e-9 {
        return vec![a, m, b];
    }
    let a2 = ax * ax + ay * ay;
    let m2 = mx * mx + my * my;
    let b2 = bx * bx + by * by;
    let cx = (a2 * (my - by) + m2 * (by - ay) + b2 * (ay - my)) / d;
    let cy = (a2 * (bx - mx) + m2 * (ax - bx) + b2 * (mx - ax)) / d;
    let c = [cx, cy];
    let r = geom::dist(c, a);
    if !r.is_finite() || r < 1e-6 {
        return vec![a, b];
    }
    let a0 = (ay - cy).atan2(ax - cx);
    let am = (my - cy).atan2(mx - cx);
    let a1 = (by - cy).atan2(bx - cx);

    let norm = |ang: f64| ang.rem_euclid(std::f64::consts::TAU);
    let ccw_m = norm(am - a0);
    let ccw_1 = norm(a1 - a0);
    let sweep = if ccw_m <= ccw_1 {
        ccw_1
    } else {
        ccw_1 - std::f64::consts::TAU
    };
    let mut pts = tessellate_arc(c, r, a0, sweep);
    if let Some(first) = pts.first_mut() {
        *first = a;
    }
    if let Some(last) = pts.last_mut() {
        *last = b;
    }
    pts
}

fn chain_segments(mut pieces: Vec<Vec<P2>>) -> Vec<Vec<P2>> {
    let mut out = Vec::new();
    while let Some(mut cur) = pieces.pop() {
        if cur.len() < 2 {
            continue;
        }
        loop {
            if cur.len() > 2 && geom::dist(cur[0], *cur.last().unwrap()) < JOIN_TOL {
                out.push(cur);
                break;
            }
            let tail = *cur.last().unwrap();
            let next = pieces.iter().position(|p| {
                p.len() >= 2
                    && (geom::dist(p[0], tail) < JOIN_TOL
                        || geom::dist(*p.last().unwrap(), tail) < JOIN_TOL)
            });
            match next {
                Some(k) => {
                    let mut p = pieces.swap_remove(k);
                    if geom::dist(p[0], tail) >= JOIN_TOL {
                        p.reverse();
                    }
                    cur.extend(p.into_iter().skip(1));
                }
                None => break,
            }
        }
    }
    out
}

/// Transform a footprint-local KiCad point `(lx, ly)` (Y-down) into mechanical board space (Y-up).
///
/// In KiCad, footprint rotation `+rot_deg` turns local `+X` toward screen-up (`-Y_kicad` = `+Y_mech`),
/// which is a standard counter-clockwise rotation in mechanical Y-up coordinates!
fn fp_local_to_mech(fx: f64, fy: f64, rot_deg: f64, lx: f64, ly: f64) -> P2 {
    let lmy = -ly;
    let (s, c) = rot_deg.to_radians().sin_cos();
    let mx = fx + lx * c - lmy * s;
    let my = -fy + lx * s + lmy * c;
    [mx, my]
}

// ---------------------------------------------------------------------------
// Connector heuristics
// ---------------------------------------------------------------------------

struct ConnectorProfile {
    kind: &'static str,
    width: f64,
    height: f64,
    depth: f64,
    overhang: f64,
    always_edge: bool,
}

fn detect_connector_profile(
    fp_name: &str,
    value: &str,
    reference: &str,
) -> Option<ConnectorProfile> {
    let hay = format!("{fp_name} {value}").to_ascii_lowercase();
    let ref_up = reference.to_ascii_uppercase();

    if hay.contains("usb_c")
        || hay.contains("usb-c")
        || hay.contains("usbc")
        || hay.contains("type-c")
        || hay.contains("typec")
    {
        return Some(ConnectorProfile {
            kind: "usb_c",
            width: 9.0,
            height: 3.2,
            depth: 7.5,
            overhang: 1.0,
            always_edge: true,
        });
    }
    if hay.contains("micro_usb")
        || hay.contains("micro-usb")
        || hay.contains("usb_micro")
        || hay.contains("microusb")
        || hay.contains("usb_mini")
    {
        return Some(ConnectorProfile {
            kind: "micro_usb",
            width: 7.5,
            height: 2.8,
            depth: 5.5,
            overhang: 1.0,
            always_edge: true,
        });
    }
    if hay.contains("usb_a")
        || hay.contains("usb-a")
        || hay.contains("usb_b")
        || hay.contains("usb-b")
        || hay.contains("usb3")
        || hay.contains("usb2")
    {
        return Some(ConnectorProfile {
            kind: "usb",
            width: 14.0,
            height: 7.0,
            depth: 14.0,
            overhang: 1.5,
            always_edge: true,
        });
    }
    if hay.contains("hdmi") {
        let mini = hay.contains("micro") || hay.contains("mini");
        return Some(ConnectorProfile {
            kind: "hdmi",
            width: if mini { 7.5 } else { 15.0 },
            height: if mini { 3.5 } else { 6.0 },
            depth: 11.5,
            overhang: 1.0,
            always_edge: true,
        });
    }
    if hay.contains("rj45") || hay.contains("ethernet") || hay.contains("8p8c") {
        return Some(ConnectorProfile {
            kind: "rj45",
            width: 16.0,
            height: 13.5,
            depth: 21.0,
            overhang: 1.5,
            always_edge: true,
        });
    }
    if hay.contains("barrel")
        || hay.contains("dc_jack")
        || hay.contains("dcjack")
        || hay.contains("powerjack")
    {
        return Some(ConnectorProfile {
            kind: "barrel",
            width: 9.0,
            height: 11.0,
            depth: 14.0,
            overhang: 1.5,
            always_edge: true,
        });
    }
    if hay.contains("pinheader")
        || hay.contains("pin_header")
        || hay.contains("pinsocket")
        || hay.contains("jst")
        || hay.contains("terminalblock")
        || hay.contains("header")
        || ref_up.starts_with('J')
        || ref_up.starts_with("CN")
        || ref_up.starts_with("CON")
    {
        let is_jst = hay.contains("jst");
        return Some(ConnectorProfile {
            kind: "header",
            width: 8.0,
            height: if is_jst { 5.5 } else { 8.5 },
            depth: 6.0,
            overhang: 0.0,
            always_edge: false,
        });
    }
    None
}

fn estimate_component_height(fp_name: &str, value: &str) -> f64 {
    let hay = format!("{fp_name} {value}").to_ascii_lowercase();
    if hay.contains("c_elec") || hay.contains("cp_radial") || hay.contains("relay") {
        8.0
    } else if hay.contains("inductor") || hay.contains("choke") {
        5.0
    } else if hay.contains("dip-") || hay.contains("to-220") || hay.contains("module") {
        4.5
    } else if hay.contains("qfn")
        || hay.contains("qfp")
        || hay.contains("soic")
        || hay.contains("tssop")
        || hay.contains("bga")
    {
        1.6
    } else if hay.contains("0402")
        || hay.contains("0603")
        || hay.contains("0805")
        || hay.contains("1206")
    {
        1.0
    } else {
        3.0
    }
}

fn is_mounting_hole_fp(fp_name: &str, reference: &str) -> bool {
    let n = fp_name.to_ascii_lowercase();
    let r = reference.to_ascii_uppercase();
    n.contains("mountinghole")
        || n.contains("mounting_hole")
        || r.starts_with("MH")
        || (r.starts_with('H') && r[1..].chars().all(|c| c.is_ascii_digit()) && r.len() > 1)
}

fn is_non_mechanical_fp(fp_name: &str, reference: &str) -> bool {
    let n = fp_name.to_ascii_lowercase();
    let r = reference.to_ascii_uppercase();
    n.contains("fiducial")
        || n.contains("testpoint")
        || n.contains("test_point")
        || n.contains("logo")
        || n.contains("graphic")
        || r.starts_with("TP")
        || r.starts_with("FID")
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

/// Parse a KiCad 6/7/8 `.kicad_pcb` file directly into a validated [`Board`].
pub fn parse_kicad_pcb(src: &str, name: &str) -> Result<Board, BoardError> {
    parse_kicad_pcb_detailed(src, name).map(|info| info.board)
}

/// Parse a KiCad 6/7/8 `.kicad_pcb` file into a [`KicadPcbInfo`] (board + keepout zones).
pub fn parse_kicad_pcb_detailed(src: &str, name: &str) -> Result<KicadPcbInfo, BoardError> {
    let root = parse_sexpr(src).map_err(|e| BoardError::Invalid(vec![e]))?;
    let mut warnings: Vec<String> = Vec::new();

    // 1. Board thickness from (general (thickness ...))
    let thickness = root
        .find_child("general")
        .and_then(|g| {
            g.iter()
                .skip(1)
                .find(|c| c.head() == Some("thickness"))
                .and_then(|t| t.as_list()?.get(1)?.as_f64())
        })
        .unwrap_or(1.6);
    let thickness = if thickness > 0.0 && thickness <= 10.0 {
        thickness
    } else {
        warnings.push(format!(
            "thickness {thickness} mm out of range (0..=10 mm); defaulted to 1.6 mm"
        ));
        1.6
    };

    // 2. Edge.Cuts outline geometry
    let mut open_pieces: Vec<Vec<P2>> = Vec::new();
    let mut closed_loops: Vec<Vec<P2>> = Vec::new();
    let mut edge_circles: Vec<(P2, f64)> = Vec::new();

    for expr in root.as_list().into_iter().flatten().skip(1) {
        let Some(tag) = expr.head() else {
            continue;
        };
        if !matches!(tag, "gr_line" | "gr_arc" | "gr_rect" | "gr_poly" | "gr_circle") {
            continue;
        }
        if layer_of(expr) != Some("Edge.Cuts") {
            continue;
        }
        match tag {
            "gr_line" => {
                if let (Some(s), Some(e)) = (
                    expr.find_child("start").and_then(xy_of),
                    expr.find_child("end").and_then(xy_of),
                ) {
                    if geom::dist(s, e) > 1e-6 {
                        open_pieces.push(vec![s, e]);
                    }
                }
            }
            "gr_arc" => {
                let start = expr.find_child("start").and_then(xy_of);
                let mid = expr.find_child("mid").and_then(xy_of);
                let end = expr.find_child("end").and_then(xy_of);
                if let (Some(s), Some(m), Some(e)) = (start, mid, end) {
                    open_pieces.push(arc_through_three_points(s, m, e));
                } else if let (Some(center), Some(ep), Some(ang)) = (
                    start,
                    end,
                    expr.find_child("angle")
                        .and_then(|a| a.get(1)?.as_f64()),
                ) {
                    // Legacy KiCad 5 gr_arc: start=center, end=arc_start, angle=deg (CW in Y-up).
                    let r = geom::dist(center, ep);
                    if r > 1e-6 {
                        let a0 = (ep[1] - center[1]).atan2(ep[0] - center[0]);
                        open_pieces.push(tessellate_arc(center, r, a0, -ang.to_radians()));
                    }
                }
            }
            "gr_rect" => {
                if let (Some(s), Some(e)) = (
                    expr.find_child("start").and_then(xy_of),
                    expr.find_child("end").and_then(xy_of),
                ) {
                    let x0 = s[0].min(e[0]);
                    let x1 = s[0].max(e[0]);
                    let y0 = s[1].min(e[1]);
                    let y1 = s[1].max(e[1]);
                    if (x1 - x0) > 1e-3 && (y1 - y0) > 1e-3 {
                        closed_loops.push(geom::rect(x0, y0, x1, y1));
                    }
                }
            }
            "gr_poly" => {
                if let Some(pts_list) = expr.find_child("pts") {
                    let pts: Vec<P2> = pts_list
                        .iter()
                        .skip(1)
                        .filter(|p| p.head() == Some("xy"))
                        .filter_map(|p| xy_of(p.as_list()?))
                        .collect();
                    if pts.len() >= 3 {
                        closed_loops.push(pts);
                    }
                }
            }
            "gr_circle" => {
                if let (Some(c), Some(e)) = (
                    expr.find_child("center").and_then(xy_of),
                    expr.find_child("end").and_then(xy_of),
                ) {
                    let r = geom::dist(c, e);
                    if r > 1e-4 {
                        edge_circles.push((c, r));
                    }
                }
            }
            _ => {}
        }
    }

    closed_loops.extend(chain_segments(open_pieces));
    // Include large Edge.Cuts circles as candidate board outlines (e.g. circular PCBs).
    let mut candidate_loops: Vec<Vec<P2>> = closed_loops
        .into_iter()
        .map(geom::normalized)
        .filter(|l| l.len() >= 3 && geom::signed_area(l) > 0.5)
        .collect();
    for &(c, r) in &edge_circles {
        if r >= 5.0 {
            let mut pts = tessellate_arc(c, r, 0.0, std::f64::consts::TAU);
            pts.pop();
            let norm = geom::normalized(pts);
            if norm.len() >= 3 {
                candidate_loops.push(norm);
            }
        }
    }
    candidate_loops.sort_by(|a, b| geom::signed_area(b).total_cmp(&geom::signed_area(a)));

    let outline = candidate_loops.into_iter().next().ok_or_else(|| {
        BoardError::Invalid(vec![
            "Edge.Cuts layer has no closed board outline".into(),
        ])
    })?;
    let (board_lo, board_hi) = geom::bbox(&outline);

    // 3. Footprints: mounting holes, edge connectors, and components
    let mut holes: Vec<Hole> = Vec::new();
    let mut connectors: Vec<Connector> = Vec::new();
    let mut components: Vec<Component> = Vec::new();
    let mut used_conn_ids: HashSet<String> = HashSet::new();

    for expr in root.as_list().into_iter().flatten().skip(1) {
        if !matches!(expr.head(), Some("footprint") | Some("module")) {
            continue;
        }
        let fp_name = expr
            .as_list()
            .and_then(|l| l.get(1)?.as_atom())
            .unwrap_or("")
            .to_string();
        let fp_layer = layer_of(expr).unwrap_or("F.Cu");
        let is_bottom = fp_layer.starts_with("B.");

        let Some(at_list) = expr.find_child("at") else {
            continue;
        };
        let (Some(fx), Some(fy)) = (
            at_list.get(1).and_then(SExpr::as_f64),
            at_list.get(2).and_then(SExpr::as_f64),
        ) else {
            continue;
        };
        let rot = at_list.get(3).and_then(SExpr::as_f64).unwrap_or(0.0);

        let reference = extract_fp_field(expr, "Reference", "reference")
            .unwrap_or_else(|| fp_name.clone());
        let value = extract_fp_field(expr, "Value", "value").unwrap_or_default();
        let is_mh = is_mounting_hole_fp(&fp_name, &reference);

        // Scan pads for mounting holes & local footprint bounds.
        let mut pad_pts_local: Vec<P2> = Vec::new();
        for pad in expr.children_named("pad") {
            let pad_type = pad.get(2).and_then(SExpr::as_atom).unwrap_or("");
            let pad_expr = SExpr::List(pad.to_vec());
            let (px, py) = pad_expr
                .find_child("at")
                .and_then(|a| Some((a.get(1)?.as_f64()?, a.get(2)?.as_f64()?)))
                .unwrap_or((0.0, 0.0));
            let (sx, sy) = pad_expr
                .find_child("size")
                .and_then(|s| Some((s.get(1)?.as_f64()?, s.get(2)?.as_f64()?)))
                .unwrap_or((0.0, 0.0));
            pad_pts_local.push([px - sx * 0.5, py - sy * 0.5]);
            pad_pts_local.push([px + sx * 0.5, py + sy * 0.5]);

            if matches!(pad_type, "np_thru_hole" | "thru_hole") {
                if let Some(drill) = extract_pad_drill(&pad_expr) {
                    let qual = (is_mh && drill > 0.0 && drill <= 20.0)
                        || ((1.5..=20.0).contains(&drill)
                            && (pad_type == "np_thru_hole" || is_mh || drill >= 1.5));
                    if qual {
                        let pos = fp_local_to_mech(fx, fy, rot, px, py);
                        if geom::contains(&outline, pos) {
                            push_unique_hole(&mut holes, pos[0], pos[1], drill);
                        }
                    }
                }
            }
        }

        if is_mh || is_non_mechanical_fp(&fp_name, &reference) {
            continue;
        }

        // Compute local footprint bounding box from courtyard, fab, or all graphics/pads.
        let local_bb = footprint_local_bbox(expr, &pad_pts_local);
        let (mech_center, mech_size, world_lo, world_hi) = match local_bb {
            Some((lo, hi)) => {
                let corners = [
                    fp_local_to_mech(fx, fy, rot, lo[0], lo[1]),
                    fp_local_to_mech(fx, fy, rot, hi[0], lo[1]),
                    fp_local_to_mech(fx, fy, rot, hi[0], hi[1]),
                    fp_local_to_mech(fx, fy, rot, lo[0], hi[1]),
                ];
                let (wlo, whi) = geom::bbox(&corners);
                let center = [(wlo[0] + whi[0]) * 0.5, (wlo[1] + whi[1]) * 0.5];
                let size = [(hi[0] - lo[0]).max(0.5), (hi[1] - lo[1]).max(0.5)];
                (center, size, wlo, whi)
            }
            None => {
                let center = kicad_to_mech(fx, fy);
                (center, [4.0, 4.0], [center[0] - 2.0, center[1] - 2.0], [center[0] + 2.0, center[1] + 2.0])
            }
        };

        // Detect edge connectors.
        if let Some(prof) = detect_connector_profile(&fp_name, &value, &reference) {
            let d_north = (board_hi[1] - world_hi[1]).abs().min((board_hi[1] - mech_center[1]).abs());
            let d_south = (world_lo[1] - board_lo[1]).abs().min((mech_center[1] - board_lo[1]).abs());
            let d_east = (board_hi[0] - world_hi[0]).abs().min((board_hi[0] - mech_center[0]).abs());
            let d_west = (world_lo[0] - board_lo[0]).abs().min((mech_center[0] - board_lo[0]).abs());

            let (edge, dist_to_edge) = [
                (Edge::North, d_north),
                (Edge::South, d_south),
                (Edge::East, d_east),
                (Edge::West, d_west),
            ]
            .into_iter()
            .min_by(|a, b| a.1.total_cmp(&b.1))
            .unwrap();

            if prof.always_edge || dist_to_edge <= 10.0 {
                let span_x = (world_hi[0] - world_lo[0]).max(1.0);
                let span_y = (world_hi[1] - world_lo[1]).max(1.0);
                let (position, raw_w, raw_d, raw_overhang) = match edge {
                    Edge::North => (
                        mech_center[0],
                        span_x,
                        (board_hi[1] - world_lo[1]).max(2.0),
                        (world_hi[1] - board_hi[1]).max(0.0),
                    ),
                    Edge::South => (
                        mech_center[0],
                        span_x,
                        (world_hi[1] - board_lo[1]).max(2.0),
                        (board_lo[1] - world_lo[1]).max(0.0),
                    ),
                    Edge::East => (
                        mech_center[1],
                        span_y,
                        (board_hi[0] - world_lo[0]).max(2.0),
                        (world_hi[0] - board_hi[0]).max(0.0),
                    ),
                    Edge::West => (
                        mech_center[1],
                        span_y,
                        (world_hi[0] - board_lo[0]).max(2.0),
                        (board_lo[0] - world_lo[0]).max(0.0),
                    ),
                };
                let width = raw_w.max(prof.width * 0.6);
                let depth = raw_d.max(prof.depth * 0.5);
                let overhang = raw_overhang.max(prof.overhang);
                let z = if is_bottom {
                    -(thickness + prof.height)
                } else {
                    0.0
                };
                let base_id = if reference.trim().is_empty() {
                    prof.kind.to_string()
                } else {
                    reference.trim().to_string()
                };
                let mut id = base_id.clone();
                let mut suffix = 2usize;
                while !used_conn_ids.insert(id.clone()) {
                    id = format!("{base_id}_{suffix}");
                    suffix += 1;
                }
                let conn_name = if !value.trim().is_empty() && value != reference {
                    format!("{id} ({value})")
                } else {
                    id.clone()
                };
                connectors.push(Connector {
                    id,
                    name: conn_name,
                    edge,
                    position: geom::r3(position),
                    width: geom::r3(width),
                    height: prof.height,
                    z: geom::r3(z),
                    depth: geom::r3(depth),
                    overhang: geom::r3(overhang),
                    kind: prof.kind.to_string(),
                });
                continue;
            }
        }

        // Regular component body.
        let comp_height = estimate_component_height(&fp_name, &value);
        let comp_name = if !reference.trim().is_empty() && !value.trim().is_empty() {
            format!("{} ({})", reference.trim(), value.trim())
        } else if !reference.trim().is_empty() {
            reference.trim().to_string()
        } else {
            fp_name
        };
        components.push(Component {
            name: comp_name,
            at: [geom::r3(mech_center[0]), geom::r3(mech_center[1])],
            size: [geom::r3(mech_size[0]), geom::r3(mech_size[1])],
            rotation: rot,
            height: comp_height,
        });
    }

    // Also inspect Edge.Cuts interior circles for mounting holes not already captured.
    for &(c, r) in &edge_circles {
        let dia = r * 2.0;
        if (1.5..=20.0).contains(&dia) && geom::contains(&outline, c) {
            push_unique_hole(&mut holes, c[0], c[1], dia);
        }
    }
    holes.sort_by(|a, b| a.y.total_cmp(&b.y).then(a.x.total_cmp(&b.x)));

    // 4. Keepout zones
    let mut keepouts = Vec::new();
    for zone_list in root.children_named("zone") {
        let zone_expr = SExpr::List(zone_list.to_vec());
        let Some(ko_list) = zone_expr.find_child("keepout") else {
            continue;
        };
        let ko_expr = SExpr::List(ko_list.to_vec());
        let is_not_allowed = |field: &str| {
            ko_expr
                .find_child(field)
                .and_then(|l| l.get(1)?.as_atom())
                == Some("not_allowed")
        };
        let mut layers: Vec<String> = Vec::new();
        if let Some(l) = zone_expr.find_child("layer").and_then(|l| l.get(1)?.as_atom()) {
            layers.push(l.to_string());
        }
        if let Some(ls) = zone_expr.find_child("layers") {
            for item in ls.iter().skip(1) {
                if let Some(a) = item.as_atom() {
                    layers.push(a.to_string());
                }
            }
        }
        if let Some(poly) = zone_expr.find_child("polygon") {
            let poly_expr = SExpr::List(poly.to_vec());
            if let Some(pts_list) = poly_expr.find_child("pts") {
                let pts: Vec<P2> = pts_list
                    .iter()
                    .skip(1)
                    .filter(|p| p.head() == Some("xy"))
                    .filter_map(|p| xy_of(p.as_list()?))
                    .collect();
                if pts.len() >= 3 {
                    keepouts.push(KeepoutZone {
                        layers,
                        outline: geom::normalized(pts),
                        no_copper: is_not_allowed("copperpour"),
                        no_vias: is_not_allowed("vias"),
                        no_tracks: is_not_allowed("tracks"),
                        no_footprints: is_not_allowed("footprints"),
                    });
                }
            }
        }
    }

    let board_name = if name.trim().is_empty() {
        "KiCad Board".to_string()
    } else {
        name.trim().to_string()
    };

    let board = Board {
        name: board_name,
        thickness,
        bottom_z: 0.0,
        outline,
        holes,
        connectors,
        components,
        warnings,
    };

    Ok(KicadPcbInfo { board, keepouts })
}

fn push_unique_hole(holes: &mut Vec<Hole>, x: f64, y: f64, diameter: f64) {
    let dup = holes
        .iter()
        .any(|h| (h.x - x).hypot(h.y - y) < 0.25 && (h.diameter - diameter).abs() < 0.5);
    if !dup {
        holes.push(Hole {
            x: geom::r3(x),
            y: geom::r3(y),
            diameter: geom::r3(diameter),
        });
    }
}

fn extract_fp_field(fp: &SExpr, prop_key: &str, legacy_key: &str) -> Option<String> {
    // KiCad 7/8: (property "Reference" "J1" ...)
    for prop in fp.children_named("property") {
        if prop.get(1).and_then(SExpr::as_atom) == Some(prop_key) {
            if let Some(val) = prop.get(2).and_then(SExpr::as_atom) {
                return Some(val.to_string());
            }
        }
    }
    // KiCad 6: (fp_text reference "J1" ...)
    for txt in fp.children_named("fp_text") {
        if txt.get(1).and_then(SExpr::as_atom) == Some(legacy_key) {
            if let Some(val) = txt.get(2).and_then(SExpr::as_atom) {
                return Some(val.to_string());
            }
        }
    }
    None
}

fn extract_pad_drill(pad: &SExpr) -> Option<f64> {
    let drill = pad.find_child("drill")?;
    // (drill 3.2) or (drill oval 3.2 4.0)
    let mut vals = Vec::new();
    for item in drill.iter().skip(1) {
        if let Some(v) = item.as_f64() {
            vals.push(v);
        }
    }
    vals.into_iter().reduce(f64::max)
}

fn footprint_local_bbox(fp: &SExpr, pad_pts: &[P2]) -> Option<(P2, P2)> {
    let mut crtyd: Vec<P2> = Vec::new();
    let mut fab: Vec<P2> = Vec::new();
    let mut other: Vec<P2> = Vec::new();

    for child in fp.as_list().into_iter().flatten().skip(1) {
        let Some(tag) = child.head() else {
            continue;
        };
        if !matches!(tag, "fp_line" | "fp_rect" | "fp_poly" | "fp_circle") {
            continue;
        }
        let layer = layer_of(child).unwrap_or("");
        let target = if layer.ends_with(".CrtYd") {
            &mut crtyd
        } else if layer.ends_with(".Fab") {
            &mut fab
        } else {
            &mut other
        };
        match tag {
            "fp_line" | "fp_rect" => {
                if let Some(s) = child.find_child("start") {
                    if let (Some(x), Some(y)) = (
                        s.get(1).and_then(SExpr::as_f64),
                        s.get(2).and_then(SExpr::as_f64),
                    ) {
                        target.push([x, y]);
                    }
                }
                if let Some(e) = child.find_child("end") {
                    if let (Some(x), Some(y)) = (
                        e.get(1).and_then(SExpr::as_f64),
                        e.get(2).and_then(SExpr::as_f64),
                    ) {
                        target.push([x, y]);
                    }
                }
            }
            "fp_poly" => {
                if let Some(pts) = child.find_child("pts") {
                    for pt in pts.iter().skip(1) {
                        if pt.head() == Some("xy") {
                            if let Some(l) = pt.as_list() {
                                if let (Some(x), Some(y)) = (
                                    l.get(1).and_then(SExpr::as_f64),
                                    l.get(2).and_then(SExpr::as_f64),
                                ) {
                                    target.push([x, y]);
                                }
                            }
                        }
                    }
                }
            }
            "fp_circle" => {
                if let (Some(c), Some(e)) = (child.find_child("center"), child.find_child("end")) {
                    if let (Some(cx), Some(cy), Some(ex), Some(ey)) = (
                        c.get(1).and_then(SExpr::as_f64),
                        c.get(2).and_then(SExpr::as_f64),
                        e.get(1).and_then(SExpr::as_f64),
                        e.get(2).and_then(SExpr::as_f64),
                    ) {
                        let r = (ex - cx).hypot(ey - cy);
                        target.push([cx - r, cy - r]);
                        target.push([cx + r, cy + r]);
                    }
                }
            }
            _ => {}
        }
    }

    let pts = if !crtyd.is_empty() {
        &crtyd[..]
    } else if !fab.is_empty() {
        &fab[..]
    } else if !other.is_empty() {
        &other[..]
    } else if !pad_pts.is_empty() {
        pad_pts
    } else {
        return None;
    };
    Some(geom::bbox(pts))
}

#[cfg(test)]
mod tests {
    use super::*;

    const SAMPLE_KICAD_8: &str = r#"(kicad_pcb
  (version 20240108)
  (generator "pcbnew")
  (general
    (thickness 1.6)
    (legacy_teardrops no)
  )
  (layers
    (0 "F.Cu" signal)
    (31 "B.Cu" signal)
    (44 "Edge.Cuts" user)
  )
  ; 80 x 50 mm board outline in KiCad Y-down coords: x in [100, 180], y in [50, 100]
  ; Mechanical Y-up coords: x in [100, 180], y in [-100, -50]
  (gr_line (start 100 50) (end 180 50) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 180 50) (end 180 100) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 180 100) (end 100 100) (layer "Edge.Cuts") (width 0.1))
  (gr_line (start 100 100) (end 100 50) (layer "Edge.Cuts") (width 0.1))

  (footprint "MountingHole:MountingHole_3.2mm_M3"
    (layer "F.Cu")
    (at 104 54)
    (property "Reference" "H1")
    (property "Value" "MountingHole")
    (pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:MountingHole_3.2mm_M3"
    (layer "F.Cu")
    (at 176 54)
    (property "Reference" "H2")
    (property "Value" "MountingHole")
    (pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:MountingHole_3.2mm_M3"
    (layer "F.Cu")
    (at 104 96)
    (property "Reference" "H3")
    (property "Value" "MountingHole")
    (pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )
  (footprint "MountingHole:MountingHole_3.2mm_M3"
    (layer "F.Cu")
    (at 176 96)
    (property "Reference" "H4")
    (property "Value" "MountingHole")
    (pad "" np_thru_hole circle (at 0 0) (size 3.2 3.2) (drill 3.2) (layers "*.Cu" "*.Mask"))
  )

  ; USB-C receptacle on the west edge (x = 100, y = 75 -> mech y = -75)
  (footprint "Connector_USB:USB_C_Receptacle_HRO_TYPE-C-31-M-12"
    (layer "F.Cu")
    (at 103 75 90)
    (property "Reference" "J1")
    (property "Value" "USB_C_Receptacle")
    (fp_rect (start -4.5 -3.7) (end 4.5 3.7) (layer "F.CrtYd"))
    (pad "A1" smd rect (at -3.25 -2.5) (size 0.6 1.2) (layers "F.Cu"))
  )

  ; MCU in the middle of the board
  (footprint "Package_QFP:LQFP-48_7x7mm_P0.5mm"
    (layer "F.Cu")
    (at 140 75)
    (property "Reference" "U1")
    (property "Value" "STM32G431")
    (fp_rect (start -4.8 -4.8) (end 4.8 4.8) (layer "F.CrtYd"))
  )

  ; Antenna keepout zone
  (zone (net 0) (net_name "") (layers "F.Cu" "B.Cu")
    (keepout (tracks not_allowed) (vias not_allowed) (pads allowed) (copperpour not_allowed) (footprints not_allowed))
    (polygon
      (pts
        (xy 165 55) (xy 178 55) (xy 178 70) (xy 165 70)
      )
    )
  )
)"#;

    #[test]
    fn parses_realistic_kicad_8_board() {
        let info = parse_kicad_pcb_detailed(SAMPLE_KICAD_8, "Controller").expect("parse kicad");
        let b = &info.board;
        assert_eq!(b.name, "Controller");
        assert!((b.thickness - 1.6).abs() < 1e-9);

        let (lo, hi) = b.bbox();
        assert!((lo[0] - 100.0).abs() < 1e-6);
        assert!((hi[0] - 180.0).abs() < 1e-6);
        assert!((lo[1] + 100.0).abs() < 1e-6);
        assert!((hi[1] + 50.0).abs() < 1e-6);
        assert!((geom::signed_area(&b.outline) - 4000.0).abs() < 1e-3);

        // 4 mounting holes with M3 3.2 mm drill
        assert_eq!(b.holes.len(), 4);
        assert!(b.holes.iter().all(|h| (h.diameter - 3.2).abs() < 1e-6));

        // USB-C connector detected on the west edge
        assert_eq!(b.connectors.len(), 1);
        let j1 = &b.connectors[0];
        assert_eq!(j1.id, "J1");
        assert_eq!(j1.kind, "usb_c");
        assert_eq!(j1.edge, Edge::West);
        assert!((j1.position + 75.0).abs() < 1e-3);
        assert!(j1.width >= 8.5);
        assert!((j1.height - 3.2).abs() < 1e-6);

        // MCU component extracted
        assert_eq!(b.components.len(), 1);
        assert!(b.components[0].name.contains("U1"));
        assert!((b.components[0].size[0] - 9.6).abs() < 1e-3);

        // Keepout zone extracted
        assert_eq!(info.keepouts.len(), 1);
        assert!(info.keepouts[0].no_copper);
        assert!(info.keepouts[0].no_tracks);
        assert!(info.keepouts[0].no_footprints);
    }

    #[test]
    fn parses_gr_rect_and_gr_arc_outline() {
        let src = r#"(kicad_pcb
          (general (thickness 2.0))
          (gr_line (start 0 0) (end 40 0) (layer "Edge.Cuts"))
          (gr_arc (start 40 0) (mid 45 5) (end 40 10) (layer "Edge.Cuts"))
          (gr_line (start 40 10) (end 0 10) (layer "Edge.Cuts"))
          (gr_line (start 0 10) (end 0 0) (layer "Edge.Cuts"))
        )"#;
        let b = parse_kicad_pcb(src, "Rounded").expect("parse arc board");
        assert!((b.thickness - 2.0).abs() < 1e-9);
        let area = geom::signed_area(&b.outline);
        // 40*10 rectangle + half-circle of radius 5 = 400 + pi*25/2 ≈ 439.27
        let expected = 400.0 + std::f64::consts::PI * 25.0 * 0.5;
        assert!((area - expected).abs() < 0.5, "area={area} expected={expected}");
    }

    #[test]
    fn rejects_missing_outline() {
        let src = "(kicad_pcb (general (thickness 1.6)))";
        assert!(parse_kicad_pcb(src, "Empty").is_err());
    }
}
