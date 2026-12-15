//! Exact-mode OpenSCAD: convert a `gc_scad::csg::Node` tree into a B-rep
//! [`Shape`].
//!
//! Analytic leaves (`cube`, `sphere`, `cylinder`) become exact OCCT
//! primitives, so curved results differ slightly from OpenSCAD's faceted
//! meshes by design. Other meshes become exact polyhedra. 2D geometry is
//! represented by planar faces in the XY plane.
//!
//! | Node | Exact conversion |
//! |---|---|
//! | `Mesh` (cube/sphere/cylinder) | analytic primitive honouring `center` |
//! | `Mesh` (polyhedron/other) | polyhedral solid, coplanar faces merged |
//! | `Polygon` | planar faces (even-odd contours) |
//! | `Transform` | `gp_Trsf` or `gp_GTrsf` (2D: XY part only) |
//! | `Union`/`Difference`/`Intersection` | OCCT booleans |
//! | `LinearExtrude` | prism; with `scale` a ruled loft; with `twist` a smooth loft through the slices |
//! | `RotateExtrude` | revolve (profile X ≥ 0 swept about Z from +X) |
//! | `Hull` | convex hull of the leaves' OpenSCAD tessellation (2D and 3D) |
//! | `Offset` | `BRepOffsetAPI_MakeOffset` (`r` round, `delta` sharp) |
//! | `Projection(cut = true)` | section with z = 0 |
//! | `Resize` | scale from the exact bounding box |
//! | `Minkowski`, `Projection(cut = false)`, `offset(chamfer = true)` | [`OcctError::Unsupported`] |

use crate::error::{OcctError, Result};
use crate::ops::IDENTITY;
use crate::primitives::{Profile, Vec2};
use crate::shape::{Frame, Shape, TopoKind, Vec3};
use gc_scad::csg::{mat_mul, Fragments, Mat4, Node, Prim3};

/// Result of converting a CSG tree.
#[derive(Debug, Clone)]
pub enum ScadGeometry {
    /// Nothing (e.g. `cube(0)`, or an empty difference).
    Empty,
    /// 2D result: planar faces in the XY plane.
    Planar(Shape),
    /// 3D result.
    Solid(Shape),
}

impl ScadGeometry {
    /// The shape, or the null shape for [`ScadGeometry::Empty`].
    pub fn into_shape(self) -> Shape {
        match self {
            ScadGeometry::Empty => Shape::null(),
            ScadGeometry::Planar(s) | ScadGeometry::Solid(s) => s,
        }
    }
}

/// Conversion options.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ScadOptions {
    /// Merge coplanar / same-surface faces of the final result
    /// (`ShapeUpgrade_UnifySameDomain`).
    pub unify: bool,
}

impl Default for ScadOptions {
    fn default() -> Self {
        ScadOptions { unify: true }
    }
}

/// Convert a CSG tree into an exact shape (the null shape when empty).
pub fn to_shape(node: &Node) -> Result<Shape> {
    Ok(convert(node, &ScadOptions::default())?.into_shape())
}

