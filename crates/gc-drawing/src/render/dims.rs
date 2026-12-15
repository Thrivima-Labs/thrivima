//! Dimensions (ISO 129-1 / ASME Y14.5 presentation): values are measured
//! from the referenced view geometry and divided by the view scale, so the
//! text always shows true model size.

use super::draw::*;
use super::{Ctx, Feat};
use crate::display::{DisplayList, Item, LineStyle};
use crate::format::{dim_text, fmt_value, DimText, NumFmt};
use crate::geom::*;
use crate::model::*;

type R = std::result::Result<(), String>;

pub(super) fn draw(dl: &mut DisplayList, ctx: &Ctx, d: &Dimension) {
    let feats: Vec<Feat> = d.refs.iter().filter_map(|r| ctx.resolve(r)).collect();
    if feats.len() != d.refs.len() || feats.is_empty() {
        dl.warnings
            .push(format!("dimension {}: unresolved reference", d.id));
        return;
    }
    let scale = ctx.scale_of(&d.refs[0].view);
    let f = ctx.fmt(d.precision);
    let res = match &d.kind {
        DimKind::Linear { orientation } => linear(dl, ctx, d, &feats, *orientation, scale, &f),
        DimKind::Diameter => radial(dl, ctx, d, &feats, true, scale, &f),
        DimKind::Radius => radial(dl, ctx, d, &feats, false, scale, &f),
        DimKind::Angle => angle(dl, ctx, d, &feats),
        DimKind::Ordinate { origin, vertical } => {
            ordinate(dl, ctx, d, &feats, origin, *vertical, scale, &f)
        }
        DimKind::ArcLength => arc_length(dl, ctx, d, &feats, scale, &f),
        DimKind::Chamfer => chamfer(dl, ctx, d, &feats, scale, &f),
    };
    if let Err(msg) = res {
        dl.warnings.push(format!("dimension {}: {msg}", d.id));
    }
}

/// `value_mm` is in model mm (angles: degrees, pass `convert = false`).
fn build_text(d: &Dimension, value_mm: f64, symbol: &str, f: &NumFmt, convert: bool) -> DimText {
    let value = if convert {
        f.convert(value_mm)
    } else {
        value_mm
    };
    let num = format!("{symbol}{}", fmt_value(value, f));
    let body = match &d.override_text {
        // "⌀<> h8" on a diameter already carries the sign: writing it twice
        // printed "⌀⌀12 h8".
        Some(o) if !symbol.is_empty() && o.contains(&format!("{symbol}<>")) => {
            o.replace("<>", &fmt_value(value, f))
        }
        Some(o) => o.replace("<>", &num),
        None => num,
    };
    let tol_f = if convert {
        *f
    } else {
        NumFmt {
            units: Units::Mm,
            ..*f
        }
    };
    dim_text(
        &format!("{}{}{}", d.prefix, body, d.suffix),
        value,
        &d.tolerance,
        &tol_f,
    )
}

/// Text angle normalised to (-90°, 90°] so it reads from the bottom or the
/// right (ISO 129-1 method 1).
fn readable(a: f64) -> f64 {
    let mut a = a;
    while a > 90.0 + 1e-9 {
        a -= 180.0;
    }
    while a <= -90.0 + 1e-9 {
        a += 180.0;
    }
    a
}

fn ext_gap(ctx: &Ctx) -> (f64, f64) {
    match ctx.standard() {
        Standard::Iso => (1.0, 2.0),
        Standard::Ansi => (1.5, 3.0),
    }
}

