//! Sheet → display list.

mod annot;
mod dims;
pub mod draw;
pub mod frame;
pub mod gdt;

pub use annot::hole_callout_lines;

use crate::breaks::ViewBreaks;
use crate::display::{Anchor, DisplayList, Item, LineStyle};
use crate::format::{scale_label, NumFmt};
use crate::geom::{self, clip_geometry, Polyline, ViewGeometry, P2};
use crate::model::*;
use crate::projection::{detail_region, section_view_dir_2d};
use crate::{DrawingError, Result};
use draw::*;
use std::collections::{BTreeMap, HashMap, HashSet};

/// Part properties available to `{{field}}` substitutions (name, material,
/// part_number, mass, ... as provided by the caller).
pub type PropertyMap = BTreeMap<String, String>;

/// Hatch line spacing on the sheet (mm).
pub const HATCH_SPACING: f64 = 2.5;

/// A resolved geometric reference in sheet coordinates.
#[derive(Debug, Clone, PartialEq)]
pub(crate) enum Feat {
    Point(P2),
    Segment(P2, P2),
    Curve(Vec<P2>),
    Circle(P2, f64),
    /// A face's visible boundary pieces, with its anchor (projected centroid).
    Lines(Vec<Vec<P2>>, P2),
}

impl Feat {
    /// Representative point (measure point for dimensions).
    pub fn anchor(&self) -> P2 {
        match self {
            Feat::Point(p) => *p,
            Feat::Segment(a, b) => geom::mid(*a, *b),
            Feat::Curve(pts) => geom::polyline_midpoint(pts),
            Feat::Circle(c, _) => *c,
            Feat::Lines(_, a) => *a,
        }
    }
    /// Point on the feature closest to `toward` (where a leader lands).
    pub fn leader_point(&self, toward: P2) -> P2 {
        match self {
            Feat::Circle(c, r) => geom::add(
                *c,
                geom::mul(geom::norm_or(geom::sub(toward, *c), geom::DIAG), *r),
            ),
            // Leaders to a face land on its outline nearest the annotation.
            Feat::Lines(ls, a) => ls
                .iter()
                .filter_map(|l| geom::nearest_on_polyline(l, toward))
                .min_by(|p, q| geom::dist(*p, toward).total_cmp(&geom::dist(*q, toward)))
                .unwrap_or(*a),
            _ => self.anchor(),
        }
    }
    /// Where a callout attached to a model feature lands. An edge-on face or
    /// straight edge takes the point nearest the callout (a leader square to
    /// it when the callout sits beside it, as ISO 1101 draws datum triangles)
    /// but kept off its ends, where it would read as the adjacent face.
    /// Older, page-placed annotations keep [`Feat::leader_point`].
    pub fn landing(&self, toward: P2) -> P2 {
        match self {
            Feat::Segment(a, b) => {
                let d = geom::sub(*b, *a);
                let l2 = geom::dot(d, d);
                if l2 < 1e-18 {
                    return *a;
                }
                let t = (geom::dot(geom::sub(toward, *a), d) / l2).clamp(0.1, 0.9);
                geom::add(*a, geom::mul(d, t))
            }
            _ => self.leader_point(toward),
        }
    }
}

pub(crate) struct Ctx<'a> {
    pub drawing: &'a Drawing,
    pub sheet: &'a Sheet,
    pub geoms: HashMap<String, ViewGeometry>,
    pub props: &'a PropertyMap,
    /// Lettering height.
    pub h: f64,
    /// Break views: the unbroken → broken map of each broken view.
    pub breaks: HashMap<String, ViewBreaks>,
    /// Break lines (view-local, broken) of each broken view.
    pub marks: HashMap<String, Vec<Polyline>>,
    /// Annotations a crop cut away (not drawn).
    pub cropped_out: HashSet<String>,
}

impl Ctx<'_> {
    pub fn fmt(&self, precision: Option<u8>) -> NumFmt {
        NumFmt::for_drawing(self.drawing, precision)
    }
    pub fn view(&self, id: &str) -> Option<&View> {
        self.sheet.view(id)
    }
    pub fn scale_of(&self, id: &str) -> f64 {
        self.view(id).map(|v| v.effective_scale()).unwrap_or(1.0)
    }
    pub fn standard(&self) -> Standard {
        self.drawing.standard
    }

    /// View-local (unbroken) point → sheet, through the view's breaks.
    pub fn local_to_sheet(&self, v: &View, p: P2) -> P2 {
        match self.breaks.get(&v.id) {
            Some(b) => v.to_sheet(b.map(p)),
            None => v.to_sheet(p),
        }
    }

    /// Sheet point in a (possibly broken) view → where it would be on the
    /// sheet without the breaks, so measurements read true lengths.
    pub fn unbreak(&self, view: &str, p: P2) -> P2 {
        match (self.view(view), self.breaks.get(view)) {
            (Some(v), Some(b)) => {
                let s = v.effective_scale();
                let local = [(p[0] - v.position[0]) / s, (p[1] - v.position[1]) / s];
                v.to_sheet(b.unmap(local))
            }
            _ => p,
        }
    }

    /// Where an attached annotation sits (anchor + offset) and its feature.
    pub fn place(&self, a: &Attach) -> Option<(P2, Feat)> {
        let f = self.resolve_target(&a.view, &a.target)?;
        Some((geom::add(f.anchor(), a.offset), f))
    }

    pub fn resolve(&self, r: &GeomRef) -> Option<Feat> {
        self.resolve_target(&r.view, &r.target)
    }

    pub fn resolve_target(&self, view: &str, t: &GeomTarget) -> Option<Feat> {
        let v = self.view(view)?;
        let s = v.effective_scale();
        let g = self.geoms.get(view);
        Some(match t {
            GeomTarget::Point(p) => Feat::Point(self.local_to_sheet(v, *p)),
            GeomTarget::Face(id) => {
                let g = g?;
                let f = g.face(id)?;
                if let Some((c, r)) = f.circle {
                    return Some(Feat::Circle(v.to_sheet(c), r * s));
                }
                let lines: Vec<Vec<P2>> = g
                    .face_lines(f)
                    .iter()
                    .filter(|l| !l.is_empty())
                    .map(|l| l.iter().map(|p| v.to_sheet(*p)).collect())
                    .collect();
                let anchor = f.point.map(|p| v.to_sheet(p));
                match (lines.as_slice(), anchor) {
                    ([], None) => return None,
                    ([], Some(a)) => Feat::Point(a),
                    // An edge-on planar face reads as one segment.
                    ([l], _) if l.len() >= 2 && is_straight(l) => {
                        Feat::Segment(l[0], l[l.len() - 1])
                    }
                    _ => {
                        let a = anchor.unwrap_or_else(|| {
                            let longest = lines
                                .iter()
                                .max_by(|a, b| {
                                    geom::polyline_length(a).total_cmp(&geom::polyline_length(b))
                                })
                                .expect("non-empty");
                            geom::polyline_midpoint(longest)
                        });
                        // The anchor sits on the outline nearest the centroid.
                        let on = Feat::Lines(lines.clone(), a).leader_point(a);
                        Feat::Lines(lines, on)
                    }
                }
            }
            GeomTarget::Vertex(id) => Feat::Point(v.to_sheet(g?.vertex(id)?)),
            GeomTarget::Edge(id) => {
                let g = g?;
                if let Some((c, r)) = g.circle(id) {
                    return Some(Feat::Circle(v.to_sheet(c), r * s));
                }
                let pl: Vec<P2> = g.edge(id)?.iter().map(|p| v.to_sheet(*p)).collect();
                match pl.len() {
                    0 => return None,
                    1 => Feat::Point(pl[0]),
                    _ if is_straight(&pl) => Feat::Segment(pl[0], pl[pl.len() - 1]),
                    _ => Feat::Curve(pl),
                }
            }
        })
    }
}

