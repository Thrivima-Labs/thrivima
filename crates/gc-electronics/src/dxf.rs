//! Outline DXF in, panel DXF out. ASCII DXF only (what KiCad, Altium, EasyEDA
//! and every CAD tool write for a board outline); no other file is read.
//!
//! Reading: LINE, ARC, CIRCLE, LWPOLYLINE (with bulges) and POLYLINE/VERTEX
//! are collected, the pieces chained end to end into closed loops, and the
//! loop of largest area is the outline. Circles become mounting-hole
//! candidates. Writing: a minimal R12 file every laser and waterjet package
//! opens: LINE, CIRCLE and ARC on named layers, plus TEXT notes.

use crate::geom::{self, P2};

#[derive(Debug, Clone, thiserror::Error)]
pub enum DxfError {
    #[error("the file is not an ASCII DXF (binary DXF is not supported: export it as ASCII)")]
    NotAscii,
    #[error("the DXF has no ENTITIES section")]
    NoEntities,
    #[error("the DXF has no closed outline: its lines and arcs do not join into a loop (gaps larger than {0} mm)")]
    NoOutline(f64),
}

#[derive(Debug, Clone, Default)]
pub struct DxfOutline {
    /// Counter-clockwise, arcs tessellated.
    pub outline: Vec<P2>,
    /// Other closed loops inside the outline (cutouts, slots).
    pub cutouts: Vec<Vec<P2>>,
    /// (centre, radius) of every circle.
    pub circles: Vec<(P2, f64)>,
    pub warnings: Vec<String>,
}

/// Endpoints closer than this are the same point (mm).
const JOIN_TOL: f64 = 0.01;
/// Largest chord error of a tessellated arc (mm).
const ARC_TOL: f64 = 0.02;

fn arc_points(c: P2, r: f64, a0: f64, sweep: f64) -> Vec<P2> {
    let step = if r <= ARC_TOL {
        std::f64::consts::FRAC_PI_2
    } else {
        2.0 * (1.0 - ARC_TOL / r).clamp(-1.0, 1.0).acos()
    }
    .max(1e-3);
    let n = (sweep.abs() / step).ceil().max(1.0) as usize;
    (0..=n)
        .map(|i| {
            let a = a0 + sweep * i as f64 / n as f64;
            [c[0] + r * a.cos(), c[1] + r * a.sin()]
        })
        .collect()
}

/// Points of the polyline edge from `a` to `b` with DXF bulge `bulge` (tan of a quarter of the included angle).
fn bulge_points(a: P2, b: P2, bulge: f64) -> Vec<P2> {
    if bulge.abs() < 1e-12 {
        return vec![a, b];
    }
    let theta = 4.0 * bulge.atan();
    let chord = geom::dist(a, b);
    if chord < 1e-12 {
        return vec![a];
    }
    let r = chord / (2.0 * (theta / 2.0).sin().abs());
    let mid = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
    let h = (r * r - chord * chord / 4.0).max(0.0).sqrt();
    let dir = [(b[0] - a[0]) / chord, (b[1] - a[1]) / chord];
    // Centre lies left of a→b for a counter-clockwise (positive) bulge.
    let side = if bulge > 0.0 { 1.0 } else { -1.0 };
    let sign = if theta.abs() > std::f64::consts::PI {
        -side
    } else {
        side
    };
    let c = [mid[0] - dir[1] * h * sign, mid[1] + dir[0] * h * sign];
    let a0 = (a[1] - c[1]).atan2(a[0] - c[0]);
    arc_points(c, r, a0, theta)
}

type Pairs = Vec<(i32, String)>;

fn pairs(text: &str) -> Result<Pairs, DxfError> {
    if text.starts_with("AutoCAD Binary DXF") || text.bytes().take(64).any(|b| b == 0) {
        return Err(DxfError::NotAscii);
    }
    let lines: Vec<&str> = text.lines().collect();
    let mut out = Vec::with_capacity(lines.len() / 2);
    for ch in lines.chunks(2) {
        if let [code, value] = ch {
            if let Ok(c) = code.trim().parse::<i32>() {
                out.push((c, value.trim().to_string()));
            }
        }
    }
    Ok(out)
}

fn num(v: &str) -> f64 {
    v.parse().unwrap_or(0.0)
}

