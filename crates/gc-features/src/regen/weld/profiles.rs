//! The structural member profile library (R7-C): T-slot extrusions, EN 10219
//! hollow sections (square, rectangular, circular), EN 10056 equal angles,
//! EN 10365 UPE channels and IPE beams, EN 10058 flat bars, the R6 typed-in
//! tube and angle, and profiles the user adds to a Component's library.
//!
//! A section is drawn in its profile plane (x across, y up) with its origin
//! at the centre, except angles, whose heel is the origin (R6). Corner radii
//! follow the standards (hollow sections: outside 2t, inside t up to 6 mm
//! wall, 2.5t and 1.5t above; angles: root r1 and toe r1/2), so a member's
//! volume matches the tables' section areas.

use super::super::R;
use gc_occt::Segment;
use std::f64::consts::TAU;

/// One profile: closed loops, outer first, counter-clockwise.
#[derive(Debug, Clone, PartialEq)]
pub struct Section {
    /// Cut list text: `SHS 40 × 40 × 3`, `2020 extrusion`.
    pub label: String,
    /// The standard designation (empty for typed-in sizes).
    pub designation: String,
    pub loops: Vec<Vec<Segment>>,
}

fn line(a: [f64; 2], b: [f64; 2]) -> Segment {
    Segment::Line { from: a, to: b }
}

fn arc(center: [f64; 2], start: [f64; 2], end: [f64; 2], ccw: bool) -> Segment {
    Segment::ArcCenter {
        center,
        start,
        end,
        ccw,
    }
}

fn polygon(points: &[[f64; 2]]) -> Vec<Segment> {
    (0..points.len())
        .map(|i| line(points[i], points[(i + 1) % points.len()]))
        .collect()
}

fn circle(center: [f64; 2], radius: f64) -> Vec<Segment> {
    vec![Segment::Circle { center, radius }]
}

/// A counter-clockwise rectangle centred on (cx, cy), corners rounded by `r`.
fn rounded_rect(cx: f64, cy: f64, w: f64, h: f64, r: f64) -> Vec<Segment> {
    let (x0, x1, y0, y1) = (cx - w / 2.0, cx + w / 2.0, cy - h / 2.0, cy + h / 2.0);
    if r <= 1e-12 {
        return polygon(&[[x0, y0], [x1, y0], [x1, y1], [x0, y1]]);
    }
    vec![
        line([x0 + r, y0], [x1 - r, y0]),
        arc([x1 - r, y0 + r], [x1 - r, y0], [x1, y0 + r], true),
        line([x1, y0 + r], [x1, y1 - r]),
        arc([x1 - r, y1 - r], [x1, y1 - r], [x1 - r, y1], true),
        line([x1 - r, y1], [x0 + r, y1]),
        arc([x0 + r, y1 - r], [x0 + r, y1], [x0, y1 - r], true),
        line([x0, y1 - r], [x0, y0 + r]),
        arc([x0 + r, y0 + r], [x0, y0 + r], [x0 + r, y0], true),
    ]
}

/// Points along a segment, its start included and its end left out.
pub fn sample(s: &Segment) -> Vec<[f64; 2]> {
    let arc_pts = |c: [f64; 2], a0: f64, sweep: f64, r: f64| -> Vec<[f64; 2]> {
        let n = ((sweep.abs() / TAU) * 64.0).ceil().max(2.0) as usize;
        (0..n)
            .map(|i| {
                let a = a0 + sweep * i as f64 / n as f64;
                [c[0] + r * a.cos(), c[1] + r * a.sin()]
            })
            .collect()
    };
    match s {
        Segment::Line { from, .. } => vec![*from],
        Segment::Circle { center, radius } => arc_pts(*center, 0.0, TAU, *radius),
        Segment::ArcCenter {
            center,
            start,
            end,
            ccw,
        } => {
            let a0 = (start[1] - center[1]).atan2(start[0] - center[0]);
            let a1 = (end[1] - center[1]).atan2(end[0] - center[0]);
            let mut sweep = a1 - a0;
            if *ccw && sweep <= 0.0 {
                sweep += TAU;
            }
            if !*ccw && sweep >= 0.0 {
                sweep -= TAU;
            }
            let r = (start[0] - center[0]).hypot(start[1] - center[1]);
            arc_pts(*center, a0, sweep, r)
        }
        Segment::Arc3 { start, .. } => vec![*start],
        _ => Vec::new(),
    }
}

