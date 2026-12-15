//! Drawing primitives shared by the sheet, dimension and annotation renderers.

use crate::display::{Anchor, DisplayList, Item, LineStyle};
use crate::font::text_width;
use crate::format::DimText;
use crate::geom::{self, P2};

pub fn line(dl: &mut DisplayList, a: P2, b: P2, style: LineStyle) {
    if geom::dist(a, b) > 1e-9 {
        dl.push(Item::Line { a, b, style });
    }
}

pub fn poly(dl: &mut DisplayList, pts: Vec<P2>, closed: bool, style: LineStyle) {
    if pts.len() >= 2 {
        dl.push(Item::Polyline { pts, closed, style });
    }
}

pub fn rect(dl: &mut DisplayList, min: P2, max: P2, style: LineStyle) {
    poly(
        dl,
        vec![min, [max[0], min[1]], max, [min[0], max[1]]],
        true,
        style,
    );
}

pub fn circle(dl: &mut DisplayList, center: P2, radius: f64, style: LineStyle) {
    dl.push(Item::Circle {
        center,
        radius,
        style,
    });
}

pub fn text(
    dl: &mut DisplayList,
    pos: P2,
    height: f64,
    rotation: f64,
    anchor: Anchor,
    s: impl Into<String>,
) {
    let text: String = s.into();
    if !text.is_empty() {
        dl.push(Item::Text {
            pos,
            height,
            rotation,
            anchor,
            text,
            style: LineStyle::Text,
        });
    }
}

/// Arrowhead length for lettering height `h` (3 mm at h = 3.5).
pub fn arrow_len(h: f64) -> f64 {
    h * 0.857
}

/// Filled arrowhead with its tip at `tip`, pointing along `dir`; length
/// to width 3:1 (ASME Y14.2, also within ISO 129-1).
pub fn arrow(dl: &mut DisplayList, tip: P2, dir: P2, h: f64) {
    let l = arrow_len(h);
    let d = geom::norm_or(dir, [1.0, 0.0]);
    let base = geom::sub(tip, geom::mul(d, l));
    let w = geom::mul(geom::perp(d), l / 6.0);
    dl.push(Item::FilledPolygon {
        pts: vec![tip, geom::add(base, w), geom::sub(base, w)],
        style: LineStyle::Dimension,
    });
}

/// Filled dot (leader terminator on a surface).
pub fn filled_dot(dl: &mut DisplayList, c: P2, r: f64) {
    dl.push(Item::FilledPolygon {
        pts: geom::circle_polygon(c, r, 12),
        style: LineStyle::Dimension,
    });
}

/// Leader through `pts` with an arrowhead at the last point.
pub fn leader(dl: &mut DisplayList, pts: &[P2], h: f64) {
    if pts.len() < 2 {
        return;
    }
    poly(dl, pts.to_vec(), false, LineStyle::Dimension);
    let n = pts.len();
    arrow(dl, pts[n - 1], geom::sub(pts[n - 1], pts[n - 2]), h);
}

/// Height of stacked tolerance text relative to the main text.
const STACK: f64 = 0.7;

pub fn dim_text_width(t: &DimText, h: f64) -> f64 {
    let small = if t.main.is_empty() {
        h * 0.85
    } else {
        h * STACK
    };
    let stack = t
        .upper
        .iter()
        .chain(&t.lower)
        .map(|s| text_width(s, small))
        .fold(0.0, f64::max);
    let main = text_width(&t.main, h);
    let gap = if !t.main.is_empty() && stack > 0.0 {
        h * 0.4
    } else {
        0.0
    };
    main + gap + stack
}

/// Lays out dimension text centred on `center` along `rotation`.
/// `above`: the block sits above `center` (ISO aligned text); otherwise it
/// is centred vertically (ASME unidirectional text).
pub fn dim_text_block(
    dl: &mut DisplayList,
    center: P2,
    rotation: f64,
    above: bool,
    t: &DimText,
    h: f64,
) {
    let u = geom::dir_deg(rotation);
    let v = geom::perp(u);
    let at = |du: f64, dv: f64| geom::add(center, geom::add(geom::mul(u, du), geom::mul(v, dv)));
    let stacked = t.upper.is_some() || t.lower.is_some();
    let total = dim_text_width(t, h);
    let main_w = text_width(&t.main, h);
    let u0 = -total / 2.0;
    let base = match (above, stacked) {
        (true, true) => h * 0.45,
        (true, false) => 0.0,
        (false, _) => -h / 2.0,
    };
    text(
        dl,
        at(u0, base),
        h,
        rotation,
        Anchor::BottomLeft,
        t.main.clone(),
    );
    if t.boxed && !t.main.is_empty() {
        let p = h * 0.4;
        let pts = vec![
            at(u0 - p, base - p),
            at(u0 + main_w + p, base - p),
            at(u0 + main_w + p, base + h + p),
            at(u0 - p, base + h + p),
        ];
        poly(dl, pts, true, LineStyle::Dimension);
    }
    if stacked {
        let (small, su) = if t.main.is_empty() {
            (h * 0.85, u0)
        } else {
            (h * STACK, u0 + main_w + h * 0.4)
        };
        if let Some(up) = &t.upper {
            text(
                dl,
                at(su, base + h * 0.55),
                small,
                rotation,
                Anchor::BottomLeft,
                up.clone(),
            );
        }
        if let Some(lo) = &t.lower {
            text(
                dl,
                at(su, base - h * 0.4),
                small,
                rotation,
                Anchor::BottomLeft,
                lo.clone(),
            );
        }
    }
}

