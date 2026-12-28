//! DXF in: an ASCII DXF's 2D geometry as Component sketches.
//!
//! Pure Rust and server-side (no kernel, and never in the browser bundle).
//! [`read`] turns the file into curves in millimetres (`$INSUNITS` honoured),
//! [`convert`] turns those into sketch geometry with a report of what was
//! imported, skipped and approximated, and [`plan::plan`] makes the one
//! batch op that adds the sketches to a Component.
//!
//! Read: LINE, ARC, CIRCLE, LWPOLYLINE and 2D POLYLINE (bulges become arcs),
//! 3D POLYLINE (flattened), ELLIPSE and SPLINE, in model space. Refused:
//! DWG, binary DXF, and drawings that place blocks (INSERT), since leaving
//! the blocks out would import a drawing that looks whole but is not.
//! Everything else (text, dimensions, hatches, points, solids) is skipped
//! and counted.

pub mod geom;
mod nurbs;
pub mod plan;
pub mod reader;
pub mod sketch;
#[cfg(test)]
mod tests;
pub mod units;

pub use geom::{Bbox, Geom, Spline};
pub use reader::{read, Drawing, Item, ReadOptions, UnitSource};
pub use sketch::{convert, sketches, sketches_of, Import, LayerMode, LayerSketch, SketchPart};
pub use units::Unit;

/// Why a file cannot be imported. The messages are shown to people as is.
#[derive(Debug, Clone, PartialEq, thiserror::Error)]
pub enum DxfError {
    #[error("{file} is empty")]
    Empty { file: String },
    #[error("{file} is a DWG drawing ({version}, {release} format). Thrivima imports DXF, not DWG: open it in the CAD tool it came from, export it as DXF (ASCII), and import that file.")]
    Dwg {
        file: String,
        version: String,
        release: &'static str,
    },
    #[error("{file} is a binary DXF. Thrivima reads ASCII DXF: export it again as ASCII DXF (in AutoCAD, Save As DXF with the binary option off) and import that file.")]
    BinaryDxf { file: String },
    #[error("{file} is not a DXF file: {why}")]
    NotDxf { file: String, why: String },
    #[error("{file} is not a valid DXF (line {line}: {why})")]
    Malformed {
        file: String,
        line: usize,
        why: String,
    },
    #[error("{file} has no ENTITIES section, so there is no geometry to import")]
    NoEntities { file: String },
    #[error("{file} places {count} block reference{s} (INSERT{names}); explode the blocks in your CAD tool and export again. Nothing was imported.", s = if *count == 1 { "" } else { "s" }, names = block_names(names))]
    BlockReferences {
        file: String,
        count: usize,
        names: Vec<String>,
    },
    #[error("{file} has no lines, arcs, circles, polylines, ellipses or splines in model space to import{}", if skipped.is_empty() { String::new() } else { format!(" (skipped: {skipped})") })]
    NothingToImport { file: String, skipped: String },
}

fn block_names(names: &[String]) -> String {
    match names.len() {
        0 => String::new(),
        n if n <= 5 => format!(" of {}", names.join(", ")),
        n => format!(" of {} and {} more", names[..5].join(", "), n - 5),
    }
}

/// Reads and converts in one go: the drawing (for [`sketches`]) and the report.
pub fn import(bytes: &[u8], file: &str, opts: &ReadOptions) -> Result<(Drawing, Import), DxfError> {
    let d = read(bytes, file, opts)?;
    let imp = convert(&d);
    Ok((d, imp))
}
