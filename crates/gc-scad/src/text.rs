//! `text()`: glyph outlines from TrueType/OpenType fonts (via ttf-parser).
//!
//! Fonts are registered at runtime (`register_font`) so no font data is
//! compiled in. Layout follows OpenSCAD's observable behaviour: the em box is
//! `size / 0.72` (measured against the OpenSCAD binary), horizontal advance
//! with optional spacing; halign uses the advance width (matches OpenSCAD
//! exactly). valign uses the ink bounds, which differs from OpenSCAD by up to
//! ~2% of the size (OpenSCAD uses a slightly smaller reference box).

use crate::csg::Node;
use std::cell::RefCell;
use std::collections::HashMap;

thread_local! {
    static FONTS: RefCell<HashMap<String, Vec<u8>>> = RefCell::new(HashMap::new());
}

/// Register font bytes under a family name (e.g. "Liberation Sans") and an
/// optional style ("Liberation Sans:style=Bold").
pub fn register_font(name: &str, bytes: Vec<u8>) {
    FONTS.with(|f| f.borrow_mut().insert(name.to_ascii_lowercase(), bytes));
}

pub fn has_fonts() -> bool {
    FONTS.with(|f| !f.borrow().is_empty())
}

fn pick_font<R>(name: Option<&str>, use_font: impl FnOnce(&[u8]) -> R) -> Option<R> {
    FONTS.with(|f| {
        let fonts = f.borrow();
        let want = name.unwrap_or("liberation sans").to_ascii_lowercase();
        let base = want.split(':').next().unwrap_or("").trim().to_string();
        let bytes = fonts
            .get(&want)
            .or_else(|| fonts.get(&base))
            .or_else(|| {
                fonts
                    .iter()
                    .find(|(k, _)| k.starts_with(&base))
                    .map(|(_, v)| v)
            })
            .or_else(|| fonts.get("liberation sans"))
            .or_else(|| fonts.values().next())?;
        Some(use_font(bytes))
    })
}

struct Outline {
    contours: Vec<Vec<[f64; 2]>>,
    cur: Vec<[f64; 2]>,
    scale: f64,
    dx: f64,
    segments: usize,
}

impl ttf_parser::OutlineBuilder for Outline {
    fn move_to(&mut self, x: f32, y: f32) {
        if self.cur.len() > 2 {
            self.contours.push(std::mem::take(&mut self.cur));
        }
        self.cur.clear();
        self.cur.push(self.p(x, y));
    }
    fn line_to(&mut self, x: f32, y: f32) {
        let p = self.p(x, y);
        self.cur.push(p);
    }
    fn quad_to(&mut self, x1: f32, y1: f32, x: f32, y: f32) {
        let p0 = *self.cur.last().unwrap_or(&[0.0, 0.0]);
        let (c, e) = (self.p(x1, y1), self.p(x, y));
        for k in 1..=self.segments {
            let t = k as f64 / self.segments as f64;
            let u = 1.0 - t;
            self.cur.push([
                u * u * p0[0] + 2.0 * u * t * c[0] + t * t * e[0],
                u * u * p0[1] + 2.0 * u * t * c[1] + t * t * e[1],
            ]);
        }
    }
    fn curve_to(&mut self, x1: f32, y1: f32, x2: f32, y2: f32, x: f32, y: f32) {
        let p0 = *self.cur.last().unwrap_or(&[0.0, 0.0]);
        let (c1, c2, e) = (self.p(x1, y1), self.p(x2, y2), self.p(x, y));
        for k in 1..=self.segments {
            let t = k as f64 / self.segments as f64;
            let u = 1.0 - t;
            let b = [u * u * u, 3.0 * u * u * t, 3.0 * u * t * t, t * t * t];
            self.cur.push([
                b[0] * p0[0] + b[1] * c1[0] + b[2] * c2[0] + b[3] * e[0],
                b[0] * p0[1] + b[1] * c1[1] + b[2] * c2[1] + b[3] * e[1],
            ]);
        }
    }
    fn close(&mut self) {
        if let (Some(a), Some(b)) = (self.cur.first(), self.cur.last()) {
            if (a[0] - b[0]).abs() < 1e-12 && (a[1] - b[1]).abs() < 1e-12 {
                self.cur.pop();
            }
        }
        if self.cur.len() > 2 {
            self.contours.push(std::mem::take(&mut self.cur));
        }
        self.cur.clear();
    }
}

impl Outline {
    fn p(&self, x: f32, y: f32) -> [f64; 2] {
        [self.dx + x as f64 * self.scale, y as f64 * self.scale]
    }
}

pub struct TextArgs<'a> {
    pub text: &'a str,
    pub size: f64,
    pub font: Option<&'a str>,
    pub halign: &'a str,
    pub valign: &'a str,
    pub spacing: f64,
    pub segments: usize,
}

/// Lay out `text` and return its outline as a polygon node (even-odd contours),
/// or an error message when no font is available.
pub fn text(a: &TextArgs) -> Result<Node, String> {
    if !a.size.is_finite() || a.size <= 0.0 || !a.spacing.is_finite() {
        return Ok(Node::Empty);
    }
    let r = pick_font(a.font, |bytes| -> Result<Node, String> {
        let face = ttf_parser::Face::parse(bytes, 0).map_err(|e| format!("bad font: {e}"))?;
        let scale = (a.size / 0.72) / face.units_per_em() as f64;
        let mut o = Outline {
            contours: Vec::new(),
            cur: Vec::new(),
            scale,
            dx: 0.0,
            segments: a.segments.clamp(1, crate::prims::MAX_FRAGMENTS),
        };
        // Shape with HarfBuzz rules (rustybuzz) so kerning/ligatures match OpenSCAD.
        let shaper = rustybuzz::Face::from_slice(bytes, 0).ok_or("bad font")?;
        let mut buf = rustybuzz::UnicodeBuffer::new();
        buf.push_str(a.text);
        let shaped = rustybuzz::shape(&shaper, &[], buf);
        // OpenSCAD advances glyphs by 1000/1024 of the outline scale (a fixed-point
        // quirk, measured: "Ag 08" at size 8 advances 28.3559 vs 29.0365 unscaled).
        let adv_scale = scale * 1000.0 / 1024.0;
        for (info, pos) in shaped.glyph_infos().iter().zip(shaped.glyph_positions()) {
            let gid = ttf_parser::GlyphId(info.glyph_id as u16);
            let pen = o.dx;
            o.dx = pen + pos.x_offset as f64 * adv_scale;
            face.outline_glyph(gid, &mut o);
            ttf_parser::OutlineBuilder::close(&mut o);
            o.dx = pen + pos.x_advance as f64 * adv_scale * a.spacing;
        }
        let mut contours = o.contours;
        if contours.is_empty() {
            return Ok(Node::Empty);
        }
        let advance = o.dx;
        let (mut ymin, mut ymax) = (f64::MAX, f64::MIN);
        for c in &contours {
            for p in c {
                ymin = ymin.min(p[1]);
                ymax = ymax.max(p[1]);
            }
        }
        let sx = match a.halign {
            "center" => -advance / 2.0,
            "right" => -advance,
            _ => 0.0,
        };
        let sy = match a.valign {
            "top" => -ymax,
            "center" => -(ymin + ymax) / 2.0,
            "bottom" => -ymin,
            _ => 0.0,
        };
        for c in &mut contours {
            for p in c.iter_mut() {
                p[0] += sx;
                p[1] += sy;
            }
        }
        Ok(Node::Polygon { contours })
    });
    r.unwrap_or_else(|| Err("no font registered for text() — load a font first".into()))
}
