//! 2D helpers, view geometry input, and the clipping/hatching algorithms
//! used for detail and section views.

use serde::{Deserialize, Serialize};

pub type P2 = [f64; 2];

/// Unit vector at 45°.
pub const DIAG: P2 = [
    std::f64::consts::FRAC_1_SQRT_2,
    std::f64::consts::FRAC_1_SQRT_2,
];
pub type Polyline = Vec<P2>;

pub fn add(a: P2, b: P2) -> P2 {
    [a[0] + b[0], a[1] + b[1]]
}
pub fn sub(a: P2, b: P2) -> P2 {
    [a[0] - b[0], a[1] - b[1]]
}
pub fn mul(a: P2, s: f64) -> P2 {
    [a[0] * s, a[1] * s]
}
pub fn dot(a: P2, b: P2) -> f64 {
    a[0] * b[0] + a[1] * b[1]
}
pub fn cross(a: P2, b: P2) -> f64 {
    a[0] * b[1] - a[1] * b[0]
}
pub fn len(a: P2) -> f64 {
    a[0].hypot(a[1])
}
pub fn dist(a: P2, b: P2) -> f64 {
    len(sub(a, b))
}
/// Unit vector; `fallback` when `a` is (nearly) zero.
pub fn norm_or(a: P2, fallback: P2) -> P2 {
    let l = len(a);
    if l < 1e-12 {
        fallback
    } else {
        mul(a, 1.0 / l)
    }
}
/// Rotated +90°.
pub fn perp(a: P2) -> P2 {
    [-a[1], a[0]]
}
pub fn lerp(a: P2, b: P2, t: f64) -> P2 {
    [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]
}
pub fn mid(a: P2, b: P2) -> P2 {
    lerp(a, b, 0.5)
}
pub fn angle_deg(v: P2) -> f64 {
    v[1].atan2(v[0]).to_degrees()
}
pub fn dir_deg(deg: f64) -> P2 {
    let r = deg.to_radians();
    [r.cos(), r.sin()]
}
pub fn polyline_length(pl: &[P2]) -> f64 {
    pl.windows(2).map(|w| dist(w[0], w[1])).sum()
}

/// Point on `pl` at half its length.
pub fn polyline_midpoint(pl: &[P2]) -> P2 {
    let total = polyline_length(pl);
    let mut acc = 0.0;
    for w in pl.windows(2) {
        let l = dist(w[0], w[1]);
        if acc + l >= total / 2.0 && l > 0.0 {
            return lerp(w[0], w[1], (total / 2.0 - acc) / l);
        }
        acc += l;
    }
    pl.first().copied().unwrap_or([0.0, 0.0])
}

/// Circle through three points.
pub fn circle_3pt(a: P2, b: P2, c: P2) -> Option<(P2, f64)> {
    let d = 2.0 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
    if d.abs() < 1e-12 {
        return None;
    }
    let sq = |p: P2| p[0] * p[0] + p[1] * p[1];
    let ux = (sq(a) * (b[1] - c[1]) + sq(b) * (c[1] - a[1]) + sq(c) * (a[1] - b[1])) / d;
    let uy = (sq(a) * (c[0] - b[0]) + sq(b) * (a[0] - c[0]) + sq(c) * (b[0] - a[0])) / d;
    let center = [ux, uy];
    Some((center, dist(center, a)))
}

/// Intersection of the infinite lines through (a0,a1) and (b0,b1).
pub fn line_intersection(a0: P2, a1: P2, b0: P2, b1: P2) -> Option<P2> {
    let da = sub(a1, a0);
    let db = sub(b1, b0);
    let den = cross(da, db);
    if den.abs() < 1e-12 * len(da).max(1e-9) * len(db).max(1e-9) {
        return None;
    }
    let t = cross(sub(b0, a0), db) / den;
    Some(add(a0, mul(da, t)))
}

/// Axis-aligned box `[min, max]`.
pub type Bbox = [P2; 2];

pub fn bbox_of<'a>(pts: impl IntoIterator<Item = &'a P2>) -> Option<Bbox> {
    let mut it = pts.into_iter();
    let first = *it.next()?;
    let mut b = [first, first];
    for p in it {
        b[0][0] = b[0][0].min(p[0]);
        b[0][1] = b[0][1].min(p[1]);
        b[1][0] = b[1][0].max(p[0]);
        b[1][1] = b[1][1].max(p[1]);
    }
    Some(b)
}

pub fn bbox_union(a: Option<Bbox>, b: Option<Bbox>) -> Option<Bbox> {
    match (a, b) {
        (Some(a), Some(b)) => Some([
            [a[0][0].min(b[0][0]), a[0][1].min(b[0][1])],
            [a[1][0].max(b[1][0]), a[1][1].max(b[1][1])],
        ]),
        (a, None) => a,
        (None, b) => b,
    }
}

