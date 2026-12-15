//! R7-B: flat-pattern files. DXF (AutoCAD R12, the version every laser and
//! punch program reads, with layers as DWG drawings name them), SVG and JSON,
//! all from the same `Flat` the bend table and the app show.
//!
//! DXF layers: `OUTLINE` (outer boundary, closed), `INNER` (holes and cut
//! outs), `BEND_UP` and `BEND_DOWN` (bend centre lines, dashed),
//! `BEND_EXTENT` (where each bend region starts and ends) and `ANNOTATION`
//! (bend notes: direction, angle, inner radius).

use super::super::{Body, Regen};
use super::{Flat, FlatSeg};
use std::fmt::Write;

/// Layers: (name, ACI colour, line type).
pub const LAYERS: &[(&str, u8, &str)] = &[
    ("OUTLINE", 7, "CONTINUOUS"),
    ("INNER", 5, "CONTINUOUS"),
    ("BEND_UP", 3, "DASHED"),
    ("BEND_DOWN", 1, "DASHED"),
    ("BEND_EXTENT", 8, "DOTTED"),
    ("ANNOTATION", 2, "CONTINUOUS"),
];

fn n(v: f64) -> String {
    let v = if v.abs() < 5e-10 { 0.0 } else { v };
    let s = format!("{v:.6}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".into()
    } else {
        s.to_string()
    }
}

fn line(out: &mut String, layer: &str, a: [f64; 2], b: [f64; 2]) {
    let _ = write!(
        out,
        "0\nLINE\n8\n{layer}\n10\n{}\n20\n{}\n30\n0\n11\n{}\n21\n{}\n31\n0\n",
        n(a[0]),
        n(a[1]),
        n(b[0]),
        n(b[1])
    );
}

/// The bend note: "UP 90° R2".
pub fn bend_note(direction: &str, angle: f64, radius: f64) -> String {
    format!(
        "{} {}° R{}",
        direction.to_uppercase(),
        super::super::fmt_mm(angle),
        super::super::fmt_mm(radius)
    )
}