pub fn loop_points(l: &[Segment]) -> Vec<[f64; 2]> {
    l.iter().flat_map(sample).collect()
}

/// Signed area of a closed polygon (positive counter-clockwise).
pub fn signed_area(p: &[[f64; 2]]) -> f64 {
    (0..p.len())
        .map(|i| {
            let (a, b) = (p[i], p[(i + 1) % p.len()]);
            a[0] * b[1] - b[0] * a[1]
        })
        .sum::<f64>()
        / 2.0
}

impl Section {
    /// Sampled outer outline.
    pub fn outline(&self) -> Vec<[f64; 2]> {
        self.loops
            .first()
            .map(|l| loop_points(l))
            .unwrap_or_default()
    }

    pub fn bbox(&self) -> ([f64; 2], [f64; 2]) {
        let o = self.outline();
        let mut lo = [f64::MAX; 2];
        let mut hi = [f64::MIN; 2];
        for q in &o {
            for k in 0..2 {
                lo[k] = lo[k].min(q[k]);
                hi[k] = hi[k].max(q[k]);
            }
        }
        (lo, hi)
    }

    /// Area centroid of the sampled section (outer minus holes).
    pub fn centroid(&self) -> [f64; 2] {
        let (mut a, mut cx, mut cy) = (0.0, 0.0, 0.0);
        for l in &self.loops {
            let p = loop_points(l);
            for i in 0..p.len() {
                let (u, v) = (p[i], p[(i + 1) % p.len()]);
                let c = u[0] * v[1] - v[0] * u[1];
                a += c;
                cx += (u[0] + v[0]) * c;
                cy += (u[1] + v[1]) * c;
            }
        }
        if a.abs() < 1e-12 {
            return [0.0, 0.0];
        }
        [cx / (3.0 * a), cy / (3.0 * a)]
    }

    /// Mirrored across the y axis (x → −x), loops kept counter-clockwise.
    pub fn mirrored(&self) -> Section {
        let m = |p: [f64; 2]| [-p[0], p[1]];
        let loops = self
            .loops
            .iter()
            .map(|l| {
                l.iter()
                    .rev()
                    .map(|s| match s {
                        Segment::Line { from, to } => line(m(*to), m(*from)),
                        Segment::ArcCenter {
                            center,
                            start,
                            end,
                            ccw,
                        } => arc(m(*center), m(*end), m(*start), *ccw),
                        Segment::Arc3 { start, mid, end } => Segment::Arc3 {
                            start: m(*end),
                            mid: m(*mid),
                            end: m(*start),
                        },
                        Segment::Circle { center, radius } => Segment::Circle {
                            center: m(*center),
                            radius: *radius,
                        },
                        other => other.clone(),
                    })
                    .collect()
            })
            .collect();
        Section {
            loops,
            ..self.clone()
        }
    }

    /// Moved by −`p`, so the point `p` becomes the origin.
    pub fn shifted(&self, p: [f64; 2]) -> Section {
        let t = |q: [f64; 2]| [q[0] - p[0], q[1] - p[1]];
        let loops = self
            .loops
            .iter()
            .map(|l| {
                l.iter()
                    .map(|s| match s {
                        Segment::Line { from, to } => line(t(*from), t(*to)),
                        Segment::ArcCenter {
                            center,
                            start,
                            end,
                            ccw,
                        } => arc(t(*center), t(*start), t(*end), *ccw),
                        Segment::Arc3 { start, mid, end } => Segment::Arc3 {
                            start: t(*start),
                            mid: t(*mid),
                            end: t(*end),
                        },
                        Segment::Circle { center, radius } => Segment::Circle {
                            center: t(*center),
                            radius: *radius,
                        },
                        other => other.clone(),
                    })
                    .collect()
            })
            .collect();
        Section {
            loops,
            ..self.clone()
        }
    }