fn is_straight(pl: &[P2]) -> bool {
    let (a, b) = (pl[0], pl[pl.len() - 1]);
    let l = geom::dist(a, b);
    if l < 1e-9 {
        return false;
    }
    let d = geom::mul(geom::sub(b, a), 1.0 / l);
    pl.iter()
        .all(|p| geom::cross(d, geom::sub(*p, a)).abs() <= 1e-6 * l.max(1.0))
}

/// Fills in geometry for detail views that the caller did not supply by
/// clipping their parent's geometry.
pub fn derive_detail_geometry(sheet: &Sheet, geoms: &mut HashMap<String, ViewGeometry>) {
    loop {
        let mut progressed = false;
        for v in &sheet.views {
            if let ViewKind::Detail {
                parent,
                center,
                radius,
                on,
                rect,
                ..
            } = &v.kind
            {
                if geoms.contains_key(&v.id) {
                    continue;
                }
                if let Some(pg) = geoms.get(parent) {
                    let c = geom::detail_center(pg, *center, on.as_ref());
                    let g = clip_geometry(pg, &detail_region(c, *radius, *rect), c);
                    geoms.insert(v.id.clone(), g);
                    progressed = true;
                }
            }
        }
        if !progressed {
            break;
        }
    }
}

/// Geometry as drawn: details clipped from their (unbroken) parents, crops
/// applied, then break views. Returns the geometry, the break maps, the
/// break lines per view, and the annotations a crop cut away.
pub(crate) struct Prepared {
    pub geoms: HashMap<String, ViewGeometry>,
    pub breaks: HashMap<String, ViewBreaks>,
    pub marks: HashMap<String, Vec<Polyline>>,
    pub cropped_out: HashSet<String>,
}

pub(crate) fn prepare_geometry(sheet: &Sheet, geoms: &HashMap<String, ViewGeometry>) -> Prepared {
    let mut all = geoms.clone();
    derive_detail_geometry(sheet, &mut all);
    let raw = all.clone();
    for v in sheet.views.iter().filter(|v| v.crop.len() >= 3) {
        if let Some(g) = all.get_mut(&v.id) {
            *g = geom::crop_geometry(g, &v.crop);
        }
    }
    let cropped_out = cropped_annotations(sheet, &raw, &all);
    let mut breaks = HashMap::new();
    let mut marks = HashMap::new();
    for v in sheet.views.iter().filter(|v| !v.breaks.is_empty()) {
        let vb = ViewBreaks::new(&v.breaks, v.effective_scale());
        if vb.is_empty() {
            continue;
        }
        if let Some(g) = all.get_mut(&v.id) {
            marks.insert(v.id.clone(), vb.marks(g, v.effective_scale()));
            *g = vb.apply(g);
        }
        breaks.insert(v.id.clone(), vb);
    }
    Prepared {
        geoms: all,
        breaks,
        marks,
        cropped_out,
    }
}

/// Annotations on a feature that a crop removed from its view: they are
/// left out of the sheet rather than reported as dangling, since the user
/// cropped them away on purpose.
fn cropped_annotations(
    sheet: &Sheet,
    raw: &HashMap<String, ViewGeometry>,
    cropped: &HashMap<String, ViewGeometry>,
) -> HashSet<String> {
    let mut out = HashSet::new();
    let crops: HashMap<&str, &Vec<P2>> = sheet
        .views
        .iter()
        .filter(|v| v.crop.len() >= 3)
        .map(|v| (v.id.as_str(), &v.crop))
        .collect();
    if crops.is_empty() {
        return out;
    }
    for a in &sheet.annotations {
        let gone = a.targets().into_iter().any(|(view, t)| {
            let (Some(poly), Some(r), Some(c)) =
                (crops.get(view), raw.get(view), cropped.get(view))
            else {
                return false;
            };
            match &t {
                GeomTarget::Point(p) => !geom::inside_even_odd(*p, std::slice::from_ref(*poly)),
                _ => {
                    crate::projection::target_point(r, &t).is_some()
                        && crate::projection::target_point(c, &t).is_none()
                }
            }
        });
        if gone {
            out.insert(a.id().to_string());
        }
    }
    out
}

/// View geometry as it is drawn: detail views clipped from their parents,
/// crops and break views applied (what annotations resolve against).
pub fn prepared(
    sheet: &Sheet,
    geoms: &HashMap<String, ViewGeometry>,
) -> HashMap<String, ViewGeometry> {
    prepare_geometry(sheet, geoms).geoms
}

fn lettering(drawing: &Drawing) -> f64 {
    if drawing.font_height > 0.0 {
        drawing.font_height
    } else {
        3.5
    }
}