/// The flat as an R12 DXF in millimetres.
pub fn dxf(flat: &Flat) -> String {
    let mut s = String::new();
    s.push_str("0\nSECTION\n2\nHEADER\n9\n$ACADVER\n1\nAC1009\n9\n$INSUNITS\n70\n4\n");
    let _ = write!(
        s,
        "9\n$EXTMIN\n10\n{}\n20\n{}\n30\n0\n9\n$EXTMAX\n10\n{}\n20\n{}\n30\n0\n0\nENDSEC\n",
        n(flat.min[0]),
        n(flat.min[1]),
        n(flat.max[0]),
        n(flat.max[1])
    );
    s.push_str("0\nSECTION\n2\nTABLES\n0\nTABLE\n2\nLTYPE\n70\n3\n");
    s.push_str("0\nLTYPE\n2\nCONTINUOUS\n70\n0\n3\nSolid line\n72\n65\n73\n0\n40\n0.0\n");
    s.push_str(
        "0\nLTYPE\n2\nDASHED\n70\n0\n3\n__ __ __\n72\n65\n73\n2\n40\n6.0\n49\n4.0\n49\n-2.0\n",
    );
    s.push_str(
        "0\nLTYPE\n2\nDOTTED\n70\n0\n3\n. . . .\n72\n65\n73\n2\n40\n1.5\n49\n0.0\n49\n-1.5\n",
    );
    s.push_str("0\nENDTAB\n");
    let _ = write!(s, "0\nTABLE\n2\nLAYER\n70\n{}\n", LAYERS.len());
    for (name, color, lt) in LAYERS {
        let _ = write!(s, "0\nLAYER\n2\n{name}\n70\n0\n62\n{color}\n6\n{lt}\n");
    }
    s.push_str("0\nENDTAB\n0\nENDSEC\n0\nSECTION\n2\nENTITIES\n");
    for l in &flat.loops {
        let layer = if l.outer { "OUTLINE" } else { "INNER" };
        for e in &l.edges {
            match e {
                FlatSeg::Line { a, b } => line(&mut s, layer, *a, *b),
                FlatSeg::Arc {
                    center,
                    radius,
                    start_deg,
                    end_deg,
                } => {
                    let _ = write!(
                        s,
                        "0\nARC\n8\n{layer}\n10\n{}\n20\n{}\n30\n0\n40\n{}\n50\n{}\n51\n{}\n",
                        n(center[0]),
                        n(center[1]),
                        n(*radius),
                        n(start_deg.rem_euclid(360.0)),
                        n(end_deg.rem_euclid(360.0))
                    );
                }
                FlatSeg::Circle { center, radius } => {
                    let _ = write!(
                        s,
                        "0\nCIRCLE\n8\n{layer}\n10\n{}\n20\n{}\n30\n0\n40\n{}\n",
                        n(center[0]),
                        n(center[1]),
                        n(*radius)
                    );
                }
                FlatSeg::Polyline { points } => {
                    let _ = write!(
                        s,
                        "0\nPOLYLINE\n8\n{layer}\n66\n1\n70\n0\n10\n0\n20\n0\n30\n0\n"
                    );
                    for p in points {
                        let _ = write!(
                            s,
                            "0\nVERTEX\n8\n{layer}\n10\n{}\n20\n{}\n30\n0\n",
                            n(p[0]),
                            n(p[1])
                        );
                    }
                    let _ = write!(s, "0\nSEQEND\n8\n{layer}\n");
                }
            }
        }
    }
    let h = text_height(flat);
    for b in &flat.bends {
        let layer = if b.direction == "up" {
            "BEND_UP"
        } else {
            "BEND_DOWN"
        };
        line(&mut s, layer, b.line[0], b.line[1]);
        line(&mut s, "BEND_EXTENT", b.start[0], b.start[1]);
        line(&mut s, "BEND_EXTENT", b.end[0], b.end[1]);
        let (a, c) = (b.line[0], b.line[1]);
        let rot = (c[1] - a[1]).atan2(c[0] - a[0]).to_degrees();
        // Keep the note readable (not upside down).
        let rot = if rot > 90.0 {
            rot - 180.0
        } else if rot < -90.0 {
            rot + 180.0
        } else {
            rot
        };
        let mid = [(a[0] + c[0]) / 2.0, (a[1] + c[1]) / 2.0];
        let _ = write!(
            s,
            "0\nTEXT\n8\nANNOTATION\n10\n{}\n20\n{}\n30\n0\n40\n{}\n1\n{} {}\n50\n{}\n72\n1\n11\n{}\n21\n{}\n31\n0\n",
            n(mid[0]),
            n(mid[1]),
            n(h),
            b.id,
            bend_note(b.direction, b.angle, b.radius),
            n(rot),
            n(mid[0]),
            n(mid[1])
        );
    }
    s.push_str("0\nENDSEC\n0\nEOF\n");
    s
}

fn text_height(flat: &Flat) -> f64 {
    (flat.size[0].max(flat.size[1]) / 60.0).clamp(1.5, 5.0)
}