    /// The profile point a pierce choice names, in section coordinates.
    pub fn pierce_point(&self, pierce: &str) -> R<[f64; 2]> {
        let (lo, hi) = self.bbox();
        let mid = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0];
        Ok(match pierce {
            "" | "origin" => [0.0, 0.0],
            "center" => mid,
            "centroid" => self.centroid(),
            "top_left" => [lo[0], hi[1]],
            "top" => [mid[0], hi[1]],
            "top_right" => [hi[0], hi[1]],
            "left" => [lo[0], mid[1]],
            "right" => [hi[0], mid[1]],
            "bottom_left" => [lo[0], lo[1]],
            "bottom" => [mid[0], lo[1]],
            "bottom_right" => [hi[0], lo[1]],
            other => return Err(format!("unknown pierce point `{other}`; use origin, center, centroid, top_left … bottom_right")),
        })
    }
}

// ------------------------------------------------------------ T-slot

/// A slot as it opens on the top face (y = h), walked right to left:
/// half opening, lip depth, half inner width, straight depth below the lip,
/// half width at the bottom of the taper, total depth.
struct Slot {
    a: f64,
    lip: f64,
    w: f64,
    s: f64,
    n: f64,
    d: f64,
}

fn slot_points(sl: &Slot, h: f64) -> Vec<[f64; 2]> {
    let l = h - sl.lip;
    let b = l - sl.s;
    let e = h - sl.d;
    vec![
        [sl.a, h],
        [sl.a, l],
        [sl.w, l],
        [sl.w, b],
        [sl.n, e],
        [-sl.n, e],
        [-sl.w, b],
        [-sl.w, l],
        [-sl.a, l],
        [-sl.a, h],
    ]
}

/// Outline of a (unit × unit·cells) T-slot extrusion, counter-clockwise.
/// For the 20 series this is exactly R6's outline.
fn tslot_outline(unit: f64, cells: usize, sl: &Slot) -> Vec<[f64; 2]> {
    let h = unit / 2.0;
    let w = h * cells as f64;
    let slot = slot_points(sl, h);
    let centres: Vec<f64> = (0..cells).map(|i| -w + h + unit * i as f64).collect();
    let mut out = vec![[-w, -h]];
    for &cx in centres.iter().rev() {
        out.extend(slot.iter().map(|&[x, y]| [-(x + cx), -y]));
    }
    out.push([w, -h]);
    out.extend(slot.iter().map(|&[x, y]| [y + w - h, -x]));
    out.push([w, h]);
    for &cx in centres.iter().rev() {
        out.extend(slot.iter().map(|&[x, y]| [x + cx, y]));
    }
    out.push([-w, h]);
    out.extend(slot.iter().map(|&[x, y]| [-(y + w - h), x]));
    out
}

fn tslot(series: u32, cells: usize) -> Section {
    // 20: B-type 6 slot (R6); 30 and 40: B-type 8 slot.
    let (sl, bore) = match series {
        20 => (
            Slot {
                a: 3.1,
                lip: 1.8,
                w: 5.65,
                s: 1.8,
                n: 3.0,
                d: 6.25,
            },
            2.1,
        ),
        30 => (
            Slot {
                a: 4.1,
                lip: 2.2,
                w: 8.2,
                s: 2.3,
                n: 4.1,
                d: 9.0,
            },
            3.4,
        ),
        _ => (
            Slot {
                a: 4.1,
                lip: 4.3,
                w: 9.0,
                s: 2.5,
                n: 4.5,
                d: 12.0,
            },
            3.4,
        ),
    };
    let unit = series as f64;
    let w = unit / 2.0 * cells as f64;
    let mut loops = vec![polygon(&tslot_outline(unit, cells, &sl))];
    for i in 0..cells {
        loops.push(circle([-w + unit / 2.0 + unit * i as f64, 0.0], bore));
    }
    let name = format!("{series}{}", series * cells as u32);
    Section {
        label: format!("{name} extrusion"),
        designation: name,
        loops,
    }
}

// ------------------------------------------------------------ standard steel

fn dims(size: &str) -> R<Vec<f64>> {
    size.split(['x', '×'])
        .map(|v| {
            v.trim()
                .parse::<f64>()
                .map_err(|_| format!("`{size}` is not a size like 40x40x3"))
        })
        .collect()
}