/// Parse an outline DXF.
pub fn read_outline(text: &str) -> Result<DxfOutline, DxfError> {
    let all = pairs(text)?;
    // Only the ENTITIES section.
    let start = all
        .iter()
        .position(|(c, v)| *c == 2 && v == "ENTITIES")
        .ok_or(DxfError::NoEntities)?;
    let end = all[start..]
        .iter()
        .position(|(c, v)| *c == 0 && v == "ENDSEC")
        .map(|i| start + i)
        .unwrap_or(all.len());
    let ents = &all[start + 1..end];

    let mut pieces: Vec<Vec<P2>> = Vec::new(); // open chains from LINE/ARC/open polylines
    let mut loops: Vec<Vec<P2>> = Vec::new();
    let mut circles: Vec<(P2, f64)> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    let mut skipped: std::collections::BTreeMap<String, usize> = Default::default();

    // Split into entities at each group code 0.
    let mut i = 0;
    while i < ents.len() {
        if ents[i].0 != 0 {
            i += 1;
            continue;
        }
        let kind = ents[i].1.clone();
        let mut j = i + 1;
        while j < ents.len() && ents[j].0 != 0 {
            j += 1;
        }
        let body = &ents[i + 1..j];
        let get = |code: i32| body.iter().find(|(c, _)| *c == code).map(|(_, v)| num(v));
        match kind.as_str() {
            "LINE" => {
                if let (Some(x0), Some(y0), Some(x1), Some(y1)) =
                    (get(10), get(20), get(11), get(21))
                {
                    pieces.push(vec![[x0, y0], [x1, y1]]);
                }
            }
            "ARC" => {
                if let (Some(x), Some(y), Some(r), Some(a0), Some(a1)) =
                    (get(10), get(20), get(40), get(50), get(51))
                {
                    let (a0, mut a1) = (a0.to_radians(), a1.to_radians());
                    while a1 <= a0 {
                        a1 += std::f64::consts::TAU;
                    }
                    pieces.push(arc_points([x, y], r, a0, a1 - a0));
                }
            }
            "CIRCLE" => {
                if let (Some(x), Some(y), Some(r)) = (get(10), get(20), get(40)) {
                    circles.push(([x, y], r));
                }
            }
            "LWPOLYLINE" => {
                let closed = get(70).map(|f| (f as i64) & 1 == 1).unwrap_or(false);
                let mut verts: Vec<(P2, f64)> = Vec::new();
                for (c, v) in body {
                    match c {
                        10 => verts.push(([num(v), 0.0], 0.0)),
                        20 => {
                            if let Some(l) = verts.last_mut() {
                                l.0[1] = num(v);
                            }
                        }
                        42 => {
                            if let Some(l) = verts.last_mut() {
                                l.1 = num(v);
                            }
                        }
                        _ => {}
                    }
                }
                polyline(verts, closed, &mut loops, &mut pieces);
            }
            "POLYLINE" => {
                let closed = get(70).map(|f| (f as i64) & 1 == 1).unwrap_or(false);
                // VERTEX entities follow until SEQEND.
                let mut verts: Vec<(P2, f64)> = Vec::new();
                let mut k = j;
                while k < ents.len() {
                    if ents[k].0 == 0 && ents[k].1 == "SEQEND" {
                        break;
                    }
                    if ents[k].0 == 0 && ents[k].1 == "VERTEX" {
                        let mut e = k + 1;
                        while e < ents.len() && ents[e].0 != 0 {
                            e += 1;
                        }
                        let vb = &ents[k + 1..e];
                        let g = |code: i32| {
                            vb.iter()
                                .find(|(c, _)| *c == code)
                                .map(|(_, v)| num(v))
                                .unwrap_or(0.0)
                        };
                        verts.push(([g(10), g(20)], g(42)));
                        k = e;
                    } else {
                        k += 1;
                    }
                }
                j = k;
                polyline(verts, closed, &mut loops, &mut pieces);
            }
            "SEQEND" | "VERTEX" => {}
            other => *skipped.entry(other.to_string()).or_default() += 1,
        }
        i = j;
    }
    if !skipped.is_empty() {
        let list: Vec<String> = skipped.iter().map(|(k, n)| format!("{n} {k}")).collect();
        warnings.push(format!(
            "entities not used for the outline: {}",
            list.join(", ")
        ));
    }

    loops.extend(chain(pieces));
    let mut loops: Vec<Vec<P2>> = loops
        .into_iter()
        .map(geom::normalized)
        .filter(|l| l.len() >= 3 && geom::signed_area(l) > 0.01)
        .collect();
    loops.sort_by(|a, b| geom::signed_area(b).total_cmp(&geom::signed_area(a)));
    let Some(outline) = loops.first().cloned() else {
        return Err(DxfError::NoOutline(JOIN_TOL));
    };
    let cutouts: Vec<Vec<P2>> = loops
        .into_iter()
        .skip(1)
        .filter(|l| geom::contains(&outline, l[0]))
        .collect();
    Ok(DxfOutline {
        outline,
        cutouts,
        circles,
        warnings,
    })
}

