//! Annotation layout pass: annotations move off each other, off the views'
//! lines and labels and off the title block, the way SolidWorks' "Arrange
//! dimensions" clears a crowded sheet.
//!
//! The pass is deterministic. Views, the title block, centre lines, tables
//! and annotations the caller does not let move are fixed obstacles; the
//! movable annotations are then placed in sheet order. One that already sits
//! clear stays exactly where it is. One that collides is tried at growing
//! offsets, along the directions its kind allows (a horizontal dimension
//! moves its line up or down, a balloon or note anywhere), each candidate
//! rendered for real, and takes the first clear spot; with none within
//! reach it takes the one with the fewest collisions. A candidate is clear
//! when its text keeps off every obstacle's lines and text, and its own
//! lines cross no other text.
//!
//! Two passes keep leaders tidy (R5F-31). An annotation that sits past the
//! drawing frame is first brought back inside it, however far out it was.
//! After placement, two balloons (or two hole callouts) whose leaders cross
//! swap places when that uncrosses them without adding a collision: the
//! classic 2-opt untangling, which always shortens the pair's leaders, so
//! balloons end up ordered round the view as SolidWorks' auto-balloon
//! leaves them.

use crate::display::{DisplayList, Item};
use crate::font::text_width;
use crate::geom::{self, Bbox, ViewGeometry, P2};
use crate::model::*;
use crate::render::frame::{drawing_frame_rect, title_block_size};
use crate::render::{AnnotationRenderer, PropertyMap};
use crate::{render_sheet, DrawingError, Result};
use std::collections::HashMap;

/// Clearance kept around text, sheet mm.
const MARGIN: f64 = 0.6;
/// Grid cell of the obstacle index, sheet mm.
const CELL: f64 = 6.0;
/// Farthest an annotation is moved, sheet mm.
const REACH: f64 = 70.0;

/// What the pass did.
#[derive(Debug, Clone, Default, PartialEq, serde::Serialize)]
pub struct Arranged {
    /// Annotations that moved, in sheet order.
    pub moved: Vec<String>,
    /// Annotations still touching something (no clear spot within reach).
    pub crowded: Vec<String>,
}

/// Obstacles: segments and boxes, bucketed on a grid.
#[derive(Default, Clone)]
struct Index {
    segs: Vec<(P2, P2)>,
    boxes: Vec<Bbox>,
    grid: HashMap<(i32, i32), (Vec<u32>, Vec<u32>)>,
}

fn cells(b: &Bbox) -> impl Iterator<Item = (i32, i32)> {
    let c = |v: f64| (v / CELL).floor() as i32;
    let (x0, x1, y0, y1) = (c(b[0][0]), c(b[1][0]), c(b[0][1]), c(b[1][1]));
    (x0..=x1).flat_map(move |x| (y0..=y1).map(move |y| (x, y)))
}

fn seg_box(a: P2, b: P2) -> Bbox {
    [
        [a[0].min(b[0]), a[1].min(b[1])],
        [a[0].max(b[0]), a[1].max(b[1])],
    ]
}

fn grow(b: &Bbox, m: f64) -> Bbox {
    [[b[0][0] - m, b[0][1] - m], [b[1][0] + m, b[1][1] + m]]
}

fn overlap(a: &Bbox, b: &Bbox) -> bool {
    a[0][0] < b[1][0] && b[0][0] < a[1][0] && a[0][1] < b[1][1] && b[0][1] < a[1][1]
}

/// Shortest Euclidean distance between two axis-aligned boxes (`0` when overlapping).
fn box_gap(a: &Bbox, b: &Bbox) -> f64 {
    let dx = (b[0][0] - a[1][0]).max(a[0][0] - b[1][0]).max(0.0);
    let dy = (b[0][1] - a[1][1]).max(a[0][1] - b[1][1]).max(0.0);
    dx.hypot(dy)
}

/// Whether segment `a`–`b` passes through box `r` (Liang–Barsky).
fn seg_hits(a: P2, b: P2, r: &Bbox) -> bool {
    let d = geom::sub(b, a);
    let (mut t0, mut t1) = (0.0f64, 1.0f64);
    for (p, q) in [
        (-d[0], a[0] - r[0][0]),
        (d[0], r[1][0] - a[0]),
        (-d[1], a[1] - r[0][1]),
        (d[1], r[1][1] - a[1]),
    ] {
        if p.abs() < 1e-12 {
            if q < 0.0 {
                return false;
            }
        } else {
            let t = q / p;
            if p < 0.0 {
                t0 = t0.max(t);
            } else {
                t1 = t1.min(t);
            }
            if t0 > t1 {
                return false;
            }
        }
    }
    true
}

impl Index {
    fn add_seg(&mut self, a: P2, b: P2) {
        let i = self.segs.len() as u32;
        self.segs.push((a, b));
        for c in cells(&seg_box(a, b)) {
            self.grid.entry(c).or_default().0.push(i);
        }
    }
    fn add_box(&mut self, b: Bbox) {
        let i = self.boxes.len() as u32;
        self.boxes.push(b);
        for c in cells(&b) {
            self.grid.entry(c).or_default().1.push(i);
        }
    }
    fn add(&mut self, f: &Footprint) {
        for b in &f.texts {
            self.add_box(*b);
        }
        for (a, b) in &f.lines {
            self.add_seg(*a, *b);
        }
    }