#[allow(clippy::too_many_arguments)]
fn linear(
    dl: &mut DisplayList,
    ctx: &Ctx,
    d: &Dimension,
    feats: &[Feat],
    o: LinearOrientation,
    scale: f64,
    f: &NumFmt,
) -> R {
    let t = d.text_position;
    let (mut p1, mut p2) = match feats {
        [Feat::Segment(a, b)] => (*a, *b),
        [Feat::Curve(pts)] => (pts[0], pts[pts.len() - 1]),
        [Feat::Circle(c, r)] => match o {
            LinearOrientation::Vertical => ([c[0], c[1] - r], [c[0], c[1] + r]),
            _ => ([c[0] - r, c[1]], [c[0] + r, c[1]]),
        },
        [Feat::Point(_)] => return Err("linear dimension needs two points or an edge".into()),
        [Feat::Lines(..)] => {
            return Err(
                "this face shows as several lines here: dimension between two features".into(),
            )
        }
        [Feat::Segment(a1, b1), Feat::Segment(a2, b2)]
            if o == LinearOrientation::Aligned
                && cross(
                    norm_or(sub(*b1, *a1), [1.0, 0.0]),
                    norm_or(sub(*b2, *a2), [1.0, 0.0]),
                )
                .abs()
                    // Projected edges are parallel only to the HLR's
                    // accuracy: at 1e-6 slanted walls fell through to the
                    // midpoint-to-midpoint case and read 3.17 for 3.
                    < 2e-3 =>
        {
            // Distance between parallel edges.
            let m = mid(*a1, *b1);
            let e = norm_or(sub(*b2, *a2), [1.0, 0.0]);
            let foot = add(*a2, mul(e, dot(sub(m, *a2), e)));
            (m, foot)
        }
        [f1, f2, ..] => (f1.anchor(), f2.anchor()),
        [] => return Err("no references".into()),
    };
    let dir = match o {
        LinearOrientation::Horizontal => [1.0, 0.0],
        LinearOrientation::Vertical => [0.0, 1.0],
        LinearOrientation::Aligned => {
            let v = sub(p2, p1);
            if len(v) < 1e-9 {
                return Err("coincident points".into());
            }
            mul(v, 1.0 / len(v))
        }
    };
    let n = perp(dir);
    // Extension lines start at the edge end nearest the dimension line.
    if feats.len() >= 2 {
        for (i, f) in feats.iter().take(2).enumerate() {
            if let Feat::Segment(a, b) = f {
                if dot(sub(*b, *a), dir).abs() < 1e-6 * dist(*a, *b).max(1.0) {
                    let near = if dot(sub(t, *a), n).abs() <= dot(sub(t, *b), n).abs() {
                        *a
                    } else {
                        *b
                    };
                    if i == 0 {
                        p1 = near;
                    } else {
                        p2 = near;
                    }
                }
            }
        }
    }
    // Across a break the value is the unbroken distance.
    let view = &d.refs[0].view;
    let same_view = d.refs.iter().all(|r| &r.view == view);
    let (q1, q2) = if same_view {
        (ctx.unbreak(view, p1), ctx.unbreak(view, p2))
    } else {
        (p1, p2)
    };
    let value = dot(sub(q2, q1), dir).abs() / scale;
    let txt = build_text(d, value, "", f, true);
    linear_graphics(dl, ctx, p1, p2, dir, t, &txt);
    Ok(())
}

