//! View directions (orthographic frames), the geometry-provider interface and
//! the per-sheet view pipeline.

use crate::geom::{self, clip_geometry, ClipRegion, ViewGeometry, P2};
use crate::model::{Orientation, ProjDir, Projection, Sheet, SourceRef, ViewKind};
use crate::{DrawingError, Result};
use std::collections::HashMap;

pub type V3 = [f64; 3];

pub fn v3_add(a: V3, b: V3) -> V3 {
    [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
pub fn v3_sub(a: V3, b: V3) -> V3 {
    [a[0] - b[0], a[1] - b[1], a[2] - b[2]]
}
pub fn v3_mul(a: V3, s: f64) -> V3 {
    [a[0] * s, a[1] * s, a[2] * s]
}
pub fn v3_dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}
pub fn v3_cross(a: V3, b: V3) -> V3 {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
pub fn v3_norm(a: V3) -> Option<V3> {
    let l = v3_dot(a, a).sqrt();
    (l > 1e-12).then(|| v3_mul(a, 1.0 / l))
}

/// Orthographic camera: `dir` is the viewing direction (from the eye into
/// the model), `up` the model direction drawn upward on the sheet. Both unit
/// and perpendicular.
#[derive(Debug, Clone, Copy, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ViewFrame {
    pub dir: V3,
    pub up: V3,
}

impl ViewFrame {
    /// Builds an orthonormal frame, repairing an `up` that is not
    /// perpendicular to `dir`.
    pub fn new(dir: V3, up: V3) -> Self {
        let dir = v3_norm(dir).unwrap_or([0.0, 1.0, 0.0]);
        let up = v3_norm(v3_sub(up, v3_mul(dir, v3_dot(up, dir))))
            .or_else(|| {
                // `up` parallel to `dir`: pick any perpendicular axis.
                let alt = if dir[2].abs() < 0.9 {
                    [0.0, 0.0, 1.0]
                } else {
                    [0.0, 1.0, 0.0]
                };
                v3_norm(v3_sub(alt, v3_mul(dir, v3_dot(alt, dir))))
            })
            .unwrap_or([0.0, 0.0, 1.0]);
        Self { dir, up }
    }
    /// Model direction drawn to the right.
    pub fn right(&self) -> V3 {
        v3_cross(self.dir, self.up)
    }
    /// Toward the viewer.
    pub fn toward(&self) -> V3 {
        v3_mul(self.dir, -1.0)
    }
    /// Model point → view-local 2D.
    pub fn project(&self, p: V3, origin: V3) -> P2 {
        let d = v3_sub(p, origin);
        [v3_dot(d, self.right()), v3_dot(d, self.up)]
    }
    /// View-local 2D → model point on the plane through `origin`.
    pub fn unproject(&self, p: P2, origin: V3) -> V3 {
        v3_add(
            origin,
            v3_add(v3_mul(self.right(), p[0]), v3_mul(self.up, p[1])),
        )
    }
    /// Sheet-plane direction → model direction.
    pub fn sheet_to_model(&self, d: P2) -> V3 {
        v3_add(v3_mul(self.right(), d[0]), v3_mul(self.up, d[1]))
    }

    /// The frame seen from the `m` side of this one: rotates by 90° about the
    /// axis that takes the toward-viewer vector onto `m` (a unit vector in the
    /// sheet plane). This is how glass-box projection unfolds.
    fn unfold(&self, m: V3) -> Self {
        let k = v3_cross(self.toward(), m);
        let rot = |v: V3| v3_add(v3_mul(k, v3_dot(k, v)), v3_cross(k, v));
        Self::new(rot(self.dir), rot(self.up))
    }
}

pub fn orientation_frame(o: &Orientation) -> ViewFrame {
    const X: V3 = [1.0, 0.0, 0.0];
    const Y: V3 = [0.0, 1.0, 0.0];
    const Z: V3 = [0.0, 0.0, 1.0];
    let neg = |v: V3| v3_mul(v, -1.0);
    match *o {
        Orientation::Front => ViewFrame::new(Y, Z),
        Orientation::Back => ViewFrame::new(neg(Y), Z),
        Orientation::Top => ViewFrame::new(neg(Z), Y),
        Orientation::Bottom => ViewFrame::new(Z, neg(Y)),
        Orientation::Right => ViewFrame::new(neg(X), Z),
        Orientation::Left => ViewFrame::new(X, Z),
        // Eye at front-right-top.
        Orientation::Isometric => ViewFrame::new([-1.0, 1.0, -1.0], Z),
        // Equal foreshortening of X and Y, Z less foreshortened.
        Orientation::Dimetric => ViewFrame::new([-1.0, 1.0, -0.5], Z),
        Orientation::Custom { dir, up } => ViewFrame::new(dir, up),
    }
}

/// Frame of a view projected from `parent` toward sheet direction `d`.
///
/// Third angle: the view placed on the right shows the model as seen from
/// the right. First angle: it shows the model as seen from the left.
/// Diagonal directions give an isometric view from the corner of the
/// parent's glass box that the projection convention maps to that quadrant.
pub fn projected_frame(parent: &ViewFrame, d: ProjDir, projection: Projection) -> ViewFrame {
    let s = d.vector();
    let sign = match projection {
        Projection::ThirdAngle => 1.0,
        Projection::FirstAngle => -1.0,
    };
    if d.is_diagonal() {
        let eye = v3_add(
            parent.toward(),
            parent.sheet_to_model([sign * s[0], sign * s[1]]),
        );
        return ViewFrame::new(v3_mul(eye, -1.0), parent.up);
    }
    parent.unfold(parent.sheet_to_model([sign * s[0], sign * s[1]]))
}

/// Sheet direction a section looks toward: the right-hand normal of the
/// cutting line `line[0] → line[1]` (the arrows point this way).
pub fn section_view_dir_2d(line: &[P2; 2]) -> P2 {
    let d = geom::sub(line[1], line[0]);
    geom::norm_or([d[1], -d[0]], [0.0, -1.0])
}

pub fn section_frame(parent: &ViewFrame, line: &[P2; 2]) -> ViewFrame {
    let n = section_view_dir_2d(line);
    // The observer stands on the -n side, like a third-angle projection
    // toward -n.
    upright(parent.unfold(parent.sheet_to_model([-n[0], -n[1]])))
}

/// Glass-box unfolding can leave a removed view upside down (e.g. a section
/// looking toward the front, cut in the top view). Views with a horizontal
/// line of sight are turned so model +Z (our up axis) reads upward; this is
/// a 180° in-plane rotation, never a mirror.
fn upright(mut f: ViewFrame) -> ViewFrame {
    if f.dir[2].abs() < 0.99 && f.up[2] < -1e-9 {
        f.up = v3_mul(f.up, -1.0);
    }
    f
}

/// Looking perpendicular to an edge with sheet direction `edge_dir`, from the
/// `side` of it (sheet vector from the edge toward where the view sits).
pub fn auxiliary_frame(parent: &ViewFrame, edge_dir: P2, side: P2) -> ViewFrame {
    let e = geom::norm_or(edge_dir, [1.0, 0.0]);
    let mut n = geom::perp(e);
    if geom::dot(n, side) < 0.0 {
        n = geom::mul(n, -1.0);
    }
    upright(parent.unfold(parent.sheet_to_model(n)))
}

/// Cutting plane for a section view, in model space.
#[derive(Debug, Clone, PartialEq)]
pub struct SectionCut {
    pub point: V3,
    /// Points away from the observer (material on this side is kept).
    pub normal: V3,
    /// Only keep material within this distance behind the plane.
    pub depth: Option<f64>,
    pub half: bool,
    /// Stepped or aligned cutting lines: one piece per cutting plane (see
    /// [`crate::cutpath`]). Empty for a straight cut through `point`.
    pub pieces: Vec<crate::cutpath::CutPiece>,
    /// Where pieces meet; the section view draws no line there.
    pub seams: Vec<crate::cutpath::Seam>,
    /// Bodies left whole (see `ViewKind::Section::uncut`).
    pub uncut: Vec<String>,
}

impl SectionCut {
    /// A straight cut through `point`.
    pub fn plane(point: V3, normal: V3, depth: Option<f64>, half: bool) -> Self {
        Self {
            point,
            normal,
            depth,
            half,
            pieces: Vec::new(),
            seams: Vec::new(),
            uncut: Vec::new(),
        }
    }

    /// Whether `body` (an id, or an instance path `a/b/c`) is left whole.
    pub fn leaves_whole(&self, body: &str) -> bool {
        self.uncut.iter().any(|u| {
            body == u
                || body
                    .strip_prefix(u.as_str())
                    .is_some_and(|rest| rest.starts_with('/'))
        })
    }
}

#[derive(Debug, Clone, Default, PartialEq)]
pub struct ProjectOptions {
    pub hidden: bool,
    pub tangent: bool,
    pub threads: bool,
    /// Assemblies: how far exploded (see [`crate::model::View::exploded`]).
    pub exploded: Option<String>,
    /// Broken-out sections to cut before projecting.
    pub broken_out: Vec<BrokenOutCut>,
    /// Also render the shaded picture ([`crate::geom::ViewGeometry::shade`]).
    pub shaded: bool,
}

/// A broken-out section as the provider gets it: `region` in the view's
/// local coordinates (origin as the provider places it for a plain
/// projection), cut from the viewer's side to `depth` mm behind the
/// model's nearest extent (≤ 0: half way through), or to the depth of
/// model point `to`.
#[derive(Debug, Clone, PartialEq)]
pub struct BrokenOutCut {
    pub region: Vec<P2>,
    pub depth: f64,
    pub to: Option<V3>,
}

/// A view's explode state: its own, else the nearest parent's, so a
/// projected or section view of an exploded assembly view is exploded too.
fn exploded_of(sheet: &Sheet, v: &crate::model::View) -> Option<String> {
    let mut cur = Some(v);
    for _ in 0..=sheet.views.len() {
        let x = cur?;
        if x.exploded.is_some() {
            return x.exploded.clone();
        }
        cur = x.parent().and_then(|p| sheet.view(p));
    }
    None
}

/// Where a detail view's region sits in its parent (view-local).
pub fn detail_region(center: P2, radius: f64, rect: Option<[f64; 2]>) -> ClipRegion {
    match rect {
        Some([w, h]) if w > 0.0 && h > 0.0 => ClipRegion::rect(center, w, h),
        _ => ClipRegion::Circle(center, radius),
    }
}

/// The local point a reference names in a view's geometry: a point, a
/// vertex, an edge's circle centre or midpoint, a face's circle centre or
/// centroid.
pub fn target_point(g: &ViewGeometry, t: &crate::model::GeomTarget) -> Option<P2> {
    use crate::model::GeomTarget;
    match t {
        GeomTarget::Point(p) => Some(*p),
        GeomTarget::Vertex(id) => g.vertex(id),
        GeomTarget::Edge(id) => g
            .circle(id)
            .map(|(c, _)| c)
            .or_else(|| g.edge(id).map(|pl| geom::polyline_midpoint(pl))),
        GeomTarget::Face(id) => g.face(id).and_then(|f| f.circle.map(|c| c.0).or(f.point)),
    }
}

/// Source of hidden-line-removed view geometry. The server implements it
/// with OCCT HLR; tests use [`crate::MockProvider`].
pub trait ViewProvider {
    /// Project the model with an orthographic camera. The returned geometry
    /// is view-local (`origin` = model point at local 0,0).
    fn project(
        &self,
        source: &SourceRef,
        frame: &ViewFrame,
        options: &ProjectOptions,
    ) -> Result<ViewGeometry>;

    /// Cut the model by `cut` and project what lies behind the plane. Must
    /// fill `hatch` with the cut faces and use `origin` as the local origin so
    /// the section aligns with its parent.
    fn section(
        &self,
        source: &SourceRef,
        frame: &ViewFrame,
        cut: &SectionCut,
        origin: [f64; 3],
        options: &ProjectOptions,
    ) -> Result<ViewGeometry>;

    /// A named plane of the model (Component plane feature, or a model
    /// datum on a planar face) as (point, unit normal), for sections cut on
    /// a named plane. Providers without named planes return `None`.
    fn plane(&self, _source: &SourceRef, _name: &str) -> Option<(V3, V3)> {
        None
    }
}

fn base_source<'a>(sheet: &'a Sheet, id: &str) -> Result<&'a SourceRef> {
    let mut cur = id;
    for _ in 0..=sheet.views.len() {
        let v = sheet
            .view(cur)
            .ok_or_else(|| DrawingError::ViewNotFound(cur.to_string()))?;
        match &v.kind {
            ViewKind::Base { source, .. } => return Ok(source),
            _ => cur = v.parent().unwrap_or_default(),
        }
    }
    Err(DrawingError::Cycle(id.to_string()))
}

