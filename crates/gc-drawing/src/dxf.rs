//! AutoCAD R12 (AC1009) ASCII DXF writer. R12 is the most widely readable
//! DXF flavour: no handles, no object section, entities in model space,
//! 1 drawing unit = 1 mm.

use crate::display::{DisplayList, Item, LineStyle};
use crate::geom::{self, P2};
use crate::svg::num;
use std::fmt::Write;

/// (name, description, pattern) — pattern in mm, positive dash, negative gap.
const LINETYPES: &[(&str, &str, &[f64])] = &[
    ("CONTINUOUS", "Solid line", &[]),
    ("HIDDEN", "Hidden __ __ __", &[3.0, -1.5]),
    ("DASHED", "Dashed __ __ __", &[3.0, -1.5]),
    ("CENTER", "Center ____ _ ____", &[8.0, -1.5, 1.5, -1.5]),
    (
        "PHANTOM",
        "Phantom ____ _ _ ____",
        &[8.0, -1.5, 1.5, -1.5, 1.5, -1.5],
    ),
];

/// (layer, ACI colour, linetype).
pub const LAYERS: &[(&str, i32, &str)] = &[
    ("0", 7, "CONTINUOUS"),
    ("VISIBLE", 7, "CONTINUOUS"),
    ("HIDDEN", 5, "HIDDEN"),
    ("CENTER", 1, "CENTER"),
    ("PHANTOM", 6, "PHANTOM"),
    ("CUTTING", 1, "PHANTOM"),
    ("THIN", 8, "CONTINUOUS"),
    ("DIM", 3, "CONTINUOUS"),
    ("TEXT", 7, "CONTINUOUS"),
    ("HATCH", 8, "CONTINUOUS"),
    ("BORDER", 7, "CONTINUOUS"),
];

struct W(String);

impl W {
    fn g(&mut self, code: i32, v: impl std::fmt::Display) {
        let _ = write!(self.0, "{code:>3}\n{v}\n");
    }
    fn f(&mut self, code: i32, v: f64) {
        self.g(code, num(v));
    }
    fn pt(&mut self, base: i32, p: P2) {
        self.f(base, p[0]);
        self.f(base + 10, p[1]);
        self.f(base + 20, 0.0);
    }
    fn entity(&mut self, kind: &str, style: LineStyle) {
        self.g(0, kind);
        self.g(8, style.layer());
    }
}

/// DXF text: ASCII as is, `%%c` ⌀, `%%d` °, `%%p` ±, other characters as
/// `\U+XXXX` escapes (understood by AutoCAD, LibreCAD, QCAD, ezdxf).
fn dxf_text(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars() {
        match c {
            '⌀' => o.push_str("%%c"),
            '°' => o.push_str("%%d"),
            '±' => o.push_str("%%p"),
            '−' => o.push('-'),
            c if (' '..='~').contains(&c) => o.push(c),
            c => {
                let _ = write!(o, "\\U+{:04X}", c as u32);
            }
        }
    }
    o
}

fn header_and_tables(w: &mut W, dl: &DisplayList) {
    let b = dl.bbox().unwrap_or([[0.0, 0.0], [420.0, 297.0]]);

    w.g(0, "SECTION");
    w.g(2, "HEADER");
    w.g(9, "$ACADVER");
    w.g(1, "AC1009");
    w.g(9, "$INSBASE");
    w.pt(10, [0.0, 0.0]);
    w.g(9, "$EXTMIN");
    w.pt(10, b[0]);
    w.g(9, "$EXTMAX");
    w.pt(10, b[1]);
    w.g(9, "$LIMMIN");
    w.f(10, b[0][0]);
    w.f(20, b[0][1]);
    w.g(9, "$LIMMAX");
    w.f(10, b[1][0]);
    w.f(20, b[1][1]);
    w.g(9, "$LTSCALE");
    w.f(40, 1.0);
    w.g(0, "ENDSEC");

    w.g(0, "SECTION");
    w.g(2, "TABLES");
    w.g(0, "TABLE");
    w.g(2, "LTYPE");
    w.g(70, LINETYPES.len());
    for (name, desc, pat) in LINETYPES {
        w.g(0, "LTYPE");
        w.g(2, name);
        w.g(70, 0);
        w.g(3, desc);
        w.g(72, 65);
        w.g(73, pat.len());
        w.f(40, pat.iter().map(|v| v.abs()).sum());
        for v in *pat {
            w.f(49, *v);
        }
    }
    w.g(0, "ENDTAB");
    w.g(0, "TABLE");
    w.g(2, "LAYER");
    w.g(70, LAYERS.len());
    for (name, color, lt) in LAYERS {
        w.g(0, "LAYER");
        w.g(2, name);
        w.g(70, 0);
        w.g(62, color);
        w.g(6, lt);
    }
    w.g(0, "ENDTAB");
    w.g(0, "TABLE");
    w.g(2, "STYLE");
    w.g(70, 1);
    w.g(0, "STYLE");
    w.g(2, "STANDARD");
    w.g(70, 0);
    w.f(40, 0.0);
    w.f(41, 1.0);
    w.f(50, 0.0);
    w.g(71, 0);
    w.f(42, 3.5);
    w.g(3, "txt");
    w.g(4, "");
    w.g(0, "ENDTAB");
    w.g(0, "ENDSEC");
}