/// Hidden-line-removed geometry of one view, in view-local mm at scale 1.
///
/// `edges`, `circles` and `vertices` carry topology ids for dimensions and
/// are not drawn themselves: every drawable curve must also appear in one of
/// the polyline lists.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ViewGeometry {
    #[serde(default)]
    pub visible: Vec<Polyline>,
    #[serde(default)]
    pub hidden: Vec<Polyline>,
    /// Tangent (smooth) edges.
    #[serde(default)]
    pub smooth: Vec<Polyline>,
    /// Silhouettes of curved faces.
    #[serde(default)]
    pub outlines: Vec<Polyline>,
    /// Cosmetic thread lines (thin).
    #[serde(default)]
    pub threads: Vec<Polyline>,
    /// Exploded assembly view trail lines (chain centerlines).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub explode_lines: Vec<Polyline>,
    #[serde(default)]
    pub edges: Vec<(String, Polyline)>,
    #[serde(default)]
    pub circles: Vec<(String, P2, f64)>,
    #[serde(default)]
    pub vertices: Vec<(String, P2)>,
    /// Section faces: each region is a list of closed loops (even-odd).
    #[serde(default)]
    pub hatch: Vec<Vec<Polyline>>,
    /// Computed from the polylines when absent.
    #[serde(default)]
    pub bbox: Option<Bbox>,
    /// Model point that maps to the view-local origin.
    #[serde(default)]
    pub origin: [f64; 3],
    /// Model faces as seen in this view, for annotations attached to faces
    /// (`GeomTarget::Face`). Model datums appear again as `datum:<letter>`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub faces: Vec<ViewFace>,
    /// Body id of each `hatch` region (same order), when the provider knows
    /// it: per-body hatch styles and section areas.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hatch_bodies: Vec<String>,
    /// Section views: the cutting line in the parent's view-local
    /// coordinates when it was derived from a model plane.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cut_line: Option<[P2; 2]>,
    /// Provider diagnostics (e.g. section wires that did not close), shown
    /// as render warnings.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
    /// Shaded views: a picture of the model's faces in their part colours,
    /// drawn under the view's lines (a presentation view, as the shaded
    /// isometric on a part drawing). Only providers that can render one fill it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shade: Option<ShadeImage>,
    /// Clip boundaries (in view-local mm) applied to `shade` when a shaded
    /// view is cropped or enlarged into a detail view.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub shade_clips: Vec<ImageClip>,
    /// Sheet-metal flat-pattern bend centrelines (view-local mm), with bend IDs
    /// matching the bend table (`"B1"`, `"B2"`, …).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub bends: Vec<BendLine>,
}

/// A vector clip boundary for a raster [`ShadeImage`] (view-local mm) or
/// [`crate::display::Item::Image`] (sheet mm).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum ImageClip {
    Circle { center: P2, radius: f64 },
    Polygon { pts: Polyline },
}

impl ImageClip {
    pub fn from_region(region: &ClipRegion) -> Self {
        match region {
            ClipRegion::Circle(c, r) => ImageClip::Circle {
                center: *c,
                radius: *r,
            },
            ClipRegion::Polygon(pts) => ImageClip::Polygon { pts: pts.clone() },
        }
    }

    pub fn shift(&self, origin: P2) -> Self {
        match self {
            ImageClip::Circle { center, radius } => ImageClip::Circle {
                center: sub(*center, origin),
                radius: *radius,
            },
            ImageClip::Polygon { pts } => ImageClip::Polygon {
                pts: pts.iter().map(|p| sub(*p, origin)).collect(),
            },
        }
    }

    pub fn bbox(&self) -> Option<Bbox> {
        match self {
            ImageClip::Circle { center, radius } => Some([
                [center[0] - radius, center[1] - radius],
                [center[0] + radius, center[1] + radius],
            ]),
            ImageClip::Polygon { pts } => bbox_of(pts),
        }
    }
}

/// One sheet-metal flat-pattern bend centreline in view-local mm.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct BendLine {
    /// Bend identifier matching the Bend Table (e.g. `"B1"`, `"B2"`).
    /// When empty, the renderer assigns `"B1"`, `"B2"`, … by index.
    #[serde(default)]
    pub id: String,
    /// Endpoints of the bend centreline (view-local mm).
    pub line: [P2; 2],
    /// Optional bend direction (`"up"` / `"down"`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub direction: Option<String>,
    /// Optional bend angle in degrees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub angle: Option<f64>,
}

/// A raster of a shaded view: an RGB PNG (8-bit, not interlaced, base64)
/// covering `min`..`max` in view-local mm. PDF export embeds the PNG's
/// compressed data as it is, so providers must write exactly that format.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ShadeImage {
    pub min: P2,
    pub max: P2,
    pub png: String,
}

/// One model face in a view: its visible boundary (`edges`, names in
/// [`ViewGeometry::edges`], and/or explicit `lines`), the projected area
/// centroid (`point`), and `circle` for a cylinder seen end-on.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct ViewFace {
    pub id: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub edges: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub lines: Vec<Polyline>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub point: Option<P2>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub circle: Option<(P2, f64)>,
}

impl ViewGeometry {
    fn drawn(&self) -> impl Iterator<Item = &Polyline> {
        self.visible
            .iter()
            .chain(&self.hidden)
            .chain(&self.smooth)
            .chain(&self.outlines)
            .chain(&self.threads)
            .chain(self.hatch.iter().flatten())
    }