/// Split and/or scale text to fit inside `[avail_w, avail_h]` without crossing
/// column or cell borders.
pub fn fit_text_lines(
    value: &str,
    avail_w: f64,
    avail_h: f64,
    max_h: f64,
    max_lines: usize,
) -> (Vec<String>, f64) {
    let min_h = 1.1;
    let explicit: Vec<&str> = value.lines().collect();
    let mut lines: Vec<String> = if explicit.len() > 1 {
        explicit.into_iter().map(str::to_string).collect()
    } else if max_lines >= 2
        && value.contains(' ')
        && text_width(value, max_h) > avail_w
        && (max_h * (avail_w / text_width(value, max_h).max(1e-6))) < 1.8
    {
        let words: Vec<&str> = value.split_whitespace().collect();
        let mut out = vec![String::new()];
        for w in words {
            let at_limit = out.len() >= max_lines;
            let cur = out.last_mut().unwrap();
            if cur.is_empty() {
                cur.push_str(w);
            } else {
                let candidate = format!("{cur} {w}");
                if !at_limit && text_width(&candidate, 1.8) > avail_w {
                    out.push(w.to_string());
                } else {
                    *cur = candidate;
                }
            }
        }
        out
    } else {
        vec![value.to_string()]
    };
    if lines.is_empty() {
        lines.push(String::new());
    }
    let line_cap = if lines.len() > 1 {
        (avail_h / (lines.len() as f64 * 1.4 - 0.4)).min(max_h)
    } else {
        avail_h.min(max_h)
    };
    let mut vh = line_cap.max(min_h);
    let max_w = lines
        .iter()
        .map(|l| text_width(l, vh))
        .fold(0.0_f64, f64::max);
    if max_w > avail_w && max_w > 1e-6 {
        vh = (vh * (avail_w / max_w)).clamp(min_h, vh);
    }
    (lines, vh)
}

/// A grid table. `top_left` is the outer corner; returns the bottom-right.
pub fn table(
    dl: &mut DisplayList,
    top_left: P2,
    widths: &[f64],
    rows: &[Vec<String>],
    row_h: f64,
    text_h: f64,
) -> P2 {
    let total_w: f64 = widths.iter().sum();
    let total_h = row_h * rows.len() as f64;
    let br = [top_left[0] + total_w, top_left[1] - total_h];
    rect(
        dl,
        [top_left[0], br[1]],
        [br[0], top_left[1]],
        LineStyle::Visible,
    );
    for r in 1..rows.len() {
        let y = top_left[1] - row_h * r as f64;
        line(dl, [top_left[0], y], [br[0], y], LineStyle::BorderThin);
    }
    let mut x = top_left[0];
    for (i, w) in widths.iter().enumerate() {
        if i > 0 {
            line(dl, [x, top_left[1]], [x, br[1]], LineStyle::BorderThin);
        }
        for (r, row) in rows.iter().enumerate() {
            if let Some(cell) = row.get(i) {
                let y = top_left[1] - row_h * (r as f64 + 0.5);
                let avail_w = (w - 2.0).max(1.0);
                let avail_h = (row_h - 1.2).max(1.2);
                let max_lines = if row_h >= 6.0 { 2 } else { 1 };
                let (lines, h) = fit_text_lines(cell, avail_w, avail_h, text_h, max_lines);
                if lines.len() == 1 {
                    text(
                        dl,
                        [x + 1.0, y],
                        h,
                        0.0,
                        Anchor::MiddleLeft,
                        lines.into_iter().next().unwrap_or_default(),
                    );
                } else {
                    let step = h * 1.35;
                    let top_y = y + step * (lines.len() as f64 - 1.0) * 0.5;
                    for (li, line_text) in lines.into_iter().enumerate() {
                        text(
                            dl,
                            [x + 1.0, top_y - step * li as f64],
                            h,
                            0.0,
                            Anchor::MiddleLeft,
                            line_text,
                        );
                    }
                }
            }
        }
        x += w;
    }
    br
}
