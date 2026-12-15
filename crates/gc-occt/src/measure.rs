//! Mass properties, bounding boxes and distances.

use crate::error::Result;
use crate::ffi;
use crate::shape::{p3, v3, BBox, Shape, TopoKind, Vec3};

/// Global properties of a shape (`GProp`).
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct MassProperties {
    /// Volume of the solids (0 when there are none).
    pub volume: f64,
    /// Total face area.
    pub area: f64,
    /// Centre of mass of the volume, or of the surface/curves when the shape
    /// has no solids.
    pub center_of_mass: Vec3,
    /// Inertia tensor of the volume at unit density, about
    /// [`center_of_mass`](Self::center_of_mass) with axes parallel to the
    /// world's: row-major `∫(|r|²E − r rᵀ) dV` in mm⁵. Diagonal entries are the
    /// moments (`Ixx = ∫(y² + z²) dV`), off-diagonal ones the negated products
    /// (`Ixy = −∫xy dV`). Multiply by a density in g/mm³ for g·mm². All zero
    /// when the shape has no solids.
    pub inertia: [f64; 9],
}

impl MassProperties {
    /// The properties of a solid that changed in some faces, from its
    /// properties before: minus the share of the faces it lost, plus the
    /// share of the faces it gained ([`Shape::faces_mass`], both from the
    /// same point). Measuring the faces that changed is what makes this
    /// fast: the solid's other faces are not integrated again.
    pub fn with_faces(&self, gone: &MassProperties, new: &MassProperties) -> MassProperties {
        // Raw moments about the origin add; centred ones do not.
        let raw = |m: &MassProperties| {
            let (v, c) = (m.volume, m.center_of_mass);
            let cc = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
            let mut j = m.inertia;
            for a in 0..3 {
                for b in 0..3 {
                    j[a * 3 + b] += v * (if a == b { cc } else { 0.0 } - c[a] * c[b]);
                }
            }
            (v, [v * c[0], v * c[1], v * c[2]], j)
        };
        let (v0, m0, j0) = raw(self);
        let (vg, mg, jg) = raw(gone);
        let (vn, mn, jn) = raw(new);
        let v = v0 - vg + vn;
        let area = self.area - gone.area + new.area;
        if v.abs() < 1e-12 {
            return MassProperties {
                volume: 0.0,
                area,
                center_of_mass: self.center_of_mass,
                inertia: [0.0; 9],
            };
        }
        let c = [0, 1, 2].map(|k| (m0[k] - mg[k] + mn[k]) / v);
        let cc = c[0] * c[0] + c[1] * c[1] + c[2] * c[2];
        let mut inertia = [0.0; 9];
        for a in 0..3 {
            for b in 0..3 {
                let k = a * 3 + b;
                inertia[k] =
                    j0[k] - jg[k] + jn[k] - v * (if a == b { cc } else { 0.0 } - c[a] * c[b]);
            }
        }
        MassProperties {
            volume: v,
            area,
            center_of_mass: c,
            inertia,
        }
    }

    /// The same properties after the rigid motion `m` (row-major 3×4 or 4×4,
    /// rotation then translation in mm): the centre moves, the tensor turns
    /// as `R I Rᵀ`. Volume and area do not change.
    pub fn transformed(&self, m: &[f64]) -> MassProperties {
        let r = |i: usize, j: usize| m[i * 4 + j];
        let c = self.center_of_mass;
        let mut center = [0.0; 3];
        for (i, out) in center.iter_mut().enumerate() {
            *out = r(i, 0) * c[0] + r(i, 1) * c[1] + r(i, 2) * c[2] + r(i, 3);
        }
        let mut inertia = [0.0; 9];
        for i in 0..3 {
            for j in 0..3 {
                let mut v = 0.0;
                for k in 0..3 {
                    for l in 0..3 {
                        v += r(i, k) * self.inertia[k * 3 + l] * r(j, l);
                    }
                }
                inertia[i * 3 + j] = v;
            }
        }
        MassProperties {
            center_of_mass: center,
            inertia,
            ..*self
        }
    }
}

/// Minimum distance between two shapes and where it is attained.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Distance {
    pub distance: f64,
    pub point_on_a: Vec3,
    pub point_on_b: Vec3,
}

