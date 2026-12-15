//! Minimal vector PDF 1.4 writer: one page per sheet, uncompressed content
//! streams, the standard Helvetica font with WinAnsiEncoding. Drafting
//! symbols outside WinAnsi are drawn as vector glyphs (see [`crate::font`]).

use crate::display::{DisplayList, Item, LineStyle};
use crate::font::{self, advance, font_size, glyph, win_ansi, Stroke, CAP_HEIGHT};
use crate::geom::{self, ImageClip, P2};
use crate::svg::{baseline, num};
use std::fmt::Write;

const PT_PER_MM: f64 = 72.0 / 25.4;

struct Page {
    s: String,
    style: Option<LineStyle>,
}

impl Page {
    fn set_style(&mut self, st: LineStyle) {
        if self.style == Some(st) {
            return;
        }
        self.style = Some(st);
        let dash: Vec<String> = st.dash().iter().map(|v| num(*v)).collect();
        let _ = writeln!(self.s, "{} w [{}] 0 d", num(st.width()), dash.join(" "));
    }
    fn m(&mut self, p: P2) {
        let _ = writeln!(self.s, "{} {} m", num(p[0]), num(p[1]));
    }
    fn l(&mut self, p: P2) {
        let _ = writeln!(self.s, "{} {} l", num(p[0]), num(p[1]));
    }
    fn c(&mut self, a: P2, b: P2, p: P2) {
        let _ = writeln!(
            self.s,
            "{} {} {} {} {} {} c",
            num(a[0]),
            num(a[1]),
            num(b[0]),
            num(b[1]),
            num(p[0]),
            num(p[1])
        );
    }
    /// Arc as Bézier segments of at most 90°; `move_to` starts a new subpath.
    fn arc(&mut self, c: P2, r: f64, start: f64, sweep: f64, move_to: bool) {
        let n = (sweep.abs() / 90.0).ceil().max(1.0) as usize;
        let step = sweep / n as f64;
        let k = 4.0 / 3.0 * (step.to_radians() / 4.0).tan() * r;
        let at = |a: f64| geom::add(c, geom::mul(geom::dir_deg(a), r));
        if move_to {
            self.m(at(start));
        }
        for i in 0..n {
            let a0 = start + step * i as f64;
            let a1 = a0 + step;
            let p0 = at(a0);
            let p1 = at(a1);
            let t0 = geom::perp(geom::dir_deg(a0));
            let t1 = geom::perp(geom::dir_deg(a1));
            self.c(
                geom::add(p0, geom::mul(t0, k)),
                geom::sub(p1, geom::mul(t1, k)),
                p1,
            );
        }
    }
}

fn pdf_string(bytes: &[u8]) -> String {
    let mut o = String::from("(");
    for &b in bytes {
        match b {
            b'(' | b')' | b'\\' => {
                o.push('\\');
                o.push(b as char);
            }
            32..=126 => o.push(b as char),
            _ => {
                let _ = write!(o, "\\{b:03o}");
            }
        }
    }
    o.push(')');
    o
}