/// One display item as DXF entities, moved by `-base` (block-relative
/// coordinates; `[0, 0]` in model space).
fn write_item(w: &mut W, item: &Item, base: P2) {
    let at = |p: &P2| geom::sub(*p, base);
    match item {
        // DXF carries the lines: a shaded view's picture has no CAD entity worth writing.
        Item::Image { .. } => {}
        Item::Line { a, b, style } => {
            w.entity("LINE", *style);
            w.pt(10, at(a));
            w.pt(11, at(b));
        }
        Item::Polyline { pts, closed, style } => {
            w.entity("POLYLINE", *style);
            w.g(66, 1);
            w.pt(10, [0.0, 0.0]);
            w.g(70, u8::from(*closed));
            for p in pts {
                w.entity("VERTEX", *style);
                w.pt(10, at(p));
            }
            w.entity("SEQEND", *style);
        }
        Item::Circle {
            center,
            radius,
            style,
        } => {
            w.entity("CIRCLE", *style);
            w.pt(10, at(center));
            w.f(40, *radius);
        }
        Item::Arc {
            center,
            radius,
            start,
            end,
            style,
        } => {
            w.entity("ARC", *style);
            w.pt(10, at(center));
            w.f(40, *radius);
            w.f(50, start.rem_euclid(360.0));
            w.f(51, end.rem_euclid(360.0));
        }
        Item::Text {
            pos,
            height,
            rotation,
            anchor,
            text,
            style,
        } => {
            let (h, v) = (anchor.h(), anchor.v());
            // DXF vertical: 0 baseline, 2 middle, 3 top.
            let dv = match v {
                0 => 0,
                1 => 2,
                _ => 3,
            };
            w.entity("TEXT", *style);
            w.pt(10, at(pos));
            w.f(40, *height);
            w.g(1, dxf_text(text));
            if rotation.abs() > 1e-9 {
                w.f(50, rotation.rem_euclid(360.0));
            }
            if h != 0 || dv != 0 {
                w.g(72, h);
                w.pt(11, at(pos));
                w.g(73, dv);
            }
        }
        Item::FilledPolygon { pts, style } => {
            // SOLID is a triangle/quad; fan-triangulate (shapes are convex).
            for k in 1..pts.len().saturating_sub(1) {
                let (a, b, c) = (pts[0], pts[k], pts[k + 1]);
                if geom::cross(geom::sub(b, a), geom::sub(c, a)).abs() < 1e-12 {
                    continue;
                }
                w.entity("SOLID", *style);
                w.pt(10, at(&a));
                w.pt(11, at(&b));
                w.pt(12, at(&c));
                w.pt(13, at(&c));
            }
        }
    }
}

pub fn to_dxf(dl: &DisplayList) -> String {
    let mut w = W(String::new());
    header_and_tables(&mut w, dl);

    w.g(0, "SECTION");
    w.g(2, "BLOCKS");
    w.g(0, "ENDSEC");

    w.g(0, "SECTION");
    w.g(2, "ENTITIES");
    for item in &dl.items {
        write_item(&mut w, item, [0.0, 0.0]);
    }
    w.g(0, "ENDSEC");
    w.g(0, "EOF");
    w.0
}

/// Annotation kinds [`to_dxf_blocks`] exports as blocks.
pub const BLOCK_KINDS: &[&str] = &["gdt", "datum", "datum_target", "surface_finish"];