fn pretty(size: &str) -> String {
    size.replace('x', " × ")
}

/// EN 10219-2 corner radii (outside, inside) for wall `t`.
fn hollow_radii(t: f64) -> (f64, f64) {
    if t <= 6.0 {
        (2.0 * t, t)
    } else {
        (2.5 * t, 1.5 * t)
    }
}

fn hollow(prefix: &str, size: &str, h: f64, b: f64, t: f64) -> R<Section> {
    if t <= 0.0 || 2.0 * t >= b.min(h) {
        return Err(format!(
            "{prefix} {size}: the wall must be thinner than half the size"
        ));
    }
    let (ro, ri) = hollow_radii(t);
    Ok(Section {
        label: format!("{prefix} {}", pretty(size)),
        designation: format!("{prefix} {size}"),
        loops: vec![
            rounded_rect(0.0, 0.0, b, h, ro),
            rounded_rect(0.0, 0.0, b - 2.0 * t, h - 2.0 * t, ri),
        ],
    })
}

/// Root radius r1 of EN 10056-1 equal angles by leg length.
fn angle_root(a: f64) -> f64 {
    match a as u32 {
        0..=25 => 3.5,
        26..=35 => 5.0,
        36..=40 => 6.0,
        41..=50 => 7.0,
        51..=60 => 8.0,
        61..=70 => 9.0,
        71..=80 => 10.0,
        81..=90 => 11.0,
        _ => 12.0,
    }
}

/// Equal angle, heel at the origin, legs along +x and +y.
fn angle_eq(size: &str) -> R<Section> {
    let d = dims(size)?;
    let (a, t) = (d[0], d[2]);
    let r1 = angle_root(a);
    let r2 = r1 / 2.0;
    let pts = vec![
        line([0.0, 0.0], [a, 0.0]),
        line([a, 0.0], [a, t - r2]),
        arc([a - r2, t - r2], [a, t - r2], [a - r2, t], true),
        line([a - r2, t], [t + r1, t]),
        arc([t + r1, t + r1], [t + r1, t], [t, t + r1], false),
        line([t, t + r1], [t, a - r2]),
        arc([t - r2, a - r2], [t, a - r2], [t - r2, a], true),
        line([t - r2, a], [0.0, a]),
        line([0.0, a], [0.0, 0.0]),
    ];
    Ok(Section {
        label: format!("L {}", pretty(size)),
        designation: format!("L {size}"),
        loops: vec![pts],
    })
}

/// (h, b, tw, tf, r) of UPE channels, EN 10365 / DIN 1026-2.
const UPE: &[(u32, [f64; 5])] = &[
    (80, [80.0, 50.0, 4.0, 7.0, 10.0]),
    (100, [100.0, 55.0, 4.5, 7.5, 10.0]),
    (120, [120.0, 60.0, 5.0, 8.0, 12.0]),
    (140, [140.0, 65.0, 5.0, 9.0, 12.0]),
    (160, [160.0, 70.0, 5.5, 9.5, 12.0]),
    (180, [180.0, 75.0, 5.5, 10.5, 12.0]),
    (200, [200.0, 80.0, 6.0, 11.0, 13.0]),
];

/// (h, b, tw, tf, r) of IPE beams, EN 10365.
const IPE: &[(u32, [f64; 5])] = &[
    (80, [80.0, 46.0, 3.8, 5.2, 5.0]),
    (100, [100.0, 55.0, 4.1, 5.7, 7.0]),
    (120, [120.0, 64.0, 4.4, 6.3, 7.0]),
    (140, [140.0, 73.0, 4.7, 6.9, 7.0]),
    (160, [160.0, 82.0, 5.0, 7.4, 9.0]),
    (180, [180.0, 91.0, 5.3, 8.0, 9.0]),
    (200, [200.0, 100.0, 5.6, 8.5, 12.0]),
    (220, [220.0, 110.0, 5.9, 9.2, 12.0]),
    (240, [240.0, 120.0, 6.2, 9.8, 15.0]),
    (270, [270.0, 135.0, 6.6, 10.2, 15.0]),
    (300, [300.0, 150.0, 7.1, 10.7, 15.0]),
];

