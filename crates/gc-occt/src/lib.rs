//! Exact B-rep geometry kernel for GraphiCAD: safe Rust bindings to
//! OpenCASCADE (OCCT 7.6) through the `cxx` crate.
//!
//! **Server-only.** OCCT is LGPL and is linked dynamically; this crate must
//! never become a dependency of `gc-wasm` (see ADR 0002 and ADR 0005). On
//! `wasm32` it compiles to an empty library.
//!
//! Everything goes through the cheap, clonable [`Shape`] handle:
//!
//! * primitives and [`Profile`] faces ([`primitives`]),
//! * feature operations and booleans returning an [`OpResult`] with
//!   face/edge [`History`] ([`ops`]),
//! * stable topology indices and descriptors ([`topology`]),
//! * tessellation ([`mesh`]), measurement ([`measure`]), validity
//!   ([`check`]), drawings ([`drawing`]) and data exchange ([`io`], and
//!   [`xde`] for product trees with names, colours and placements),
//! * OpenSCAD CSG trees to exact shapes ([`scad`], feature `scad`).
//!
//! Every C++ entry point catches `Standard_Failure` and `std::exception`;
//! failures surface as [`OcctError`], never as a crash.
#![cfg(not(target_arch = "wasm32"))]

pub mod check;
pub mod curves;
pub mod deform; // free-form deform (control cage, lattice warp)
pub mod diagnose;
pub mod direct; // R7-D
pub mod drawing;
mod error;
mod ffi;
pub mod form; // R7-E
pub mod io;
pub mod measure;
pub mod mesh;
pub mod ops;
pub mod primitives;
#[cfg(feature = "scad")]
pub mod scad;
mod shape;
pub mod sheet; // R7-B: sheet metal
pub mod stl;
pub mod surfaces; // R7-A
pub mod surfacing; // blend, match, fair, Coons boundary
pub mod topology;
pub mod xde;
// R7-F: surface analysis and semantic PMI (STEP AP242).
pub mod analysis;
pub mod pmi;
// Thin extrude, revolve and sweep walls; twisted and scaled sweeps.
pub mod thin;
pub mod threads; // R8-B: modeled threads
pub mod queries; // exact B-Rep queries
pub mod platform_features; // height_field_slab, full_round_fillet, face_fillet

pub use check::{CheckIssue, ShapeHealth};
pub use curves::Curve3;
pub use diagnose::{BlendFailure, FilletDiagnosis, ShellDiagnosis, TightSpot};
pub use direct::FaceMeasure; // R7-D
pub use drawing::{HlrLine, HlrResult, HlrSet, SectionWire};
pub use error::{OcctError, Result};
pub use io::NamedShape;
pub use measure::{Distance, MassProperties};
pub use mesh::{EdgePolyline, Mesh, MeshMode, MeshOptions, MeshQuality};
pub use ops::{
    BooleanOp, BooleanOptions, ChamferSize, ElementHistory, ElementStatus, History, InputHistory,
    LoftContinuity, LoftOptions, OpResult, Origin, Relation, SweepMode,
};
pub use primitives::{Profile, Segment, Vec2};
pub use queries::{BoundaryNormalResult, ExactInterference, InterferenceStatus, RayHit};
pub use shape::{BBox, Frame, Shape, ShapeIdentity, ShapeType, TopoKind, Vec3};
pub use sheet::{FlatCurve, FlatEdge, UnfoldBend, UnfoldFace, Unfolded};
pub use topology::{Axis, CircleInfo, CurveType, EdgeDescriptor, FaceDescriptor, SurfaceType};
pub use xde::{CadFormat, ProductTree}; // R7-B

/// Hands memory freed by finished geometry work back to the operating system
/// (glibc keeps it in per-thread arenas otherwise, so a server that ran one
/// big regeneration on each of its pool threads stays at the sum of their
/// peaks). True when something was released; a no-op off glibc.
pub fn release_free_memory() -> bool {
    ffi::release_free_memory()
}
