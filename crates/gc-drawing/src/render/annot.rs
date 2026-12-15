//! Non-dimension annotations.

use super::draw::*;
use super::{dims, gdt, Ctx, Feat};
use crate::display::{Anchor, DisplayList, LineStyle};
use crate::font::text_width;
use crate::format::{fmt_value, substitute_fields};
use crate::geom::*;
use crate::model::*;

pub(super) fn draw(dl: &mut DisplayList, ctx: &Ctx, a: &Annotation) {
    match a {
        Annotation::Dimension(d) => dims::draw(dl, ctx, d),
        Annotation::Note(n) => match attached_note(dl, ctx, n) {
            Some(n) => note(dl, ctx, &n),
            None => note(dl, ctx, n),
        },
        Annotation::Gdt(g) => match attached_gdt(dl, ctx, g) {
            Some(g) => gdt::draw(dl, &g, &ctx.fmt(None), ctx.h),
            None => gdt::draw(dl, g, &ctx.fmt(None), ctx.h),
        },
        Annotation::Datum(d) => datum(dl, ctx, d),
        Annotation::DatumTarget(d) => datum_target(dl, ctx, d),
        Annotation::SurfaceFinish(s) => surface_finish(dl, ctx, s),
        Annotation::Balloon(b) => balloon(dl, ctx, b),
        Annotation::CenterMark(c) => center_mark(dl, ctx, c),
        Annotation::Centerline(c) => centerline(dl, ctx, c),
        Annotation::HoleCallout(h) => hole_callout(dl, ctx, h),
        Annotation::BomTable(b) => bom(dl, ctx, b),
        Annotation::WeldSymbol(w) => weld(dl, ctx, w),
        Annotation::BoltCircle(b) => bolt_circle(dl, ctx, b),
    }
}

fn unresolved(dl: &mut DisplayList, id: &str) {
    dl.warnings
        .push(format!("annotation {id}: unresolved reference"));
}

/// A note attached to a model feature, placed: the text at the feature's
/// anchor + offset, the leader ending on the feature. `None` (drawn where
/// stored, with a warning) when the feature is gone.
fn attached_note(dl: &mut DisplayList, ctx: &Ctx, n: &Note) -> Option<Note> {
    let a = n.attach.as_ref()?;
    let Some((at, f)) = ctx.place(a) else {
        unresolved(dl, &n.id);
        return None;
    };
    let mut n = n.clone();
    n.position = at;
    n.leader = Some(vec![f.landing(at)]);
    Some(n)
}

/// A feature control frame attached to a model feature (see
/// [`attached_note`]). The leader leaves the frame's near end, as ISO 1101
/// and ASME Y14.5 draw it.
fn attached_gdt(dl: &mut DisplayList, ctx: &Ctx, g: &Gdt) -> Option<Gdt> {
    let a = g.attach.as_ref()?;
    let Some((at, f)) = ctx.place(a) else {
        unresolved(dl, &g.id);
        return None;
    };
    let mut g = g.clone();
    g.position = at;
    // Aim from the middle of the first row so the tip is the nearest point.
    let row_mid = [at[0], at[1] - ctx.h];
    let tip = f.landing(row_mid);
    g.leader = Some(vec![tip]);
    Some(g)
}

fn note(dl: &mut DisplayList, ctx: &Ctx, n: &Note) {
    let h = n.height.unwrap_or(ctx.h);
    let body = substitute_fields(&n.text, &ctx.sheet.title_block, ctx.props);
    let step = h * 1.6;
    for (i, l) in body.lines().enumerate() {
        text(
            dl,
            [n.position[0], n.position[1] - h - step * i as f64],
            h,
            0.0,
            Anchor::BottomLeft,
            l,
        );
    }
    if let Some(pts) = &n.leader {
        if !pts.is_empty() {
            let w = body.lines().map(|l| text_width(l, h)).fold(0.0, f64::max);
            let y = n.position[1] - h / 2.0;
            let start = if pts[0][0] > n.position[0] + w {
                [n.position[0] + w + 1.0, y]
            } else {
                [n.position[0] - 1.0, y]
            };
            let mut all = vec![start];
            all.extend(pts.iter().copied());
            leader(dl, &all, h);
        }
    }
}