/// Renders one sheet. `geoms` maps view id → view geometry (from the
/// server); detail views may be omitted (they are clipped from the parent).
/// Problems that do not prevent rendering are reported in
/// `DisplayList::warnings`.
pub fn render_sheet(
    drawing: &Drawing,
    sheet_id: &str,
    geoms: &HashMap<String, ViewGeometry>,
    props: &PropertyMap,
) -> Result<DisplayList> {
    let idx = drawing
        .sheets
        .iter()
        .position(|s| s.id == sheet_id)
        .ok_or_else(|| DrawingError::SheetNotFound(sheet_id.into()))?;
    let sheet = &drawing.sheets[idx];
    let pre = prepare_geometry(sheet, geoms);
    let ctx = Ctx {
        drawing,
        sheet,
        geoms: pre.geoms,
        props,
        h: lettering(drawing),
        breaks: pre.breaks,
        marks: pre.marks,
        cropped_out: pre.cropped_out,
    };
    let mut dl = DisplayList::default();
    for v in &sheet.views {
        dl.group(&shade_group(&v.id), |dl| draw_shade(dl, &ctx, v));
    }
    dl.group("frame", |dl| {
        frame::draw_border(dl, sheet, drawing.standard);
        frame::draw_title_block(dl, &ctx, idx, drawing.sheets.len());
        frame::draw_revision_table(dl, &ctx);
    });
    for v in &sheet.views {
        dl.group(&v.id, |dl| draw_view(dl, &ctx, v));
        // The cutting line or detail circle sits on the parent: its own group
        // keeps the view's box (selection, layout checks) to the view itself.
        dl.group(&markup_group(&v.id), |dl| draw_parent_markup(dl, &ctx, v));
    }
    for a in &sheet.annotations {
        if ctx.cropped_out.contains(a.id()) {
            continue;
        }
        dl.group_kind(a.id(), a.kind(), |dl| annot::draw(dl, &ctx, a));
    }
    Ok(dl)
}

/// Renders single annotations against one sheet's views, so the layout
/// pass can try positions without drawing the whole sheet again.
pub(crate) struct AnnotationRenderer<'a> {
    ctx: Ctx<'a>,
}

impl<'a> AnnotationRenderer<'a> {
    pub fn new(
        drawing: &'a Drawing,
        sheet: &'a Sheet,
        geoms: &HashMap<String, ViewGeometry>,
        props: &'a PropertyMap,
    ) -> Self {
        let pre = prepare_geometry(sheet, geoms);
        Self {
            ctx: Ctx {
                drawing,
                sheet,
                geoms: pre.geoms,
                props,
                h: lettering(drawing),
                breaks: pre.breaks,
                marks: pre.marks,
                cropped_out: pre.cropped_out,
            },
        }
    }

    pub fn render(&self, a: &Annotation) -> DisplayList {
        let mut dl = DisplayList::default();
        annot::draw(&mut dl, &self.ctx, a);
        dl
    }

    pub fn lettering(&self) -> f64 {
        self.ctx.h
    }

    pub fn geometry(&self, view: &str) -> Option<&ViewGeometry> {
        self.ctx.geoms.get(view)
    }
}

fn draw_polylines(dl: &mut DisplayList, v: &View, list: &[Polyline], style: LineStyle) {
    for pl in list {
        let pts: Vec<P2> = pl.iter().map(|p| v.to_sheet(*p)).collect();
        match pts.len() {
            0 | 1 => {}
            2 => line(dl, pts[0], pts[1], style),
            _ => poly(dl, pts, false, style),
        }
    }
}

/// Caption lines under a view: one line inline, or name over "SCALE x:y"
/// when the view's caption is stacked. Custom `v.label` works on every view
/// kind (including base, projected and auxiliary views).
fn view_label_lines(sheet: &Sheet, v: &View) -> Vec<String> {
    let caption = |base: String, scaled: bool| -> Vec<String> {
        let sl = scale_label(v.effective_scale());
        match (v.caption, scaled) {
            (_, false) => vec![base],
            (CaptionStyle::Inline, true) => vec![format!("{base} ({sl})")],
            (CaptionStyle::Stacked, true) => vec![base, format!("SCALE {sl}")],
        }
    };
    let custom = v.label.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let lines = match &v.kind {
        ViewKind::Section { label, .. } => {
            let base = custom
                .map(str::to_string)
                .unwrap_or_else(|| format!("SECTION {label}-{label}"));
            let scaled = matches!(
                sheet.view(v.parent().unwrap_or_default()),
                Some(p) if (p.effective_scale() - v.effective_scale()).abs() > 1e-9
            );
            caption(base, scaled)
        }
        ViewKind::Detail { label, .. } => {
            let base = custom
                .map(str::to_string)
                .unwrap_or_else(|| format!("DETAIL {label}"));
            caption(base, true)
        }
        ViewKind::Base { .. } | ViewKind::Projected { .. } | ViewKind::Auxiliary { .. } => {
            match custom {
                Some(text) => text
                    .lines()
                    .map(str::trim)
                    .filter(|l| !l.is_empty())
                    .map(str::to_string)
                    .collect(),
                None => Vec::new(),
            }
        }
    };
    lines.into_iter().filter(|l| !l.is_empty()).collect()
}

/// Sheet bounding box of a view's caption lines below the view (if any), for
/// layout and obstacle checks.
pub(crate) fn view_caption_bbox(
    sheet: &Sheet,
    v: &View,
    g: &ViewGeometry,
    h: f64,
) -> Option<geom::Bbox> {
    let lines = view_label_lines(sheet, v);
    if lines.is_empty() {
        return None;
    }
    let s = v.effective_scale();
    let b = g.bounds();
    let bottom = [
        v.position[0] + s * (b[0][0] + b[1][0]) / 2.0,
        v.position[1] + s * b[0][1],
    ];
    let mut out = None;
    for (i, label) in lines.into_iter().enumerate() {
        let (lh, y) = if i == 0 {
            (h * 1.4, bottom[1] - 6.0)
        } else {
            (h, bottom[1] - 6.0 - h * 1.4 - h * 0.8 * i as f64)
        };
        let tb = crate::arrange::text_box([bottom[0], y], lh, 0.0, Anchor::TopCenter, &label);
        out = geom::bbox_union(out, Some(tb));
    }
    out
}

/// Whether `v` is a detail view inheriting shading from a shaded ancestor.
fn detail_parent_shaded(sheet: &Sheet, v: &View) -> bool {
    let mut cur = v;
    for _ in 0..=sheet.views.len() {
        let ViewKind::Detail { parent, .. } = &cur.kind else {
            return false;
        };
        let Some(p) = sheet.view(parent) else {
            return false;
        };
        if p.shaded {
            return true;
        }
        cur = p;
    }
    false
}

/// Whether `v`'s base source is a sheet-metal flat pattern (`source.flat`).
fn is_flat_view(sheet: &Sheet, v: &View) -> bool {
    let mut cur = v;
    for _ in 0..=sheet.views.len() {
        match &cur.kind {
            ViewKind::Base { source, .. } => return source.flat,
            _ => {
                let Some(p) = cur.parent().and_then(|id| sheet.view(id)) else {
                    return false;
                };
                cur = p;
            }
        }
    }
    false
}