    /// Obstacle segments and boxes touching `r`.
    fn hits(&self, r: &Bbox) -> usize {
        let mut segs: Vec<u32> = Vec::new();
        let mut boxes: Vec<u32> = Vec::new();
        for c in cells(r) {
            if let Some((s, b)) = self.grid.get(&c) {
                segs.extend(s);
                boxes.extend(b);
            }
        }
        segs.sort_unstable();
        segs.dedup();
        boxes.sort_unstable();
        boxes.dedup();
        segs.iter()
            .filter(|&&i| {
                let (a, b) = self.segs[i as usize];
                seg_hits(a, b, r)
            })
            .count()
            + boxes
                .iter()
                .filter(|&&i| overlap(&self.boxes[i as usize], r))
                .count()
    }

    /// Obstacle text boxes a segment crosses.
    fn seg_hits_boxes(&self, a: P2, b: P2) -> usize {
        let mut boxes: Vec<u32> = Vec::new();
        for c in cells(&seg_box(a, b)) {
            if let Some((_, bs)) = self.grid.get(&c) {
                boxes.extend(bs);
            }
        }
        boxes.sort_unstable();
        boxes.dedup();
        boxes
            .iter()
            .filter(|&&i| seg_hits(a, b, &self.boxes[i as usize]))
            .count()
    }
}

/// An annotation's text boxes (what must stay clear) and lines (what other
/// text must keep off).
#[derive(Debug, Default, Clone)]
struct Footprint {
    texts: Vec<Bbox>,
    lines: Vec<(P2, P2)>,
}

/// Box of one text item (cap height above the baseline, descenders below).
pub fn text_box(pos: P2, height: f64, rotation: f64, anchor: crate::Anchor, text: &str) -> Bbox {
    let w = text_width(text, height);
    let (s, c) = rotation.to_radians().sin_cos();
    let (along, up) = ([c, s], [-s, c]);
    let off = match anchor.v() {
        0 => 0.0,
        1 => height / 2.0,
        _ => height,
    };
    let base = geom::sub(pos, geom::mul(up, off));
    let x0 = match anchor.h() {
        0 => 0.0,
        1 => -w / 2.0,
        _ => -w,
    };
    let corners = [
        (x0, -0.25 * height),
        (x0 + w, -0.25 * height),
        (x0 + w, 1.05 * height),
        (x0, 1.05 * height),
    ]
    .map(|(x, y)| geom::add(base, geom::add(geom::mul(along, x), geom::mul(up, y))));
    geom::bbox_of(&corners).unwrap_or([pos, pos])
}

fn footprint(items: &[Item], solid: bool) -> Footprint {
    let mut f = Footprint::default();
    // Corners of the closed shapes (balloon circle, frame, table border), for the solid box.
    let mut shapes: Vec<P2> = Vec::new();
    let ring = |pts: &[P2], closed: bool, f: &mut Footprint| {
        for w in pts.windows(2) {
            f.lines.push((w[0], w[1]));
        }
        if closed && pts.len() > 2 {
            f.lines.push((pts[pts.len() - 1], pts[0]));
        }
    };
    for it in items {
        match it {
            Item::Text {
                pos,
                height,
                rotation,
                anchor,
                text,
                ..
            } => f.texts.push(grow(
                &text_box(*pos, *height, *rotation, *anchor, text),
                MARGIN,
            )),
            Item::Line { a, b, .. } => f.lines.push((*a, *b)),
            Item::Polyline { pts, closed, .. } => {
                if *closed {
                    shapes.extend(pts);
                }
                ring(pts, *closed, &mut f)
            }
            Item::Circle { center, radius, .. } => {
                let pts = geom::circle_polygon(*center, *radius, 24);
                shapes.extend(&pts);
                ring(&pts, true, &mut f);
            }
            Item::Arc {
                center,
                radius,
                start,
                end,
                ..
            } => {
                let sweep = (end - start).rem_euclid(360.0);
                let pts: Vec<P2> = (0..=12)
                    .map(|i| {
                        let a = start + sweep * i as f64 / 12.0;
                        geom::add(*center, geom::mul(geom::dir_deg(a), *radius))
                    })
                    .collect();
                ring(&pts, false, &mut f);
            }
            // A shaded view's picture lies under its own lines, which already count.
            Item::FilledPolygon { .. } | Item::Image { .. } => {}
        }
    }
    if solid {
        // Frames, balloons and tables: their whole outline must stay clear.
        // Their leaders are not part of it: a balloon's leader box always
        // reaches the part it points at, so it could never sit clear.
        let outline = if shapes.is_empty() {
            geom::bbox_of(f.lines.iter().flat_map(|(a, b)| [a, b]))
        } else {
            geom::bbox_of(&shapes)
        };
        if let Some(b) = outline {
            f.texts.push(grow(&b, MARGIN));
        }
    }
    f
}

/// Kinds whose outline is solid (nothing may run through a balloon).
fn solid(a: &Annotation) -> bool {
    matches!(
        a,
        Annotation::Balloon(_)
            | Annotation::Gdt(_)
            | Annotation::Datum(_)
            | Annotation::DatumTarget(_)
            | Annotation::BomTable(_)
    )
}

/// Whether the pass may move this kind at all: centre lines sit on their
/// holes, a surface-finish symbol on its surface, and tables where placed.
fn movable(a: &Annotation) -> bool {
    !matches!(
        a,
        Annotation::CenterMark(_)
            | Annotation::Centerline(_)
            | Annotation::BoltCircle(_)
            | Annotation::BomTable(_)
            | Annotation::SurfaceFinish(_)
    )
}