/// Camera of view `id`. `geoms` is needed only for auxiliary views (edge
/// direction in the parent).
pub fn view_frame(
    sheet: &Sheet,
    id: &str,
    geoms: Option<&HashMap<String, ViewGeometry>>,
) -> Result<ViewFrame> {
    frame_rec(sheet, id, geoms, 0)
}

fn frame_rec(
    sheet: &Sheet,
    id: &str,
    geoms: Option<&HashMap<String, ViewGeometry>>,
    depth: usize,
) -> Result<ViewFrame> {
    if depth > sheet.views.len() {
        return Err(DrawingError::Cycle(id.to_string()));
    }
    let v = sheet
        .view(id)
        .ok_or_else(|| DrawingError::ViewNotFound(id.to_string()))?;
    let parent = |p: &str| frame_rec(sheet, p, geoms, depth + 1);
    Ok(match &v.kind {
        ViewKind::Base { orientation, .. } => orientation_frame(orientation),
        ViewKind::Projected {
            parent: p,
            direction,
        } => projected_frame(&parent(p)?, *direction, sheet.projection),
        ViewKind::Section {
            parent: p, line, ..
        } => {
            // A plane-defined cut's line comes with its geometry.
            let l = geoms
                .and_then(|g| g.get(id))
                .and_then(|g| g.cut_line)
                .unwrap_or(*line);
            section_frame(&parent(p)?, &l)
        }
        ViewKind::Detail { parent: p, .. } => parent(p)?,
        ViewKind::Auxiliary { parent: p, edge } => {
            let pf = parent(p)?;
            let pv = sheet
                .view(p)
                .ok_or_else(|| DrawingError::ViewNotFound(p.clone()))?;
            let pl = geoms
                .and_then(|g| g.get(p.as_str()))
                .and_then(|g| g.edge(edge))
                .filter(|pl| pl.len() >= 2)
                .ok_or_else(|| {
                    DrawingError::InvalidView(id.into(), format!("edge {edge} not found in {p}"))
                })?;
            let (a, b) = (pl[0], pl[pl.len() - 1]);
            let edge_mid = pv.to_sheet(geom::mid(a, b));
            auxiliary_frame(&pf, geom::sub(b, a), geom::sub(v.position, edge_mid))
        }
    })
}