fn table(list: &[(u32, [f64; 5])], prefix: &str, size: &str) -> R<[f64; 5]> {
    let n: u32 = size
        .trim_start_matches(prefix)
        .trim()
        .parse()
        .map_err(|_| format!("`{size}` is not a {prefix} size"))?;
    list.iter()
        .find(|(k, _)| *k == n)
        .map(|(_, v)| *v)
        .ok_or_else(|| {
            format!(
                "{prefix} {n} is not in the library; sizes: {}",
                list.iter()
                    .map(|(k, _)| k.to_string())
                    .collect::<Vec<_>>()
                    .join(", ")
            )
        })
}

/// UPE channel, centred on its bounding box, web on the left (−x).
fn channel(size: &str) -> R<Section> {
    let [h, b, tw, tf, r] = table(UPE, "UPE", size)?;
    let (x0, x1, y0, y1) = (-b / 2.0, b / 2.0, -h / 2.0, h / 2.0);
    let xi = x0 + tw;
    let pts = vec![
        line([x0, y0], [x1, y0]),
        line([x1, y0], [x1, y0 + tf]),
        line([x1, y0 + tf], [xi + r, y0 + tf]),
        arc(
            [xi + r, y0 + tf + r],
            [xi + r, y0 + tf],
            [xi, y0 + tf + r],
            false,
        ),
        line([xi, y0 + tf + r], [xi, y1 - tf - r]),
        arc(
            [xi + r, y1 - tf - r],
            [xi, y1 - tf - r],
            [xi + r, y1 - tf],
            false,
        ),
        line([xi + r, y1 - tf], [x1, y1 - tf]),
        line([x1, y1 - tf], [x1, y1]),
        line([x1, y1], [x0, y1]),
        line([x0, y1], [x0, y0]),
    ];
    Ok(Section {
        label: format!("UPE {}", size.trim_start_matches("UPE").trim()),
        designation: size.to_string(),
        loops: vec![pts],
    })
}

/// IPE beam, centred, web vertical.
fn ibeam(size: &str) -> R<Section> {
    let [h, b, tw, tf, r] = table(IPE, "IPE", size)?;
    let (x0, x1, y0, y1) = (-b / 2.0, b / 2.0, -h / 2.0, h / 2.0);
    let (wl, wr) = (-tw / 2.0, tw / 2.0);
    let (fb, ft) = (y0 + tf, y1 - tf);
    let pts = vec![
        line([x0, y0], [x1, y0]),
        line([x1, y0], [x1, fb]),
        line([x1, fb], [wr + r, fb]),
        arc([wr + r, fb + r], [wr + r, fb], [wr, fb + r], false),
        line([wr, fb + r], [wr, ft - r]),
        arc([wr + r, ft - r], [wr, ft - r], [wr + r, ft], false),
        line([wr + r, ft], [x1, ft]),
        line([x1, ft], [x1, y1]),
        line([x1, y1], [x0, y1]),
        line([x0, y1], [x0, ft]),
        line([x0, ft], [wl - r, ft]),
        arc([wl - r, ft - r], [wl - r, ft], [wl, ft - r], false),
        line([wl, ft - r], [wl, fb + r]),
        arc([wl - r, fb + r], [wl, fb + r], [wl - r, fb], false),
        line([wl - r, fb], [x0, fb]),
        line([x0, fb], [x0, y0]),
    ];
    Ok(Section {
        label: format!("IPE {}", size.trim_start_matches("IPE").trim()),
        designation: size.to_string(),
        loops: vec![pts],
    })
}