/// `a` moved by `d` (sheet mm); leaders keep their arrow tips.
fn shifted(a: &Annotation, d: P2) -> Annotation {
    let mv = |p: &mut P2| *p = geom::add(*p, d);
    let leader = |l: &mut Option<Vec<P2>>| {
        if let Some(l) = l {
            let n = l.len();
            for p in l.iter_mut().take(n.saturating_sub(1)) {
                mv(p);
            }
        }
    };
    let mut a = a.clone();
    match &mut a {
        Annotation::Dimension(x) => mv(&mut x.text_position),
        Annotation::Note(x) => {
            mv(&mut x.position);
            if let Some(a) = &mut x.attach {
                mv(&mut a.offset);
            }
            leader(&mut x.leader);
        }
        Annotation::Gdt(x) => {
            mv(&mut x.position);
            if let Some(a) = &mut x.attach {
                mv(&mut a.offset);
            }
            leader(&mut x.leader);
        }
        Annotation::Datum(x) => {
            mv(&mut x.position);
            if let Some(o) = &mut x.offset {
                mv(o);
            }
        }
        Annotation::DatumTarget(x) => mv(&mut x.position),
        Annotation::Balloon(x) => mv(&mut x.position),
        Annotation::HoleCallout(x) => mv(&mut x.position),
        Annotation::WeldSymbol(x) => mv(&mut x.position),
        Annotation::SurfaceFinish(_)
        | Annotation::BomTable(_)
        | Annotation::CenterMark(_)
        | Annotation::Centerline(_)
        | Annotation::BoltCircle(_) => {}
    }
    a
}

/// Directions to try, best first. Linear and ordinate dimensions move
/// across their measuring direction first (stacking rows), then along it.
fn directions(a: &Annotation, outward: P2) -> Vec<P2> {
    let sgn = |v: f64| if v < 0.0 { -1.0 } else { 1.0 };
    let (ox, oy) = (sgn(outward[0]), sgn(outward[1]));
    let across_y = vec![[0.0, oy], [0.0, -oy], [ox, 0.0], [-ox, 0.0]];
    let across_x = vec![[ox, 0.0], [-ox, 0.0], [0.0, oy], [0.0, -oy]];
    match a {
        Annotation::Dimension(d) => match &d.kind {
            DimKind::Linear {
                orientation: LinearOrientation::Horizontal,
            }
            | DimKind::Ordinate {
                vertical: false, ..
            } => across_y,
            DimKind::Linear {
                orientation: LinearOrientation::Vertical,
            }
            | DimKind::Ordinate { vertical: true, .. } => across_x,
            _ => all_dirs(outward),
        },
        _ => all_dirs(outward),
    }
}

/// Eight directions, the ones pointing away from the view first.
fn all_dirs(outward: P2) -> Vec<P2> {
    // cos 90° is 6e-17: snap to 0 so directions sort and compare exactly.
    let tidy = |v: f64| if v.abs() < 1e-12 { 0.0 } else { v };
    let mut d: Vec<P2> = (0..8)
        .map(|i| geom::dir_deg(45.0 * i as f64))
        .map(|v| [tidy(v[0]), tidy(v[1])])
        .collect();
    let o = geom::norm_or(outward, [0.0, 1.0]);
    d.sort_by(|a, b| geom::dot(*b, o).total_cmp(&geom::dot(*a, o)));
    d
}

/// Sheet boxes of the views (geometry only), for "away from the view".
fn view_boxes(sheet: &Sheet, r: &AnnotationRenderer) -> HashMap<String, Bbox> {
    sheet
        .views
        .iter()
        .filter_map(|v| {
            let b = r.geometry(&v.id)?.bounds();
            Some((v.id.clone(), [v.to_sheet(b[0]), v.to_sheet(b[1])]))
        })
        .collect()
}