/// Convert a CSG tree, keeping track of whether the result is 2D or 3D.
pub fn convert(node: &Node, opts: &ScadOptions) -> Result<ScadGeometry> {
    let g = Converter.node(node)?;
    if !opts.unify {
        return Ok(g);
    }
    Ok(match g {
        ScadGeometry::Solid(s) => ScadGeometry::Solid(s.unify().unwrap_or(s)),
        ScadGeometry::Planar(s) => ScadGeometry::Planar(s.unify().unwrap_or(s)),
        ScadGeometry::Empty => ScadGeometry::Empty,
    })
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Dim {
    Two,
    Three,
}

impl ScadGeometry {
    fn dim(&self) -> Option<Dim> {
        match self {
            ScadGeometry::Empty => None,
            ScadGeometry::Planar(_) => Some(Dim::Two),
            ScadGeometry::Solid(_) => Some(Dim::Three),
        }
    }

    fn shape(&self) -> Option<&Shape> {
        match self {
            ScadGeometry::Empty => None,
            ScadGeometry::Planar(s) | ScadGeometry::Solid(s) => Some(s),
        }
    }

    fn with_dim(dim: Dim, s: Shape) -> Self {
        // Booleans can leave an empty compound; treat it as nothing.
        if s.is_null() || (s.count(TopoKind::Face) == 0) {
            return ScadGeometry::Empty;
        }
        match dim {
            Dim::Two => ScadGeometry::Planar(s),
            Dim::Three => ScadGeometry::Solid(s),
        }
    }
}

enum SetOp {
    Union,
    Difference,
    Intersection,
}

struct Converter;

impl Converter {
    fn node(&self, n: &Node) -> Result<ScadGeometry> {
        match n {
            Node::Empty => Ok(ScadGeometry::Empty),
            Node::Mesh {
                vertices,
                triangles,
                prim,
            } => self.mesh(vertices, triangles, prim.as_ref()),
            Node::Polygon { contours } => polygon_faces(contours),
            Node::Transform { matrix, children } => {
                let g = self.group(children)?;
                transform(g, matrix)
            }
            Node::Color { children, .. } => self.group(children),
            Node::Union { children } => self.set_op(SetOp::Union, children),
            Node::Difference { children } => self.set_op(SetOp::Difference, children),
            Node::Intersection { children } => self.set_op(SetOp::Intersection, children),
            Node::Hull { children } => self.hull(children),
            Node::Minkowski { children } => {
                let non_empty: Vec<&Node> =
                    children.iter().filter(|c| **c != Node::Empty).collect();
                match non_empty.as_slice() {
                    [] => Ok(ScadGeometry::Empty),
                    [one] => self.node(one),
                    _ => Err(OcctError::Unsupported(
                        "minkowski() has no exact B-rep conversion".into(),
                    )),
                }
            }
            Node::LinearExtrude {
                height,
                center,
                twist,
                slices,
                scale,
                frag,
                children,
            } => self.linear_extrude(*height, *center, *twist, *slices, *scale, frag, children),
            Node::RotateExtrude {
                angle, children, ..
            } => self.rotate_extrude(*angle, children),
            Node::Offset {
                r,
                delta,
                chamfer,
                children,
                ..
            } => self.offset(*r, *delta, *chamfer, children),
            Node::Projection { cut, children } => self.projection(*cut, children),
            Node::Resize {
                size,
                auto,
                children,
            } => self.resize(*size, *auto, children),
        }
    }

    fn mesh(
        &self,
        vertices: &[[f64; 3]],
        triangles: &[[u32; 3]],
        prim: Option<&Prim3>,
    ) -> Result<ScadGeometry> {
        let solid = |s: Shape| Ok(ScadGeometry::Solid(s));
        match prim {
            Some(Prim3::Cube { size, center }) => {
                if size.iter().any(|&s| s.is_nan() || s <= 0.0) {
                    return Ok(ScadGeometry::Empty);
                }
                let o = if *center {
                    [-size[0] / 2.0, -size[1] / 2.0, -size[2] / 2.0]
                } else {
                    [0.0; 3]
                };
                solid(Shape::cuboid(o, *size)?)
            }
            Some(Prim3::Sphere { r }) => {
                if r.is_nan() || *r <= 0.0 {
                    return Ok(ScadGeometry::Empty);
                }
                solid(Shape::sphere([0.0; 3], *r)?)
            }
            Some(Prim3::Cylinder { h, r1, r2, center }) => {
                if h.is_nan() || *h <= 0.0 || *r1 < 0.0 || *r2 < 0.0 || (*r1 <= 0.0 && *r2 <= 0.0) {
                    return Ok(ScadGeometry::Empty);
                }
                let z0 = if *center { -h / 2.0 } else { 0.0 };
                let frame = Frame::with_x([0.0, 0.0, z0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]);
                solid(Shape::cone(*r1, *r2, *h, Some(&frame))?)
            }
            Some(Prim3::Polyhedron) | None => {
                if triangles.is_empty() {
                    return Ok(ScadGeometry::Empty);
                }
                let faces: Vec<Vec<u32>> = triangles.iter().map(|t| t.to_vec()).collect();
                let s = Shape::polyhedron(vertices, &faces)?;
                solid(s.unify().unwrap_or(s))
            }
        }
    }

    /// Children as one geometry (implicit union).
    fn group(&self, children: &[Node]) -> Result<ScadGeometry> {
        self.set_op(SetOp::Union, children)
    }

    fn set_op(&self, op: SetOp, children: &[Node]) -> Result<ScadGeometry> {
        let geos = children
            .iter()
            .map(|c| self.node(c))
            .collect::<Result<Vec<_>>>()?;
        // Same rules as the preview evaluator (packages/geometry/src/csg.ts):
        // empty children are dropped, the first remaining child fixes the
        // dimension (and is the base of a difference), and children of the
        // other dimension are ignored.
        let Some(dim) = geos.iter().find_map(ScadGeometry::dim) else {
            return Ok(ScadGeometry::Empty);
        };
        let mut same = geos
            .iter()
            .filter(|g| g.dim() == Some(dim))
            .filter_map(|g| g.shape().cloned());
        let first = same.next().expect("dim comes from a non-empty child");
        let rest: Vec<Shape> = same.collect();
        if rest.is_empty() {
            return Ok(ScadGeometry::with_dim(dim, first));
        }
        let r = match op {
            SetOp::Union => first.fuse(&rest)?.shape,
            SetOp::Difference => first.cut(&rest)?.shape,
            SetOp::Intersection => {
                let mut acc = first;
                for t in &rest {
                    acc = acc.common(std::slice::from_ref(t))?.shape;
                    if acc.count(TopoKind::Face) == 0 {
                        return Ok(ScadGeometry::Empty);
                    }
                }
                acc
            }
        };
        Ok(ScadGeometry::with_dim(dim, flatten_2d(dim, r)?))
    }

    fn hull(&self, children: &[Node]) -> Result<ScadGeometry> {
        let geos = children
            .iter()
            .map(|c| Ok((c, self.node(c)?)))
            .collect::<Result<Vec<_>>>()?;
        let Some(dim) = geos.iter().find_map(|(_, g)| g.dim()) else {
            return Ok(ScadGeometry::Empty);
        };
        let mut pts: Vec<Vec3> = Vec::new();
        for (node, g) in &geos {
            if g.dim() == Some(dim) {
                self.hull_points(node, &IDENTITY, &mut pts)?;
            }
        }
        match dim {
            Dim::Two => {
                let flat: Vec<Vec2> = pts.iter().map(|p| [p[0], p[1]]).collect();
                let h = hull2(&flat);
                if h.len() < 3 {
                    return Ok(ScadGeometry::Empty);
                }
                Ok(ScadGeometry::Planar(
                    Profile::new(Frame::world()).with_polygon(&h).face()?,
                ))
            }
            Dim::Three => {
                let Some(tris) = hull3(&pts) else {
                    return Err(OcctError::Unsupported(
                        "hull() of coplanar 3D points (flat hull)".into(),
                    ));
                };
                let faces: Vec<Vec<u32>> = tris
                    .iter()
                    .map(|t| t.iter().map(|&i| i as u32).collect())
                    .collect();
                let s = Shape::polyhedron(&pts, &faces)?;
                Ok(ScadGeometry::Solid(s.unify().unwrap_or(s)))
            }
        }
    }

    /// Points whose hull equals OpenSCAD's hull of `n`: the tessellated
    /// leaves where available, otherwise the mesh of the exact shape.
    fn hull_points(&self, n: &Node, m: &Mat4, out: &mut Vec<Vec3>) -> Result<()> {
        match n {
            Node::Empty => {}
            Node::Mesh { vertices, .. } => out.extend(vertices.iter().map(|v| apply(m, *v))),
            Node::Polygon { contours } => {
                out.extend(
                    contours
                        .iter()
                        .flatten()
                        .map(|p| apply(m, [p[0], p[1], 0.0])),
                );
            }
            Node::Transform { matrix, children } => {
                let mm = mat_mul(m, matrix);
                for c in children {
                    self.hull_points(c, &mm, out)?;
                }
            }
            Node::Color { children, .. } | Node::Union { children } | Node::Hull { children } => {
                for c in children {
                    self.hull_points(c, m, out)?;
                }
            }
            other => {
                if let Some(s) = self.node(other)?.shape() {
                    let bb = s.bounding_box()?.map(|b| b.size()).unwrap_or([1.0; 3]);
                    let defl = 1e-3 * bb.iter().fold(0.0_f64, |a, &b| a.max(b)).max(1e-6);
                    let mesh = s.mesh(defl, 0.2)?;
                    out.extend(
                        mesh.positions
                            .as_chunks::<3>()
                            .0
                            .iter()
                            .map(|p| apply(m, [f64::from(p[0]), f64::from(p[1]), f64::from(p[2])])),
                    );
                }
            }
        }
        Ok(())
    }

    #[allow(clippy::too_many_arguments)]
    fn linear_extrude(
        &self,
        height: f64,
        center: bool,
        twist: f64,
        slices: Option<u32>,
        scale: [f64; 2],
        frag: &Fragments,
        children: &[Node],
    ) -> Result<ScadGeometry> {
        let ScadGeometry::Planar(profile) = self.group(children)? else {
            return Ok(ScadGeometry::Empty);
        };
        if height.is_nan() || height <= 0.0 {
            return Ok(ScadGeometry::Empty);
        }
        let z0 = if center { -height / 2.0 } else { 0.0 };
        let base = if z0 != 0.0 {
            profile.translated([0.0, 0.0, z0])?
        } else {
            profile.clone()
        };
        if twist == 0.0 && scale == [1.0, 1.0] {
            return Ok(ScadGeometry::Solid(base.extrude([0.0, 0.0, height])?.shape));
        }
        if scale.iter().any(|s| *s < 0.0 || !s.is_finite()) {
            return Err(OcctError::InvalidInput(
                "linear_extrude scale must be >= 0".into(),
            ));
        }
        if (scale[0] == 0.0) != (scale[1] == 0.0) {
            return Err(OcctError::Unsupported(
                "linear_extrude with one zero scale component (degenerate top edge)".into(),
            ));
        }
        let n = if twist == 0.0 {
            1
        } else {
            slices.unwrap_or_else(|| {
                let r = max_radius(&profile).unwrap_or(1.0);
                let f = gc_scad::prims::fragments(r, frag.fn_, frag.fs, frag.fa) as f64;
                ((f * twist.abs() / 360.0).floor() as u32).max(1)
            })
        }
        .max(1);
        // Section k is the profile rotated by -twist·t (OpenSCAD twists
        // clockwise seen from +Z), scaled towards the origin, lifted to z.
        let section_matrix = |k: u32| -> Mat4 {
            let t = f64::from(k) / f64::from(n);
            let a = (-twist * t).to_radians();
            let (s, c) = a.sin_cos();
            let sx = 1.0 + (scale[0] - 1.0) * t;
            let sy = 1.0 + (scale[1] - 1.0) * t;
            [
                sx * c,
                -sx * s,
                0.0,
                0.0,
                sy * s,
                sy * c,
                0.0,
                0.0,
                0.0,
                0.0,
                1.0,
                z0 + height * t,
                0.0,
                0.0,
                0.0,
                1.0,
            ]
        };
        let to_point = scale == [0.0, 0.0];
        let ruled = twist == 0.0;
        let mut solids = Vec::new();
        for fi in 0..profile.count(TopoKind::Face) as u32 {
            let face = profile.face(fi)?;
            let outer = face.outer_wire()?;
            let mut holes = Vec::new();
            for wi in 0..face.count(TopoKind::Wire) as u32 {
                let w = face.sub_shape(TopoKind::Wire, wi)?;
                if !w.is_same(&outer) {
                    holes.push(w);
                }
            }
            let loft = |wire: &Shape| -> Result<Shape> {
                let mut sections = Vec::new();
                for k in 0..=n {
                    if k == n && to_point {
                        sections.push(Shape::point([0.0, 0.0, z0 + height])?);
                    } else {
                        sections.push(wire.transform(&section_matrix(k))?.shape);
                    }
                }
                Ok(Shape::loft(&sections, true, ruled)?.shape)
            };
            let mut s = loft(&outer)?;
            if !holes.is_empty() {
                let tools = holes.iter().map(&loft).collect::<Result<Vec<_>>>()?;
                s = s.cut(&tools)?.shape;
            }
            solids.push(s);
        }
        let s = match solids.len() {
            0 => return Ok(ScadGeometry::Empty),
            1 => solids.pop().expect("one"),
            _ => solids[0].fuse(&solids[1..])?.shape,
        };
        Ok(ScadGeometry::Solid(s))
    }

    fn rotate_extrude(&self, angle: f64, children: &[Node]) -> Result<ScadGeometry> {
        let ScadGeometry::Planar(profile) = self.group(children)? else {
            return Ok(ScadGeometry::Empty);
        };
        if angle == 0.0 {
            return Ok(ScadGeometry::Empty);
        }
        if let Some(b) = profile.bounding_box()? {
            if b.min[0] < -1e-9 && b.max[0] > 1e-9 {
                return Err(OcctError::InvalidInput(
                    "rotate_extrude: all points must have the same X sign".into(),
                ));
            }
        }
        // XY profile → XZ plane: (x, y, 0) ↦ (x, 0, y).
        let to_xz = [
            1., 0., 0., 0., 0., 0., -1., 0., 0., 1., 0., 0., 0., 0., 0., 1.,
        ];
        let p = profile.transform(&to_xz)?.shape;
        let a = angle.clamp(-360.0, 360.0).to_radians();
        let r = p.revolve([0.0; 3], [0.0, 0.0, 1.0], a)?.shape;
        Ok(ScadGeometry::Solid(r))
    }

    fn offset(
        &self,
        r: Option<f64>,
        delta: Option<f64>,
        chamfer: bool,
        children: &[Node],
    ) -> Result<ScadGeometry> {
        let ScadGeometry::Planar(profile) = self.group(children)? else {
            return Ok(ScadGeometry::Empty);
        };
        let (d, round) = match (r, delta) {
            (Some(r), _) => (r, true),
            (None, Some(d)) => {
                if chamfer {
                    return Err(OcctError::Unsupported(
                        "offset(delta, chamfer = true) has no exact conversion".into(),
                    ));
                }
                (d, false)
            }
            (None, None) => (0.0, false),
        };
        if d == 0.0 {
            return Ok(ScadGeometry::Planar(profile));
        }
        let s = profile.offset_2d(d, round)?;
        let s = if s.count(TopoKind::Face) > 1 {
            // Offsets of separate faces may now overlap.
            let first = s.face(0)?;
            let rest = (1..s.count(TopoKind::Face) as u32)
                .map(|i| s.face(i))
                .collect::<Result<Vec<_>>>()?;
            flatten_2d(Dim::Two, first.fuse(&rest)?.shape)?
        } else {
            s
        };
        Ok(ScadGeometry::with_dim(Dim::Two, s))
    }

    fn projection(&self, cut: bool, children: &[Node]) -> Result<ScadGeometry> {
        let ScadGeometry::Solid(solid) = self.group(children)? else {
            return Ok(ScadGeometry::Empty);
        };
        if !cut {
            return Err(OcctError::Unsupported(
                "projection(cut = false) has no exact conversion yet".into(),
            ));
        }
        let faces = solid.section_faces(&Frame::world())?;
        Ok(ScadGeometry::with_dim(
            Dim::Two,
            flatten_2d(Dim::Two, faces)?,
        ))
    }

    fn resize(&self, size: [f64; 3], auto: [bool; 3], children: &[Node]) -> Result<ScadGeometry> {
        let g = self.group(children)?;
        let Some(s) = g.shape() else {
            return Ok(ScadGeometry::Empty);
        };
        let Some(b) = s.bounding_box()? else {
            return Ok(ScadGeometry::Empty);
        };
        let mut ext = b.size();
        if g.dim() == Some(Dim::Two) {
            ext[2] = 0.0;
        }
        let given: Vec<Option<f64>> = (0..3)
            .map(|i| (size[i] > 0.0 && ext[i] > 1e-12).then(|| size[i] / ext[i]))
            .collect();
        let auto_factor = given.iter().flatten().copied().next().unwrap_or(1.0);
        let f: Vec<f64> = (0..3)
            .map(|i| given[i].unwrap_or(if auto[i] { auto_factor } else { 1.0 }))
            .collect();
        let m = [
            f[0], 0., 0., 0., 0., f[1], 0., 0., 0., 0., f[2], 0., 0., 0., 0., 1.,
        ];
        transform(g, &m)
    }
}

fn apply(m: &Mat4, p: Vec3) -> Vec3 {
    let mut r = [0.0; 3];
    for (i, ri) in r.iter_mut().enumerate() {
        *ri = m[i * 4] * p[0] + m[i * 4 + 1] * p[1] + m[i * 4 + 2] * p[2] + m[i * 4 + 3];
    }
    r
}

fn transform(g: ScadGeometry, m: &Mat4) -> Result<ScadGeometry> {
    match g {
        ScadGeometry::Empty => Ok(ScadGeometry::Empty),
        ScadGeometry::Solid(s) => {
            if *m == IDENTITY {
                return Ok(ScadGeometry::Solid(s));
            }
            Ok(ScadGeometry::Solid(s.transform(m)?.shape))
        }
        ScadGeometry::Planar(s) => {
            // 2D objects only see the XY part of the matrix (like OpenSCAD).
            let m2 = [
                m[0], m[1], 0., m[3], m[4], m[5], 0., m[7], 0., 0., 1., 0., 0., 0., 0., 1.,
            ];
            if m2 == IDENTITY {
                return Ok(ScadGeometry::Planar(s));
            }
            let det = m2[0] * m2[5] - m2[1] * m2[4];
            if det.abs() < 1e-15 {
                return Ok(ScadGeometry::Empty);
            }
            Ok(ScadGeometry::Planar(s.transform(&m2)?.shape))
        }
    }
}

/// 2D booleans leave split faces behind; merge them.
fn flatten_2d(dim: Dim, s: Shape) -> Result<Shape> {
    if dim == Dim::Two {
        Ok(s.unify().unwrap_or(s))
    } else {
        Ok(s)
    }
}

fn max_radius(s: &Shape) -> Option<f64> {
    let b = s.bounding_box().ok()??;
    let r = [b.min[0], b.max[0]]
        .iter()
        .flat_map(|&x| [b.min[1], b.max[1]].map(|y| x.hypot(y)))
        .fold(0.0_f64, f64::max);
    Some(r)
}

// ------------------------------------------------------------------ polygons

fn signed_area(c: &[Vec2]) -> f64 {
    let n = c.len();
    (0..n)
        .map(|i| {
            let (a, b) = (c[i], c[(i + 1) % n]);
            a[0] * b[1] - b[0] * a[1]
        })
        .sum::<f64>()
        / 2.0
}

fn point_in_polygon(p: Vec2, poly: &[Vec2]) -> bool {
    let mut inside = false;
    let n = poly.len();
    let mut j = n - 1;
    for i in 0..n {
        let (a, b) = (poly[i], poly[j]);
        if (a[1] > p[1]) != (b[1] > p[1])
            && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]
        {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Even-odd region → planar faces: a contour nested in an odd number of
/// others is a hole of its innermost container.
fn polygon_faces(contours: &[Vec<[f64; 2]>]) -> Result<ScadGeometry> {
    let cleaned: Vec<Vec<Vec2>> = contours
        .iter()
        .filter_map(|c| {
            let mut v: Vec<Vec2> = Vec::with_capacity(c.len());
            for &p in c {
                if v.last()
                    .is_none_or(|q: &Vec2| (q[0] - p[0]).hypot(q[1] - p[1]) > 1e-12)
                {
                    v.push(p);
                }
            }
            while v.len() > 1 && {
                let (a, b) = (v[0], v[v.len() - 1]);
                (a[0] - b[0]).hypot(a[1] - b[1]) <= 1e-12
            } {
                v.pop();
            }
            (v.len() >= 3 && signed_area(&v).abs() > 1e-18).then_some(v)
        })
        .collect();
    if cleaned.is_empty() {
        return Ok(ScadGeometry::Empty);
    }
    let n = cleaned.len();
    // A contour vertex can sit on another contour; test a point just inside
    // the first edge's midpoint instead of a vertex.
    let probe = |c: &[Vec2]| -> Vec2 {
        let (a, b) = (c[0], c[1]);
        let m = [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0];
        let len = (b[0] - a[0]).hypot(b[1] - a[1]);
        let sgn = signed_area(c).signum();
        // Inward normal of a CCW contour is the left normal.
        let nrm = [-(b[1] - a[1]) / len * sgn, (b[0] - a[0]) / len * sgn];
        let eps = 1e-7 * len;
        [m[0] + nrm[0] * eps, m[1] + nrm[1] * eps]
    };
    let containers: Vec<Vec<usize>> = (0..n)
        .map(|i| {
            let p = probe(&cleaned[i]);
            (0..n)
                .filter(|&j| j != i && point_in_polygon(p, &cleaned[j]))
                .collect()
        })
        .collect();
    let mut faces = Vec::new();
    for i in 0..n {
        if containers[i].len() % 2 == 1 {
            continue; // a hole
        }
        let mut prof = Profile::new(Frame::world()).with_polygon(&cleaned[i]);
        for j in 0..n {
            if containers[j].len() == containers[i].len() + 1 && containers[j].contains(&i) {
                prof = prof.with_polygon(&cleaned[j]);
            }
        }
        faces.push(prof.face()?);
    }
    let s = if faces.len() == 1 {
        faces.pop().expect("one")
    } else {
        Shape::compound(&faces)?
    };
    Ok(ScadGeometry::with_dim(Dim::Two, s))
}

// ------------------------------------------------------------------ hulls

/// Convex hull of 2D points (Andrew's monotone chain), counter-clockwise.
fn hull2(points: &[Vec2]) -> Vec<Vec2> {
    let mut p: Vec<Vec2> = points
        .iter()
        .copied()
        .filter(|q| q[0].is_finite() && q[1].is_finite())
        .collect();
    p.sort_by(|a, b| a[0].total_cmp(&b[0]).then(a[1].total_cmp(&b[1])));
    p.dedup();
    if p.len() < 3 {
        return p;
    }
    let cross =
        |o: Vec2, a: Vec2, b: Vec2| (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
    let mut h: Vec<Vec2> = Vec::with_capacity(2 * p.len());
    for pass in 0..2 {
        let start = h.len();
        let iter: Box<dyn Iterator<Item = &Vec2>> = if pass == 0 {
            Box::new(p.iter())
        } else {
            Box::new(p.iter().rev())
        };
        for &q in iter {
            while h.len() >= start + 2 && cross(h[h.len() - 2], h[h.len() - 1], q) <= 0.0 {
                h.pop();
            }
            h.push(q);
        }
        h.pop();
    }
    h
}

/// Convex hull of 3D points (incremental), as outward triangles indexing
/// `points`. `None` when the points are (nearly) coplanar.
pub(crate) fn hull3(points: &[Vec3]) -> Option<Vec<[usize; 3]>> {
    use crate::shape::{cross, norm, sub};
    let dot = |a: Vec3, b: Vec3| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
    let n = points.len();
    if n < 4 {
        return None;
    }
    let size = points
        .iter()
        .flat_map(|p| p.iter().map(|c| c.abs()))
        .fold(0.0_f64, f64::max)
        .max(1e-12);
    let eps = 1e-10 * size;

    // Initial tetrahedron from extreme points.
    let i0 = (0..n).min_by(|&a, &b| points[a][0].total_cmp(&points[b][0]))?;
    let i1 = (0..n).max_by(|&a, &b| {
        norm(sub(points[a], points[i0])).total_cmp(&norm(sub(points[b], points[i0])))
    })?;
    let d01 = sub(points[i1], points[i0]);
    if norm(d01) <= eps {
        return None;
    }
    let line_dist = |p: Vec3| norm(cross(sub(p, points[i0]), d01));
    let i2 = (0..n).max_by(|&a, &b| line_dist(points[a]).total_cmp(&line_dist(points[b])))?;
    if line_dist(points[i2]) <= eps * norm(d01) {
        return None;
    }
    let nrm = cross(d01, sub(points[i2], points[i0]));
    let plane_dist = |p: Vec3| dot(sub(p, points[i0]), nrm);
    let i3 = (0..n).max_by(|&a, &b| {
        plane_dist(points[a])
            .abs()
            .total_cmp(&plane_dist(points[b]).abs())
    })?;
    if plane_dist(points[i3]).abs() <= eps * norm(nrm) {
        return None;
    }

    struct Face {
        v: [usize; 3],
        n: Vec3,
        d: f64,
        alive: bool,
    }
    let make = |v: [usize; 3]| {
        let n = cross(
            sub(points[v[1]], points[v[0]]),
            sub(points[v[2]], points[v[0]]),
        );
        let l = norm(n).max(1e-300);
        let n = [n[0] / l, n[1] / l, n[2] / l];
        Face {
            v,
            n,
            d: dot(n, points[v[0]]),
            alive: true,
        }
    };
    let centroid = {
        let s = [i0, i1, i2, i3].iter().fold([0.0; 3], |a, &i| {
            [
                a[0] + points[i][0],
                a[1] + points[i][1],
                a[2] + points[i][2],
            ]
        });
        [s[0] / 4.0, s[1] / 4.0, s[2] / 4.0]
    };
    let mut faces: Vec<Face> = Vec::new();
    for v in [[i0, i1, i2], [i0, i1, i3], [i0, i2, i3], [i1, i2, i3]] {
        let mut f = make(v);
        if dot(f.n, centroid) - f.d > 0.0 {
            f = make([v[0], v[2], v[1]]);
        }
        faces.push(f);
    }
    for (pi, &p) in points.iter().enumerate() {
        if [i0, i1, i2, i3].contains(&pi) {
            continue;
        }
        let visible: Vec<usize> = (0..faces.len())
            .filter(|&f| faces[f].alive && dot(faces[f].n, p) - faces[f].d > eps)
            .collect();
        if visible.is_empty() {
            continue;
        }
        let mut edges = std::collections::HashSet::new();
        for &f in &visible {
            let v = faces[f].v;
            for k in 0..3 {
                edges.insert((v[k], v[(k + 1) % 3]));
            }
        }
        let horizon: Vec<(usize, usize)> = edges
            .iter()
            .copied()
            .filter(|&(a, b)| !edges.contains(&(b, a)))
            .collect();
        for &f in &visible {
            faces[f].alive = false;
        }
        for (a, b) in horizon {
            faces.push(make([a, b, pi]));
        }
    }
    Some(faces.into_iter().filter(|f| f.alive).map(|f| f.v).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hull2_square_with_interior_point() {
        let h = hull2(&[
            [0., 0.],
            [1., 0.],
            [1., 1.],
            [0., 1.],
            [0.5, 0.5],
            [0.5, 0.0],
        ]);
        assert_eq!(h.len(), 4);
        assert!(signed_area(&h) > 0.0);
        assert!((signed_area(&h) - 1.0).abs() < 1e-12);
    }

    #[test]
    fn hull3_cube_corners() {
        let mut pts = Vec::new();
        for x in [0.0, 1.0] {
            for y in [0.0, 1.0] {
                for z in [0.0, 1.0] {
                    pts.push([x, y, z]);
                }
            }
        }
        pts.push([0.5, 0.5, 0.5]);
        let tris = hull3(&pts).expect("hull");
        assert_eq!(tris.len(), 12);
        assert!(hull3(&[[0., 0., 0.], [1., 0., 0.], [0., 1., 0.], [1., 1., 0.]]).is_none());
    }

    #[test]
    fn even_odd_nesting() {
        let sq = |s: f64| vec![[-s, -s], [s, -s], [s, s], [-s, s]];
        let g = polygon_faces(&[sq(3.0), sq(2.0), sq(1.0)]).expect("faces");
        let ScadGeometry::Planar(s) = g else {
            panic!("expected planar")
        };
        assert_eq!(s.count(TopoKind::Face), 2);
        let area = s.area().expect("area");
        assert!((area - (36.0 - 16.0 + 4.0)).abs() < 1e-9, "{area}");
    }
}