/// Extension lines, dimension line, arrows and text of a linear dimension
/// measuring p1–p2 along `dir`, with the dimension line through `t`.
fn linear_graphics(dl: &mut DisplayList, ctx: &Ctx, p1: P2, p2: P2, dir: P2, t: P2, txt: &DimText) {
    let h = ctx.h;
    let (gap, ext) = ext_gap(ctx);
    let n = perp(dir);
    let f1 = add(p1, mul(n, dot(sub(t, p1), n)));
    let f2 = add(p2, mul(n, dot(sub(t, p2), n)));
    for (p, fp) in [(p1, f1), (p2, f2)] {
        let v = sub(fp, p);
        let l = len(v);
        if l > gap {
            let u = mul(v, 1.0 / l);
            line(
                dl,
                add(p, mul(u, gap)),
                add(fp, mul(u, ext)),
                LineStyle::Dimension,
            );
        }
    }
    let s1 = dot(sub(f1, t), dir);
    let s2 = dot(sub(f2, t), dir);
    let (lo, hi) = (s1.min(s2), s1.max(s2));
    let a = arrow_len(h);
    let tw = dim_text_width(txt, h);
    let ansi = ctx.standard() == Standard::Ansi;
    let inside_need = 2.0 * a + 1.0 + if ansi { tw + 2.0 } else { 0.0 };
    let outside = hi - lo < inside_need;
    let at = |s: f64| add(t, mul(dir, s));
    let (mut l0, mut l1) = if outside {
        (lo - a - 3.0, hi + a + 3.0)
    } else {
        (lo, hi)
    };
    if ansi {
        let half = dir[0].abs() * (tw / 2.0 + 1.0) + dir[1].abs() * (h / 2.0 + 1.0);
        let (g0, g1) = (-half, half);
        if g0 > l1 {
            l1 = g0;
        }
        if g1 < l0 {
            l0 = g1;
        }
        if g0.min(l1) > l0 {
            line(dl, at(l0), at(g0.min(l1)), LineStyle::Dimension);
        }
        if l1 > g1.max(l0) {
            line(dl, at(g1.max(l0)), at(l1), LineStyle::Dimension);
        }
        dim_text_block(dl, t, 0.0, false, txt, h);
    } else {
        l0 = l0.min(-tw / 2.0);
        l1 = l1.max(tw / 2.0);
        line(dl, at(l0), at(l1), LineStyle::Dimension);
        let rot = readable(angle_deg(dir));
        let up = perp(dir_deg(rot));
        dim_text_block(dl, add(t, mul(up, h * 0.3)), rot, true, txt, h);
    }
    for (s, other) in [(s1, s2), (s2, s1)] {
        let outward = if s >= other { dir } else { mul(dir, -1.0) };
        let pointing = if outside { mul(outward, -1.0) } else { outward };
        arrow(dl, at(s), pointing, h);
    }
}

/// Leader from `elbow` to `tip` (arrow at the tip), a horizontal shoulder
/// and the text.
fn leader_with_text(
    dl: &mut DisplayList,
    ctx: &Ctx,
    tip: P2,
    elbow: P2,
    txt: &DimText,
    arrow_at_tip: bool,
) {
    let h = ctx.h;
    let side = if tip[0] <= elbow[0] { 1.0 } else { -1.0 };
    let tw = dim_text_width(txt, h);
    line(dl, elbow, tip, LineStyle::Dimension);
    if arrow_at_tip {
        arrow(dl, tip, sub(tip, elbow), h);
    }
    match ctx.standard() {
        Standard::Iso => {
            let end = [elbow[0] + side * (tw + 1.0), elbow[1]];
            line(dl, elbow, end, LineStyle::Dimension);
            dim_text_block(
                dl,
                [(elbow[0] + end[0]) / 2.0, elbow[1] + h * 0.3],
                0.0,
                true,
                txt,
                h,
            );
        }
        Standard::Ansi => {
            let end = [elbow[0] + side * 3.0, elbow[1]];
            line(dl, elbow, end, LineStyle::Dimension);
            dim_text_block(
                dl,
                [end[0] + side * (tw / 2.0 + 1.0), end[1]],
                0.0,
                false,
                txt,
                h,
            );
        }
    }
}