/// A library section by family and size. `size`/`wall` serve the R6
/// typed-in families.
pub fn standard(family: &str, size: &str, typed: f64, wall: f64) -> R<Section> {
    let h = typed / 2.0;
    let typed_ok = || -> R<()> {
        if typed <= 0.0 {
            Err("the profile size must be positive".into())
        } else if wall <= 0.0 || wall >= h {
            Err("the wall must be thinner than half the size".into())
        } else {
            Ok(())
        }
    };
    match family {
        "2020" => Ok(tslot(20, 1)),
        "2040" => Ok(tslot(20, 2)),
        "3030" => Ok(tslot(30, 1)),
        "4040" => Ok(tslot(40, 1)),
        "shs" => {
            let d = dims(size)?;
            hollow("SHS", size, d[0], d[1], d[2])
        }
        "rhs" => {
            let d = dims(size)?;
            hollow("RHS", size, d[0], d[1], d[2])
        }
        "chs" => {
            let d = dims(size)?;
            let (r, t) = (d[0] / 2.0, d[1]);
            if t <= 0.0 || t >= r {
                return Err(format!(
                    "CHS {size}: the wall must be thinner than the radius"
                ));
            }
            Ok(Section {
                label: format!("CHS {}", pretty(size)),
                designation: format!("CHS {size}"),
                loops: vec![circle([0.0, 0.0], r), circle([0.0, 0.0], r - t)],
            })
        }
        "angle_eq" => angle_eq(size),
        "channel" => channel(size),
        "ibeam" => ibeam(size),
        "flat" => {
            let d = dims(size)?;
            Ok(Section {
                label: format!("FB {}", pretty(size)),
                designation: format!("FB {size}"),
                loops: vec![rounded_rect(0.0, 0.0, d[0], d[1], 0.0)],
            })
        }
        "square_tube" => {
            typed_ok()?;
            Ok(Section {
                label: "Square tube".into(),
                designation: String::new(),
                loops: vec![
                    rounded_rect(0.0, 0.0, typed, typed, 0.0),
                    rounded_rect(0.0, 0.0, typed - 2.0 * wall, typed - 2.0 * wall, 0.0),
                ],
            })
        }
        "round_tube" => {
            typed_ok()?;
            Ok(Section {
                label: "Round tube".into(),
                designation: String::new(),
                loops: vec![circle([0.0, 0.0], h), circle([0.0, 0.0], h - wall)],
            })
        }
        "angle" => {
            typed_ok()?;
            Ok(Section {
                label: "Angle".into(),
                designation: String::new(),
                loops: vec![polygon(&[
                    [0.0, 0.0],
                    [typed, 0.0],
                    [typed, wall],
                    [wall, wall],
                    [wall, typed],
                    [0.0, typed],
                ])],
            })
        }
        other => Err(format!("unknown profile `{other}`")),
    }
}

/// A user profile from its library entry: `{"loops": [{"points": [[x, y], …]}
/// | {"circle": [cx, cy, r]}]}`, outer first.
pub fn from_entry(name: &str, v: &serde_json::Value) -> R<Section> {
    let loops = v
        .get("loops")
        .and_then(|l| l.as_array())
        .ok_or_else(|| format!("library profile `{name}` has no loops"))?;
    let mut out = Vec::new();
    for (i, l) in loops.iter().enumerate() {
        if let Some(c) = l.get("circle").and_then(|c| c.as_array()) {
            let n: Vec<f64> = c.iter().filter_map(|x| x.as_f64()).collect();
            if n.len() != 3 || n[2] <= 0.0 {
                return Err(format!(
                    "library profile `{name}`: loop {} circle needs [cx, cy, r]",
                    i + 1
                ));
            }
            out.push(circle([n[0], n[1]], n[2]));
            continue;
        }
        let pts: Vec<[f64; 2]> = l
            .get("points")
            .and_then(|p| p.as_array())
            .map(|a| {
                a.iter()
                    .filter_map(|q| Some([q.get(0)?.as_f64()?, q.get(1)?.as_f64()?]))
                    .collect()
            })
            .unwrap_or_default();
        if pts.len() < 3 {
            return Err(format!(
                "library profile `{name}`: loop {} needs at least three points",
                i + 1
            ));
        }
        // Outer loop counter-clockwise, holes clockwise is not required: Profile orients them.
        let mut pts = pts;
        if (i == 0) == (signed_area(&pts) < 0.0) {
            pts.reverse();
        }
        out.push(polygon(&pts));
    }
    if out.is_empty() {
        return Err(format!("library profile `{name}` is empty"));
    }
    Ok(Section {
        label: name.to_string(),
        designation: name.to_string(),
        loops: out,
    })
}

