//! Validity checking and healing.

use crate::error::Result;
use crate::ffi;
use crate::shape::{shape_list, Shape};

impl Shape {
    /// `BRepCheck_Analyzer` verdict: true when the topology and geometry are
    /// valid. A null shape is not valid.
    pub fn is_valid(&self) -> Result<bool> {
        Ok(ffi::check_valid(self.raw())?)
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