fn circle_of(feats: &[Feat]) -> Option<(P2, f64)> {
    // A pitch (bolt) circle: its centre and a point on it.
    if let [Feat::Point(c), Feat::Point(p), ..] = feats {
        let r = dist(*c, *p);
        return (r > 1e-9).then_some((*c, r));
    }
    match feats.first()? {
        Feat::Circle(c, r) => Some((*c, *r)),
        Feat::Curve(pts) if pts.len() >= 3 => {
            circle_3pt(pts[0], polyline_midpoint(pts), pts[pts.len() - 1])
        }
        _ => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn radial(
    dl: &mut DisplayList,
    ctx: &Ctx,
    d: &Dimension,
    feats: &[Feat],
    diameter: bool,
    scale: f64,
    f: &NumFmt,
) -> R {
    let (c, r) = circle_of(feats).ok_or("needs a circle or arc edge")?;
    let h = ctx.h;
    let value = if diameter { 2.0 * r } else { r } / scale;
    let txt = build_text(d, value, if diameter { "⌀" } else { "R" }, f, true);
    let t = d.text_position;
    let u = norm_or(sub(t, c), DIAG);
    let edge = add(c, mul(u, r));
    if dist(t, c) < r {
        if diameter {
            let opp = sub(c, mul(u, r));
            line(dl, opp, edge, LineStyle::Dimension);
            arrow(dl, opp, mul(u, -1.0), h);
        } else {
            line(dl, c, edge, LineStyle::Dimension);
        }
        arrow(dl, edge, u, h);
        match ctx.standard() {
            Standard::Iso => {
                let rot = readable(angle_deg(u));
                dim_text_block(
                    dl,
                    add(t, mul(perp(dir_deg(rot)), h * 0.3)),
                    rot,
                    true,
                    &txt,
                    h,
                );
            }
            Standard::Ansi => dim_text_block(dl, t, 0.0, false, &txt, h),
        }
    } else if diameter {
        leader_with_text(dl, ctx, edge, t, &txt, true);
    } else {
        // Radius from outside: line from the centre, arrow inside the arc.
        line(dl, c, edge, LineStyle::Dimension);
        arrow(dl, edge, u, h);
        leader_with_text(dl, ctx, edge, t, &txt, false);
    }
    Ok(())
}

/// Two lines (or vertex + two points) → (vertex, unit dir 1, length 1, unit
/// dir 2, length 2).
fn angle_arms(feats: &[Feat]) -> Option<(P2, P2, f64, P2, f64)> {
    let arm = |v: P2, a: P2, b: P2| {
        let far = if dist(v, a) >= dist(v, b) { a } else { b };
        (norm_or(sub(far, v), [1.0, 0.0]), dist(v, far))
    };
    match feats {
        [Feat::Segment(a1, b1), Feat::Segment(a2, b2)] => {
            let v = line_intersection(*a1, *b1, *a2, *b2)?;
            let (d1, l1) = arm(v, *a1, *b1);
            let (d2, l2) = arm(v, *a2, *b2);
            Some((v, d1, l1, d2, l2))
        }
        [Feat::Point(v), Feat::Point(p1), Feat::Point(p2)] => Some((
            *v,
            norm_or(sub(*p1, *v), [1.0, 0.0]),
            dist(*p1, *v),
            norm_or(sub(*p2, *v), [0.0, 1.0]),
            dist(*p2, *v),
        )),
        _ => None,
    }
}

fn angle(dl: &mut DisplayList, ctx: &Ctx, d: &Dimension, feats: &[Feat]) -> R {
    let (v, d1, l1, d2, l2) = angle_arms(feats).ok_or("needs two non-parallel straight edges")?;
    let h = ctx.h;
    let t = d.text_position;
    let tv = sub(t, v);
    // The sector (of the four the lines form) that contains the text.
    let mut arms = (d1, l1, d2, l2);
    'search: for s1 in [1.0, -1.0] {
        for s2 in [1.0, -1.0] {
            let (a, b) = (mul(d1, s1), mul(d2, s2));
            let c = cross(a, b);
            if c.abs() > 1e-12 && cross(a, tv) * c > 0.0 && cross(tv, b) * c > 0.0 {
                arms = (
                    a,
                    if s1 > 0.0 { l1 } else { 0.0 },
                    b,
                    if s2 > 0.0 { l2 } else { 0.0 },
                );
                break 'search;
            }
        }
    }
    let (a, la, b, lb) = arms;
    let value = dot(a, b).clamp(-1.0, 1.0).acos().to_degrees();
    let af = NumFmt {
        precision: d.precision.unwrap_or(0),
        units: Units::Mm,
        ..ctx.fmt(None)
    };
    let formatted = fmt_value(value, &af);
    let body = match &d.override_text {
        Some(o) => o.replace("<>", &formatted),
        None => format!("{formatted}°"),
    };
    let mut txt = dim_text(
        &format!("{}{}{}", d.prefix, body, d.suffix),
        value,
        &d.tolerance,
        &af,
    );
    if d.override_text.is_none() && matches!(d.tolerance, Tolerance::Limits { .. }) {
        if let Some(u) = &mut txt.upper {
            u.push('°');
        }
        if let Some(l) = &mut txt.lower {
            l.push('°');
        }
    }
    let r = (len(tv) - h).max(len(tv) * 0.5);
    let (mut s, mut e) = (angle_deg(a), angle_deg(b));
    if cross(a, b) < 0.0 {
        std::mem::swap(&mut s, &mut e);
    }
    dl.push(Item::Arc {
        center: v,
        radius: r,
        start: s,
        end: e,
        style: LineStyle::Dimension,
    });
    let sweep = (e - s).rem_euclid(360.0).to_radians() * r;
    let flip = sweep < 2.0 * arrow_len(h) + 1.0;
    let ps = add(v, mul(dir_deg(s), r));
    let pe = add(v, mul(dir_deg(e), r));
    let ts = mul(perp(dir_deg(s)), -1.0);
    let te = perp(dir_deg(e));
    arrow(dl, ps, if flip { mul(ts, -1.0) } else { ts }, h);
    arrow(dl, pe, if flip { mul(te, -1.0) } else { te }, h);
    let (gap, ext) = ext_gap(ctx);
    for (u, l) in [(a, la), (b, lb)] {
        if r > l + gap {
            line(
                dl,
                add(v, mul(u, l + gap)),
                add(v, mul(u, r + ext)),
                LineStyle::Dimension,
            );
        }
    }
    dim_text_block(dl, t, 0.0, false, &txt, h);
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn ordinate(
    dl: &mut DisplayList,
    ctx: &Ctx,
    d: &Dimension,
    feats: &[Feat],
    origin: &GeomRef,
    vertical: bool,
    scale: f64,
    f: &NumFmt,
) -> R {
    let o = ctx.resolve(origin).ok_or("origin not found")?.anchor();
    let h = ctx.h;
    let (gap, _) = ext_gap(ctx);
    let axis = usize::from(vertical);
    let other = 1 - axis;
    let mk = |a: f64, b: f64| if axis == 0 { [a, b] } else { [b, a] };
    let t = d.text_position;
    let mut pts: Vec<P2> = std::iter::once(o)
        .chain(feats.iter().map(Feat::anchor))
        .collect();
    pts.sort_by(|p, q| p[axis].total_cmp(&q[axis]));
    pts.dedup_by(|p, q| (p[axis] - q[axis]).abs() < 1e-9);
    let sign = if t[other] >= o[other] { 1.0 } else { -1.0 };
    let min_sep = h * 1.5;
    let mut last = f64::MIN;
    let uo = ctx.unbreak(&origin.view, o);
    for p in pts {
        let value = (ctx.unbreak(&origin.view, p)[axis] - uo[axis]) / scale;
        let txt = build_text(d, value, "", f, true);
        let mut tc = p[axis];
        if tc < last + min_sep {
            tc = last + min_sep;
        }
        last = tc;
        let start = mk(p[axis], p[other] + sign * gap);
        let end = mk(tc, t[other]);
        if (tc - p[axis]).abs() < 1e-9 || (t[other] - p[other]).abs() < 10.0 {
            line(dl, start, end, LineStyle::Dimension);
        } else {
            let j1 = mk(p[axis], t[other] - sign * 6.0);
            let j2 = mk(tc, t[other] - sign * 3.0);
            poly(dl, vec![start, j1, j2, end], false, LineStyle::Dimension);
        }
        let anchor = if sign > 0.0 {
            crate::display::Anchor::MiddleLeft
        } else {
            crate::display::Anchor::MiddleRight
        };
        let rot = if axis == 0 { 90.0 } else { 0.0 };
        text(
            dl,
            add(end, mk(0.0, sign * 1.0)),
            h,
            rot,
            anchor,
            txt.single_line(),
        );
    }
    Ok(())
}

fn arc_length(
    dl: &mut DisplayList,
    ctx: &Ctx,
    d: &Dimension,
    feats: &[Feat],
    scale: f64,
    f: &NumFmt,
) -> R {
    let Some(Feat::Curve(pts)) = feats.first() else {
        return Err("arc length needs an arc edge".into());
    };
    let (first, last) = (pts[0], pts[pts.len() - 1]);
    let m = polyline_midpoint(pts);
    let (c, r) = circle_3pt(first, m, last).ok_or("edge is not an arc")?;
    let h = ctx.h;
    let value = polyline_length(pts) / scale;
    let txt = build_text(d, value, "⌒", f, true);
    let (mut s, mut e) = (angle_deg(sub(first, c)), angle_deg(sub(last, c)));
    let am = angle_deg(sub(m, c));
    if (am - s).rem_euclid(360.0) > (e - s).rem_euclid(360.0) {
        std::mem::swap(&mut s, &mut e);
    }
    let t = d.text_position;
    let rr = (dist(t, c) - h).max(r + 2.0);
    let (gap, ext) = ext_gap(ctx);
    for a in [s, e] {
        let u = dir_deg(a);
        line(
            dl,
            add(c, mul(u, r + gap)),
            add(c, mul(u, rr + ext)),
            LineStyle::Dimension,
        );
    }
    dl.push(Item::Arc {
        center: c,
        radius: rr,
        start: s,
        end: e,
        style: LineStyle::Dimension,
    });
    arrow(
        dl,
        add(c, mul(dir_deg(s), rr)),
        mul(perp(dir_deg(s)), -1.0),
        h,
    );
    arrow(dl, add(c, mul(dir_deg(e), rr)), perp(dir_deg(e)), h);
    dim_text_block(dl, t, 0.0, false, &txt, h);
    Ok(())
}

fn chamfer(
    dl: &mut DisplayList,
    ctx: &Ctx,
    d: &Dimension,
    feats: &[Feat],
    scale: f64,
    f: &NumFmt,
) -> R {
    let Some(Feat::Segment(a, b)) = feats.first() else {
        return Err("chamfer needs a straight edge".into());
    };
    // A turned chamfer's own edges are circles, seen edge-on as lines across
    // the shaft: the chamfer is the slanted silhouette that starts at their
    // ends. Measuring the rim itself printed "0 × 12" for 0.5 × 45°.
    let flat = |a: &P2, b: &P2| {
        let (dx, dy) = ((b[0] - a[0]).abs(), (b[1] - a[1]).abs());
        dx.min(dy) <= 1e-6 * dx.max(dy).max(1.0)
    };
    let slant = flat(a, b)
        .then(|| {
            let view = ctx.view(&d.refs.first()?.view)?;
            let g = ctx.geoms.get(&view.id)?;
            g.edges
                .iter()
                .map(|(_, pl)| pl)
                .chain(&g.outlines)
                .chain(&g.visible)
                // Straight only: a fillet's arc also starts at a rim's end.
                .filter(|pl| pl.len() >= 2 && super::is_straight(pl))
                .map(|pl| (view.to_sheet(pl[0]), view.to_sheet(pl[pl.len() - 1])))
                .filter(|(p, q)| {
                    !flat(p, q)
                        && [p, q]
                            .iter()
                            .any(|e| dist(**e, *a) < 1e-3 || dist(**e, *b) < 1e-3)
                })
                .min_by(|x, y| dist(x.0, x.1).total_cmp(&dist(y.0, y.1)))
        })
        .flatten();
    let (a, b) = match &slant {
        Some((p, q)) => (p, q),
        None => (a, b),
    };
    let dx = f.convert((b[0] - a[0]).abs() / scale);
    let dy = f.convert((b[1] - a[1]).abs() / scale);
    let x = match ctx.standard() {
        Standard::Iso => "×",
        Standard::Ansi => "X",
    };
    let body = if (dx - dy).abs() <= 1e-6 * dx.max(dy).max(1.0) {
        format!("{} {x} 45°", fmt_value(dx, f))
    } else {
        format!("{} {x} {}", fmt_value(dx, f), fmt_value(dy, f))
    };
    let body = match &d.override_text {
        Some(o) => o.replace("<>", &body),
        None => body,
    };
    let txt = dim_text(
        &format!("{}{}{}", d.prefix, body, d.suffix),
        dx,
        &d.tolerance,
        f,
    );
    leader_with_text(dl, ctx, mid(*a, *b), d.text_position, &txt, true);
    Ok(())
}