/// Exact section area of a section (mm²): arcs exact, not sampled.
#[cfg(test)]
pub fn exact_area(sec: &Section) -> f64 {
    let loop_area = |l: &[Segment]| -> f64 {
        if let [Segment::Circle { radius, .. }] = l {
            return std::f64::consts::PI * radius * radius;
        }
        // Polygon through segment ends, plus each arc's circular segment.
        let ends: Vec<[f64; 2]> = l
            .iter()
            .filter_map(|s| match s {
                Segment::Line { from, .. } => Some(*from),
                Segment::ArcCenter { start, .. } => Some(*start),
                _ => None,
            })
            .collect();
        let mut a = signed_area(&ends);
        for s in l {
            if let Segment::ArcCenter {
                center,
                start,
                end,
                ccw,
            } = s
            {
                let r = (start[0] - center[0]).hypot(start[1] - center[1]);
                let a0 = (start[1] - center[1]).atan2(start[0] - center[0]);
                let a1 = (end[1] - center[1]).atan2(end[0] - center[0]);
                let mut sw = a1 - a0;
                if *ccw && sw <= 0.0 {
                    sw += TAU;
                }
                if !*ccw && sw >= 0.0 {
                    sw -= TAU;
                }
                // Circular segment between the chord and the arc, signed by direction.
                a += 0.5 * r * r * (sw - sw.sin());
            }
        }
        a.abs()
    };
    let mut it = sec.loops.iter();
    let outer = it.next().map(|l| loop_area(l)).unwrap_or(0.0);
    outer - it.map(|l| loop_area(l)).sum::<f64>()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cm2(family: &str, size: &str) -> f64 {
        (exact_area(&standard(family, size, 0.0, 0.0).unwrap()) / 100.0 * 100.0).round() / 100.0
    }

    #[test]
    fn section_areas_match_the_standard_tables() {
        // cm², as EN 10219-2, EN 10056-1 and EN 10365 list them.
        assert_eq!(cm2("shs", "40x40x3"), 4.21);
        assert_eq!(cm2("shs", "100x100x5"), 18.36);
        assert_eq!(cm2("rhs", "60x40x3"), 5.41);
        assert_eq!(cm2("chs", "33.7x2.6"), 2.54);
        assert_eq!(cm2("angle_eq", "40x40x4"), 3.08);
        assert_eq!(cm2("ibeam", "IPE 100"), 10.32);
        assert_eq!(cm2("channel", "UPE 80"), 10.07);
        assert_eq!(cm2("flat", "40x5"), 2.0);
    }

    #[test]
    fn the_20_series_outline_is_r6s() {
        let o = tslot_outline(
            20.0,
            1,
            &Slot {
                a: 3.1,
                lip: 1.8,
                w: 5.65,
                s: 1.8,
                n: 3.0,
                d: 6.25,
            },
        );
        // R6's outline: a 20 mm square with four notches of the B-type 6 slot.
        let r6_slot = [
            [3.1, 10.0],
            [3.1, 8.2],
            [5.65, 8.2],
            [5.65, 6.4],
            [3.0, 3.75],
            [-3.0, 3.75],
            [-5.65, 6.4],
            [-5.65, 8.2],
            [-3.1, 8.2],
            [-3.1, 10.0],
        ];
        let notch = signed_area(&r6_slot.iter().rev().copied().collect::<Vec<_>>()).abs();
        assert!((signed_area(&o) - (400.0 - 4.0 * notch)).abs() < 1e-9);
        assert_eq!(o.len(), 4 + 4 * 10);
        for q in &o {
            assert!(q[0].abs() <= 10.0 + 1e-12 && q[1].abs() <= 10.0 + 1e-12);
        }
    }

    #[test]
    fn mirror_and_pierce() {
        let s = standard("angle_eq", "40x40x4", 0.0, 0.0).unwrap();
        let m = s.mirrored();
        assert!((exact_area(&m) - exact_area(&s)).abs() < 1e-9);
        let (lo, hi) = m.bbox();
        assert!((lo[0] + 40.0).abs() < 1e-9 && hi[0].abs() < 1e-9);
        assert_eq!(s.pierce_point("top_right").unwrap(), [40.0, 40.0]);
        assert!(s.pierce_point("nowhere").is_err());
        assert!(standard("ibeam", "IPE 90", 0.0, 0.0)
            .unwrap_err()
            .contains("sizes: 80, 100"));
    }
}
