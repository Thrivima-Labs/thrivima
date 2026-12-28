//! Feature control frames (ISO 1101 / ASME Y14.5).

use super::draw::*;
use crate::display::{Anchor, DisplayList, LineStyle};
use crate::font::text_width;
use crate::format::{fmt_value, NumFmt};
use crate::geom::P2;
use crate::model::{FeatureControlFrame, Gdt};

/// Compartment texts and widths of one frame (symbol, tolerance, datums).
pub fn layout_frame(fr: &FeatureControlFrame, f: &NumFmt, h: f64) -> Vec<(String, f64)> {
    let row = 2.0 * h;
    let mut tol = String::new();
    if fr.diameter_zone {
        tol.push('⌀');
    }
    // The zone prints at least three decimals: trimmed, whatever the drawing's trailing-zero choice.
    let f = NumFmt {
        precision: f.precision.max(3),
        trailing_zeros: false,
        ..*f
    };
    tol.push_str(&fmt_value(f.convert(fr.tolerance), &f));
    tol.push_str(fr.material_modifier.glyph());
    for m in &fr.modifiers {
        tol.push_str(m.glyph());
    }
    let mut cells = vec![
        (fr.symbol.glyph().to_string(), row),
        (tol.clone(), (text_width(&tol, h) + h).max(row)),
    ];
    for d in &fr.datums {
        let s = format!("{}{}", d.letter.trim(), d.modifier.glyph());
        let w = (text_width(&s, h) + h).max(row);
        cells.push((s, w));
    }
    cells
}

/// Draws the frames stacked downward from `g.position` (top-left).
/// Consecutive frames with the same characteristic share one symbol cell
/// (composite frame).
pub fn draw(dl: &mut DisplayList, g: &Gdt, f: &NumFmt, h: f64) {
    let row = 2.0 * h;
    let [x0, top] = g.position;
    if let Some(n) = &g.note {
        for (k, l) in n.lines().rev().enumerate() {
            text(
                dl,
                [x0, top + h * 0.6 + h * 1.6 * k as f64],
                h,
                0.0,
                Anchor::BottomLeft,
                l.to_string(),
            );
        }
    }
    let mut i = 0;
    let mut y = top;
    let mut first_row_mid: Option<P2> = None;
    let mut first_row_right = x0;
    while i < g.frames.len() {
        let sym = g.frames[i].symbol;
        let n = g.frames[i..]
            .iter()
            .take_while(|fr| fr.symbol == sym)
            .count();
        // Shared symbol cell spanning n rows.
        let span_bottom = y - row * n as f64;
        rect(dl, [x0, span_bottom], [x0 + row, y], LineStyle::Dimension);
        text(
            dl,
            [x0 + row / 2.0, (y + span_bottom) / 2.0],
            h,
            0.0,
            Anchor::MiddleCenter,
            sym.glyph().to_string(),
        );
        for fr in &g.frames[i..i + n] {
            let cells = layout_frame(fr, f, h);
            let mut x = x0 + row;
            for (s, w) in cells.iter().skip(1) {
                rect(dl, [x, y - row], [x + w, y], LineStyle::Dimension);
                text(
                    dl,
                    [x + w / 2.0, y - row / 2.0],
                    h,
                    0.0,
                    Anchor::MiddleCenter,
                    s.clone(),
                );
                x += w;
            }
            if first_row_mid.is_none() {
                first_row_mid = Some([x0, y - row / 2.0]);
                first_row_right = x;
            }
            y -= row;
        }
        i += n;
    }
    if let (Some(pts), Some(left)) = (&g.leader, first_row_mid) {
        if let Some(first) = pts.first() {
            let start = if first[0] > first_row_right {
                [first_row_right, left[1]]
            } else {
                left
            };
            let mut all = vec![start];
            all.extend(pts.iter().copied());
            leader(dl, &all, h);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::display::Item;
    use crate::model::{DatumRef, Drawing, GdtSymbol, MaterialModifier};

    #[test]
    fn compound_datum_compartments_fit_without_clipping() {
        let d_ab = DatumRef {
            letter: "A-B".into(),
            modifier: MaterialModifier::None,
        };
        let d_bc = DatumRef {
            letter: "B-C".into(),
            modifier: MaterialModifier::None,
        };
        let d_bc_mmc = DatumRef {
            letter: "B-C".into(),
            modifier: MaterialModifier::Mmc,
        };
        assert!(d_ab.is_compound());
        assert_eq!(d_bc.letters().collect::<Vec<_>>(), vec!["B", "C"]);

        let fr = FeatureControlFrame {
            symbol: GdtSymbol::TotalRunout,
            diameter_zone: false,
            tolerance: 0.05,
            material_modifier: MaterialModifier::None,
            modifiers: vec![],
            datums: vec![d_ab, d_bc, d_bc_mmc],
        };
        let h = 3.5;
        let f = NumFmt::for_drawing(&Drawing::default(), None);
        let cells = layout_frame(&fr, &f, h);
        let texts: Vec<&str> = cells.iter().map(|(s, _)| s.as_str()).collect();
        assert_eq!(texts, vec!["⌰", "0.05", "A-B", "B-C", "B-CⓂ"]);
        // Every compound datum compartment is wider than a single-letter square (2h = 7 mm)
        // and carries at least `h` total horizontal padding around the rendered text.
        for (txt, w) in &cells[2..] {
            let tw = text_width(txt, h);
            assert!(
                *w >= tw + h - 1e-9 && *w > 2.0 * h,
                "compound datum {txt:?} box width {w} too tight for text width {tw}"
            );
        }

        // Verify drawn rectangles in the DisplayList enclose each compound datum text cleanly.
        let mut dl = DisplayList::default();
        draw(
            &mut dl,
            &Gdt {
                id: "g_cmp".into(),
                frames: vec![fr],
                position: [50.0, 100.0],
                leader: None,
                attach: None,
                note: None,
            },
            &f,
            h,
        );
        let rects: Vec<(f64, f64)> = dl
            .items
            .iter()
            .filter_map(|it| match it {
                Item::Polyline {
                    pts, closed: true, ..
                } if pts.len() == 4 => {
                    let x0 = pts.iter().map(|p| p[0]).fold(f64::INFINITY, f64::min);
                    let x1 = pts.iter().map(|p| p[0]).fold(f64::NEG_INFINITY, f64::max);
                    Some((x0, x1))
                }
                _ => None,
            })
            .collect();
        let bc_text = dl
            .items
            .iter()
            .find_map(|it| match it {
                Item::Text {
                    pos, height, text, ..
                } if text == "B-C" => Some((*pos, *height)),
                _ => None,
            })
            .expect("B-C text item");
        let half_tw = text_width("B-C", bc_text.1) / 2.0;
        let bc_box = rects
            .iter()
            .find(|(x0, x1)| bc_text.0[0] > *x0 && bc_text.0[0] < *x1)
            .expect("B-C compartment box");
        assert!(
            bc_text.0[0] - half_tw >= bc_box.0 + 1.0 && bc_text.0[0] + half_tw <= bc_box.1 - 1.0,
            "B-C text overflows box {bc_box:?} (center={}, half_w={half_tw})",
            bc_text.0[0]
        );
    }
}