impl Shape {
    /// Volume, area, centre of mass and inertia tensor (exact B-rep
    /// integration, not the display mesh).
    pub fn mass_properties(&self) -> Result<MassProperties> {
        let m = ffi::mass_props(self.raw())?;
        Ok(MassProperties {
            volume: m.volume,
            area: m.area,
            center_of_mass: v3(m.center),
            inertia: m.inertia,
        })
    }

    /// [`Shape::mass_properties`] with the volume integrals' relative
    /// tolerance `volume_eps` (1e-9 there). Regeneration weighs parts at 1e-6:
    /// on a part of many free-form knot spans ten times faster, for volumes
    /// that agree to about 1e-8.
    pub fn mass_properties_with(&self, volume_eps: f64) -> Result<MassProperties> {
        let m = ffi::mass_props_tol(self.raw(), volume_eps)?;
        Ok(MassProperties {
            volume: m.volume,
            area: m.area,
            center_of_mass: v3(m.center),
            inertia: m.inertia,
        })
    }

    /// What the faces at `indices` add to the mass properties of the solid
    /// they bound (see [`MassProperties::with_faces`]): their share of the
    /// boundary integrals, taken from the point `at` (near the solid keeps
    /// them precise). Shares from the same point add up: a closed set of
    /// faces gives [`Shape::mass_properties`]. A share's volume can be
    /// negative and means nothing alone.
    pub fn faces_mass(&self, indices: &[u32], at: Vec3) -> Result<MassProperties> {
        let at = ffi::P3 {
            x: at[0],
            y: at[1],
            z: at[2],
        };
        let m = ffi::faces_mass(self.raw(), indices, &at)?;
        Ok(MassProperties {
            volume: m.volume,
            area: m.area,
            center_of_mass: v3(m.center),
            inertia: m.inertia,
        })
    }

    /// Volume of the solids in the shape: [`Shape::mass_properties`]'s
    /// volume, without its surface integrals.
    pub fn volume(&self) -> Result<f64> {
        Ok(ffi::volume_only(self.raw())?)
    }

    /// Total face area.
    pub fn area(&self) -> Result<f64> {
        Ok(self.mass_properties()?.area)
    }

    /// Centre of mass (see [`MassProperties::center_of_mass`]).
    pub fn center_of_mass(&self) -> Result<Vec3> {
        Ok(self.mass_properties()?.center_of_mass)
    }

    /// Tight bounding box computed on the exact geometry
    /// (`BRepBndLib::AddOptimal`); `None` for empty shapes.
    pub fn bounding_box(&self) -> Result<Option<BBox>> {
        self.bbox_impl(true)
    }

    /// Fast, possibly loose bounding box (`BRepBndLib::Add`, includes
    /// tolerances); `None` for empty shapes.
    pub fn bounding_box_fast(&self) -> Result<Option<BBox>> {
        self.bbox_impl(false)
    }

    fn bbox_impl(&self, optimal: bool) -> Result<Option<BBox>> {
        let b = ffi::bounding_box(self.raw(), optimal)?;
        Ok((!b.is_void).then(|| BBox {
            min: v3(b.min),
            max: v3(b.max),
        }))
    }

    /// Minimum distance to another shape (`BRepExtrema_DistShapeShape`).
    pub fn distance_to(&self, other: &Shape) -> Result<Distance> {
        let d = ffi::distance(self.raw(), other.raw())?;
        Ok(Distance {
            distance: d.distance,
            point_on_a: v3(d.a),
            point_on_b: v3(d.b),
        })
    }

    /// Minimum distance from the shape to a point.
    pub fn distance_to_point(&self, p: Vec3) -> Result<Distance> {
        let v = Shape::wrap(ffi::make_vertex(&p3(p)))?;
        self.distance_to(&v)
    }

    /// Minimum distance from face `face` (stable index) to a point.
    pub fn face_distance_to_point(&self, face: u32, p: Vec3) -> Result<Distance> {
        self.sub_shape(TopoKind::Face, face)?.distance_to_point(p)
    }

    /// Minimum distance from edge `edge` (stable index) to a point.
    pub fn edge_distance_to_point(&self, edge: u32, p: Vec3) -> Result<Distance> {
        self.sub_shape(TopoKind::Edge, edge)?.distance_to_point(p)
    }
}