fn datum(dl: &mut DisplayList, ctx: &Ctx, d: &Datum) {
    let Some(f) = ctx.resolve(&d.attach) else {
        return unresolved(dl, &d.id);
    };
    let h = ctx.h;
    let label = d.letter.trim();
    let half_h = h;
    let half_w = ((text_width(label, h) + h) / 2.0).max(half_h);
    let (c, target) = match d.offset {
        Some(o) => {
            let c = add(f.anchor(), o);
            (c, f.landing(c))
        }
        None => (d.position, f.leader_point(d.position)),
    };
    rect(
        dl,
        [c[0] - half_w, c[1] - half_h],
        [c[0] + half_w, c[1] + half_h],
        LineStyle::Dimension,
    );
    text(dl, c, h, 0.0, Anchor::MiddleCenter, label.to_string());
    // Leader leaves the box side facing the feature.
    let v = sub(target, c);
    let exit = if v[0].abs() * half_h > v[1].abs() * half_w {
        [c[0] + half_w * v[0].signum(), c[1]]
    } else {
        [c[0], c[1] + half_h * v[1].signum()]
    };
    let u = norm_or(sub(exit, target), [0.0, 1.0]);
    let th = h * 0.9;
    let apex = add(target, mul(u, th));
    line(dl, exit, apex, LineStyle::Dimension);
    let w = mul(perp(u), th * 0.6);
    dl.push(crate::display::Item::FilledPolygon {
        pts: vec![add(target, w), sub(target, w), apex],
        style: LineStyle::Dimension,
    });
}

fn datum_target(dl: &mut DisplayList, ctx: &Ctx, d: &DatumTarget) {
    let Some(f) = ctx.resolve(&d.attach) else {
        return unresolved(dl, &d.id);
    };
    let h = ctx.h;
    let c = d.position;
    let r = (h * 1.8).max(text_width(&d.label, h * 0.8) / 2.0 + 1.0);
    circle(dl, c, r, LineStyle::Dimension);
    line(dl, [c[0] - r, c[1]], [c[0] + r, c[1]], LineStyle::Dimension);
    text(
        dl,
        [c[0], c[1] - r / 2.0],
        h * 0.8,
        0.0,
        Anchor::MiddleCenter,
        d.label.clone(),
    );
    if let Some(s) = &d.size {
        text(
            dl,
            [c[0], c[1] + r / 2.0],
            h * 0.7,
            0.0,
            Anchor::MiddleCenter,
            s.clone(),
        );
    }
    let p = f.leader_point(c);
    let u = norm_or(sub(p, c), [1.0, 0.0]);
    line(dl, add(c, mul(u, r)), p, LineStyle::Dimension);
    // Target point: an X.
    let k = h * 0.6;
    line(
        dl,
        [p[0] - k, p[1] - k],
        [p[0] + k, p[1] + k],
        LineStyle::Visible,
    );
    line(
        dl,
        [p[0] - k, p[1] + k],
        [p[0] + k, p[1] - k],
        LineStyle::Visible,
    );
}

