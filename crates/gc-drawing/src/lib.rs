//! GraphiCAD engineering drawings: sheet/view/annotation model, view layout,
//! rendering to a display list, and SVG / DXF (R12) / PDF writers.
//!
//! The crate never touches a B-rep kernel. View geometry (hidden-line removed
//! polylines) comes in through [`ViewProvider`] on the server or as
//! precomputed [`ViewGeometry`] JSON in the browser, which keeps this crate
//! free of OCCT (LGPL) and small enough for the WASM bundle.
//!
//! Coordinates: sheet space is millimetres with the origin at the bottom-left
//! corner of the sheet and y up. View-local space is model millimetres at
//! scale 1, centred on the view's projected bounding-box centre; a point maps
//! to the sheet as `view.position + scale * local`.

pub mod api;
pub mod arrange;
pub mod autodim;
pub mod boltcircle;
pub mod breaks;
pub mod cutpath;
pub mod display;
pub mod dwg;
pub mod dxf;
pub mod font;
pub mod format;
pub mod geom;
pub mod layout;
pub mod meshhlr;
pub mod mock;
pub mod model;
pub mod pdf;
pub mod projection;
pub mod render;
pub mod section;
pub mod svg;

pub use autodim::{auto_dimension_with, AutoDimOptions, HoleGroup};
pub use display::{Anchor, DisplayList, Group, Item, LineStyle};
pub use dwg::{is_valid_dwg_header, write_dwg, write_dwg_r12};
pub use dxf::{to_dxf, to_dxf_blocks};
pub use geom::{BendLine, ImageClip, Polyline, ShadeImage, ViewFace, ViewGeometry, P2};
pub use layout::{auto_dimension, auto_layout, projected_position, AutoLayout};
pub use mock::{MockProvider, MockShape};
pub use model::*;
pub use pdf::to_pdf;
pub use projection::{
    compute_sheet_geometry, view_frame, BrokenOutCut, ProjectOptions, SectionCut, ViewFrame,
    ViewProvider,
};
pub use render::{render_sheet, PropertyMap};
pub use svg::to_svg;

#[derive(Debug, thiserror::Error, PartialEq)]
pub enum DrawingError {
    #[error("sheet not found: {0}")]
    SheetNotFound(String),
    #[error("view not found: {0}")]
    ViewNotFound(String),
    #[error("view dependency cycle at {0}")]
    Cycle(String),
    #[error("invalid view {0}: {1}")]
    InvalidView(String, String),
    #[error("geometry provider failed: {0}")]
    Provider(String),
    #[error("layout: {0}")]
    Layout(String),
}

pub type Result<T> = std::result::Result<T, DrawingError>;