    /// The bbox, or one computed from the drawable polylines.
    pub fn bounds(&self) -> Bbox {
        if let Some(b) = self.bbox {
            return b;
        }
        bbox_of(
            self.drawn()
                .flatten()
                .chain(self.bends.iter().flat_map(|b| b.line.iter())),
        )
        .unwrap_or([[0.0, 0.0], [0.0, 0.0]])
    }

    pub fn edge(&self, id: &str) -> Option<&Polyline> {
        self.edges.iter().find(|(e, _)| e == id).map(|(_, p)| p)
    }
    pub fn circle(&self, id: &str) -> Option<(P2, f64)> {
        self.circles
            .iter()
            .find(|(e, _, _)| e == id)
            .map(|(_, c, r)| (*c, *r))
    }
    pub fn vertex(&self, id: &str) -> Option<P2> {
        self.vertices.iter().find(|(v, _)| v == id).map(|(_, p)| *p)
    }
    pub fn face(&self, id: &str) -> Option<&ViewFace> {
        self.faces.iter().find(|f| f.id == id)
    }
    /// A face's visible boundary: its own lines and every piece of its edges.
    pub fn face_lines(&self, f: &ViewFace) -> Vec<Polyline> {
        let mut out = f.lines.clone();
        out.extend(
            self.edges
                .iter()
                .filter(|(e, _)| f.edges.iter().any(|n| n == e))
                .map(|(_, pl)| pl.clone()),
        );
        out
    }
}

/// Centre of a detail view in its parent's view-local coordinates: `center`
/// alone, or as an offset from the feature `on` (a face's circle centre or
/// centroid, an edge's circle centre or midpoint, a vertex, a point).
pub fn detail_center(
    parent: &ViewGeometry,
    center: P2,
    on: Option<&crate::model::GeomTarget>,
) -> P2 {
    use crate::model::GeomTarget;
    let base = match on {
        None => None,
        Some(GeomTarget::Point(p)) => Some(*p),
        Some(GeomTarget::Vertex(id)) => parent.vertex(id),
        Some(GeomTarget::Edge(id)) => parent
            .circle(id)
            .map(|(c, _)| c)
            .or_else(|| parent.edge(id).map(|pl| polyline_midpoint(pl))),
        Some(GeomTarget::Face(id)) => parent
            .face(id)
            .and_then(|f| f.circle.map(|c| c.0).or(f.point)),
    };
    base.map_or(center, |b| add(b, center))
}