/// Text: runs of WinAnsi characters in Helvetica, vector glyphs for
/// drafting symbols, ASCII stand-ins for anything else.
fn draw_text(
    p: &mut Page,
    pos: P2,
    height: f64,
    rotation: f64,
    h_anchor: u8,
    v_anchor: u8,
    text: &str,
) {
    let fs = font_size(height);
    // Expand characters we cannot draw into their stand-ins first.
    let mut chars: Vec<char> = Vec::new();
    for c in text.chars() {
        if win_ansi(c).is_some() || glyph(c).is_some() {
            chars.push(c);
        } else {
            chars.extend(font::ascii_fallback(c).chars());
        }
    }
    let width: f64 = chars.iter().map(|c| advance(*c)).sum::<f64>() * fs;
    let u = geom::dir_deg(rotation);
    let v = geom::perp(u);
    let base = baseline(pos, height, rotation, v_anchor);
    let shift = match h_anchor {
        0 => 0.0,
        1 => -width / 2.0,
        _ => -width,
    };
    let mut pen = geom::add(base, geom::mul(u, shift));
    let to_page = |pen: P2, g: P2| {
        geom::add(
            pen,
            geom::add(geom::mul(u, g[0] * fs), geom::mul(v, g[1] * fs)),
        )
    };
    let mut run: Vec<u8> = Vec::new();
    let mut run_start = pen;
    let flush = |p: &mut Page, run: &mut Vec<u8>, at: P2, size: f64| {
        if run.is_empty() {
            return;
        }
        let _ = writeln!(
            p.s,
            "BT /F1 {} Tf {} {} {} {} {} {} Tm {} Tj ET",
            num(size),
            num(u[0]),
            num(u[1]),
            num(v[0]),
            num(v[1]),
            num(at[0]),
            num(at[1]),
            pdf_string(run)
        );
        run.clear();
    };
    for c in chars {
        if let Some(b) = win_ansi(c) {
            if run.is_empty() {
                run_start = pen;
            }
            run.push(b);
        } else if let Some(g) = glyph(c) {
            flush(p, &mut run, run_start, fs);
            p.style = None;
            let _ = writeln!(p.s, "{} w [] 0 d", num(fs * 0.07));
            for st in &g.strokes {
                match st {
                    Stroke::Line(pts) | Stroke::Closed(pts) | Stroke::Fill(pts) => {
                        p.m(to_page(pen, pts[0]));
                        for q in &pts[1..] {
                            p.l(to_page(pen, *q));
                        }
                        p.s.push_str(match st {
                            Stroke::Line(_) => "S\n",
                            Stroke::Closed(_) => "s\n",
                            _ => "f\n",
                        });
                    }
                    Stroke::Circle(c, r) => {
                        p.arc(to_page(pen, *c), r * fs, rotation, 360.0, true);
                        p.s.push_str("S\n");
                    }
                    Stroke::Arc(c, r, a0, a1) => {
                        p.arc(to_page(pen, *c), r * fs, a0 + rotation, a1 - a0, true);
                        p.s.push_str("S\n");
                    }
                    Stroke::Char(ch, center, size) => {
                        let s = size * fs;
                        let w = advance(*ch) * s;
                        let cpt = to_page(pen, *center);
                        let at = geom::sub(
                            cpt,
                            geom::add(geom::mul(u, w / 2.0), geom::mul(v, s * CAP_HEIGHT / 2.0)),
                        );
                        let mut one = vec![win_ansi(*ch).unwrap_or(b'?')];
                        flush(p, &mut one, at, s);
                    }
                }
            }
        }
        pen = geom::add(pen, geom::mul(u, advance(c) * fs));
    }
    flush(p, &mut run, run_start, fs);
}

/// A PNG's pixels as a PDF image: the zlib stream of its IDAT chunks is
/// already what `/FlateDecode` with PNG predictors reads, so nothing is
/// decompressed here. Only 8-bit RGB, non-interlaced PNGs (what providers
/// write for shaded views); anything else is left out of the PDF.
struct PdfImage {
    w: u32,
    h: u32,
    data: Vec<u8>,
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let val = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            _ => return None,
        } as u32)
    };
    let bytes: Vec<u8> = s
        .bytes()
        .filter(|c| !c.is_ascii_whitespace() && *c != b'=')
        .collect();
    let mut out = Vec::with_capacity(bytes.len() * 3 / 4);
    for chunk in bytes.chunks(4) {
        let mut acc = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            acc |= val(*c)? << (18 - 6 * i);
        }
        let n = chunk.len().saturating_sub(1);
        out.extend_from_slice(&acc.to_be_bytes()[1..1 + n]);
    }
    Some(out)
}

