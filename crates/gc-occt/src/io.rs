//! Data exchange: STEP (AP214), IGES, native BRep.
//!
//! OCCT's STEP/IGES writers only target files, so the byte-oriented
//! functions go through a private temporary file. All STEP/IGES calls are
//! serialized by a mutex in the shim (the exchange layer has global state).

use crate::error::{OcctError, Result};
use crate::ffi;
use crate::shape::{shape_list, Shape};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

/// A shape with an optional product name (STEP).
#[derive(Debug, Clone)]
pub struct NamedShape {
    pub name: Option<String>,
    pub shape: Shape,
}

/// Temporary file removed on drop.
pub(crate) struct TempFile(PathBuf);

impl TempFile {
    pub(crate) fn path(&self) -> &Path {
        &self.0
    }

    pub(crate) fn new(ext: &str) -> Self {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let n = COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.subsec_nanos())
            .unwrap_or(0);
        TempFile(
            std::env::temp_dir().join(format!("gc-occt-{}-{n}-{nanos}.{ext}", std::process::id())),
        )
    }

    fn path_str(&self) -> Result<&str> {
        path_str(&self.0)
    }
}

impl Drop for TempFile {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

fn path_str(p: &Path) -> Result<&str> {
    p.to_str()
        .ok_or_else(|| OcctError::Io(format!("path is not valid UTF-8: {}", p.display())))
}

/// Write `parts` to a STEP AP214 file, each as a top-level product with its
/// optional name.
pub fn write_step_file(path: &Path, parts: &[NamedShape]) -> Result<()> {
    let shapes: Vec<Shape> = parts.iter().map(|p| p.shape.clone()).collect();
    let names: Vec<String> = parts
        .iter()
        .map(|p| p.name.clone().unwrap_or_default())
        .collect();
    ffi::step_write(&shape_list(&shapes), &names, path_str(path)?)?;
    Ok(())
}

/// STEP AP214 bytes of `parts` (see [`write_step_file`]).
pub fn write_step(parts: &[NamedShape]) -> Result<Vec<u8>> {
    let tmp = TempFile::new("step");
    write_step_file(&tmp.0, parts)?;
    Ok(std::fs::read(&tmp.0)?)
}

/// Read the top-level shapes (with product names) of a STEP file.
pub fn read_step_file(path: &Path) -> Result<Vec<NamedShape>> {
    Ok(ffi::step_read(path_str(path)?)?
        .into_iter()
        .map(|n| NamedShape {
            name: (!n.name.is_empty()).then(|| n.name.to_string()),
            shape: Shape::from_ptr(n.shape),
        })
        .collect())
}

/// Read the top-level shapes of STEP data.
pub fn read_step(data: &[u8]) -> Result<Vec<NamedShape>> {
    let tmp = TempFile::new("step");
    std::fs::write(&tmp.0, data)?;
    read_step_file(&tmp.0)
}

/// Write shapes to an IGES 5.3 file (B-rep mode, millimetres).
pub fn write_iges_file(path: &Path, shapes: &[Shape]) -> Result<()> {
    ffi::iges_write(&shape_list(shapes), path_str(path)?)?;
    Ok(())
}

/// IGES bytes of `shapes`.
pub fn write_iges(shapes: &[Shape]) -> Result<Vec<u8>> {
    let tmp = TempFile::new("igs");
    ffi::iges_write(&shape_list(shapes), tmp.path_str()?)?;
    Ok(std::fs::read(&tmp.0)?)
}

/// Read an IGES file into one shape.
pub fn read_iges_file(path: &Path) -> Result<Shape> {
    Shape::wrap(ffi::iges_read(path_str(path)?))
}

/// Read IGES data into one shape.
pub fn read_iges(data: &[u8]) -> Result<Shape> {
    let tmp = TempFile::new("igs");
    std::fs::write(&tmp.0, data)?;
    read_iges_file(&tmp.0)
}

impl Shape {
    /// STEP AP214 bytes of this shape, optionally named.
    pub fn to_step(&self, name: Option<&str>) -> Result<Vec<u8>> {
        write_step(&[NamedShape {
            name: name.map(str::to_string),
            shape: self.clone(),
        }])
    }

    /// Read STEP data as one shape (a compound when it has several roots).
    pub fn from_step(data: &[u8]) -> Result<Shape> {
        let parts = read_step(data)?;
        if parts.len() == 1 {
            return Ok(parts
                .into_iter()
                .next()
                .map(|p| p.shape)
                .unwrap_or_else(Shape::null));
        }
        let shapes: Vec<Shape> = parts.into_iter().map(|p| p.shape).collect();
        Shape::compound(&shapes)
    }

    /// IGES bytes of this shape.
    pub fn to_iges(&self) -> Result<Vec<u8>> {
        write_iges(std::slice::from_ref(self))
    }

    /// Read IGES data.
    pub fn from_iges(data: &[u8]) -> Result<Shape> {
        read_iges(data)
    }

    /// Native OCCT BRep text serialization (exact, lossless, includes any
    /// stored triangulation), e.g. for caching. Topology order, and therefore
    /// every stable index, survives a round trip.
    pub fn to_brep(&self) -> Result<Vec<u8>> {
        Ok(ffi::brep_write(self.raw())?.into_iter().collect())
    }

    /// Inverse of [`Shape::to_brep`].
    pub fn from_brep(data: &[u8]) -> Result<Shape> {
        Shape::wrap(ffi::brep_read(data))
    }
}