fn map_clip(v: &View, c: &geom::ImageClip) -> geom::ImageClip {
    match c {
        geom::ImageClip::Circle { center, radius } => geom::ImageClip::Circle {
            center: v.to_sheet(*center),
            radius: *radius * v.effective_scale(),
        },
        geom::ImageClip::Polygon { pts } => geom::ImageClip::Polygon {
            pts: pts.iter().map(|p| v.to_sheet(*p)).collect(),
        },
    }
}

/// Crisp small bend identifier (`B1`, `B2`, …) offset slightly off a bend
/// line's midpoint.
fn draw_bend_tag(dl: &mut DisplayList, a: P2, b: P2, h: f64, label: String) {
    if label.is_empty() || geom::dist(a, b) < 1e-3 {
        return;
    }
    let m = geom::mid(a, b);
    let d = geom::norm_or(geom::sub(b, a), [1.0, 0.0]);
    let mut n = geom::perp(d);
    if n[1] < -0.5 || (n[1].abs() <= 0.5 && n[0] < 0.0) {
        n = [-n[0], -n[1]];
    }
    let bh = (h * 0.72).clamp(2.0, 3.0);
    let pos = geom::add(m, geom::mul(n, bh * 0.9));
    text(dl, pos, bh, 0.0, Anchor::MiddleCenter, label);
}

/// Group id of a view's shaded picture (drawn under all line work).
pub fn shade_group(view: &str) -> String {
    format!("shade:{view}")
}

/// A shaded view's picture. Drawn for every view before any view's lines: the
/// picture is opaque (PDF takes RGB without alpha), so drawn in view order a
/// shaded view would hide the lines of a view next to it.
fn draw_shade(dl: &mut DisplayList, ctx: &Ctx, v: &View) {
    let Some(g) = ctx.geoms.get(&v.id) else {
        return;
    };
    let show_shade = v.shaded || detail_parent_shaded(ctx.sheet, v);
    if let (true, Some(img), true) = (show_shade, &g.shade, v.breaks.is_empty()) {
        let (a, b) = (v.to_sheet(img.min), v.to_sheet(img.max));
        let mut clip: Vec<geom::ImageClip> = g.shade_clips.iter().map(|c| map_clip(v, c)).collect();
        if clip.is_empty() {
            if let ViewKind::Detail { radius, rect, .. } = &v.kind {
                let reg = detail_region([0.0, 0.0], *radius, *rect);
                clip.push(map_clip(v, &geom::ImageClip::from_region(&reg)));
            }
        }
        dl.push(Item::Image {
            min: [a[0].min(b[0]), a[1].min(b[1])],
            max: [a[0].max(b[0]), a[1].max(b[1])],
            png: img.png.clone(),
            clip,
        });
    }
}

fn draw_view(dl: &mut DisplayList, ctx: &Ctx, v: &View) {
    let s = v.effective_scale();
    let mut bottom = v.position;
    match ctx.geoms.get(&v.id) {
        None => dl
            .warnings
            .push(format!("view {}: no geometry supplied", v.id)),
        Some(g) => {
            for n in &g.notes {
                dl.warnings.push(format!("view {}: {n}", v.id));
            }
            let styles = match &v.kind {
                ViewKind::Section { hatches, .. } => Some(hatches),
                _ => None,
            }
            .filter(|h| !h.is_empty());
            // A convex crop clipped the hatch loops already; any other
            // crop clips the hatch lines (in sheet space, through breaks).
            let crop_poly: Option<Vec<P2>> = (v.crop.len() >= 3 && !geom::is_convex(&v.crop))
                .then(|| v.crop.iter().map(|p| ctx.local_to_sheet(v, *p)).collect());
            let mut body_order: Vec<&str> = Vec::new();
            for b in &g.hatch_bodies {
                if !b.is_empty() && !body_order.contains(&b.as_str()) {
                    body_order.push(b.as_str());
                }
            }
            let multi_body = g.hatch.len() > 1;
            // The picture was drawn before every view (draw_shade): this view's hatch and
            // outlines, and its neighbours' lines, all go cleanly over it.
            for (i, region) in g.hatch.iter().enumerate() {
                let loops: Vec<Polyline> = region
                    .iter()
                    .map(|l| l.iter().map(|p| v.to_sheet(*p)).collect())
                    .collect();
                let body = g.hatch_bodies.get(i).map(String::as_str).unwrap_or("");
                let idx = if !body.is_empty() {
                    body_order.iter().position(|&b| b == body).unwrap_or(i)
                } else {
                    i
                };
                let explicit =
                    styles.and_then(|h| (!body.is_empty()).then(|| h.get(body)).flatten());
                let resolved = match explicit {
                    Some(st) => *st,
                    None => {
                        let base = styles
                            .and_then(|h| h.get("*"))
                            .copied()
                            .unwrap_or(HatchStyle {
                                spacing: HATCH_SPACING,
                                ..HatchStyle::default()
                            });
                        crate::section::auto_hatch_style(&base, idx, multi_body)
                    }
                };
                let mut segs = crate::section::hatch_segments(&loops, &resolved);
                if let Some(poly) = &crop_poly {
                    segs = geom::clip_segments_polygon(segs, poly);
                }
                for (a, b) in segs {
                    line(dl, a, b, LineStyle::Hatch);
                }
            }
            if let Some(marks) = ctx.marks.get(&v.id) {
                draw_polylines(dl, v, marks, LineStyle::Thin);
            }
            draw_polylines(dl, v, &g.visible, LineStyle::Visible);
            draw_polylines(dl, v, &g.outlines, LineStyle::Visible);
            if v.show_tangent {
                draw_polylines(dl, v, &g.smooth, LineStyle::Tangent);
            }
            if v.show_hidden {
                draw_polylines(dl, v, &g.hidden, LineStyle::Hidden);
            }
            if v.show_threads {
                draw_polylines(dl, v, &g.threads, LineStyle::Thin);
            }
            if !g.bends.is_empty() {
                for (i, bend) in g.bends.iter().enumerate() {
                    let a = v.to_sheet(bend.line[0]);
                    let b = v.to_sheet(bend.line[1]);
                    line(dl, a, b, LineStyle::Center);
                    let id = if bend.id.trim().is_empty() {
                        format!("B{}", i + 1)
                    } else {
                        bend.id.trim().to_string()
                    };
                    draw_bend_tag(dl, a, b, ctx.h, id);
                }
            } else if is_flat_view(ctx.sheet, v) && v.show_threads && !g.threads.is_empty() {
                // Legacy flat-pattern providers put bend lines into `g.threads`
                // in exact bend-table order (`B1`, `B2`, …).
                for (i, pl) in g.threads.iter().enumerate() {
                    if pl.len() >= 2 {
                        let a = v.to_sheet(pl[0]);
                        let b = v.to_sheet(pl[pl.len() - 1]);
                        draw_bend_tag(dl, a, b, ctx.h, format!("B{}", i + 1));
                    }
                }
            }
            if !g.explode_lines.is_empty() {
                draw_polylines(dl, v, &g.explode_lines, LineStyle::Center);
            }
            if let (true, ViewKind::Detail { radius, rect, .. }) = (v.boundary, &v.kind) {
                // Detail geometry is centred on the view's origin.
                match detail_region([0.0, 0.0], *radius, *rect) {
                    geom::ClipRegion::Circle(_, r) => dl.push(Item::Circle {
                        center: v.position,
                        radius: r * s,
                        style: LineStyle::Thin,
                    }),
                    geom::ClipRegion::Polygon(pts) => poly(
                        dl,
                        pts.iter().map(|p| v.to_sheet(*p)).collect(),
                        true,
                        LineStyle::Thin,
                    ),
                }
            }
            let b = g.bounds();
            bottom = [
                v.position[0] + s * (b[0][0] + b[1][0]) / 2.0,
                v.position[1] + s * b[0][1],
            ];
        }
    }
    for (i, label) in view_label_lines(ctx.sheet, v).into_iter().enumerate() {
        // The second line (scale) is smaller, as ASME Y14.3 captions read.
        let (lh, y) = if i == 0 {
            (ctx.h * 1.4, bottom[1] - 6.0)
        } else {
            (
                ctx.h,
                bottom[1] - 6.0 - ctx.h * 1.4 - ctx.h * 0.8 * i as f64,
            )
        };
        text(dl, [bottom[0], y], lh, 0.0, Anchor::TopCenter, label);
    }
}