fn png_for_pdf(b64: &str) -> Option<PdfImage> {
    let b = base64_decode(b64)?;
    if b.len() < 33 || &b[..8] != b"\x89PNG\r\n\x1a\n" {
        return None;
    }
    let (mut at, mut w, mut h, mut data) = (8usize, 0u32, 0u32, Vec::new());
    while at + 8 <= b.len() {
        let len = u32::from_be_bytes(b[at..at + 4].try_into().ok()?) as usize;
        let kind = &b[at + 4..at + 8];
        let body = b.get(at + 8..at + 8 + len)?;
        match kind {
            b"IHDR" => {
                w = u32::from_be_bytes(body[0..4].try_into().ok()?);
                h = u32::from_be_bytes(body[4..8].try_into().ok()?);
                // bit depth 8, colour type 2 (RGB), no interlace
                if body[8] != 8 || body[9] != 2 || body[12] != 0 {
                    return None;
                }
            }
            b"IDAT" => data.extend_from_slice(body),
            b"IEND" => break,
            _ => {}
        }
        at += 12 + len;
    }
    (w > 0 && h > 0 && !data.is_empty()).then_some(PdfImage { w, h, data })
}

fn page_content(dl: &DisplayList, images: &[Option<String>]) -> String {
    let mut p = Page {
        s: String::new(),
        style: None,
    };
    let mut next_image = images.iter();
    // Work in millimetres.
    let _ = writeln!(p.s, "{k} 0 0 {k} 0 0 cm 1 j 0 G 0 g", k = num(PT_PER_MM));
    for item in &dl.items {
        match item {
            Item::Image { min, max, clip, .. } => {
                if let Some(Some(name)) = next_image.next() {
                    if clip.is_empty() {
                        let _ = writeln!(
                            p.s,
                            "q {} 0 0 {} {} {} cm /{name} Do Q",
                            num(max[0] - min[0]),
                            num(max[1] - min[1]),
                            num(min[0]),
                            num(min[1])
                        );
                    } else {
                        p.s.push_str("q\n");
                        for c in clip {
                            match c {
                                ImageClip::Circle { center, radius } => {
                                    p.arc(*center, *radius, 0.0, 360.0, true);
                                    p.s.push_str("h W n\n");
                                }
                                ImageClip::Polygon { pts } if pts.len() >= 3 => {
                                    p.m(pts[0]);
                                    for q in &pts[1..] {
                                        p.l(*q);
                                    }
                                    p.s.push_str("h W* n\n");
                                }
                                _ => {}
                            }
                        }
                        let _ = writeln!(
                            p.s,
                            "{} 0 0 {} {} {} cm /{name} Do\nQ",
                            num(max[0] - min[0]),
                            num(max[1] - min[1]),
                            num(min[0]),
                            num(min[1])
                        );
                    }
                }
            }
            Item::Line { a, b, style } => {
                p.set_style(*style);
                p.m(*a);
                p.l(*b);
                p.s.push_str("S\n");
            }
            Item::Polyline { pts, closed, style } => {
                p.set_style(*style);
                p.m(pts[0]);
                for q in &pts[1..] {
                    p.l(*q);
                }
                p.s.push_str(if *closed { "s\n" } else { "S\n" });
            }
            Item::Circle {
                center,
                radius,
                style,
            } => {
                p.set_style(*style);
                p.arc(*center, *radius, 0.0, 360.0, true);
                p.s.push_str("S\n");
            }
            Item::Arc {
                center,
                radius,
                start,
                end,
                style,
            } => {
                p.set_style(*style);
                let sweep = (end - start).rem_euclid(360.0);
                p.arc(*center, *radius, *start, sweep, true);
                p.s.push_str("S\n");
            }
            Item::Text {
                pos,
                height,
                rotation,
                anchor,
                text,
                ..
            } => draw_text(
                &mut p,
                *pos,
                *height,
                *rotation,
                anchor.h(),
                anchor.v(),
                text,
            ),
            Item::FilledPolygon { pts, .. } => {
                if pts.len() >= 3 {
                    p.m(pts[0]);
                    for q in &pts[1..] {
                        p.l(*q);
                    }
                    p.s.push_str("h f\n");
                }
            }
        }
    }
    p.s
}