/// Whether any detail view derived from `id` (directly or through nested
/// details) asks to be shaded, so the provider renders the parent's picture
/// for the detail to clip.
fn has_shaded_detail_descendant(sheet: &Sheet, id: &str) -> bool {
    sheet.views.iter().any(|v| {
        if !v.shaded || !v.breaks.is_empty() {
            return false;
        }
        let mut cur = v;
        for _ in 0..=sheet.views.len() {
            let ViewKind::Detail { parent, .. } = &cur.kind else {
                return false;
            };
            if parent == id {
                return true;
            }
            let Some(next) = sheet.view(parent) else {
                return false;
            };
            cur = next;
        }
        false
    })
}

/// Computes geometry for every view on a sheet, parents first. Detail views
/// are derived by clipping their parent; everything else asks `provider`.
pub fn compute_sheet_geometry(
    sheet: &Sheet,
    provider: &dyn ViewProvider,
) -> Result<HashMap<String, ViewGeometry>> {
    let mut out: HashMap<String, ViewGeometry> = HashMap::new();
    let mut pending: Vec<&crate::model::View> = sheet.views.iter().collect();
    while !pending.is_empty() {
        let before = pending.len();
        let mut rest = Vec::new();
        for v in pending {
            let deps = v.parent().into_iter().chain(
                v.broken_out
                    .iter()
                    .filter_map(|b| b.to.as_ref())
                    .map(|r| r.view.as_str()),
            );
            let mut waiting = false;
            for p in deps {
                if !out.contains_key(p) {
                    if sheet.view(p).is_none() {
                        return Err(DrawingError::ViewNotFound(p.to_string()));
                    }
                    waiting = true;
                }
            }
            if waiting {
                rest.push(v);
                continue;
            }
            let mut broken_out = Vec::new();
            for b in v.broken_out.iter().filter(|b| b.region.len() >= 3) {
                let to = match &b.to {
                    None => None,
                    Some(r) => {
                        let g = &out[r.view.as_str()];
                        let p = target_point(g, &r.target).ok_or_else(|| {
                            DrawingError::InvalidView(
                                v.id.clone(),
                                format!("broken-out depth point not found in view {}", r.view),
                            )
                        })?;
                        Some(view_frame(sheet, &r.view, Some(&out))?.unproject(p, g.origin))
                    }
                };
                broken_out.push(BrokenOutCut {
                    region: b.region.clone(),
                    depth: b.depth,
                    to,
                });
            }
            let options = ProjectOptions {
                hidden: v.show_hidden,
                tangent: v.show_tangent,
                threads: v.show_threads,
                exploded: exploded_of(sheet, v),
                shaded: (v.shaded || has_shaded_detail_descendant(sheet, &v.id))
                    && v.breaks.is_empty()
                    && broken_out.is_empty(),
                broken_out,
            };
            let g = match &v.kind {
                ViewKind::Detail {
                    parent,
                    center,
                    radius,
                    on,
                    rect,
                    ..
                } => {
                    let pg = &out[parent.as_str()];
                    let c = geom::detail_center(pg, *center, on.as_ref());
                    clip_geometry(pg, &detail_region(c, *radius, *rect), c)
                }
                ViewKind::Section {
                    parent,
                    line,
                    depth,
                    half,
                    path,
                    aligned,
                    plane,
                    uncut,
                    ..
                } => {
                    let pf = view_frame(sheet, parent, Some(&out))?;
                    let pg = &out[parent.as_str()];
                    let origin = pg.origin;
                    let source = base_source(sheet, &v.id)?;
                    // A model plane replaces the drawn line (and any path).
                    let model_line = match plane {
                        Some(p) => {
                            let named = p.datum.as_deref().and_then(|n| provider.plane(source, n));
                            let (pt, n) = crate::section::plane_of(p, named).ok_or_else(|| {
                                DrawingError::InvalidView(
                                    v.id.clone(),
                                    match &p.datum {
                                        Some(d) => {
                                            format!("cutting plane `{d}` not found in the model")
                                        }
                                        None => {
                                            "cutting plane needs point and normal, or datum".into()
                                        }
                                    },
                                )
                            })?;
                            Some(
                                crate::section::plane_line(&pf, origin, pt, n, pg.bounds())
                                    .ok_or_else(|| {
                                        DrawingError::InvalidView(
                                            v.id.clone(),
                                            "the cutting plane is not seen edge-on in the parent view"
                                                .into(),
                                        )
                                    })?,
                            )
                        }
                        None => None,
                    };
                    let line = model_line.unwrap_or(*line);
                    let frame = section_frame(&pf, &line);
                    let mut cut =
                        SectionCut::plane(pf.unproject(line[0], origin), frame.dir, *depth, *half);
                    if path.len() >= 3 && model_line.is_none() {
                        (cut.pieces, cut.seams) =
                            crate::cutpath::cut_pieces(&pf, origin, path, *aligned);
                    }
                    cut.uncut.clone_from(uncut);
                    let mut g = provider.section(source, &frame, &cut, origin, &options)?;
                    g.cut_line = model_line;
                    g
                }
                _ => {
                    let frame = view_frame(sheet, &v.id, Some(&out))?;
                    provider.project(base_source(sheet, &v.id)?, &frame, &options)?
                }
            };
            out.insert(v.id.clone(), g);
        }
        if rest.len() == before {
            return Err(DrawingError::Cycle(rest[0].id.clone()));
        }
        pending = rest;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn close(a: V3, b: V3) -> bool {
        (0..3).all(|i| (a[i] - b[i]).abs() < 1e-9)
    }

    #[test]
    fn named_frames_are_right_handed() {
        let f = orientation_frame(&Orientation::Front);
        assert!(close(f.right(), [1.0, 0.0, 0.0]));
        let t = orientation_frame(&Orientation::Top);
        assert!(close(t.right(), [1.0, 0.0, 0.0]));
        let r = orientation_frame(&Orientation::Right);
        assert!(close(r.right(), [0.0, 1.0, 0.0]));
    }

    #[test]
    fn third_and_first_angle_unfolding() {
        let front = orientation_frame(&Orientation::Front);
        // Third angle: right of front is the right view, above is the top.
        let r3 = projected_frame(&front, ProjDir::Right, Projection::ThirdAngle);
        assert!(close(r3.dir, orientation_frame(&Orientation::Right).dir));
        assert!(close(r3.up, [0.0, 0.0, 1.0]));
        let t3 = projected_frame(&front, ProjDir::Up, Projection::ThirdAngle);
        let top = orientation_frame(&Orientation::Top);
        assert!(close(t3.dir, top.dir) && close(t3.up, top.up));
        // First angle: right of front is the left view, below is the top.
        let r1 = projected_frame(&front, ProjDir::Right, Projection::FirstAngle);
        assert!(close(r1.dir, orientation_frame(&Orientation::Left).dir));
        let t1 = projected_frame(&front, ProjDir::Down, Projection::FirstAngle);
        assert!(close(t1.dir, top.dir) && close(t1.up, top.up));
        // Diagonal gives the standard isometric.
        let iso = projected_frame(&front, ProjDir::UpRight, Projection::ThirdAngle);
        assert!(close(
            iso.dir,
            orientation_frame(&Orientation::Isometric).dir
        ));
        let iso1 = projected_frame(&front, ProjDir::DownLeft, Projection::FirstAngle);
        assert!(close(iso1.dir, iso.dir));
    }

    #[test]
    fn section_direction_from_line() {
        let front = orientation_frame(&Orientation::Front);
        // Horizontal cut drawn left→right looks down: a top-like view.
        let f = section_frame(&front, &[[-10.0, 0.0], [10.0, 0.0]]);
        assert!(close(f.dir, [0.0, 0.0, -1.0]));
        // Vertical cut drawn bottom→top looks right (+X).
        let f = section_frame(&front, &[[0.0, -10.0], [0.0, 10.0]]);
        assert!(close(f.dir, [1.0, 0.0, 0.0]));
        assert!(close(f.up, [0.0, 0.0, 1.0]));
        // Cut in the top view looking toward the front (-Y): an upright
        // rear-facing view, not the upside-down glass-box one.
        let top = orientation_frame(&Orientation::Top);
        let f = section_frame(&top, &[[-10.0, 0.0], [10.0, 0.0]]);
        assert!(close(f.dir, [0.0, -1.0, 0.0]));
        assert!(close(f.up, [0.0, 0.0, 1.0]));
        assert!(close(f.right(), [-1.0, 0.0, 0.0]));
        // Arrows pointing up (toward the back): the classic front section.
        let f = section_frame(&top, &[[10.0, 0.0], [-10.0, 0.0]]);
        assert!(close(f.dir, [0.0, 1.0, 0.0]));
        assert!(close(f.right(), [1.0, 0.0, 0.0]));
    }
}
