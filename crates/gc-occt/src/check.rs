//! Validity checking, B-Rep health inspection, Betti topology, and healing.

use crate::error::Result;
use crate::ffi;
use crate::shape::{shape_list, Shape};

/// One issue reported by B-Rep validity checking (`BRepCheck_Analyzer`).
///
/// Kernel-agnostic so any B-Rep backend can emit the same issue records.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CheckIssue {
    /// Entity kind: `"vertex"`, `"edge"`, `"wire"`, `"face"`, `"shell"`, `"solid"`, or `"shape"`.
    pub kind: String,
    /// 0-based index into the shape's entity map for `kind`, when applicable.
    pub index: Option<u32>,
    /// Human-readable `BRepCheck_Status` name (e.g. `"BRepCheck_NotClosed"`).
    pub status: String,
}

/// Comprehensive B-Rep geometry health and topological invariants of a shape.
///
/// Kernel-agnostic report returned by [`Shape::health_check`].
#[derive(Debug, Clone, PartialEq)]
pub struct ShapeHealth {
    /// Overall B-Rep validity (`BRepCheck_Analyzer::IsValid()`).
    pub valid: bool,
    /// True when the shape is a closed manifold solid (`open_edges == 0 && non_manifold_edges == 0 && solids > 0`).
    pub is_watertight: bool,
    /// True when the shape contains solids whose signed volume is negative.
    pub inverted_volume: bool,
    /// Exact topological Betti numbers `[beta0, beta1, beta2]`:
    /// - `beta0`: connected components
    /// - `beta1`: genus / through-holes (1-cycles)
    /// - `beta2`: enclosed cavities / voids (2-cycles)
    pub betti: [u32; 3],
    pub solids: u32,
    pub shells: u32,
    pub faces: u32,
    pub edges: u32,
    pub vertices: u32,
    /// Non-degenerate edges bordering fewer than 2 face-sides.
    pub open_edges: u32,
    /// Non-degenerate edges bordering more than 2 face-sides.
    pub non_manifold_edges: u32,
    /// Maximum vertex tolerance in mm.
    pub max_vertex_tol_mm: f64,
    /// Maximum edge tolerance in mm.
    pub max_edge_tol_mm: f64,
    /// Signed solid volume in mm³ (0.0 when there are no solids).
    pub volume_mm3: f64,
    /// Total surface area in mm².
    pub area_mm2: f64,
    /// Structured checker issues (capped at 25 entries).
    pub checker_issues: Vec<CheckIssue>,
    /// Total number of checker issues discovered before capping.
    pub total_checker_issues: u32,
}

impl Shape {
    /// `BRepCheck_Analyzer` verdict: true when the topology and geometry are
    /// valid. A null shape is not valid.
    pub fn is_valid(&self) -> Result<bool> {
        Ok(ffi::check_valid(self.raw())?)
    }

    /// Full B-Rep geometry health check: `BRepCheck_Analyzer` issues, edge/vertex
    /// tolerances, open & non-manifold edge counts, watertightness, inverted
    /// volume, and exact topological Betti numbers `[beta0, beta1, beta2]`.
    pub fn health_check(&self) -> Result<ShapeHealth> {
        let o = ffi::shape_health(self.raw())?;
        Ok(ShapeHealth {
            valid: o.valid,
            is_watertight: o.is_watertight,
            inverted_volume: o.inverted_volume,
            betti: [o.beta0, o.beta1, o.beta2],
            solids: o.solids,
            shells: o.shells,
            faces: o.faces,
            edges: o.edges,
            vertices: o.vertices,
            open_edges: o.open_edges,
            non_manifold_edges: o.non_manifold_edges,
            max_vertex_tol_mm: o.max_vertex_tol_mm,
            max_edge_tol_mm: o.max_edge_tol_mm,
            volume_mm3: o.volume_mm3,
            area_mm2: o.area_mm2,
            checker_issues: o
                .issues
                .into_iter()
                .map(|i| CheckIssue {
                    kind: i.kind,
                    index: u32::try_from(i.index).ok(),
                    status: i.status,
                })
                .collect(),
            total_checker_issues: o.total_issues,
        })
    }

    /// Heal with `ShapeFix_Shape` (`tolerance` ≤ 0 keeps OCCT's default).
    pub fn fix(&self, tolerance: f64) -> Result<Shape> {
        Shape::wrap(ffi::fix_shape(self.raw(), tolerance))
    }

    /// Sew faces/shells whose boundaries match within `tolerance` into
    /// shells (`BRepBuilderAPI_Sewing`).
    pub fn sew(faces: &[Shape], tolerance: f64) -> Result<Shape> {
        Shape::wrap(ffi::sew(&shape_list(faces), tolerance))
    }

    /// Close the shell(s) in this shape into a solid with outward
    /// orientation.
    pub fn solid_from_shell(&self) -> Result<Shape> {
        Shape::wrap(ffi::solid_from_shell(self.raw()))
    }
}