/// ISO 21920-1 / ASME Y14.36 surface texture symbol with its tip at
/// `position`.
fn surface_finish(dl: &mut DisplayList, ctx: &Ctx, s: &SurfaceFinish) {
    let h = ctx.h;
    let tip = s.position;
    let h1 = 1.4 * h;
    let h2 = 3.0 * h;
    let k = 1.0 / 3f64.sqrt(); // run per rise of a 60° leg
    let short = add(tip, [-h1 * k, h1]);
    let long = add(tip, [h2 * k, h2]);
    poly(dl, vec![short, tip, long], false, LineStyle::Dimension);
    match s.process {
        FinishProcess::Required => {
            line(dl, short, add(tip, [h1 * k, h1]), LineStyle::Dimension);
        }
        FinishProcess::Prohibited => {
            circle(
                dl,
                add(tip, [0.0, h1 * 0.62]),
                h1 * 0.36,
                LineStyle::Dimension,
            );
        }
        FinishProcess::Optional => {}
    }
    if let Some(ra) = s.ra {
        let f = ctx.fmt(Some(3));
        let req = format!("Ra {}", fmt_value(ra, &f));
        let tx = (h2 - 1.3 * h) * k + h * 0.6;
        let tw = text_width(&req, h);
        line(
            dl,
            long,
            [tip[0] + tx + tw + h * 0.3, long[1]],
            LineStyle::Dimension,
        );
        text(
            dl,
            [tip[0] + tx, long[1] - h * 0.4],
            h,
            0.0,
            Anchor::TopLeft,
            req,
        );
    }
    if let Some(lay) = &s.lay {
        text(
            dl,
            [tip[0] + h1 * k + h * 0.5, tip[1] + h * 0.2],
            h,
            0.0,
            Anchor::BottomLeft,
            lay.clone(),
        );
    }
    if let Some(a) = &s.attach {
        match ctx.resolve(a) {
            Some(f) => {
                let p = f.leader_point(tip);
                if dist(p, tip) > 0.5 {
                    leader(dl, &[tip, p], h);
                }
            }
            None => unresolved(dl, &s.id),
        }
    }
}

fn balloon(dl: &mut DisplayList, ctx: &Ctx, b: &Balloon) {
    let Some(f) = ctx.resolve(&b.attach) else {
        return unresolved(dl, &b.id);
    };
    let h = ctx.h;
    let c = b.position;
    let r = (h * 1.6).max(text_width(&b.item, h) / 2.0 + 1.0);
    circle(dl, c, r, LineStyle::Dimension);
    text(dl, c, h, 0.0, Anchor::MiddleCenter, b.item.clone());
    let p = match &f {
        Feat::Circle(..) => f.leader_point(c),
        _ => f.anchor(),
    };
    let u = norm_or(sub(p, c), [1.0, -1.0]);
    if dist(p, c) > r {
        line(dl, add(c, mul(u, r)), p, LineStyle::Dimension);
        filled_dot(dl, p, 0.6);
    }
}

fn center_mark(dl: &mut DisplayList, ctx: &Ctx, cm: &CenterMark) {
    let Some(Feat::Circle(c, r)) =
        ctx.resolve_target(&cm.view, &GeomTarget::Edge(cm.circle.clone()))
    else {
        return unresolved(dl, &cm.id);
    };
    let cross = 1.5;
    let gap = 1.0;
    let over = 3.0;
    for d in [[1.0, 0.0], [0.0, 1.0], [-1.0, 0.0], [0.0, -1.0]] {
        line(dl, c, add(c, mul(d, cross)), LineStyle::Dimension);
        if r + over > cross + gap + 0.5 {
            line(
                dl,
                add(c, mul(d, cross + gap)),
                add(c, mul(d, r + over)),
                LineStyle::Dimension,
            );
        }
    }
}

