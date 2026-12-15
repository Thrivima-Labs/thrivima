//! Assemblies: instances of parts placed by mates.
//!
//! - [`model`]: the JSON-friendly data model (instances, connectors,
//!   mates, relations, groups, folders, display states, explode steps).
//! - [`solver`]: Levenberg–Marquardt mate solver with sparse normal
//!   equations, component decomposition, limits (active set), relations,
//!   drag and mate animation, plus DOF / redundancy analysis.
//! - [`path`]: path drives (conveyor belts, chains): route, length, wrap, links.
//! - [`explode`]: exploded views.
//! - [`drive`]: mobile-base drive kinematics (differential, mecanum, omni,
//!   swerve, tank): wheel speeds ⇄ body twist, odometry, driving the assembly.
//! - [`interference`] (feature `interference`): clash and clearance checks.
//!
//! See `docs/adr/0007-assembly-solver.md` for the formulation.

pub mod cam;
pub mod drive;
pub mod explode;
#[cfg(feature = "interference")]
pub mod interference;
pub mod math;
pub mod model;
pub mod path;
pub mod solver;

pub use cam::{
    as_built_connectors, cam_explain, cam_kind, cam_of, cam_relation, cam_report, AxisFrame,
    CamContact, CamError, CamFollower, CamFollowerKind, CamProfile, CamReport, CamSetup,
    ProfileSeg,
};
pub use drive::{
    body_delta, drive_geometry, drive_step, integrate, BodyTwist, Drive, DriveError, DriveGeometry,
    DriveKind, DriveState, DriveStep, DriveWheel, MotorSpec, Odometry, Pose2, WheelCommand,
    WheelGeometry,
};
pub use explode::{explode, exploded_transforms};
pub use model::*;
pub use solver::{
    animate_mate, animate_mate_dof, animate_mates, apply_result, drag, solve, solve_with,
    AssemblyError, DofValue, DragTarget, MateResult, MateStatus, PathDriveResult, PathNodeResult,
    RelationResult, SolveOptions, SolveResult, Status,
};