/// Lays out the annotations of `sheet_id`. `only`: the annotation ids that
/// may move (`None`: every movable one); the rest are obstacles where they
/// are. Returns the drawing with the sheet updated.
pub fn arrange(
    drawing: &Drawing,
    sheet_id: &str,
    geoms: &HashMap<String, ViewGeometry>,
    props: &PropertyMap,
    only: Option<&[String]>,
) -> Result<(Drawing, Arranged)> {
    let sheet = drawing
        .sheet(sheet_id)
        .ok_or_else(|| DrawingError::SheetNotFound(sheet_id.into()))?;
    let full = render_sheet(drawing, sheet_id, geoms, props)?;
    let renderer = AnnotationRenderer::new(drawing, sheet, geoms, props);
    let boxes = view_boxes(sheet, &renderer);
    let may_move =
        |a: &Annotation| movable(a) && only.is_none_or(|o| o.iter().any(|i| i == a.id()));

    let mut index = Index::default();
    // Fixed: views (lines and labels), the title block, and annotations that stay.
    let groups: HashMap<&str, (usize, usize)> = full
        .groups
        .iter()
        .map(|g| (g.id.as_str(), (g.start, g.end)))
        .collect();
    let items = |id: &str| -> &[Item] {
        groups
            .get(id)
            .map(|(s, e)| &full.items[*s..*e])
            .unwrap_or(&[])
    };
    let mut full_view_boxes: HashMap<String, Bbox> = boxes.clone();
    for v in &sheet.views {
        let v_items = items(&v.id);
        let fp = footprint(v_items, false);
        for tb in &fp.texts {
            let next = geom::bbox_union(full_view_boxes.get(&v.id).copied(), Some(*tb));
            if let Some(b) = next {
                full_view_boxes.insert(v.id.clone(), b);
            }
        }
        index.add(&fp);
        index.add(&footprint(
            items(&crate::render::markup_group(&v.id)),
            false,
        ));
    }
    let frame = drawing_frame_rect(sheet, drawing.standard);
    let tb = title_block_size(sheet, drawing.standard);
    let tb_box = [
        [frame[1][0] - tb[0], frame[0][1]],
        [frame[1][0], frame[0][1] + tb[1]],
    ];
    index.add_box(tb_box);
    let rev_box = crate::render::frame::revision_table_bbox(sheet, drawing.standard);
    if let Some(rb) = rev_box {
        index.add_box(rb);
    }
    if let Some(&(s, e)) = groups.get("frame") {
        for it in &full.items[s..e] {
            if let Item::Text { .. } = it {
                index.add(&footprint(std::slice::from_ref(it), false));
            }
        }
    }
    for a in &sheet.annotations {
        if !may_move(a) {
            index.add(&footprint(items(a.id()), solid(a)));
        }
    }
    let fixed = index.clone();

    let h = renderer.lettering();
    let step = (0.6 * h).max(1.0);
    let inside = |f: &Footprint| {
        f.texts.iter().all(|b| {
            b[0][0] >= frame[0][0]
                && b[1][0] <= frame[1][0]
                && b[0][1] >= frame[0][1]
                && b[1][1] <= frame[1][1]
        })
    };
    const HARD_PENALTY: usize = 10_000;
    const OTHER_VIEW_PENALTY: usize = 5_000;
    let score = |a: &Annotation, f: &Footprint, index: &Index| -> usize {
        let own_views = a.views();
        let is_other_view = |vid: &str| !own_views.contains(&vid);
        let mut n: usize = f.texts.iter().map(|b| index.hits(b)).sum();
        n += f
            .lines
            .iter()
            .map(|(p, q)| index.seg_hits_boxes(*p, *q))
            .sum::<usize>();
        if !inside(f) {
            n += HARD_PENALTY;
        }
        for b in &f.texts {
            if overlap(b, &tb_box) || rev_box.is_some_and(|rb| overlap(b, &rb)) {
                n += HARD_PENALTY;
            }
            for (vid, vb) in &full_view_boxes {
                if is_other_view(vid) && overlap(b, vb) {
                    n += OTHER_VIEW_PENALTY;
                }
            }
        }
        for &(p, q) in &f.lines {
            if seg_hits(p, q, &tb_box) || rev_box.is_some_and(|rb| seg_hits(p, q, &rb)) {
                n += 200;
            }
            for (vid, vb) in &full_view_boxes {
                if is_other_view(vid) && seg_hits(p, q, vb) {
                    n += 200;
                }
            }
        }
        n
    };

    let mut out = sheet.clone();
    let mut report = Arranged::default();
    let mut placed: Vec<Option<Footprint>> = vec![None; sheet.annotations.len()];
    for (k, a0) in sheet.annotations.iter().enumerate() {
        if !may_move(a0) {
            continue;
        }
        let mut here = footprint(&renderer.render(a0).items, solid(a0));
        // Past the frame, however far: back inside it first, then clear of the rest.
        let pre = if inside(&here) {
            [0.0, 0.0]
        } else {
            into_frame(&here, &frame)
        };
        let a = &shifted(a0, pre);
        if geom::len(pre) > 0.0 {
            here = footprint(&renderer.render(a).items, solid(a));
        }
        let base = score(a, &here, &index);
        if base == 0 {
            if geom::len(pre) > 0.0 {
                out.annotations[k] = a.clone();
                report.moved.push(a.id().to_string());
            }
            index.add(&here);
            placed[k] = Some(here);
            continue;
        }
        // Away from the view the annotation belongs to, bounded relative to
        // that view's own bounding box so callouts never drift across the sheet.
        let anchor = here
            .texts
            .first()
            .map(|b| geom::mid(b[0], b[1]))
            .unwrap_or([0.0, 0.0]);
        let own_box = a.views().first().and_then(|v| boxes.get(*v)).copied();
        let outward = own_box
            .map(|b| geom::sub(anchor, geom::mid(b[0], b[1])))
            .unwrap_or([0.0, 1.0]);
        let (search_reach, max_gap) = match own_box {
            Some(vb) => {
                let span = (vb[1][0] - vb[0][0]).max(vb[1][1] - vb[0][1]);
                let max_pad = (0.65 * span).clamp(25.0, 55.0);
                let start_gap = here
                    .texts
                    .iter()
                    .map(|b| box_gap(b, &vb))
                    .fold(0.0_f64, f64::max);
                let reach = if base >= OTHER_VIEW_PENALTY {
                    REACH
                } else {
                    max_pad.min(REACH)
                };
                (reach, Some((vb, max_pad.max(start_gap + 15.0))))
            }
            None => (REACH, None),
        };
        let dirs = directions(a, outward);
        let mut best: (usize, P2, Footprint) = (base, [0.0, 0.0], here);
        let mut r = step;
        'search: while r <= search_reach {
            for d in &dirs {
                let delta = geom::mul(*d, r);
                let cand = shifted(a, delta);
                let f = footprint(&renderer.render(&cand).items, solid(a));
                if let Some((vb, limit)) = max_gap {
                    let cand_gap = f
                        .texts
                        .iter()
                        .map(|b| box_gap(b, &vb))
                        .fold(0.0_f64, f64::max);
                    if cand_gap > limit {
                        continue;
                    }
                }
                let s = score(&cand, &f, &index);
                if s < best.0 {
                    best = (s, delta, f);
                    if s == 0 {
                        break 'search;
                    }
                }
            }
            r += step;
        }
        let (s, delta, f) = best;
        if geom::len(geom::add(pre, delta)) > 0.0 {
            out.annotations[k] = shifted(a, delta);
            report.moved.push(a.id().to_string());
        }
        if s > 0 {
            report.crowded.push(a.id().to_string());
        }
        index.add(&f);
        placed[k] = Some(f);
    }
    untangle(
        &mut out,
        &mut placed,
        &fixed,
        &renderer,
        &score,
        &mut report,
    );
    let mut d = drawing.clone();
    if let Some(s) = d.sheet_mut(sheet_id) {
        *s = out;
    }
    Ok((d, report))
}

