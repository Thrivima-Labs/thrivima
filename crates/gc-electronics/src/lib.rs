//! Electronics in the mechanical design (see docs/electronics.md).

pub mod aperture;
pub mod board;
pub mod checks;
pub mod dxf;
pub mod enclosure;
pub mod geom;
pub mod import;
pub mod kicad;
pub mod panel;
pub mod params;
pub mod tree;

pub use aperture::{Aperture, Status as ApertureStatus};
pub use board::{Board, BoardError, Connector, Edge, Sidecar};
pub use enclosure::{plan as plan_enclosure, Context, EnclosurePlan, PlanError};
pub use kicad::{parse_kicad_pcb, parse_kicad_pcb_detailed, KeepoutZone, KicadPcbInfo};
pub use params::{EnclosureParams, Shell};