/// Multi-page PDF; each entry is a rendered sheet and its size in mm.
pub fn to_pdf(pages: &[(DisplayList, [f64; 2])]) -> Vec<u8> {
    let mut objects: Vec<Vec<u8>> = Vec::new();
    // 1 catalog, 2 pages, 3 font, 4 info, then (page, content) pairs.
    let kids: Vec<String> = (0..pages.len())
        .map(|i| format!("{} 0 R", 5 + 2 * i))
        .collect();
    objects.push(b"<< /Type /Catalog /Pages 2 0 R >>".to_vec());
    objects.push(
        format!(
            "<< /Type /Pages /Kids [{}] /Count {} >>",
            kids.join(" "),
            pages.len()
        )
        .into_bytes(),
    );
    objects.push(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>"
            .to_vec(),
    );
    objects.push(b"<< /Producer (GraphiCAD gc-drawing) /Creator (GraphiCAD) >>".to_vec());
    // Image objects (shaded views) follow every page and content pair.
    let mut image_objects: Vec<Vec<u8>> = Vec::new();
    for (i, (dl, size)) in pages.iter().enumerate() {
        let w = size[0] * PT_PER_MM;
        let h = size[1] * PT_PER_MM;
        let mut names: Vec<Option<String>> = Vec::new();
        let mut xobjects = String::new();
        for item in &dl.items {
            if let Item::Image { png, .. } = item {
                names.push(png_for_pdf(png).map(|img| {
                    let n = 5 + 2 * pages.len() + image_objects.len();
                    let name = format!("Im{}", image_objects.len());
                    let _ = write!(xobjects, "/{name} {n} 0 R ");
                    let mut obj = format!(
                        "<< /Type /XObject /Subtype /Image /Width {w} /Height {h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /DecodeParms << /Predictor 15 /Colors 3 /BitsPerComponent 8 /Columns {w} >> /Length {} >>\nstream\n",
                        img.data.len(),
                        w = img.w,
                        h = img.h
                    )
                    .into_bytes();
                    obj.extend_from_slice(&img.data);
                    obj.extend_from_slice(b"\nendstream");
                    image_objects.push(obj);
                    name
                }));
            }
        }
        let xobjects = if xobjects.is_empty() {
            String::new()
        } else {
            format!(" /XObject << {xobjects}>>")
        };
        objects.push(
            format!(
                "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {} {}] /Resources << /Font << /F1 3 0 R >>{xobjects} >> /Contents {} 0 R >>",
                num(w),
                num(h),
                6 + 2 * i
            )
            .into_bytes(),
        );
        let content = page_content(dl, &names);
        let mut obj = format!("<< /Length {} >>\nstream\n", content.len()).into_bytes();
        obj.extend_from_slice(content.as_bytes());
        obj.extend_from_slice(b"\nendstream");
        objects.push(obj);
    }
    objects.extend(image_objects);

    let mut out: Vec<u8> = b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n".to_vec();
    let mut offsets = Vec::with_capacity(objects.len());
    for (i, obj) in objects.iter().enumerate() {
        offsets.push(out.len());
        out.extend_from_slice(format!("{} 0 obj\n", i + 1).as_bytes());
        out.extend_from_slice(obj);
        out.extend_from_slice(b"\nendobj\n");
    }
    let xref = out.len();
    let mut x = format!("xref\n0 {}\n0000000000 65535 f \n", objects.len() + 1);
    for o in &offsets {
        let _ = writeln!(x, "{o:010} 00000 n ");
    }
    let _ = write!(
        x,
        "trailer\n<< /Size {} /Root 1 0 R /Info 4 0 R >>\nstartxref\n{xref}\n%%EOF\n",
        objects.len() + 1
    );
    out.extend_from_slice(x.as_bytes());
    out
}