/// Where a balloon or hole callout sits: the point its leader starts from.
fn leader_start(a: &Annotation) -> Option<P2> {
    match a {
        Annotation::Balloon(b) => Some(b.position),
        Annotation::HoleCallout(h) => Some(h.position),
        _ => None,
    }
}

/// The straight lines an annotation draws (leaders and shoulders, not its
/// balloon circle or arrowheads).
fn leader_segments(items: &[Item]) -> Vec<(P2, P2)> {
    items
        .iter()
        .filter_map(|it| match it {
            Item::Line { a, b, .. } => Some((*a, *b)),
            _ => None,
        })
        .collect()
}

/// Whether two segments cross at a point inside both. Touching at an end
/// (two balloons on one point) or running collinear is not a crossing.
pub(crate) fn segments_cross(a0: P2, a1: P2, b0: P2, b1: P2) -> bool {
    const EPS: f64 = 1e-9;
    let side = |p: P2, q: P2, r: P2| geom::cross(geom::sub(q, p), geom::sub(r, p));
    let (d1, d2) = (side(b0, b1, a0), side(b0, b1, a1));
    let (d3, d4) = (side(a0, a1, b0), side(a0, a1, b1));
    ((d1 > EPS && d2 < -EPS) || (d1 < -EPS && d2 > EPS))
        && ((d3 > EPS && d4 < -EPS) || (d3 < -EPS && d4 > EPS))
}

fn crossings(a: &[(P2, P2)], b: &[(P2, P2)]) -> usize {
    a.iter()
        .map(|(p, q)| {
            b.iter()
                .filter(|(r, s)| segments_cross(*p, *q, *r, *s))
                .count()
        })
        .sum()
}

/// The shift that brings a footprint's boxes inside `frame` (aligned to its
/// lower-left corner when wider or taller than the frame).
pub(crate) fn into_frame_box(b: &Bbox, frame: &Bbox) -> P2 {
    let axis = |lo: f64, hi: f64, f0: f64, f1: f64| {
        if hi - lo > f1 - f0 || lo < f0 {
            f0 - lo
        } else if hi > f1 {
            f1 - hi
        } else {
            0.0
        }
    };
    [
        axis(b[0][0], b[1][0], frame[0][0], frame[1][0]),
        axis(b[0][1], b[1][1], frame[0][1], frame[1][1]),
    ]
}

fn into_frame(f: &Footprint, frame: &Bbox) -> P2 {
    let Some(b) = f
        .texts
        .iter()
        .fold(None, |acc, b| geom::bbox_union(acc, Some(*b)))
    else {
        return [0.0, 0.0];
    };
    into_frame_box(&b, frame)
}

/// Swaps the places of two balloons (or two hole callouts) whose leaders
/// cross, while that lowers the crossings and adds no collision. Each pair is
/// tried once per arrangement it is found in, and the pass is bounded, so it
/// always ends.
fn untangle(
    out: &mut Sheet,
    placed: &mut [Option<Footprint>],
    fixed: &Index,
    renderer: &AnnotationRenderer,
    score: &dyn Fn(&Annotation, &Footprint, &Index) -> usize,
    report: &mut Arranged,
) {
    let movers: Vec<usize> = (0..out.annotations.len())
        .filter(|&k| placed[k].is_some() && leader_start(&out.annotations[k]).is_some())
        .collect();
    if movers.len() < 2 {
        return;
    }
    let mut segs: HashMap<usize, Vec<(P2, P2)>> = movers
        .iter()
        .map(|&k| {
            (
                k,
                leader_segments(&renderer.render(&out.annotations[k]).items),
            )
        })
        .collect();
    let same_kind =
        |a: &Annotation, b: &Annotation| std::mem::discriminant(a) == std::mem::discriminant(b);
    let mut rejected: Vec<(usize, usize, P2, P2)> = Vec::new();
    for _ in 0..movers.len() * movers.len() {
        let pair = movers.iter().enumerate().find_map(|(n, &i)| {
            movers[n + 1..].iter().find_map(|&j| {
                let (ai, aj) = (&out.annotations[i], &out.annotations[j]);
                let (pi, pj) = (leader_start(ai)?, leader_start(aj)?);
                let seen = rejected
                    .iter()
                    .any(|r| (r.0, r.1, r.2, r.3) == (i, j, pi, pj));
                (same_kind(ai, aj) && !seen && crossings(&segs[&i], &segs[&j]) > 0)
                    .then_some((i, j, pi, pj))
            })
        });
        let Some((i, j, pi, pj)) = pair else { break };
        let ai = shifted(&out.annotations[i], geom::sub(pj, pi));
        let aj = shifted(&out.annotations[j], geom::sub(pi, pj));
        let (ri, rj) = (renderer.render(&ai).items, renderer.render(&aj).items);
        let (si, sj) = (leader_segments(&ri), leader_segments(&rj));
        let crossed = |a: &[(P2, P2)], b: &[(P2, P2)], segs: &HashMap<usize, Vec<(P2, P2)>>| {
            crossings(a, b)
                + movers
                    .iter()
                    .filter(|&&k| k != i && k != j)
                    .map(|k| crossings(a, &segs[k]) + crossings(b, &segs[k]))
                    .sum::<usize>()
        };
        let before = crossed(&segs[&i], &segs[&j], &segs);
        let after = crossed(&si, &sj, &segs);
        // Collisions with everything else, and between the two.
        let mut others = fixed.clone();
        for (k, f) in placed.iter().enumerate() {
            if k != i && k != j {
                if let Some(f) = f {
                    others.add(f);
                }
            }
        }
        let pair_score = |bi: &Annotation, fi: &Footprint, bj: &Annotation, fj: &Footprint| {
            let mut with_i = others.clone();
            with_i.add(fi);
            score(bi, fi, &others) + score(bj, fj, &with_i)
        };
        let (fi0, fj0) = (
            placed[i].clone().unwrap_or_default(),
            placed[j].clone().unwrap_or_default(),
        );
        let (fi, fj) = (footprint(&ri, solid(&ai)), footprint(&rj, solid(&aj)));
        if after < before
            && pair_score(&ai, &fi, &aj, &fj)
                <= pair_score(&out.annotations[i], &fi0, &out.annotations[j], &fj0)
        {
            for (k, a, f, s) in [(i, ai, fi, si), (j, aj, fj, sj)] {
                let id = a.id().to_string();
                if !report.moved.contains(&id) {
                    report.moved.push(id);
                }
                out.annotations[k] = a;
                placed[k] = Some(f);
                segs.insert(k, s);
            }
        } else {
            rejected.push((i, j, pi, pj));
        }
    }
}