fn polyline(
    verts: Vec<(P2, f64)>,
    closed: bool,
    loops: &mut Vec<Vec<P2>>,
    pieces: &mut Vec<Vec<P2>>,
) {
    let n = verts.len();
    if n < 2 {
        return;
    }
    let mut pts: Vec<P2> = Vec::new();
    let edges = if closed { n } else { n - 1 };
    for i in 0..edges {
        let (a, b) = (verts[i], verts[(i + 1) % n]);
        let mut seg = bulge_points(a.0, b.0, a.1);
        if !pts.is_empty() {
            seg.remove(0);
        }
        pts.extend(seg);
    }
    if closed || (n > 2 && geom::dist(verts[0].0, verts[n - 1].0) < JOIN_TOL) {
        loops.push(pts);
    } else {
        pieces.push(pts);
    }
}

/// Join open chains end to end into closed loops (chains that do not close are dropped).
fn chain(mut pieces: Vec<Vec<P2>>) -> Vec<Vec<P2>> {
    let mut out = Vec::new();
    while let Some(mut cur) = pieces.pop() {
        loop {
            if cur.len() > 2 && geom::dist(cur[0], *cur.last().unwrap()) < JOIN_TOL {
                out.push(cur);
                break;
            }
            let tail = *cur.last().unwrap();
            let next = pieces.iter().position(|p| {
                geom::dist(p[0], tail) < JOIN_TOL || geom::dist(*p.last().unwrap(), tail) < JOIN_TOL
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

// ---------------------------------------------------------------- writing

/// One drawing entity of a panel, in millimetres.
#[derive(Debug, Clone, PartialEq)]
pub enum Shape {
    /// A closed polygon, written as LINEs.
    Polygon(Vec<P2>),
    Circle {
        c: P2,
        r: f64,
    },
}

#[derive(Debug, Default)]
pub struct DxfWriter {
    body: String,
}

impl DxfWriter {
    pub fn new() -> Self {
        Self::default()
    }
    fn pair(&mut self, code: i32, v: impl std::fmt::Display) {
        self.body.push_str(&format!("{code}\n{v}\n"));
    }
    pub fn line(&mut self, layer: &str, a: P2, b: P2) {
        self.pair(0, "LINE");
        self.pair(8, layer);
        self.pair(10, fmt(a[0]));
        self.pair(20, fmt(a[1]));
        self.pair(30, "0.0");
        self.pair(11, fmt(b[0]));
        self.pair(21, fmt(b[1]));
        self.pair(31, "0.0");
    }
    pub fn circle(&mut self, layer: &str, c: P2, r: f64) {
        self.pair(0, "CIRCLE");
        self.pair(8, layer);
        self.pair(10, fmt(c[0]));
        self.pair(20, fmt(c[1]));
        self.pair(30, "0.0");
        self.pair(40, fmt(r));
    }
    pub fn polygon(&mut self, layer: &str, pts: &[P2]) {
        for i in 0..pts.len() {
            self.line(layer, pts[i], pts[(i + 1) % pts.len()]);
        }
    }
    pub fn text(&mut self, layer: &str, at: P2, height: f64, s: &str) {
        self.pair(0, "TEXT");
        self.pair(8, layer);
        self.pair(10, fmt(at[0]));
        self.pair(20, fmt(at[1]));
        self.pair(30, "0.0");
        self.pair(40, fmt(height));
        self.pair(1, s.replace(['\n', '\r'], " "));
    }
    pub fn finish(self, layers: &[(&str, i32)]) -> String {
        let mut out = String::new();
        let mut p = |c: i32, v: &str| out.push_str(&format!("{c}\n{v}\n"));
        p(0, "SECTION");
        p(2, "HEADER");
        p(9, "$ACADVER");
        p(1, "AC1009");
        p(9, "$INSUNITS");
        p(70, "4");
        p(0, "ENDSEC");
        p(0, "SECTION");
        p(2, "TABLES");
        p(0, "TABLE");
        p(2, "LAYER");
        p(70, &layers.len().to_string());
        for (name, color) in layers {
            p(0, "LAYER");
            p(2, name);
            p(70, "0");
            p(62, &color.to_string());
            p(6, "CONTINUOUS");
        }
        p(0, "ENDTAB");
        p(0, "ENDSEC");
        p(0, "SECTION");
        p(2, "ENTITIES");
        out.push_str(&self.body);
        let mut p = |c: i32, v: &str| out.push_str(&format!("{c}\n{v}\n"));
        p(0, "ENDSEC");
        p(0, "EOF");
        out
    }
}

fn fmt(x: f64) -> String {
    let s = format!("{x:.4}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" || s.is_empty() {
        "0".to_string()
    } else {
        s.to_string()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dxf(entities: &str) -> String {
        format!("0\nSECTION\n2\nENTITIES\n{entities}0\nENDSEC\n0\nEOF\n")
    }
    fn line(a: P2, b: P2) -> String {
        format!(
            "0\nLINE\n8\n0\n10\n{}\n20\n{}\n11\n{}\n21\n{}\n",
            a[0], a[1], b[0], b[1]
        )
    }

    #[test]
    fn loose_lines_chain_into_the_outline_and_circles_are_holes() {
        let mut s = String::new();
        // Out of order and with the second one reversed.
        s += &line([0.0, 0.0], [60.0, 0.0]);
        s += &line([60.0, 40.0], [60.0, 0.0]);
        s += &line([60.0, 40.0], [0.0, 40.0]);
        s += &line([0.0, 40.0], [0.0, 0.0]);
        s += "0\nCIRCLE\n8\n0\n10\n3.5\n20\n3.5\n40\n1.6\n";
        let d = read_outline(&dxf(&s)).unwrap();
        assert_eq!(d.outline.len(), 4);
        assert!((geom::signed_area(&d.outline) - 2400.0).abs() < 1e-6);
        assert_eq!(d.circles.len(), 1);
    }

    #[test]
    fn a_lwpolyline_with_rounded_corners_is_one_loop() {
        // 20 x 10 rectangle whose right-hand corners are quarter arcs (bulge tan(22.5°)).
        let b = (std::f64::consts::FRAC_PI_8).tan();
        let v = |x: f64, y: f64, bulge: f64| format!("10\n{x}\n20\n{y}\n42\n{bulge}\n");
        let s = format!(
            "0\nLWPOLYLINE\n8\n0\n90\n6\n70\n1\n{}{}{}{}{}{}",
            v(0.0, 0.0, 0.0),
            v(17.0, 0.0, b),
            v(20.0, 3.0, 0.0),
            v(20.0, 7.0, b),
            v(17.0, 10.0, 0.0),
            v(0.0, 10.0, 0.0)
        );
        let d = read_outline(&dxf(&s)).unwrap();
        let area = geom::signed_area(&d.outline);
        let want = 200.0 - 2.0 * (9.0 - std::f64::consts::PI * 9.0 / 4.0);
        assert!((area - want).abs() < 0.3, "{area} vs {want}");
    }

    #[test]
    fn an_open_outline_is_reported() {
        let s = line([0.0, 0.0], [10.0, 0.0]) + &line([10.0, 0.0], [10.0, 10.0]);
        assert!(matches!(
            read_outline(&dxf(&s)),
            Err(DxfError::NoOutline(_))
        ));
    }

    #[test]
    fn binary_dxf_is_refused() {
        assert!(matches!(
            read_outline("AutoCAD Binary DXF\r\n"),
            Err(DxfError::NotAscii)
        ));
    }

    #[test]
    fn the_writer_output_reads_back() {
        let mut w = DxfWriter::new();
        w.polygon("CUT", &geom::rect(0.0, 0.0, 30.0, 20.0));
        w.circle("CUT", [5.0, 5.0], 1.7);
        let text = w.finish(&[("CUT", 1)]);
        let d = read_outline(&text).unwrap();
        assert!((geom::signed_area(&d.outline) - 600.0).abs() < 1e-6);
        assert_eq!(d.circles.len(), 1);
        assert!((d.circles[0].1 - 1.7).abs() < 1e-9);
    }
}
