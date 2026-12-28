//! Component regeneration: evaluates the feature list into exact B-rep bodies.
//!
//! Kernel-independent parts (parameters, sketches, references) live here; the
//! OCCT-backed regeneration engine lives in `regen` (native only).

pub mod params;
pub mod sketch;

#[cfg(not(target_arch = "wasm32"))]
pub mod assembly_step;

#[cfg(not(target_arch = "wasm32"))]
pub mod glb;

#[cfg(not(target_arch = "wasm32"))]
pub mod import;

#[cfg(not(target_arch = "wasm32"))]
pub mod mesh_import;

#[cfg(not(target_arch = "wasm32"))]
pub mod regen;

#[cfg(not(target_arch = "wasm32"))]
pub mod thread;

#[cfg(not(target_arch = "wasm32"))]
pub mod script;

#[cfg(not(target_arch = "wasm32"))]
pub mod views;

#[cfg(not(target_arch = "wasm32"))]
pub mod shade;

#[cfg(not(target_arch = "wasm32"))]
pub mod cam;

/// Shape studies: bend the real solid with a body-cage lattice (gc-gen),
/// analysed by gc-fea.
#[cfg(not(target_arch = "wasm32"))]
pub mod shape_study;

/// Returns memory freed by finished geometry work to the system (servers call it after a burst).
#[cfg(not(target_arch = "wasm32"))]
pub use gc_occt::release_free_memory;