/// The flat as SVG (millimetres, Y up as in the DXF); bends dashed, green up, red down.
pub fn svg(flat: &Flat) -> String {
    let pad = 4.0 + text_height(flat);
    let (x0, y0) = (flat.min[0] - pad, flat.min[1] - pad);
    let (w, h) = (flat.size[0] + 2.0 * pad, flat.size[1] + 2.0 * pad);
    // SVG Y goes down: flip about the box.
    let fy = |y: f64| flat.max[1] + flat.min[1] - y;
    let mut s = String::new();
    let _ = writeln!(
        s,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"{} {} {} {}\" width=\"{}mm\" height=\"{}mm\">",
        n(x0),
        n(fy(flat.max[1]) - pad),
        n(w),
        n(h),
        n(w),
        n(h)
    );
    let _ = y0;
    s.push_str("<style>.outline{fill:#d9dee6;fill-rule:evenodd;stroke:#1f2933;stroke-width:0.25}.up{stroke:#1a7f37;stroke-width:0.3;stroke-dasharray:4 2}.down{stroke:#c62828;stroke-width:0.3;stroke-dasharray:4 2}.extent{stroke:#6b7280;stroke-width:0.15;stroke-dasharray:0.8 0.8}text{font:1px sans-serif;fill:#1f2933}</style>\n");
    s.push_str("<path class=\"outline\" d=\"");
    for l in &flat.loops {
        for (i, p) in l.points.iter().enumerate() {
            let _ = write!(
                s,
                "{}{} {} ",
                if i == 0 { "M" } else { "L" },
                n(p[0]),
                n(fy(p[1]))
            );
        }
        s.push_str("Z ");
    }
    s.push_str("\"/>\n");
    let th = text_height(flat);
    for b in &flat.bends {
        let class = if b.direction == "up" { "up" } else { "down" };
        for (cls, l) in [(class, b.line), ("extent", b.start), ("extent", b.end)] {
            let _ = writeln!(
                s,
                "<line class=\"{cls}\" x1=\"{}\" y1=\"{}\" x2=\"{}\" y2=\"{}\"/>",
                n(l[0][0]),
                n(fy(l[0][1])),
                n(l[1][0]),
                n(fy(l[1][1]))
            );
        }
        let (a, c) = (b.line[0], b.line[1]);
        let mid = [(a[0] + c[0]) / 2.0, fy((a[1] + c[1]) / 2.0)];
        let rot = -(c[1] - a[1]).atan2(c[0] - a[0]).to_degrees();
        let rot = if rot > 90.0 {
            rot - 180.0
        } else if rot < -90.0 {
            rot + 180.0
        } else {
            rot
        };
        let _ = writeln!(
            s,
            "<text x=\"{}\" y=\"{}\" font-size=\"{}\" text-anchor=\"middle\" transform=\"rotate({} {} {})\" dy=\"-0.4\">{} {}</text>",
            n(mid[0]),
            n(mid[1]),
            n(th),
            n(rot),
            n(mid[0]),
            n(mid[1]),
            b.id,
            bend_note(b.direction, b.angle, b.radius)
        );
    }
    s.push_str("</svg>\n");
    s
}

/// Everything an agent needs: rules, size, outline, bend table and checks.
pub fn json(body: &Body) -> serde_json::Value {
    let Some(sm) = &body.sheet else {
        return serde_json::Value::Null;
    };
    serde_json::json!({
        "body": body.id,
        "name": body.name,
        "thickness": sm.thickness,
        "bend_radius": sm.bend_radius,
        "k_factor": sm.k_factor,
        "rules": sm.model.rules,
        "unfolded_by": sm.model.unfolded_by,
        "flat": sm.model.flat,
        "checks": sm.model.checks,
    })
}

/// A flat-pattern file of `body` (or the first sheet): `dxf`, `svg` or `json`.
pub fn flat_file(
    rg: &Regen,
    body: Option<&str>,
    format: &str,
) -> Result<(Vec<u8>, &'static str, &'static str), String> {
    let b = super::sheet_bodies(rg)
        .find(|b| body.is_none_or(|id| b.id == id))
        .ok_or_else(|| match body {
            Some(id) => format!("part `{id}` is not a sheet-metal part"),
            None => "no sheet-metal part to flatten".to_string(),
        })?;
    if format == "json" {
        return Ok((
            serde_json::to_vec_pretty(&json(b)).map_err(|e| e.to_string())?,
            "application/json",
            "json",
        ));
    }
    let sm = b.sheet.as_ref().ok_or("not a sheet-metal part")?;
    let flat = sm.model.flat.as_ref().ok_or_else(|| {
        let why = sm
            .model
            .checks
            .iter()
            .find(|c| c.kind == "unfold_failed")
            .map(|c| c.message.clone())
            .unwrap_or_else(|| "the part has no flat pattern".into());
        format!("{} has no flat pattern: {why}", b.name)
    })?;
    match format {
        "dxf" => Ok((dxf(flat).into_bytes(), "image/vnd.dxf", "dxf")),
        "svg" => Ok((svg(flat).into_bytes(), "image/svg+xml", "svg")),
        other => Err(format!(
            "unknown flat-pattern format `{other}` (dxf, svg, json)"
        )),
    }
}