/// Parts of `pl` outside every band `[lo, hi]` of coordinate `axis`
/// (0 = x, 1 = y). Used by break views.
pub fn clip_polyline_bands(pl: &[P2], axis: usize, bands: &[(f64, f64)]) -> Vec<Polyline> {
    let inside = |p: P2| bands.iter().any(|(lo, hi)| p[axis] > *lo && p[axis] < *hi);
    let mut out = Vec::new();
    if pl.len() == 1 {
        if !inside(pl[0]) {
            out.push(pl.to_vec());
        }
        return out;
    }
    let mut cur: Polyline = Vec::new();
    for w in pl.windows(2) {
        let (a, b) = (w[0], w[1]);
        let d = b[axis] - a[axis];
        let mut params = vec![0.0];
        if d.abs() > 1e-15 {
            for (lo, hi) in bands {
                for c in [*lo, *hi] {
                    let t = (c - a[axis]) / d;
                    if t > 0.0 && t < 1.0 {
                        params.push(t);
                    }
                }
            }
        }
        params.push(1.0);
        params.sort_by(f64::total_cmp);
        for k in 0..params.len() - 1 {
            let (t0, t1) = (params[k], params[k + 1]);
            if t1 - t0 < 1e-12 {
                continue;
            }
            let (p0, p1) = (lerp(a, b, t0), lerp(a, b, t1));
            if !inside(lerp(a, b, (t0 + t1) / 2.0)) {
                match cur.last() {
                    None => cur.push(p0),
                    Some(&last) if dist(last, p0) > 1e-9 => {
                        flush(&mut cur, &mut out);
                        cur.push(p0);
                    }
                    _ => {}
                }
                cur.push(p1);
            } else {
                flush(&mut cur, &mut out);
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Sutherland–Hodgman clip of a closed polygon (convex or not) to the slab
/// `lo <= p[axis] <= hi`. A concave polygon can come out with zero-width
/// bridges along the slab sides; even-odd filling ignores them.
pub fn clip_polygon_slab(poly: &[P2], axis: usize, lo: f64, hi: f64) -> Polyline {
    let mut out: Polyline = poly.to_vec();
    for (bound, keep_above) in [(lo, true), (hi, false)] {
        if !bound.is_finite() || out.is_empty() {
            continue;
        }
        let inside = |p: P2| {
            if keep_above {
                p[axis] >= bound
            } else {
                p[axis] <= bound
            }
        };
        let cut = |p: P2, q: P2| {
            let t = (bound - p[axis]) / (q[axis] - p[axis]);
            lerp(p, q, t)
        };
        let input = std::mem::take(&mut out);
        for j in 0..input.len() {
            let p = input[j];
            let q = input[(j + 1) % input.len()];
            match (inside(p), inside(q)) {
                (true, true) => out.push(q),
                (true, false) => out.push(cut(p, q)),
                (false, true) => {
                    out.push(cut(p, q));
                    out.push(q);
                }
                (false, false) => {}
            }
        }
    }
    out
}

/// Signed area of a closed polygon (CCW positive).
pub fn polygon_area(pl: &[P2]) -> f64 {
    let n = pl.len();
    if n < 3 {
        return 0.0;
    }
    (0..n).map(|i| cross(pl[i], pl[(i + 1) % n])).sum::<f64>() / 2.0
}

/// Even-odd point-in-polygon test against several loops.
pub fn inside_even_odd(p: P2, loops: &[Polyline]) -> bool {
    let mut inside = false;
    for l in loops {
        let n = l.len();
        for i in 0..n {
            let (a, b) = (l[i], l[(i + 1) % n]);
            if (a[1] > p[1]) != (b[1] > p[1])
                && p[0] < a[0] + (p[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])
            {
                inside = !inside;
            }
        }
    }
    inside
}

/// Point on `pl` closest to `p`.
pub fn nearest_on_polyline(pl: &[P2], p: P2) -> Option<P2> {
    if pl.len() == 1 {
        return Some(pl[0]);
    }
    pl.windows(2)
        .map(|w| {
            let d = sub(w[1], w[0]);
            let l2 = dot(d, d);
            let t = if l2 < 1e-18 {
                0.0
            } else {
                (dot(sub(p, w[0]), d) / l2).clamp(0.0, 1.0)
            };
            add(w[0], mul(d, t))
        })
        .min_by(|a, b| dist(*a, p).total_cmp(&dist(*b, p)))
}

/// Parts of `pl` inside the circle (c, r).
pub fn clip_polyline_circle(pl: &[P2], c: P2, r: f64) -> Vec<Polyline> {
    let inside = |p: P2| dist(p, c) <= r;
    let mut out = Vec::new();
    if pl.len() == 1 {
        if inside(pl[0]) {
            out.push(pl.to_vec());
        }
        return out;
    }
    let mut cur: Polyline = Vec::new();
    for w in pl.windows(2) {
        let (a, b) = (w[0], w[1]);
        let d = sub(b, a);
        let f = sub(a, c);
        let qa = dot(d, d);
        let qb = 2.0 * dot(f, d);
        let qc = dot(f, f) - r * r;
        let mut params = vec![0.0];
        if qa > 1e-18 {
            let disc = qb * qb - 4.0 * qa * qc;
            if disc > 0.0 {
                let s = disc.sqrt();
                for t in [(-qb - s) / (2.0 * qa), (-qb + s) / (2.0 * qa)] {
                    if t > 0.0 && t < 1.0 {
                        params.push(t);
                    }
                }
            }
        }
        params.push(1.0);
        for k in 0..params.len() - 1 {
            let (t0, t1) = (params[k], params[k + 1]);
            if t1 - t0 < 1e-12 {
                continue;
            }
            let (p0, p1) = (lerp(a, b, t0), lerp(a, b, t1));
            if inside(lerp(a, b, (t0 + t1) / 2.0)) {
                match cur.last() {
                    None => cur.push(p0),
                    Some(&last) if dist(last, p0) > 1e-9 => {
                        flush(&mut cur, &mut out);
                        cur.push(p0);
                    }
                    _ => {}
                }
                cur.push(p1);
            } else {
                flush(&mut cur, &mut out);
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}

fn flush(cur: &mut Polyline, out: &mut Vec<Polyline>) {
    if cur.len() >= 2 {
        out.push(std::mem::take(cur));
    } else {
        cur.clear();
    }
}

/// Regular CCW polygon approximating a circle.
pub fn circle_polygon(c: P2, r: f64, n: usize) -> Polyline {
    (0..n)
        .map(|i| {
            let a = std::f64::consts::TAU * i as f64 / n as f64;
            [c[0] + r * a.cos(), c[1] + r * a.sin()]
        })
        .collect()
}

/// Sutherland–Hodgman clip of a closed polygon by a convex CCW window.
pub fn clip_polygon_convex(poly: &[P2], window: &[P2]) -> Polyline {
    let mut out: Polyline = poly.to_vec();
    for i in 0..window.len() {
        if out.is_empty() {
            break;
        }
        let a = window[i];
        let b = window[(i + 1) % window.len()];
        let inside = |p: P2| cross(sub(b, a), sub(p, a)) >= 0.0;
        let input = std::mem::take(&mut out);
        for j in 0..input.len() {
            let p = input[j];
            let q = input[(j + 1) % input.len()];
            match (inside(p), inside(q)) {
                (true, true) => out.push(q),
                (true, false) => out.extend(line_intersection(p, q, a, b)),
                (false, true) => {
                    out.extend(line_intersection(p, q, a, b));
                    out.push(q);
                }
                (false, false) => {}
            }
        }
    }
    out
}

/// Hatch segments filling `loops` (even-odd) with lines at `angle_deg`,
/// `spacing` apart. Lines sit on a fixed grid so adjacent regions match up.
pub fn hatch_lines(loops: &[Polyline], angle_deg: f64, spacing: f64) -> Vec<(P2, P2)> {
    let (s, c) = angle_deg.to_radians().sin_cos();
    // Rotate by -angle so hatch lines become horizontal.
    let to_r = |p: P2| [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];
    let from_r = |p: P2| [p[0] * c - p[1] * s, p[0] * s + p[1] * c];
    let rl: Vec<Polyline> = loops
        .iter()
        .map(|l| l.iter().map(|&p| to_r(p)).collect())
        .collect();
    let Some(b) = bbox_of(rl.iter().flatten()) else {
        return Vec::new();
    };
    if spacing <= 0.0 {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut y = (b[0][1] / spacing).floor() * spacing + spacing * 0.5;
    while y < b[1][1] {
        let mut xs = Vec::new();
        for l in &rl {
            for i in 0..l.len() {
                let p = l[i];
                let q = l[(i + 1) % l.len()];
                if (p[1] <= y) != (q[1] <= y) {
                    xs.push(p[0] + (y - p[1]) * (q[0] - p[0]) / (q[1] - p[1]));
                }
            }
        }
        xs.sort_by(f64::total_cmp);
        for pair in xs.as_chunks::<2>().0 {
            if pair[1] - pair[0] > 1e-9 {
                out.push((from_r([pair[0], y]), from_r([pair[1], y])));
            }
        }
        y += spacing;
    }
    out
}

/// The region a detail or crop keeps: a circle, or a closed polygon (any
/// shape; holes are not modelled).
#[derive(Debug, Clone, PartialEq)]
pub enum ClipRegion {
    Circle(P2, f64),
    Polygon(Polyline),
}

impl ClipRegion {
    /// A `w` × `h` rectangle centred on `c`.
    pub fn rect(c: P2, w: f64, h: f64) -> Self {
        let (a, b) = (w.abs() / 2.0, h.abs() / 2.0);
        ClipRegion::Polygon(vec![
            [c[0] - a, c[1] - b],
            [c[0] + a, c[1] - b],
            [c[0] + a, c[1] + b],
            [c[0] - a, c[1] + b],
        ])
    }
    pub fn contains(&self, p: P2) -> bool {
        match self {
            ClipRegion::Circle(c, r) => dist(p, *c) <= *r,
            ClipRegion::Polygon(poly) => inside_even_odd(p, std::slice::from_ref(poly)),
        }
    }
    /// Parts of `pl` inside the region.
    pub fn clip(&self, pl: &[P2]) -> Vec<Polyline> {
        match self {
            ClipRegion::Circle(c, r) => clip_polyline_circle(pl, *c, *r),
            ClipRegion::Polygon(poly) => clip_polyline_polygon(pl, poly),
        }
    }
    pub fn bounds(&self) -> Bbox {
        match self {
            ClipRegion::Circle(c, r) => [[c[0] - r, c[1] - r], [c[0] + r, c[1] + r]],
            ClipRegion::Polygon(poly) => bbox_of(poly).unwrap_or([[0.0; 2]; 2]),
        }
    }
    /// A convex CCW window equal to the region, when there is one (hatch
    /// loops are clipped by Sutherland–Hodgman, which needs it).
    fn convex_window(&self) -> Option<Polyline> {
        match self {
            ClipRegion::Circle(c, r) => Some(circle_polygon(*c, *r, 96)),
            ClipRegion::Polygon(poly) => {
                let mut w = poly.clone();
                if polygon_area(&w) < 0.0 {
                    w.reverse();
                }
                is_convex(&w).then_some(w)
            }
        }
    }
}

/// Whether a closed polygon is convex (either orientation; collinear
/// corners allowed).
pub fn is_convex(poly: &[P2]) -> bool {
    let n = poly.len();
    if n < 3 {
        return false;
    }
    let mut sign = 0.0;
    for i in 0..n {
        let c = cross(
            sub(poly[(i + 1) % n], poly[i]),
            sub(poly[(i + 2) % n], poly[(i + 1) % n]),
        );
        if c.abs() < 1e-12 {
            continue;
        }
        if sign == 0.0 {
            sign = c.signum();
        } else if c.signum() != sign {
            return false;
        }
    }
    sign != 0.0
}

/// Parts of `pl` inside the closed polygon `poly` (even-odd, so a
/// non-convex outline works).
pub fn clip_polyline_polygon(pl: &[P2], poly: &[P2]) -> Vec<Polyline> {
    let inside = |p: P2| inside_even_odd(p, &[poly.to_vec()]);
    let mut out = Vec::new();
    if poly.len() < 3 {
        return out;
    }
    if pl.len() == 1 {
        if inside(pl[0]) {
            out.push(pl.to_vec());
        }
        return out;
    }
    let n = poly.len();
    let mut cur: Polyline = Vec::new();
    for w in pl.windows(2) {
        let (a, b) = (w[0], w[1]);
        let d = sub(b, a);
        let mut params = vec![0.0];
        for i in 0..n {
            let (p, q) = (poly[i], poly[(i + 1) % n]);
            let e = sub(q, p);
            let den = cross(d, e);
            if den.abs() < 1e-18 {
                continue;
            }
            let t = cross(sub(p, a), e) / den;
            let u = cross(sub(p, a), d) / den;
            if t > 0.0 && t < 1.0 && (-1e-12..=1.0 + 1e-12).contains(&u) {
                params.push(t);
            }
        }
        params.push(1.0);
        params.sort_by(f64::total_cmp);
        for k in 0..params.len() - 1 {
            let (t0, t1) = (params[k], params[k + 1]);
            if t1 - t0 < 1e-12 {
                continue;
            }
            let (p0, p1) = (lerp(a, b, t0), lerp(a, b, t1));
            if inside(lerp(a, b, (t0 + t1) / 2.0)) {
                match cur.last() {
                    None => cur.push(p0),
                    Some(&last) if dist(last, p0) > 1e-9 => {
                        flush(&mut cur, &mut out);
                        cur.push(p0);
                    }
                    _ => {}
                }
                cur.push(p1);
            } else {
                flush(&mut cur, &mut out);
            }
        }
    }
    flush(&mut cur, &mut out);
    out
}

/// Hatch segments clipped to a closed polygon (crops that are not convex,
/// where the hatch loops themselves cannot be clipped).
pub fn clip_segments_polygon(segs: Vec<(P2, P2)>, poly: &[P2]) -> Vec<(P2, P2)> {
    segs.into_iter()
        .flat_map(|(a, b)| clip_polyline_polygon(&[a, b], poly))
        .filter_map(|pl| Some((*pl.first()?, *pl.last()?)))
        .collect()
}

/// Geometry of a detail view: everything inside the circle (center, radius)
/// of the parent, re-centred on the circle centre (still at scale 1).
pub fn detail_geometry(parent: &ViewGeometry, center: P2, radius: f64) -> ViewGeometry {
    clip_geometry(parent, &ClipRegion::Circle(center, radius), center)
}

/// Everything of `parent` inside `region`, shifted so `origin` becomes the
/// local origin. Hatch loops are clipped when the region is convex; else
/// they are kept whole and the renderer clips their lines (see
/// [`clip_segments_polygon`]).
pub fn clip_geometry(parent: &ViewGeometry, region: &ClipRegion, origin: P2) -> ViewGeometry {
    let shift = |p: P2| sub(p, origin);
    let clip_all = |list: &[Polyline]| -> Vec<Polyline> {
        list.iter()
            .flat_map(|pl| region.clip(pl))
            .map(|pl| pl.into_iter().map(shift).collect())
            .collect()
    };
    let window = region.convex_window();
    // Regions and their bodies stay paired when a region falls outside.
    let hatch: Vec<(Vec<Polyline>, String)> = parent
        .hatch
        .iter()
        .enumerate()
        .map(|(i, loops)| {
            let r: Vec<Polyline> = loops
                .iter()
                .map(|l| match &window {
                    Some(w) => clip_polygon_convex(l, w),
                    None => l.clone(),
                })
                .filter(|l| l.len() >= 3)
                .map(|l| l.into_iter().map(shift).collect())
                .collect();
            (r, parent.hatch_bodies.get(i).cloned().unwrap_or_default())
        })
        .filter(|(r, _)| !r.is_empty())
        .collect();
    let rb = region.bounds();
    let (shade, shade_clips) = match &parent.shade {
        Some(img)
            if img.min[0] < rb[1][0]
                && rb[0][0] < img.max[0]
                && img.min[1] < rb[1][1]
                && rb[0][1] < img.max[1] =>
        {
            let mut clips: Vec<ImageClip> =
                parent.shade_clips.iter().map(|c| c.shift(origin)).collect();
            clips.push(ImageClip::from_region(region).shift(origin));
            (
                Some(ShadeImage {
                    min: shift(img.min),
                    max: shift(img.max),
                    png: img.png.clone(),
                }),
                clips,
            )
        }
        _ => (None, Vec::new()),
    };
    let bends: Vec<BendLine> = parent
        .bends
        .iter()
        .flat_map(|b| {
            region.clip(&b.line).into_iter().filter_map(move |pl| {
                let a = shift(*pl.first()?);
                let z = shift(*pl.last()?);
                (dist(a, z) > 1e-9).then(|| BendLine {
                    id: b.id.clone(),
                    line: [a, z],
                    direction: b.direction.clone(),
                    angle: b.angle,
                })
            })
        })
        .collect();
    ViewGeometry {
        shade,
        shade_clips,
        bends,
        visible: clip_all(&parent.visible),
        hidden: clip_all(&parent.hidden),
        smooth: clip_all(&parent.smooth),
        outlines: clip_all(&parent.outlines),
        threads: clip_all(&parent.threads),
        explode_lines: clip_all(&parent.explode_lines),
        edges: parent
            .edges
            .iter()
            .flat_map(|(id, pl)| {
                region
                    .clip(pl)
                    .into_iter()
                    .map(move |p| (id.clone(), p.into_iter().map(shift).collect()))
            })
            .collect(),
        circles: parent
            .circles
            .iter()
            // A detail of a large arc shows the arc but not its centre: the
            // circle still has to be there for a radius dimension.
            .filter(|(_, c, r)| {
                region.contains(*c) || {
                    let ring: Polyline = (0..=72)
                        .map(|i| {
                            let a = f64::from(i) * std::f64::consts::TAU / 72.0;
                            [c[0] + r * a.cos(), c[1] + r * a.sin()]
                        })
                        .collect();
                    !region.clip(&ring).is_empty()
                }
            })
            .map(|(id, c, r)| (id.clone(), shift(*c), *r))
            .collect(),
        vertices: parent
            .vertices
            .iter()
            .filter(|(_, p)| region.contains(*p))
            .map(|(id, p)| (id.clone(), shift(*p)))
            .collect(),
        hatch: hatch.iter().map(|(r, _)| r.clone()).collect(),
        bbox: Some([shift(rb[0]), shift(rb[1])]),
        origin: parent.origin,
        faces: parent
            .faces
            .iter()
            .filter_map(|f| {
                let lines: Vec<Polyline> = f
                    .lines
                    .iter()
                    .flat_map(|pl| region.clip(pl))
                    .map(|pl| pl.into_iter().map(shift).collect())
                    .collect();
                let circle = f
                    .circle
                    .filter(|(c, _)| region.contains(*c))
                    .map(|(c, r)| (shift(c), r));
                let point = f.point.filter(|p| region.contains(*p)).map(shift);
                (!lines.is_empty() || circle.is_some() || point.is_some() || !f.edges.is_empty())
                    .then(|| ViewFace {
                        id: f.id.clone(),
                        edges: f.edges.clone(),
                        lines,
                        point,
                        circle,
                    })
            })
            .collect(),
        hatch_bodies: if parent.hatch_bodies.is_empty() {
            Vec::new()
        } else {
            hatch.into_iter().map(|(_, b)| b).collect()
        },
        cut_line: None,
        notes: Vec::new(),
    }
}

/// A cropped view: what lies inside `poly`, in the view's own coordinates.
/// Edges, circles, vertices and faces cut away are dropped, so annotations
/// on them can tell they were cropped out. The box is the crop's, limited
/// to what the view drew.
pub fn crop_geometry(g: &ViewGeometry, poly: &[P2]) -> ViewGeometry {
    let mut out = clip_geometry(g, &ClipRegion::Polygon(poly.to_vec()), [0.0, 0.0]);
    // Face boundaries are edge names: keep only names that survive.
    let kept: std::collections::HashSet<&str> = out
        .edges
        .iter()
        .map(|(id, _)| id.as_str())
        .chain(out.circles.iter().map(|(id, _, _)| id.as_str()))
        .collect();
    let faces = std::mem::take(&mut out.faces);
    out.faces = faces
        .into_iter()
        .filter_map(|mut f| {
            f.edges.retain(|e| kept.contains(e.as_str()));
            (!f.edges.is_empty() || !f.lines.is_empty() || f.circle.is_some()).then_some(f)
        })
        .collect();
    let own = g.bounds();
    let cb = out.bbox.unwrap_or(own);
    let min_x = own[0][0].max(cb[0][0]);
    let min_y = own[0][1].max(cb[0][1]);
    let max_x = own[1][0].min(cb[1][0]);
    let max_y = own[1][1].min(cb[1][1]);
    out.bbox = Some(if min_x <= max_x && min_y <= max_y {
        [[min_x, min_y], [max_x, max_y]]
    } else {
        cb
    });
    out.cut_line = g.cut_line;
    out.notes = g.notes.clone();
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clip_segment_through_circle() {
        let pieces = clip_polyline_circle(&[[-10.0, 0.0], [10.0, 0.0]], [0.0, 0.0], 5.0);
        assert_eq!(pieces.len(), 1);
        assert!((pieces[0][0][0] + 5.0).abs() < 1e-9);
        assert!((pieces[0][1][0] - 5.0).abs() < 1e-9);
    }

    #[test]
    fn clip_polyline_reenters() {
        // A U-shape leaving and re-entering the circle gives two pieces.
        let pl = vec![[-2.0, 0.0], [-2.0, 10.0], [2.0, 10.0], [2.0, 0.0]];
        let pieces = clip_polyline_circle(&pl, [0.0, 0.0], 5.0);
        assert_eq!(pieces.len(), 2);
        for p in &pieces {
            for q in p {
                assert!(len(*q) <= 5.0 + 1e-9);
            }
        }
        // Fully inside: unchanged.
        let inner = vec![[0.0, 0.0], [1.0, 1.0], [2.0, 0.0]];
        assert_eq!(clip_polyline_circle(&inner, [0.0, 0.0], 5.0), vec![inner]);
        // Fully outside: nothing.
        assert!(clip_polyline_circle(&[[6.0, 6.0], [7.0, 7.0]], [0.0, 0.0], 5.0).is_empty());
    }

    #[test]
    fn hatch_square() {
        let sq = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let lines = hatch_lines(std::slice::from_ref(&sq), 0.0, 2.0);
        assert_eq!(lines.len(), 5);
        let diag = hatch_lines(&[sq], 45.0, 2.0);
        assert!(!diag.is_empty());
        for (a, b) in diag {
            let d = sub(b, a);
            assert!((d[0] - d[1]).abs() < 1e-9, "45° lines");
            for p in [a, b] {
                assert!(p[0] > -1e-9 && p[0] < 10.0 + 1e-9 && p[1] > -1e-9 && p[1] < 10.0 + 1e-9);
            }
        }
        // A hole loop removes its interior (even-odd).
        let outer = vec![[0.0, 0.0], [10.0, 0.0], [10.0, 10.0], [0.0, 10.0]];
        let hole = vec![[4.0, 2.0], [6.0, 2.0], [6.0, 8.0], [4.0, 8.0]];
        let split = hatch_lines(&[outer, hole], 0.0, 2.0);
        assert_eq!(split.len(), 8);
    }

    #[test]
    fn clip_against_a_non_convex_polygon() {
        // An L: the bar along y = 5 leaves the L's foot at x = 4 and stays out.
        let l = vec![
            [0.0, 0.0],
            [10.0, 0.0],
            [10.0, 4.0],
            [4.0, 4.0],
            [4.0, 10.0],
            [0.0, 10.0],
        ];
        assert!(!is_convex(&l));
        let pieces = clip_polyline_polygon(&[[-5.0, 2.0], [15.0, 2.0]], &l);
        assert_eq!(pieces.len(), 1);
        assert!((pieces[0][0][0]).abs() < 1e-9 && (pieces[0][1][0] - 10.0).abs() < 1e-9);
        let pieces = clip_polyline_polygon(&[[-5.0, 6.0], [15.0, 6.0]], &l);
        assert_eq!(pieces.len(), 1);
        assert!((pieces[0][1][0] - 4.0).abs() < 1e-9, "{pieces:?}");
        // Entering, leaving and re-entering the notch gives two pieces.
        let u = vec![[2.0, 6.0], [8.0, 6.0], [8.0, 2.0], [2.0, 2.0]];
        assert_eq!(clip_polyline_polygon(&u, &l).len(), 2);
        let segs = clip_segments_polygon(vec![([-1.0, 6.0], [11.0, 6.0])], &l);
        assert_eq!(segs.len(), 1);
        assert!((dist(segs[0].0, segs[0].1) - 4.0).abs() < 1e-9);
        assert!(is_convex(&[[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]]));
    }

    #[test]
    fn crop_keeps_what_is_inside_and_drops_cut_away_references() {
        let g = ViewGeometry {
            visible: vec![vec![[-20.0, 0.0], [20.0, 0.0]]],
            edges: vec![
                ("long".into(), vec![[-20.0, 0.0], [20.0, 0.0]]),
                ("far".into(), vec![[15.0, 5.0], [18.0, 5.0]]),
            ],
            circles: vec![
                ("in".into(), [0.0, 0.0], 2.0),
                ("out".into(), [16.0, 0.0], 1.0),
            ],
            vertices: vec![("v0".into(), [-20.0, 0.0]), ("v1".into(), [1.0, 1.0])],
            faces: vec![ViewFace {
                id: "f".into(),
                edges: vec!["far".into()],
                ..ViewFace::default()
            }],
            hatch: vec![vec![vec![
                [-20.0, -1.0],
                [20.0, -1.0],
                [20.0, 1.0],
                [-20.0, 1.0],
            ]]],
            ..ViewGeometry::default()
        };
        let c = crop_geometry(
            &g,
            &[[-10.0, -10.0], [10.0, -10.0], [10.0, 10.0], [-10.0, 10.0]],
        );
        assert_eq!(c.visible.len(), 1);
        assert!((polyline_length(&c.visible[0]) - 20.0).abs() < 1e-9);
        assert!(c.edge("long").is_some() && c.edge("far").is_none());
        assert!(c.circle("in").is_some() && c.circle("out").is_none());
        assert!(c.vertex("v1").is_some() && c.vertex("v0").is_none());
        assert!(c.faces.is_empty(), "the face's only edge was cropped away");
        // The rectangle is convex: its hatch loop is clipped to it.
        let area: f64 = c.hatch[0].iter().map(|l| polygon_area(l).abs()).sum();
        assert!((area - 40.0).abs() < 1e-6, "{area}");
        let b = c.bounds();
        assert!((b[0][0] + 10.0).abs() < 1e-9 && (b[1][0] - 10.0).abs() < 1e-9);
    }

    #[test]
    fn rectangular_detail_is_recentred() {
        let g = ViewGeometry {
            visible: vec![vec![[0.0, 0.0], [100.0, 0.0]]],
            ..ViewGeometry::default()
        };
        let d = clip_geometry(&g, &ClipRegion::rect([50.0, 0.0], 10.0, 4.0), [50.0, 0.0]);
        assert_eq!(d.visible.len(), 1);
        assert!(
            dist(d.visible[0][0], [-5.0, 0.0]) < 1e-9 && dist(d.visible[0][1], [5.0, 0.0]) < 1e-9
        );
        assert_eq!(d.bounds(), [[-5.0, -2.0], [5.0, 2.0]]);
    }

    #[test]
    fn circle_fit() {
        let (c, r) = circle_3pt([1.0, 0.0], [0.0, 1.0], [-1.0, 0.0]).unwrap();
        assert!(len(c) < 1e-9 && (r - 1.0).abs() < 1e-9);
    }

    #[test]
    fn crop_outside_view_does_not_invert_bbox() {
        let g = ViewGeometry {
            visible: vec![vec![[0.0, 0.0], [10.0, 10.0]]],
            ..ViewGeometry::default()
        };
        let c = crop_geometry(
            &g,
            &[[50.0, 50.0], [70.0, 50.0], [70.0, 60.0], [50.0, 60.0]],
        );
        let b = c.bounds();
        assert!(
            b[0][0] <= b[1][0] && b[0][1] <= b[1][1],
            "inverted bbox: {b:?}"
        );
        assert_eq!(b, [[50.0, 50.0], [70.0, 60.0]]);
    }
}