/// How many annotation text boxes overlap another annotation's text or a
/// view's lines: 0 on a clean sheet (used by tests and the e2e).
pub fn collisions(dl: &DisplayList, sheet: &Sheet) -> usize {
    let views: Vec<String> = sheet
        .views
        .iter()
        .flat_map(|v| [v.id.clone(), crate::render::markup_group(&v.id)])
        .collect();
    let mut index = Index::default();
    let mut texts: Vec<(usize, Bbox)> = Vec::new();
    for (gi, g) in dl.groups.iter().enumerate() {
        let items = &dl.items[g.start..g.end];
        if views.contains(&g.id) {
            index.add(&footprint(items, false));
        } else if g.id != "frame" {
            for b in footprint(items, false).texts {
                texts.push((gi, b));
            }
        }
    }
    let mut n = 0;
    for (i, (gi, b)) in texts.iter().enumerate() {
        let shrunk = grow(b, -MARGIN);
        if index.hits(&shrunk) > 0
            || texts[i + 1..]
                .iter()
                .any(|(gj, c)| gj != gi && overlap(&shrunk, &grow(c, -MARGIN)))
        {
            n += 1;
        }
    }
    n
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::mock::MockProvider;
    use crate::projection::compute_sheet_geometry;

    fn sheet_with(anns: Vec<Annotation>) -> (Drawing, HashMap<String, ViewGeometry>) {
        let mut sheet = Sheet::new("s", SheetSize::A3, Projection::FirstAngle);
        sheet.views.push(View::new(
            "front",
            ViewKind::Base {
                source: SourceRef::default(),
                orientation: Orientation::Top,
            },
            [150.0, 170.0],
            1.0,
        ));
        sheet.annotations = anns;
        let p = MockProvider::cuboid([80.0, 50.0, 10.0]).with_hole(40.0, 25.0, 8.0);
        let g = compute_sheet_geometry(&sheet, &p).unwrap();
        (
            Drawing {
                sheets: vec![sheet],
                ..Drawing::default()
            },
            g,
        )
    }

    fn note(id: &str, at: P2, text: &str) -> Annotation {
        Annotation::Note(Note {
            id: id.into(),
            text: text.into(),
            position: at,
            leader: None,
            height: None,
            attach: None,
        })
    }

    #[test]
    fn overlapping_notes_and_a_note_on_the_part_are_pulled_apart() {
        // Two notes on top of each other above the part, and one across the part's outline.
        let (d, g) = sheet_with(vec![
            note("a", [150.0, 215.0], "BREAK SHARP EDGES"),
            note("b", [152.0, 214.0], "DEBURR ALL HOLES"),
            note("c", [100.0, 172.0], "ANODISE BLACK"),
        ]);
        let props = PropertyMap::new();
        let before = render_sheet(&d, "s", &g, &props).unwrap();
        assert!(collisions(&before, &d.sheets[0]) >= 2);
        let (after, rep) = arrange(&d, "s", &g, &props, None).unwrap();
        let dl = render_sheet(&after, "s", &g, &props).unwrap();
        assert_eq!(collisions(&dl, &after.sheets[0]), 0, "{rep:?}");
        // The first note was already clear and stays exactly where it was.
        assert_eq!(after.sheets[0].annotations[0], d.sheets[0].annotations[0]);
        assert_eq!(rep.moved, vec!["b".to_string(), "c".to_string()]);
        assert!(rep.crowded.is_empty());
        // Deterministic: the same input gives the same sheet.
        let (again, _) = arrange(&d, "s", &g, &props, None).unwrap();
        assert_eq!(again, after);
        // A clean sheet is a fixed point.
        let (twice, rep2) = arrange(&after, "s", &g, &props, None).unwrap();
        assert_eq!(twice, after);
        assert!(rep2.moved.is_empty());
    }

    fn balloon(id: &str, item: &str, at: P2, corner: P2) -> Annotation {
        Annotation::Balloon(Balloon {
            id: id.into(),
            item: item.into(),
            position: at,
            attach: GeomRef {
                view: "front".into(),
                target: GeomTarget::Point(corner),
            },
        })
    }

    fn leaders(d: &Drawing, g: &HashMap<String, ViewGeometry>) -> Vec<Vec<(P2, P2)>> {
        let sheet = &d.sheets[0];
        let props = PropertyMap::new();
        let r = AnnotationRenderer::new(d, sheet, g, &props);
        sheet
            .annotations
            .iter()
            .map(|a| leader_segments(&r.render(a).items))
            .collect()
    }

    #[test]
    fn segments_cross_only_inside_both() {
        assert!(segments_cross(
            [0.0, 0.0],
            [2.0, 2.0],
            [0.0, 2.0],
            [2.0, 0.0]
        ));
        // Sharing an end (two balloons on one point) is not a crossing.
        assert!(!segments_cross(
            [0.0, 0.0],
            [2.0, 2.0],
            [2.0, 2.0],
            [4.0, 0.0]
        ));
        assert!(!segments_cross(
            [0.0, 0.0],
            [1.0, 1.0],
            [0.0, 2.0],
            [0.5, 1.6]
        ));
        assert!(!segments_cross(
            [0.0, 0.0],
            [4.0, 0.0],
            [1.0, 0.0],
            [3.0, 0.0]
        ));
        let frame = [[10.0, 10.0], [400.0, 287.0]];
        assert_eq!(
            into_frame_box(&[[420.0, 100.0], [430.0, 110.0]], &frame),
            [-30.0, 0.0]
        );
        assert_eq!(
            into_frame_box(&[[0.0, 300.0], [5.0, 305.0]], &frame),
            [10.0, -18.0]
        );
        assert_eq!(
            into_frame_box(&[[50.0, 50.0], [60.0, 60.0]], &frame),
            [0.0, 0.0]
        );
    }

    #[test]
    fn a_balloon_past_the_border_comes_back_inside_the_frame() {
        // Far right of an A3 sheet (420 mm wide), beyond the search's reach.
        let (d, g) = sheet_with(vec![balloon("b1", "1", [560.0, 230.0], [40.0, 25.0])]);
        let props = PropertyMap::new();
        let (after, rep) = arrange(&d, "s", &g, &props, None).unwrap();
        assert_eq!(rep.moved, vec!["b1".to_string()]);
        let frame = drawing_frame_rect(&after.sheets[0], after.standard);
        let Annotation::Balloon(b) = &after.sheets[0].annotations[0] else {
            unreachable!()
        };
        assert!(
            b.position[0] < frame[1][0] - 3.0 && b.position[1] < frame[1][1] - 3.0,
            "{:?} in {frame:?}",
            b.position
        );
        // Its leader still ends on the corner it points at.
        let l = &leaders(&after, &g)[0];
        assert_eq!(l.len(), 1);
        assert!(geom::dist(l[0].1, [190.0, 195.0]) < 1e-9, "{l:?}");
    }

    #[test]
    fn crossing_balloon_leaders_swap_places_and_clear_ones_stay() {
        // Above the part: balloon 1 on its top-left corner sits right, balloon 2 on its top-right corner sits left.
        let (d, g) = sheet_with(vec![
            balloon("b1", "1", [215.0, 230.0], [-40.0, 25.0]),
            balloon("b2", "2", [85.0, 230.0], [40.0, 25.0]),
            balloon("b3", "3", [260.0, 150.0], [40.0, -25.0]),
        ]);
        let before = leaders(&d, &g);
        assert_eq!(crossings(&before[0], &before[1]), 1);
        let props = PropertyMap::new();
        let (after, rep) = arrange(&d, "s", &g, &props, None).unwrap();
        let l = leaders(&after, &g);
        for i in 0..l.len() {
            for j in i + 1..l.len() {
                assert_eq!(crossings(&l[i], &l[j]), 0, "{i} and {j}: {rep:?}");
            }
        }
        let pos = |i: usize| match &after.sheets[0].annotations[i] {
            Annotation::Balloon(b) => b.position,
            _ => unreachable!(),
        };
        // Swapped: each now sits on its own corner's side; the attachments are unchanged.
        assert_eq!(pos(0), [85.0, 230.0]);
        assert_eq!(pos(1), [215.0, 230.0]);
        assert_eq!(pos(2), [260.0, 150.0], "b3 was clear and stays");
        assert_eq!(rep.moved, vec!["b1".to_string(), "b2".to_string()]);
        assert!(rep.crowded.is_empty(), "{rep:?}");
        let dl = render_sheet(&after, "s", &g, &props).unwrap();
        assert_eq!(collisions(&dl, &after.sheets[0]), 0);
        // A tidy sheet is a fixed point.
        let (twice, rep2) = arrange(&after, "s", &g, &props, None).unwrap();
        assert_eq!(twice, after);
        assert!(rep2.moved.is_empty());
    }

    #[test]
    fn a_horizontal_dimension_steps_out_across_its_line_and_others_stay() {
        let dim = |id: &str, y: f64| {
            Annotation::Dimension(Dimension {
                id: id.into(),
                kind: DimKind::Linear {
                    orientation: LinearOrientation::Horizontal,
                },
                refs: vec![
                    GeomRef {
                        view: "front".into(),
                        target: GeomTarget::Point([-40.0, -25.0]),
                    },
                    GeomRef {
                        view: "front".into(),
                        target: GeomTarget::Point([40.0, -25.0]),
                    },
                ],
                text_position: [150.0, y],
                override_text: None,
                tolerance: Tolerance::None,
                precision: None,
                prefix: String::new(),
                suffix: String::new(),
            })
        };
        // Two identical width dimensions at the same height, below the part.
        let (d, g) = sheet_with(vec![dim("w1", 135.0), dim("w2", 135.0)]);
        let props = PropertyMap::new();
        let (after, rep) = arrange(&d, "s", &g, &props, Some(&["w2".to_string()])).unwrap();
        assert_eq!(rep.moved, vec!["w2".to_string()]);
        let pos = |i: usize| match &after.sheets[0].annotations[i] {
            Annotation::Dimension(d) => d.text_position,
            _ => unreachable!(),
        };
        assert_eq!(pos(0), [150.0, 135.0], "w1 may not move");
        // w2 moved straight down, away from the part (whose bottom edge is at y = 145).
        assert!(
            pos(1)[1] < 135.0 && (pos(1)[0] - 150.0).abs() < 1e-9,
            "{:?}",
            pos(1)
        );
    }

    #[test]
    fn bounded_spread_avoids_other_views_title_block_and_view_labels() {
        let mut sheet = Sheet::new("s", SheetSize::A3, Projection::ThirdAngle);
        let mut v1 = View::new(
            "v1",
            ViewKind::Base {
                source: SourceRef::default(),
                orientation: Orientation::Top,
            },
            [110.0, 170.0],
            1.0,
        );
        v1.label = Some("TOP VIEW".into());
        let v2 = View::new(
            "v2",
            ViewKind::Projected {
                parent: "v1".into(),
                direction: ProjDir::Right,
            },
            [200.0, 170.0],
            1.0,
        );
        sheet.views.extend([v1, v2]);
        let p = MockProvider::cuboid([40.0, 40.0, 10.0]).with_hole(20.0, 20.0, 8.0);
        let g = compute_sheet_geometry(&sheet, &p).unwrap();

        // Put overlapping diameter callouts and a note sitting right on v1's custom label ("TOP VIEW").
        for k in 0..4 {
            sheet.annotations.push(Annotation::Dimension(Dimension {
                id: format!("dia{k}"),
                kind: DimKind::Diameter,
                refs: vec![GeomRef {
                    view: "v1".into(),
                    target: GeomTarget::Edge("h0_top".into()),
                }],
                text_position: [132.0, 194.0],
                override_text: None,
                tolerance: Tolerance::None,
                precision: None,
                prefix: String::new(),
                suffix: String::new(),
            }));
        }
        // Note overlapping v1's "TOP VIEW" caption at y ≈ 144 (below bottom=150).
        sheet.annotations.push(Annotation::Note(Note {
            id: "on_caption".into(),
            text: "NOTE".into(),
            position: [105.0, 144.0],
            leader: None,
            height: None,
            attach: Some(Attach {
                view: "v1".into(),
                target: GeomTarget::Point([0.0, -20.0]),
                offset: [-5.0, -6.0],
            }),
        }));
        let d = Drawing {
            sheets: vec![sheet],
            ..Drawing::default()
        };
        let props = PropertyMap::new();
        let (after, _) = arrange(&d, "s", &g, &props, None).unwrap();
        let dl = render_sheet(&after, "s", &g, &props).unwrap();

        let frame = drawing_frame_rect(&after.sheets[0], after.standard);
        let tb = title_block_size(&after.sheets[0], after.standard);
        let tb_box = [
            [frame[1][0] - tb[0], frame[0][1]],
            [frame[1][0], frame[0][1] + tb[1]],
        ];
        let v1_b = g["v1"].bounds();
        let v1_box = [
            after.sheets[0].view("v1").unwrap().to_sheet(v1_b[0]),
            after.sheets[0].view("v1").unwrap().to_sheet(v1_b[1]),
        ];
        let v2_b = g["v2"].bounds();
        let v2_box = [
            after.sheets[0].view("v2").unwrap().to_sheet(v2_b[0]),
            after.sheets[0].view("v2").unwrap().to_sheet(v2_b[1]),
        ];

        // Check every annotation stays bounded near v1, clear of v2 and clear of the title block.
        for grp in &dl.groups {
            if grp.id == "frame" || grp.id == "v1" || grp.id == "v2" || grp.id.ends_with(":cut") {
                continue;
            }
            let fp = footprint(&dl.items[grp.start..grp.end], false);
            for b in &fp.texts {
                let shrunk = grow(b, -MARGIN);
                assert!(
                    !overlap(&shrunk, &v2_box),
                    "{} collided with v2: {shrunk:?} vs {v2_box:?}",
                    grp.id
                );
                assert!(
                    !overlap(&shrunk, &tb_box),
                    "{} collided with title block: {shrunk:?}",
                    grp.id
                );
                assert!(
                    box_gap(&shrunk, &v1_box) <= 55.0,
                    "{} spread too far from v1: gap={}",
                    grp.id,
                    box_gap(&shrunk, &v1_box)
                );
            }
        }
        // The note that started on v1's custom label moved clear of v1's caption.
        assert_eq!(collisions(&dl, &after.sheets[0]), 0);
    }
}