/// The pitch circle as a chain line through the hole centres, and a radial
/// chain line across each hole reaching past its rim.
fn bolt_circle(dl: &mut DisplayList, ctx: &Ctx, b: &BoltCircle) {
    let Some(v) = ctx.view(&b.view) else {
        return unresolved(dl, &b.id);
    };
    if b.holes.is_empty() {
        return unresolved(dl, &b.id);
    }
    let s = v.effective_scale();
    let c = v.to_sheet(b.center);
    let pitch = b.holes.iter().map(|h| dist(*h, b.center)).sum::<f64>() / b.holes.len() as f64;
    let r = pitch * s;
    if r < 1e-6 {
        return unresolved(dl, &b.id);
    }
    dl.push(crate::display::Item::Circle {
        center: c,
        radius: r,
        style: LineStyle::Center,
    });
    let over = 3.0;
    let circles = ctx
        .geoms
        .get(&b.view)
        .map(|g| g.circles.as_slice())
        .unwrap_or(&[]);
    for h in &b.holes {
        // The hole's largest rim at that centre (a counterbore reaches furthest).
        let hr = circles
            .iter()
            .filter(|(_, cc, _)| dist(*cc, *h) < 1e-3)
            .map(|(_, _, rr)| *rr)
            .fold(1.0f64, f64::max)
            * s;
        let u = norm_or(sub(v.to_sheet(*h), c), DIAG);
        line(
            dl,
            add(c, mul(u, (r - hr - over).max(0.0))),
            add(c, mul(u, r + hr + over)),
            LineStyle::Center,
        );
    }
}

fn centerline(dl: &mut DisplayList, ctx: &Ctx, cl: &Centerline) {
    let (Some(fa), Some(fb)) = (
        ctx.resolve_target(&cl.view, &cl.a),
        ctx.resolve_target(&cl.view, &cl.b),
    ) else {
        return unresolved(dl, &cl.id);
    };
    let (p, q) = match (&fa, &fb) {
        (Feat::Segment(a1, b1), Feat::Segment(a2, b2)) => {
            // Mid-line between two edges; pair up the nearer ends.
            let (a2, b2) = if dist(*a1, *a2) + dist(*b1, *b2) <= dist(*a1, *b2) + dist(*b1, *a2) {
                (*a2, *b2)
            } else {
                (*b2, *a2)
            };
            (mid(*a1, a2), mid(*b1, b2))
        }
        _ => (fa.anchor(), fb.anchor()),
    };
    let u = norm_or(sub(q, p), [1.0, 0.0]);
    let over = 3.0;
    line(
        dl,
        sub(p, mul(u, over)),
        add(q, mul(u, over)),
        LineStyle::Center,
    );
}

/// Callout lines for a hole: gc-core's one formatter (`standards::callout_lines`)
/// in the sheet's standard.
pub fn hole_callout_lines(spec: &HoleSpec, count: u32, standard: Standard) -> Vec<String> {
    let style = match standard {
        Standard::Iso => gc_core::standards::CalloutStyle::Iso,
        Standard::Ansi => gc_core::standards::CalloutStyle::Asme,
    };
    gc_core::standards::callout_lines(spec, count, style)
}

fn hole_callout(dl: &mut DisplayList, ctx: &Ctx, hc: &HoleCallout) {
    let h = ctx.h;
    let lines = hole_callout_lines(&hc.hole, hc.count, ctx.standard());
    let w = lines.iter().map(|l| text_width(l, h)).fold(0.0, f64::max);
    let p = hc.position;
    let target = hc
        .edge
        .as_ref()
        .and_then(|e| ctx.resolve_target(&hc.view, &GeomTarget::Edge(e.clone())));
    let tip = target.as_ref().map(|f| f.leader_point(p));
    let left_to_right = tip.is_none_or(|t| t[0] <= p[0]);
    let x_text = if left_to_right {
        p[0] + 1.0
    } else {
        p[0] - 1.0 - w
    };
    let step = h * 1.6;
    for (i, l) in lines.iter().enumerate() {
        text(
            dl,
            [x_text, p[1] + h * 0.4 - step * i as f64],
            h,
            0.0,
            Anchor::BottomLeft,
            l.clone(),
        );
    }
    let shoulder_end = if left_to_right {
        p[0] + w + 2.0
    } else {
        p[0] - w - 2.0
    };
    line(dl, p, [shoulder_end, p[1]], LineStyle::Dimension);
    match tip {
        Some(t) => {
            line(dl, p, t, LineStyle::Dimension);
            arrow(dl, t, sub(t, p), h);
        }
        None if hc.edge.is_some() => unresolved(dl, &hc.id),
        None => {}
    }
}