/// DXF block name for an annotation: `GDT_<id>`, `DATUM_<id>`, ... with
/// characters R12 does not allow in names replaced by `_`.
pub fn block_name(kind: &str, id: &str) -> String {
    let clean: String = id
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                c.to_ascii_uppercase()
            } else {
                '_'
            }
        })
        .collect();
    format!("{}_{clean}", kind.to_ascii_uppercase())
}

/// [`to_dxf`], with every GD&T annotation (feature control frames, datum
/// feature symbols, datum targets, surface finish) written as a named BLOCK
/// in the BLOCKS section and placed with an INSERT, so a 2D tool sees each
/// callout as one object (`GDT_<id>`) with its frame, leader and text.
pub fn to_dxf_blocks(dl: &DisplayList) -> String {
    let mut w = W(String::new());
    header_and_tables(&mut w, dl);
    let mut in_block = vec![false; dl.items.len()];
    let mut blocks: Vec<(String, P2, std::ops::Range<usize>)> = Vec::new();
    let mut names = std::collections::HashSet::new();
    for g in &dl.groups {
        let Some(kind) = g.kind.as_deref().filter(|k| BLOCK_KINDS.contains(k)) else {
            continue;
        };
        let range = g.start..g.end.min(dl.items.len());
        if range.is_empty() || in_block[range.clone()].iter().any(|b| *b) {
            continue;
        }
        let mut name = block_name(kind, &g.id);
        while !names.insert(name.clone()) {
            name.push('_');
        }
        let base = dl.items[range.clone()]
            .iter()
            .fold(None, |acc, i| geom::bbox_union(acc, i.bbox()))
            .map(|b| b[0])
            .unwrap_or([0.0, 0.0]);
        for f in &mut in_block[range.clone()] {
            *f = true;
        }
        blocks.push((name, base, range));
    }

    w.g(0, "SECTION");
    w.g(2, "BLOCKS");
    for (name, base, range) in &blocks {
        w.g(0, "BLOCK");
        w.g(8, "0");
        w.g(2, name);
        w.g(70, 0);
        w.pt(10, [0.0, 0.0]);
        w.g(3, name);
        for item in &dl.items[range.clone()] {
            write_item(&mut w, item, *base);
        }
        w.g(0, "ENDBLK");
        w.g(8, "0");
    }
    w.g(0, "ENDSEC");

    w.g(0, "SECTION");
    w.g(2, "ENTITIES");
    let mut next = blocks.iter().peekable();
    for (i, item) in dl.items.iter().enumerate() {
        if let Some((name, base, range)) = next.peek() {
            if range.start == i {
                w.g(0, "INSERT");
                w.g(8, "DIM");
                w.g(2, name);
                w.pt(10, *base);
                next.next();
            }
        }
        if !in_block[i] {
            write_item(&mut w, item, [0.0, 0.0]);
        }
    }
    w.g(0, "ENDSEC");
    w.g(0, "EOF");
    w.0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn gdt_groups_become_blocks() {
        use crate::display::{Anchor, Group};
        let mut dl = DisplayList::default();
        dl.push(Item::Line {
            a: [0.0, 0.0],
            b: [10.0, 0.0],
            style: LineStyle::Visible,
        });
        dl.push(Item::Polyline {
            pts: vec![[20.0, 20.0], [27.0, 20.0], [27.0, 27.0]],
            closed: true,
            style: LineStyle::Dimension,
        });
        dl.push(Item::Text {
            pos: [23.5, 23.5],
            height: 3.5,
            rotation: 0.0,
            anchor: Anchor::MiddleCenter,
            text: "⌖".into(),
            style: LineStyle::Text,
        });
        dl.groups.push(Group {
            id: "g 1".into(),
            start: 1,
            end: 3,
            kind: Some("gdt".into()),
        });
        let plain = to_dxf(&dl);
        let blocks = to_dxf_blocks(&dl);
        assert!(!plain.contains("INSERT"));
        assert!(blocks.contains("\n  2\nGDT_G_1\n"));
        assert_eq!(blocks.matches("\nINSERT\n").count(), 1);
        // The frame is in the block only, relative to the block base.
        assert_eq!(blocks.matches("\nPOLYLINE\n").count(), 1);
        assert!(blocks.contains("\n 10\n7\n"));
        assert_eq!(blocks.matches("\nLINE\n").count(), 1);
    }

    #[test]
    fn text_escapes() {
        assert_eq!(dxf_text("⌀20 ±0.1"), "%%c20 %%p0.1");
        assert_eq!(dxf_text("⌖"), "\\U+2316");
    }
}
