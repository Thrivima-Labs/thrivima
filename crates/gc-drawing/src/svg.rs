//! SVG writer (1 user unit = 1 mm).

use crate::display::{DisplayList, Item, LineStyle};
use crate::font::font_size;
use crate::geom::{ImageClip, P2};
use std::fmt::Write;

/// Compact number: up to 3 decimals, no trailing zeros.
pub(crate) fn num(v: f64) -> String {
    let s = format!("{v:.3}");
    let s = s.trim_end_matches('0').trim_end_matches('.');
    if s == "-0" {
        "0".into()
    } else {
        s.to_string()
    }
}

pub(crate) fn xml_escape(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            _ => o.push(c),
        }
    }
    o
}

/// Baseline point of a text item (y up), after the vertical anchor.
pub(crate) fn baseline(pos: P2, height: f64, rotation: f64, v_anchor: u8) -> P2 {
    let (s, c) = rotation.to_radians().sin_cos();
    let up = [-s, c];
    let off = match v_anchor {
        0 => 0.0,
        1 => height / 2.0,
        _ => height,
    };
    [pos[0] - up[0] * off, pos[1] - up[1] * off]
}

/// Renders a display list on a sheet of `size` (mm).
pub fn to_svg(dl: &DisplayList, size: [f64; 2]) -> String {
    let [w, h] = size;
    let y = |v: f64| num(h - v);
    let mut o = String::new();
    let _ = write!(
        o,
        r#"<svg xmlns="http://www.w3.org/2000/svg" width="{w}mm" height="{h}mm" viewBox="0 0 {w} {h}">"#,
        w = num(w),
        h = num(h)
    );
    o.push_str("<style>");
    for st in LineStyle::ALL {
        if st == LineStyle::Text {
            continue;
        }
        let _ = write!(
            o,
            ".{}{{fill:none;stroke:#000;stroke-width:{};stroke-linejoin:round",
            st.name(),
            num(st.width())
        );
        let dash = st.dash();
        if !dash.is_empty() {
            let d: Vec<String> = dash.iter().map(|v| num(*v)).collect();
            let _ = write!(o, ";stroke-dasharray:{}", d.join(" "));
        } else {
            o.push_str(";stroke-linecap:round");
        }
        o.push('}');
    }
    o.push_str(".fill{fill:#000;stroke:none}text{font-family:Inter, Arial, sans-serif;fill:#000}");
    o.push_str("</style>");
    let mut has_clips = false;
    let mut clip_id = 0usize;
    for item in &dl.items {
        if let Item::Image { clip, .. } = item {
            for c in clip {
                if !has_clips {
                    o.push_str("<defs>");
                    has_clips = true;
                }
                match c {
                    ImageClip::Circle { center, radius } => {
                        let _ = write!(
                            o,
                            r#"<clipPath id="c{clip_id}"><circle cx="{}" cy="{}" r="{}"/></clipPath>"#,
                            num(center[0]),
                            y(center[1]),
                            num(*radius)
                        );
                    }
                    ImageClip::Polygon { pts } => {
                        let p: Vec<String> = pts
                            .iter()
                            .map(|p| format!("{},{}", num(p[0]), y(p[1])))
                            .collect();
                        let _ = write!(
                            o,
                            r#"<clipPath id="c{clip_id}"><polygon clip-rule="evenodd" points="{}"/></clipPath>"#,
                            p.join(" ")
                        );
                    }
                }
                clip_id += 1;
            }
        }
    }
    if has_clips {
        o.push_str("</defs>");
    }
    o.push_str(r##"<rect width="100%" height="100%" fill="#fff"/>"##);

    let mut next_clip = 0usize;
    let mut groups = dl.groups.iter().peekable();
    let mut open_until: Option<usize> = None;
    for (i, item) in dl.items.iter().enumerate() {
        if open_until == Some(i) {
            o.push_str("</g>");
            open_until = None;
        }
        if open_until.is_none() {
            while groups.peek().is_some_and(|g| g.end <= i) {
                groups.next();
            }
            if let Some(g) = groups.peek() {
                if g.start == i {
                    let _ = write!(o, r#"<g data-id="{}">"#, xml_escape(&g.id));
                    open_until = Some(g.end);
                    groups.next();
                }
            }
        }
        match item {
            Item::Image {
                min,
                max,
                png,
                clip,
            } => {
                let outer = clip.len().saturating_sub(1);
                for _ in 0..outer {
                    let _ = write!(o, r#"<g clip-path="url(#c{next_clip})">"#);
                    next_clip += 1;
                }
                if !clip.is_empty() {
                    let _ = write!(
                        o,
                        r#"<image class="shade" clip-path="url(#c{next_clip})" x="{}" y="{}" width="{}" height="{}" preserveAspectRatio="none" href="data:image/png;base64,{}"/>"#,
                        num(min[0]),
                        y(max[1]),
                        num(max[0] - min[0]),
                        num(max[1] - min[1]),
                        png
                    );
                    next_clip += 1;
                } else {
                    let _ = write!(
                        o,
                        r#"<image class="shade" x="{}" y="{}" width="{}" height="{}" preserveAspectRatio="none" href="data:image/png;base64,{}"/>"#,
                        num(min[0]),
                        y(max[1]),
                        num(max[0] - min[0]),
                        num(max[1] - min[1]),
                        png
                    );
                }
                for _ in 0..outer {
                    o.push_str("</g>");
                }
            }
            Item::Line { a, b, style } => {
                let _ = write!(
                    o,
                    r#"<line class="{}" x1="{}" y1="{}" x2="{}" y2="{}"/>"#,
                    style.name(),
                    num(a[0]),
                    y(a[1]),
                    num(b[0]),
                    y(b[1])
                );
            }
            Item::Polyline { pts, closed, style } => {
                let p: Vec<String> = pts
                    .iter()
                    .map(|p| format!("{},{}", num(p[0]), y(p[1])))
                    .collect();
                let tag = if *closed { "polygon" } else { "polyline" };
                let _ = write!(
                    o,
                    r#"<{tag} class="{}" points="{}"/>"#,
                    style.name(),
                    p.join(" ")
                );
            }
            Item::Circle {
                center,
                radius,
                style,
            } => {
                let _ = write!(
                    o,
                    r#"<circle class="{}" cx="{}" cy="{}" r="{}"/>"#,
                    style.name(),
                    num(center[0]),
                    y(center[1]),
                    num(*radius)
                );
            }
            Item::Arc {
                center,
                radius,
                start,
                end,
                style,
            } => {
                let sweep = (end - start).rem_euclid(360.0);
                let p0 = crate::geom::add(
                    *center,
                    crate::geom::mul(crate::geom::dir_deg(*start), *radius),
                );
                let p1 = crate::geom::add(
                    *center,
                    crate::geom::mul(crate::geom::dir_deg(*end), *radius),
                );
                // CCW in y-up is sweep-flag 0 once y is flipped.
                let _ = write!(
                    o,
                    r#"<path class="{}" d="M{} {}A{} {} 0 {} 0 {} {}"/>"#,
                    style.name(),
                    num(p0[0]),
                    y(p0[1]),
                    num(*radius),
                    num(*radius),
                    u8::from(sweep > 180.0),
                    num(p1[0]),
                    y(p1[1])
                );
            }
            Item::Text {
                pos,
                height,
                rotation,
                anchor,
                text,
                ..
            } => {
                let b = baseline(*pos, *height, *rotation, anchor.v());
                let ta = ["start", "middle", "end"][anchor.h() as usize];
                let _ = write!(
                    o,
                    r#"<text x="{x}" y="{yy}" font-size="{}" text-anchor="{ta}""#,
                    num(font_size(*height)),
                    x = num(b[0]),
                    yy = y(b[1]),
                );
                if rotation.abs() > 1e-9 {
                    let _ = write!(
                        o,
                        r#" transform="rotate({} {} {})""#,
                        num(-rotation),
                        num(b[0]),
                        y(b[1])
                    );
                }
                let _ = write!(o, ">{}</text>", xml_escape(text));
            }
            Item::FilledPolygon { pts, .. } => {
                let p: Vec<String> = pts
                    .iter()
                    .map(|p| format!("{},{}", num(p[0]), y(p[1])))
                    .collect();
                let _ = write!(o, r#"<polygon class="fill" points="{}"/>"#, p.join(" "));
            }
        }
    }
    if open_until.is_some() {
        o.push_str("</g>");
    }
    o.push_str("</svg>");
    o
}