fn bom(dl: &mut DisplayList, ctx: &Ctx, b: &BomTable) {
    let h = ctx.h * 0.8;
    let rh = h * 2.2;
    let widths: Vec<f64> = b.columns.iter().map(|c| c.width).collect();
    let w: f64 = widths.iter().sum();
    let total_h = rh * (b.rows.len() + 1) as f64;
    let [x, y] = b.position;
    let top_left = match b.anchor {
        Corner::TopLeft => [x, y],
        Corner::TopRight => [x - w, y],
        Corner::BottomLeft => [x, y + total_h],
        Corner::BottomRight => [x - w, y + total_h],
    };
    let mut rows = vec![b
        .columns
        .iter()
        .map(|c| c.header.clone())
        .collect::<Vec<_>>()];
    rows.extend(b.rows.iter().cloned());
    table(dl, top_left, &widths, &rows, rh, h);
    // Heavier line under the header.
    line(
        dl,
        [top_left[0], top_left[1] - rh],
        [top_left[0] + w, top_left[1] - rh],
        LineStyle::Visible,
    );
}

/// Basic weld symbol: arrow, reference line and one weld symbol below
/// (arrow side) or above (other side) the reference line.
fn weld(dl: &mut DisplayList, ctx: &Ctx, w: &WeldSymbol) {
    let h = ctx.h;
    let p = w.position;
    let ref_len = 8.0 * h;
    let dir = if w.arrow[0] <= p[0] { 1.0 } else { -1.0 };
    let end = [p[0] + dir * ref_len, p[1]];
    leader(dl, &[p, w.arrow], h);
    line(dl, p, end, LineStyle::Dimension);
    let side = if w.other_side { 1.0 } else { -1.0 };
    let sx = p[0] + dir * ref_len * 0.4;
    let s = h * 1.2;
    let pts = match w.weld {
        WeldKind::Fillet => vec![[sx, p[1]], [sx, p[1] + side * s], [sx + s, p[1]]],
        WeldKind::SquareGroove => {
            line(dl, [sx, p[1]], [sx, p[1] + side * s], LineStyle::Dimension);
            vec![[sx + s * 0.6, p[1]], [sx + s * 0.6, p[1] + side * s]]
        }
        WeldKind::VGroove => vec![
            [sx - s * 0.6, p[1] + side * s],
            [sx, p[1]],
            [sx + s * 0.6, p[1] + side * s],
        ],
        WeldKind::BevelGroove => vec![
            [sx, p[1] + side * s],
            [sx, p[1]],
            [sx + s * 0.8, p[1] + side * s],
        ],
    };
    poly(dl, pts, false, LineStyle::Dimension);
    let ty = if side > 0.0 {
        p[1] + s * 0.5
    } else {
        p[1] - s * 0.5
    };
    if let Some(sz) = &w.size {
        text(dl, [sx - 1.0, ty], h, 0.0, Anchor::MiddleRight, sz.clone());
    }
    if let Some(l) = &w.length {
        text(
            dl,
            [sx + s + 1.0, ty],
            h,
            0.0,
            Anchor::MiddleLeft,
            l.clone(),
        );
    }
    if w.all_around {
        circle(dl, p, h * 0.5, LineStyle::Dimension);
    }
    if w.field_weld {
        let top = [p[0], p[1] + 2.5 * h];
        line(dl, p, top, LineStyle::Dimension);
        dl.push(crate::display::Item::FilledPolygon {
            pts: vec![
                top,
                [top[0] + dir * h * 1.2, top[1] - h * 0.4],
                [top[0], top[1] - h * 0.8],
            ],
            style: LineStyle::Dimension,
        });
    }
}