/// Group id of a view's markup on its parent (cutting line, detail circle).
pub fn markup_group(view_id: &str) -> String {
    format!("{view_id}:cut")
}

/// Cutting-plane line (sections) or detail circle (details) on the parent.
fn draw_parent_markup(dl: &mut DisplayList, ctx: &Ctx, v: &View) {
    let Some(parent) = v.parent().and_then(|p| ctx.view(p)) else {
        if v.parent().is_some() {
            dl.warnings
                .push(format!("view {}: parent view not found", v.id));
        }
        return;
    };
    let lh = ctx.h * 1.4;
    let cut_line = ctx.geoms.get(&v.id).and_then(|g| g.cut_line);
    match &v.kind {
        ViewKind::Section { path, label, .. } if path.len() >= 3 && cut_line.is_none() => {
            let pts: Vec<P2> = path
                .iter()
                .map(|p| ctx.local_to_sheet(parent, *p))
                .collect();
            poly(dl, pts.clone(), false, LineStyle::CuttingPlane);
            let mk = crate::cutpath::markup(&pts);
            let stroke = |a: P2, b: P2| 6.0f64.min(geom::dist(a, b) / 3.0);
            // Thick at both ends and at every change of direction (ISO 128-40).
            let n = pts.len();
            for (a, b) in [(pts[0], pts[1]), (pts[n - 1], pts[n - 2])] {
                let e = geom::norm_or(geom::sub(b, a), [1.0, 0.0]);
                line(
                    dl,
                    a,
                    geom::add(a, geom::mul(e, stroke(a, b))),
                    LineStyle::Visible,
                );
            }
            for (i, c) in mk.corners.iter().enumerate() {
                for other in [pts[i], pts[i + 2]] {
                    let e = geom::norm_or(geom::sub(other, *c), [1.0, 0.0]);
                    line(
                        dl,
                        *c,
                        geom::add(*c, geom::mul(e, stroke(*c, other))),
                        LineStyle::Visible,
                    );
                }
            }
            let shaft = 8.0;
            for (p, dir) in mk.arrows {
                let tip = geom::add(p, geom::mul(dir, shaft));
                line(dl, p, tip, LineStyle::Dimension);
                arrow(dl, tip, dir, ctx.h);
                text(
                    dl,
                    geom::add(tip, geom::mul(dir, lh * 0.9)),
                    lh,
                    0.0,
                    Anchor::MiddleCenter,
                    label.clone(),
                );
            }
        }
        ViewKind::Section { line: l, label, .. } => {
            let l = cut_line.as_ref().unwrap_or(l);
            let a = ctx.local_to_sheet(parent, l[0]);
            let b = ctx.local_to_sheet(parent, l[1]);
            let n = section_view_dir_2d(l);
            let e = geom::norm_or(geom::sub(b, a), [1.0, 0.0]);
            line(dl, a, b, LineStyle::CuttingPlane);
            // Thick ends (ISO 128-40) with arrows toward the viewing direction.
            let end_len = 6.0f64.min(geom::dist(a, b) / 3.0);
            line(
                dl,
                a,
                geom::add(a, geom::mul(e, end_len)),
                LineStyle::Visible,
            );
            line(
                dl,
                b,
                geom::sub(b, geom::mul(e, end_len)),
                LineStyle::Visible,
            );
            let shaft = 8.0;
            for p in [a, b] {
                let tip = geom::add(p, geom::mul(n, shaft));
                line(dl, p, tip, LineStyle::Dimension);
                arrow(dl, tip, n, ctx.h);
                text(
                    dl,
                    geom::add(tip, geom::mul(n, lh * 0.9)),
                    lh,
                    0.0,
                    Anchor::MiddleCenter,
                    label.clone(),
                );
            }
        }
        ViewKind::Detail {
            center,
            radius,
            label,
            on,
            rect,
            ..
        } => {
            // The parent's drawn geometry is already broken: an anchored
            // centre comes out in broken coordinates.
            let c = match (on, ctx.geoms.get(&parent.id)) {
                (Some(t), Some(pg)) => parent.to_sheet(geom::detail_center(pg, *center, Some(t))),
                _ => ctx.local_to_sheet(parent, *center),
            };
            let ps = parent.effective_scale();
            match rect {
                Some([w, h]) if *w > 0.0 && *h > 0.0 => {
                    let (a, b) = (w * ps / 2.0, h * ps / 2.0);
                    let corners = vec![
                        [c[0] - a, c[1] - b],
                        [c[0] + a, c[1] - b],
                        [c[0] + a, c[1] + b],
                        [c[0] - a, c[1] + b],
                    ];
                    poly(dl, corners, true, LineStyle::Dimension);
                    let at = [c[0] + a + lh * 0.7, c[1] + b + lh * 0.7];
                    text(dl, at, lh, 0.0, Anchor::MiddleCenter, label.clone());
                }
                _ => {
                    let r = radius * ps;
                    dl.push(Item::Circle {
                        center: c,
                        radius: r,
                        style: LineStyle::Dimension,
                    });
                    let at = geom::add(c, geom::mul(geom::DIAG, r + lh * 0.9));
                    text(dl, at, lh, 0.0, Anchor::MiddleCenter, label.clone());
                }
            }
        }
        _ => {}
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::geom::{BendLine, ImageClip, ShadeImage};

    /// Minimal valid 2×2 8-bit RGB non-interlaced PNG (uncompressed zlib stored
    /// block), encoded as base64, so SVG and PDF embedding can be verified
    /// end-to-end without external image crates.
    fn tiny_rgb_png_b64() -> String {
        fn crc32(chunks: &[&[u8]]) -> u32 {
            let mut c = 0xffff_ffffu32;
            for data in chunks {
                for &b in *data {
                    c ^= u32::from(b);
                    for _ in 0..8 {
                        c = if c & 1 != 0 {
                            0xedb8_8320 ^ (c >> 1)
                        } else {
                            c >> 1
                        };
                    }
                }
            }
            !c
        }
        fn adler32(data: &[u8]) -> u32 {
            let (mut s1, mut s2) = (1u32, 0u32);
            for &b in data {
                s1 = (s1 + u32::from(b)) % 65521;
                s2 = (s2 + s1) % 65521;
            }
            (s2 << 16) | s1
        }
        fn b64(bytes: &[u8]) -> String {
            const T: &[u8; 64] =
                b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let mut out = String::new();
            for chunk in bytes.chunks(3) {
                let b0 = u32::from(chunk[0]);
                let b1 = u32::from(*chunk.get(1).unwrap_or(&0));
                let b2 = u32::from(*chunk.get(2).unwrap_or(&0));
                let n = (b0 << 16) | (b1 << 8) | b2;
                out.push(T[((n >> 18) & 63) as usize] as char);
                out.push(T[((n >> 12) & 63) as usize] as char);
                out.push(if chunk.len() > 1 {
                    T[((n >> 6) & 63) as usize] as char
                } else {
                    '='
                });
                out.push(if chunk.len() > 2 {
                    T[(n & 63) as usize] as char
                } else {
                    '='
                });
            }
            out
        }
        // 2 rows × (1 filter byte + 2×3 RGB bytes) = 14 bytes.
        let rows: [u8; 14] = [
            0, 200, 180, 120, 190, 170, 110, // row 0
            0, 180, 160, 100, 170, 150, 90, // row 1
        ];
        let len = rows.len() as u16;
        let mut zlib = vec![0x78, 0x01, 0x01];
        zlib.extend_from_slice(&len.to_le_bytes());
        zlib.extend_from_slice(&(!len).to_le_bytes());
        zlib.extend_from_slice(&rows);
        zlib.extend_from_slice(&adler32(&rows).to_be_bytes());
        let mut png = b"\x89PNG\r\n\x1a\n".to_vec();
        let mut chunk = |kind: &[u8], body: &[u8]| {
            png.extend_from_slice(&(body.len() as u32).to_be_bytes());
            png.extend_from_slice(kind);
            png.extend_from_slice(body);
            png.extend_from_slice(&crc32(&[kind, body]).to_be_bytes());
        };
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&2u32.to_be_bytes());
        ihdr.extend_from_slice(&2u32.to_be_bytes());
        ihdr.extend_from_slice(&[8, 2, 0, 0, 0]);
        chunk(b"IHDR", &ihdr);
        chunk(b"IDAT", &zlib);
        chunk(b"IEND", &[]);
        b64(&png)
    }

    fn box_geom(w: f64, h: f64) -> ViewGeometry {
        let (hw, hh) = (w / 2.0, h / 2.0);
        ViewGeometry {
            visible: vec![vec![[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh], [-hw, -hh]]],
            ..Default::default()
        }
    }

    #[test]
    fn custom_view_label_serialization_and_rendering() {
        let mut base = View::new(
            "v_base",
            ViewKind::Base {
                source: SourceRef::default(),
                orientation: Orientation::Front,
            },
            [100.0, 150.0],
            1.0,
        );
        // None omits `"label"` from JSON.
        let j_none = serde_json::to_value(&base).unwrap();
        assert!(j_none.get("label").is_none());
        // Explicit `null` deserializes cleanly to None.
        let from_null: View = serde_json::from_str(
            r#"{"id":"v","label":null,"kind":{"type":"base","source":{"document":"","tab":""},"orientation":"front"},"position":[0,0]}"#,
        )
        .unwrap();
        assert_eq!(from_null.label, None);

        base.label = Some("FRONT VIEW".into());
        let j_some = serde_json::to_value(&base).unwrap();
        assert_eq!(j_some["label"], "FRONT VIEW");
        let round: View = serde_json::from_value(j_some).unwrap();
        assert_eq!(round.label.as_deref(), Some("FRONT VIEW"));

        let mut proj = View::new(
            "v_iso",
            ViewKind::Projected {
                parent: "v_base".into(),
                direction: ProjDir::UpRight,
            },
            [240.0, 180.0],
            1.0,
        );
        proj.label = Some("ISOMETRIC VIEW".into());

        let mut aux = View::new(
            "v_aux",
            ViewKind::Auxiliary {
                parent: "v_base".into(),
                edge: "e0".into(),
            },
            [330.0, 150.0],
            1.0,
        );
        aux.label = Some("AUXILIARY VIEW".into());

        let mut blank = View::new(
            "v_blank",
            ViewKind::Projected {
                parent: "v_base".into(),
                direction: ProjDir::Left,
            },
            [50.0, 150.0],
            1.0,
        );
        blank.label = Some("   ".into());

        let mut sheet = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
        sheet.views.extend([base, proj, aux, blank]);
        let d = Drawing {
            sheets: vec![sheet],
            ..Default::default()
        };
        let mut geoms = HashMap::new();
        for id in ["v_base", "v_iso", "v_aux", "v_blank"] {
            geoms.insert(id.to_string(), box_geom(40.0, 20.0));
        }
        let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();
        let grp_texts = |id: &str| -> Vec<(String, P2)> {
            let g = dl.groups.iter().find(|g| g.id == id).unwrap();
            dl.items[g.start..g.end]
                .iter()
                .filter_map(|it| match it {
                    Item::Text { text, pos, .. } => Some((text.clone(), *pos)),
                    _ => None,
                })
                .collect()
        };
        let bt = grp_texts("v_base");
        assert_eq!(bt.len(), 1);
        assert_eq!(bt[0].0, "FRONT VIEW");
        // Centered below bbox bottom (150 - 10 = 140) at y = 134.
        assert!((bt[0].1[0] - 100.0).abs() < 1e-9 && (bt[0].1[1] - 134.0).abs() < 1e-9);
        assert_eq!(grp_texts("v_iso")[0].0, "ISOMETRIC VIEW");
        assert_eq!(grp_texts("v_aux")[0].0, "AUXILIARY VIEW");
        assert!(grp_texts("v_blank").is_empty());
    }

    #[test]
    fn multi_body_section_auto_alternates_angles_and_single_body_stays_45() {
        let rect_loop =
            |x0: f64, x1: f64| -> Polyline { vec![[x0, 0.0], [x1, 0.0], [x1, 20.0], [x0, 20.0]] };
        let make_sec = |id: &str, wildcard: bool| {
            let mut hatches = BTreeMap::new();
            if wildcard {
                hatches.insert("*".into(), HatchStyle::default());
            }
            View::new(
                id,
                ViewKind::Section {
                    parent: "p".into(),
                    line: [[0.0, -10.0], [0.0, 10.0]],
                    label: "A".into(),
                    depth: None,
                    half: false,
                    path: Vec::new(),
                    aligned: false,
                    plane: None,
                    hatches,
                    uncut: Vec::new(),
                },
                [100.0, 120.0],
                1.0,
            )
        };
        let angles_in = |dl: &DisplayList, x_lo: f64, x_hi: f64| -> Vec<f64> {
            dl.items
                .iter()
                .filter_map(|it| match it {
                    Item::Line {
                        a,
                        b,
                        style: LineStyle::Hatch,
                    } if a[0].min(b[0]) >= x_lo - 0.5 && a[0].max(b[0]) <= x_hi + 0.5 => {
                        let mut ang = (b[1] - a[1]).atan2(b[0] - a[0]).to_degrees();
                        if ang > 90.0 {
                            ang -= 180.0;
                        } else if ang <= -90.0 {
                            ang += 180.0;
                        }
                        Some(ang)
                    }
                    _ => None,
                })
                .collect()
        };

        // Multi-body assembly section (3 bodies): both without hatches AND with wildcard "*".
        for wildcard in [false, true] {
            let mut s = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
            s.views.push(View::new(
                "p",
                ViewKind::Base {
                    source: SourceRef::default(),
                    orientation: Orientation::Top,
                },
                [50.0, 220.0],
                1.0,
            ));
            s.views.push(make_sec("sec", wildcard));
            let d = Drawing {
                sheets: vec![s],
                ..Default::default()
            };
            let vg = ViewGeometry {
                hatch: vec![
                    vec![rect_loop(0.0, 20.0)],
                    vec![rect_loop(30.0, 50.0)],
                    vec![rect_loop(60.0, 80.0)],
                ],
                hatch_bodies: vec!["b0".into(), "b1".into(), "b2".into()],
                ..Default::default()
            };
            let geoms = HashMap::from([("p".into(), box_geom(20.0, 20.0)), ("sec".into(), vg)]);
            let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();
            let a0 = angles_in(&dl, 100.0, 120.0);
            let a1 = angles_in(&dl, 130.0, 150.0);
            let a2 = angles_in(&dl, 160.0, 180.0);
            assert!(
                !a0.is_empty() && a0.iter().all(|a| (a - 45.0).abs() < 1e-6),
                "{a0:?}"
            );
            assert!(
                !a1.is_empty() && a1.iter().all(|a| (a + 45.0).abs() < 1e-6),
                "{a1:?}"
            );
            assert!(
                !a2.is_empty() && a2.iter().all(|a| (a - 60.0).abs() < 1e-6),
                "{a2:?}"
            );
        }

        // Single-body part section keeps exact 45°.
        let mut s = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
        s.views.push(make_sec("sec1", false));
        let d = Drawing {
            sheets: vec![s],
            ..Default::default()
        };
        let vg = ViewGeometry {
            hatch: vec![vec![rect_loop(0.0, 20.0)]],
            ..Default::default()
        };
        let dl = render_sheet(
            &d,
            "s1",
            &HashMap::from([("sec1".into(), vg)]),
            &PropertyMap::new(),
        )
        .unwrap();
        let a0 = angles_in(&dl, 100.0, 120.0);
        assert!(!a0.is_empty() && a0.iter().all(|a| (a - 45.0).abs() < 1e-6));
    }

    #[test]
    fn shaded_section_and_clipped_shaded_detail_render_in_svg_and_pdf() {
        let png = tiny_rgb_png_b64();
        let mut sec = View::new(
            "secA",
            ViewKind::Section {
                parent: "front".into(),
                line: [[0.0, -20.0], [0.0, 20.0]],
                label: "A".into(),
                depth: None,
                half: false,
                path: Vec::new(),
                aligned: false,
                plane: None,
                hatches: BTreeMap::new(),
                uncut: Vec::new(),
            },
            [150.0, 150.0],
            1.0,
        );
        sec.shaded = true;

        let mut det_circ = View::new(
            "detB",
            ViewKind::Detail {
                parent: "secA".into(),
                center: [5.0, 0.0],
                radius: 8.0,
                scale: 2.0,
                label: "B".into(),
                on: None,
                rect: None,
            },
            [300.0, 200.0],
            2.0,
        );
        det_circ.shaded = true;
        det_circ.boundary = true;

        // Rectangular detail inherits shading from shaded parent secA even if shaded=false.
        let det_rect = View::new(
            "detC",
            ViewKind::Detail {
                parent: "secA".into(),
                center: [-5.0, 0.0],
                radius: 8.0,
                scale: 2.0,
                label: "C".into(),
                on: None,
                rect: Some([12.0, 8.0]),
            },
            [300.0, 100.0],
            2.0,
        );

        let mut sheet = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
        sheet.views.extend([
            View::new(
                "front",
                ViewKind::Base {
                    source: SourceRef::default(),
                    orientation: Orientation::Front,
                },
                [60.0, 150.0],
                1.0,
            ),
            sec,
            det_circ,
            det_rect,
        ]);
        let d = Drawing {
            sheets: vec![sheet],
            ..Default::default()
        };
        let mut sec_geom = box_geom(40.0, 20.0);
        sec_geom.hatch = vec![vec![vec![
            [-20.0, -10.0],
            [20.0, -10.0],
            [20.0, 10.0],
            [-20.0, 10.0],
        ]]];
        sec_geom.shade = Some(ShadeImage {
            min: [-20.0, -10.0],
            max: [20.0, 10.0],
            png,
        });
        // Omit detB and detC so derive_detail_geometry clips them from secA.
        let geoms = HashMap::from([
            ("front".into(), box_geom(40.0, 20.0)),
            ("secA".into(), sec_geom),
        ]);
        let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();

        // Shaded section: Image drawn UNDER hatch and outlines (pictures come before every view's lines).
        let sec_g = dl.groups.iter().find(|g| g.id == "secA").unwrap();
        let sec_items = &dl.items[sec_g.start..sec_g.end];
        assert!(!sec_items.iter().any(|i| matches!(i, Item::Image { .. })));
        let shade_g = dl
            .groups
            .iter()
            .find(|g| g.id == shade_group("secA"))
            .unwrap();
        assert!(
            shade_g.end <= sec_g.start,
            "picture before the section's lines"
        );
        let img_idx = dl.items[shade_g.start..shade_g.end]
            .iter()
            .position(|i| matches!(i, Item::Image { clip, .. } if clip.is_empty()))
            .expect("shaded image on section");
        assert_eq!(img_idx, 0);
        let img_idx = shade_g.start as isize - sec_g.start as isize;
        let hatch_idx = sec_items
            .iter()
            .position(|i| {
                matches!(
                    i,
                    Item::Line {
                        style: LineStyle::Hatch,
                        ..
                    }
                )
            })
            .expect("hatch on section");
        let vis_idx = sec_items
            .iter()
            .position(|i| {
                matches!(
                    i,
                    Item::Polyline {
                        style: LineStyle::Visible,
                        ..
                    }
                )
            })
            .expect("visible outline on section");
        assert!(img_idx < hatch_idx as isize && hatch_idx < vis_idx);

        // Circular detail: clipped Image under hatch/lines with tight circle bbox.
        let det_g = dl
            .groups
            .iter()
            .find(|g| g.id == shade_group("detB"))
            .unwrap();
        let det_items = &dl.items[det_g.start..det_g.end];
        let det_img = det_items
            .iter()
            .find(|i| matches!(i, Item::Image { .. }))
            .expect("clipped shaded image on detail");
        match det_img {
            Item::Image { clip, .. } => {
                assert_eq!(clip.len(), 1);
                assert_eq!(
                    clip[0],
                    ImageClip::Circle {
                        center: [300.0, 200.0],
                        radius: 16.0
                    }
                );
            }
            _ => unreachable!(),
        }
        let bb = det_img.bbox().unwrap();
        assert!((bb[0][0] - 284.0).abs() < 1e-6 && (bb[1][0] - 316.0).abs() < 1e-6);

        // Rectangular detail: clipped by polygon.
        let rect_g = dl
            .groups
            .iter()
            .find(|g| g.id == shade_group("detC"))
            .unwrap();
        let rect_img = dl.items[rect_g.start..rect_g.end]
            .iter()
            .find(|i| matches!(i, Item::Image { .. }))
            .expect("clipped shaded image on rectangular detail");
        assert!(matches!(
            rect_img,
            Item::Image { clip, .. } if matches!(clip.first(), Some(ImageClip::Polygon { .. }))
        ));

        // SVG emits <clipPath> defs and clip-path attributes.
        let svg = crate::to_svg(&dl, [420.0, 297.0]);
        assert!(svg.contains("<defs><clipPath id=\"c0\"><circle"));
        assert!(svg.contains("<polygon clip-rule=\"evenodd\""));
        assert!(svg.contains("clip-path=\"url(#c0)\""));
        assert!(svg.contains("clip-path=\"url(#c1)\""));

        // PDF embeds all 3 images and applies circular (`h W n`) and polygon (`h W* n`) clips.
        let pdf = crate::to_pdf(&[(dl, [420.0, 297.0])]);
        let pdf_txt = String::from_utf8_lossy(&pdf);
        assert!(pdf_txt.contains("/Subtype /Image"));
        assert!(pdf_txt.contains("h W n\n"));
        assert!(pdf_txt.contains("h W* n\n"));
        assert!(
            pdf_txt.contains("/Im0 Do")
                && pdf_txt.contains("/Im1 Do")
                && pdf_txt.contains("/Im2 Do")
        );
    }

    #[test]
    fn flat_pattern_bend_id_labels_render() {
        let flat_src = SourceRef {
            document: "d".into(),
            tab: "t".into(),
            flat: true,
            ..Default::default()
        };
        let mut sheet = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
        sheet.views.push(View::new(
            "v_flat_bends",
            ViewKind::Base {
                source: flat_src.clone(),
                orientation: Orientation::Top,
            },
            [120.0, 180.0],
            1.0,
        ));
        sheet.views.push(View::new(
            "v_flat_legacy",
            ViewKind::Base {
                source: flat_src,
                orientation: Orientation::Top,
            },
            [280.0, 180.0],
            1.0,
        ));
        sheet.views.push(View::new(
            "v_normal",
            ViewKind::Base {
                source: SourceRef::default(),
                orientation: Orientation::Front,
            },
            [120.0, 80.0],
            1.0,
        ));
        let d = Drawing {
            sheets: vec![sheet],
            ..Default::default()
        };

        // Structured `bends` with explicit IDs.
        let mut g_bends = box_geom(80.0, 40.0);
        g_bends.bends = vec![
            BendLine {
                id: "B1".into(),
                line: [[-15.0, -20.0], [-15.0, 20.0]],
                direction: Some("up".into()),
                angle: Some(90.0),
            },
            BendLine {
                id: "B2".into(),
                line: [[15.0, -20.0], [15.0, 20.0]],
                direction: Some("down".into()),
                angle: Some(90.0),
            },
        ];

        // Legacy flat-pattern provider storing bend lines in `threads`.
        let mut g_legacy = box_geom(80.0, 40.0);
        g_legacy.threads = vec![
            vec![[-20.0, -20.0], [-20.0, 20.0]],
            vec![[20.0, -20.0], [20.0, 20.0]],
        ];

        // Ordinary non-flat view with cosmetic thread lines must NOT emit B1/B2.
        let mut g_normal = box_geom(40.0, 20.0);
        g_normal.threads = vec![vec![[-10.0, -5.0], [10.0, -5.0]]];

        let geoms = HashMap::from([
            ("v_flat_bends".into(), g_bends),
            ("v_flat_legacy".into(), g_legacy),
            ("v_normal".into(), g_normal),
        ]);
        let dl = render_sheet(&d, "s1", &geoms, &PropertyMap::new()).unwrap();
        let texts_of = |id: &str| -> Vec<String> {
            let g = dl.groups.iter().find(|g| g.id == id).unwrap();
            dl.items[g.start..g.end]
                .iter()
                .filter_map(|i| match i {
                    Item::Text { text, .. } => Some(text.clone()),
                    _ => None,
                })
                .collect()
        };
        assert_eq!(texts_of("v_flat_bends"), vec!["B1", "B2"]);
        assert_eq!(texts_of("v_flat_legacy"), vec!["B1", "B2"]);
        assert!(texts_of("v_normal").is_empty());
    }
}
