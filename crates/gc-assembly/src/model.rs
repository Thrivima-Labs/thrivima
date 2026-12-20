//! Assembly data model (serde / JSON-friendly; all ids are strings).
//!
//! Units: lengths in document millimetres, angles in **degrees** at the API
//! boundary (radians internally). Transforms are 4×4 row-major matrices
//! mapping instance (part) coordinates to assembly coordinates.

use serde::{Deserialize, Serialize};

/// Row-major 4×4 rigid transform.
pub type Transform = [f64; 16];

pub const IDENTITY: Transform = [
    1.0, 0.0, 0.0, 0.0, //
    0.0, 1.0, 0.0, 0.0, //
    0.0, 0.0, 1.0, 0.0, //
    0.0, 0.0, 0.0, 1.0,
];

fn identity() -> Transform {
    IDENTITY
}

fn z_axis() -> [f64; 3] {
    [0.0, 0.0, 1.0]
}

fn x_axis() -> [f64; 3] {
    [1.0, 0.0, 0.0]
}

#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct Assembly {
    #[serde(default)]
    pub instances: Vec<Instance>,
    #[serde(default)]
    pub connectors: Vec<MateConnector>,
    #[serde(default)]
    pub mates: Vec<Mate>,
    #[serde(default)]
    pub relations: Vec<Relation>,
    #[serde(default)]
    pub groups: Vec<Group>,
    #[serde(default)]
    pub folders: Vec<Folder>,
    #[serde(default)]
    pub display_states: Vec<DisplayState>,
    #[serde(default)]
    pub explode_steps: Vec<ExplodeStep>,
    /// Mobile-base drives (wheel kinematics, see [`crate::drive`]); the mate solver ignores them.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub drives: Vec<crate::drive::Drive>,
    /// Conveyor belts and chains: one entity each, coupling their nodes' joints.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub path_drives: Vec<PathDrive>,
}

impl Assembly {
    pub fn instance(&self, id: &str) -> Option<&Instance> {
        self.instances.iter().find(|i| i.id == id)
    }
    pub fn mate(&self, id: &str) -> Option<&Mate> {
        self.mates.iter().find(|m| m.id == id)
    }
    pub fn connector(&self, id: &str) -> Option<&MateConnector> {
        self.connectors.iter().find(|c| c.id == id)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstanceKind {
    #[default]
    Part,
    /// A sub-assembly, solved as one rigid body (flexible sub-assemblies are not supported yet).
    /// Its `source.tab` is an assembly tab (in this document, or another at a pinned version)
    /// and `source.part` is empty. The client merges the parts its children place into one
    /// body in the sub-assembly's own frame; connectors on it (its faces, or its
    /// children's connectors) are in that frame, so the solver moves it like any part.
    Assembly,
}

/// Where an instance's geometry comes from.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct PartRef {
    pub document: String,
    pub tab: String,
    /// Part id inside a Component; empty for sub-assemblies.
    #[serde(default)]
    pub part: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub configuration: Option<String>,
    /// Pinned version; `None` follows the workspace.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Instance {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: InstanceKind,
    #[serde(default)]
    pub source: PartRef,
    #[serde(default = "identity")]
    pub transform: Transform,
    #[serde(default)]
    pub fixed: bool,
    #[serde(default)]
    pub suppressed: bool,
    #[serde(default)]
    pub hidden: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub folder: Option<String>,
    /// Sub-assemblies only: children hidden in this use of it, as instance-id paths
    /// (`"arm/servo"`). Display only: the solver and the BOM ignore it.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub hidden_children: Vec<String>,
    /// How the instance is drawn (display only; the solver, exports and
    /// interference never read it). Absent: opaque.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub appearance: Option<InstanceAppearance>,
}

/// An instance's display appearance (the right-click Appearance menu).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InstanceAppearance {
    /// 0 (hidden) to 1 (opaque).
    #[serde(default = "opaque")]
    pub opacity: f64,
}

fn opaque() -> f64 {
    1.0
}

/// A local frame on an instance, in the instance's own coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct MateConnector {
    pub id: String,
    pub instance: String,
    #[serde(default)]
    pub origin: [f64; 3],
    #[serde(default = "x_axis")]
    pub x_axis: [f64; 3],
    #[serde(default = "z_axis")]
    pub z_axis: [f64; 3],
    /// What the connector was placed on, so the client can re-place it when
    /// the part changes. The solver never reads it: `origin`/`x_axis`/`z_axis`
    /// stay the stored fallback that the client overwrites after resolving.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub attach: Option<ConnectorAttach>,
    /// `"face:…"` or `"edge:…"` the connector was made from, as written by
    /// tools that don't build an `attach` recipe; the client resolves it with
    /// its default inference. Ignored by the solver.
    #[serde(rename = "ref", default, skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
}

/// A persistent connector reference into the instance's part geometry.
#[derive(Debug, Clone, PartialEq, Default, Serialize, Deserialize)]
pub struct ConnectorAttach {
    /// `"face:…"` or `"edge:…"` of the instance's part.
    #[serde(rename = "ref")]
    pub reference: String,
    /// `"center"`, `"edge"`, `"vertex"`, `"circle"` or `"axis"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snap: Option<String>,
    /// The edge a face snap used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub edge: Option<String>,
    /// Which end (0 or 1) of `edge` a vertex snap used.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<u8>,
    /// z reversed relative to the frame inferred from the reference.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub flip: bool,
    /// Moves the inferred frame along its own x, y, z (mm), before the flip.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<[f64; 3]>,
}

/// Mate kinds. The DOF that remain between connector frames A' and B (see
/// [`MateKind::free_dofs`]) are listed per kind; A' is connector `a` moved by
/// the mate's `offset`, rotated by `angle_offset` about z and flipped about x
/// when `flip` is set.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MateKind {
    /// 0 DOF.
    Fastened,
    /// Rotation about z (1 DOF).
    Revolute,
    /// Translation along z (1 DOF).
    Slider,
    /// Translation along z + rotation about z (2 DOF).
    Cylindrical,
    /// Rotation about z + translation along x (2 DOF).
    PinSlot,
    /// Translation along x, y + rotation about z (3 DOF).
    Planar,
    /// Three rotations about the common origin (3 DOF).
    Ball,
    /// z axes parallel (same direction): 3 translations + rotation about z (4 DOF).
    Parallel,
    /// Common origin, rotations about a.x and b.y (a Hooke joint: no twist) (2 DOF).
    Universal,
    /// Approximation of face tangency: b's origin lies on a's xy-plane
    /// (point/sphere-on-plane contact): x/y translation + 3 rotations (5 DOF).
    Tangent,
    /// a's origin centred between b and c along b's z (1 equation, 5 DOF).
    /// Without `c`, a's origin lies on b's xy-plane.
    Width,
    /// Point on point: 3 rotations (3 DOF).
    Coincident,
    /// z axes collinear: translation along + rotation about the axis (2 DOF).
    Concentric,
    /// b's origin lies at signed distance `offset[2]` along a's z (5 DOF).
    Distance,
    /// Angle between z axes equals `angle_offset` (5 DOF).
    Angle,
    /// z axes perpendicular (5 DOF).
    Perpendicular,
    /// Same as fastened (0 DOF).
    Lock,
}

/// A single relative degree of freedom of a mate, measured in frame A'.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Dof {
    Tx,
    Ty,
    Tz,
    Rx,
    Ry,
    Rz,
}

impl Dof {
    pub fn is_rotation(self) -> bool {
        matches!(self, Dof::Rx | Dof::Ry | Dof::Rz)
    }
}

impl MateKind {
    /// Relative DOF left by this mate (documentation + DOF table).
    pub fn free_dofs(self) -> &'static [Dof] {
        use Dof::*;
        match self {
            MateKind::Fastened | MateKind::Lock => &[],
            MateKind::Revolute => &[Rz],
            MateKind::Slider => &[Tz],
            MateKind::Cylindrical | MateKind::Concentric => &[Tz, Rz],
            MateKind::PinSlot => &[Rz, Tx],
            MateKind::Planar => &[Tx, Ty, Rz],
            MateKind::Ball | MateKind::Coincident => &[Rx, Ry, Rz],
            MateKind::Parallel => &[Tx, Ty, Tz, Rz],
            MateKind::Universal => &[Rx, Ry],
            // One equation each: the remaining five are described loosely in
            // a's frame (for Angle/Perpendicular the constrained rotation is
            // about the common normal of the two z axes).
            MateKind::Tangent | MateKind::Width | MateKind::Distance => &[Tx, Ty, Rx, Ry, Rz],
            MateKind::Angle | MateKind::Perpendicular => &[Tx, Ty, Tz, Ry, Rz],
        }
    }

    /// Free DOF whose value can be measured, limited, driven (animated) and
    /// coupled by relations. The first is the mate's primary DOF.
    pub fn measurable_dofs(self) -> &'static [Dof] {
        use Dof::*;
        match self {
            MateKind::Revolute => &[Rz],
            MateKind::Slider => &[Tz],
            MateKind::Cylindrical | MateKind::Concentric => &[Tz, Rz],
            MateKind::PinSlot => &[Rz, Tx],
            MateKind::Planar => &[Tx, Ty, Rz],
            MateKind::Parallel => &[Tx, Ty, Tz, Rz],
            MateKind::Tangent => &[Tx, Ty],
            _ => &[],
        }
    }

    /// Number of equations (constrained relative DOF) this mate imposes.
    pub fn equation_count(self) -> usize {
        6 - self.free_dofs().len()
    }
}

/// A limit on one measurable DOF of a mate (mm or degrees). Either side may be open.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Limit {
    pub dof: Dof,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub min: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max: Option<f64>,
}

fn is_zero3(v: &[f64; 3]) -> bool {
    v[0] == 0.0 && v[1] == 0.0 && v[2] == 0.0
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Mate {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub kind: MateKind,
    /// Connector id (the reference frame of the mate).
    pub a: String,
    /// Connector id.
    pub b: String,
    /// Second reference connector, used by `Width` only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub c: Option<String>,
    /// Translation of A' in a's frame (mm). For `Distance` the z component is the distance.
    #[serde(default)]
    pub offset: [f64; 3],
    /// Rotation of A' about a's z (deg). For `Angle` this is the angle between z axes.
    #[serde(default)]
    pub angle_offset: f64,
    /// Extra Euler rotation of A' in a's frame: [rx, ry, rz] (degrees),
    /// applied as Rx(rx) * Ry(ry) * Rz(rz + angle_offset). Omitted when zero.
    #[serde(default, skip_serializing_if = "is_zero3")]
    pub rotation_offset: [f64; 3],
    /// Flip the primary (z) axis: A' is rotated 180° about its x axis.
    #[serde(default)]
    pub flip: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub limits: Vec<Limit>,
    #[serde(default)]
    pub suppressed: bool,
}

impl Mate {
    /// Rigid frame mapping connector `a` to mate frame A':
    /// translate by `offset` [x, y, z] (mm), then Rx(rx) * Ry(ry) * Rz(rz), then Flip (Rx 180°).
    /// For `MateKind::Angle`, `angle_offset` is the target angle between Z axes, not an Rz pre-rotation.
    pub fn offset_frame(&self) -> crate::math::Frame {
        use crate::math::{rot_x, rot_y, rot_z, Frame, V3};
        let mut off = Frame::translation(V3::from(self.offset));
        let rx = self.rotation_offset[0].to_radians();
        let ry = self.rotation_offset[1].to_radians();
        let rz = if self.kind == MateKind::Angle {
            self.rotation_offset[2].to_radians()
        } else {
            (self.angle_offset + self.rotation_offset[2]).to_radians()
        };
        if rx != 0.0 {
            off = off.mul(&Frame::rotation(rot_x(rx)));
        }
        if ry != 0.0 {
            off = off.mul(&Frame::rotation(rot_y(ry)));
        }
        if rz != 0.0 {
            off = off.mul(&Frame::rotation(rot_z(rz)));
        }
        if self.flip {
            off = off.mul(&Frame::rotation(rot_x(std::f64::consts::PI)));
        }
        off
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RelationKind {
    /// θb = ±ratio·θa (rotational DOF of two mates). No reversal is implied:
    /// an external gear pair needs `reverse: true` to counter-rotate.
    Gear { ratio: f64 },
    /// Belt or chain: θb = ±ratio·θa, like `Gear`; without `reverse` both
    /// pulleys turn the same way. `ratio` = driver teeth / driven teeth.
    Belt {
        ratio: f64,
        /// [driver, driven] tooth counts, kept for display only.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        teeth: Option<[u32; 2]>,
    },
    /// x = ±(distance_per_rev / 2π)·θ (pinion = the mate with a rotational DOF).
    RackPinion { distance_per_rev: f64 },
    /// Inside one cylindrical mate (`mate_a`): z = ±pitch·θ/2π. `mate_b` is ignored.
    Screw { pitch: f64 },
    /// xb = ±ratio·xa (translational DOF of two mates).
    Linear { ratio: f64 },
    /// A planetary (epicyclic) stage: `mate_a` is the sun's revolute, `mate_b`
    /// the carrier's and `ring` the ring gear's, each against the frame
    /// (connector a on the frame side, z along the common axis). They obey
    /// Willis' equation ω_s + k·ω_r − (1 + k)·ω_c = 0 with k = Z_ring / Z_sun.
    /// An empty mate id holds that member to the frame (the fixed member):
    /// ring held gives i = ω_s/ω_c = 1 + k, carrier held i = ω_s/ω_r = −k,
    /// sun held i = ω_c/ω_r = k / (1 + k). Each mate in `planets` (a planet on
    /// its carrier pin, connector a on the carrier) turns as the sun mesh
    /// says: Z_p·θ_pc = −Z_s·(θ_s − θ_c). `reverse` is ignored: the sign is
    /// the mechanism's.
    Planetary {
        sun_teeth: u32,
        ring_teeth: u32,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        ring: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        planet_teeth: Option<u32>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        planets: Vec<String>,
    },
    /// A cycloidal stage with the ring pins held: `mate_a` is the input
    /// (eccentric) revolute, `mate_b` the output flange's, both against the
    /// frame. ω_out = −(pins − lobes)/lobes · ω_in (opposite way; ±1/lobes
    /// for the usual pins − lobes = 1), negated by `reverse`. `disc`, when
    /// set, is the disc's revolute on the eccentric (connector a on the
    /// eccentric): the disc then turns with the output, θ_disc = θ_out − θ_in.
    Cycloidal {
        pins: u32,
        lobes: u32,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        disc: String,
    },
    /// A disc cam: `mate_a` is the revolute that turns the `cam` part,
    /// `mate_b` the follower's slider or revolute. One equation: the
    /// follower's tip lies on the profile (see [`crate::cam`]). It is
    /// absolute, not a change from the input pose: the cam pushes the
    /// follower wherever its profile says. `reverse` is ignored.
    /// Flat fields (no nested types) keep gc-wasm's deserializer small;
    /// [`crate::cam::cam_of`] reads them as a profile and a follower.
    Cam {
        cam: String,
        /// The profile frame in the cam part: origin on the cam axis in the
        /// profile plane, z along the axis, x at profile angle 0.
        origin: [f64; 3],
        x_axis: [f64; 3],
        z_axis: [f64; 3],
        /// Degrees between samples of `radii`: r(k·step), linear between.
        step: f64,
        radii: Vec<f64>,
        /// The follower's instance; `rotating` for a rocker on a revolute.
        follower: String,
        #[serde(default, skip_serializing_if = "std::ops::Not::not")]
        rotating: bool,
        /// Knife-edge contact point in the follower part's coordinates.
        tip: [f64; 3],
        #[serde(default, skip_serializing_if = "Option::is_none")]
        arm_length: Option<f64>,
        /// Where the profile came from (a sketch), for re-picking; the solver never reads it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        source: Option<String>,
    },
    /// `mate_b`'s value follows `mate_a`'s along a recorded table: `b[i]`
    /// at `a[i]` (degrees or mm, `a` rising), linear between them: a cam
    /// from measured motion. Periodic in a over `period` when set (with
    /// optional `cycle_step` added to `b` each full period, e.g. for indexing
    /// mechanisms), else held at the ends. Absolute, like `Cam`. `reverse` is ignored.
    MotionLink {
        a: Vec<f64>,
        b: Vec<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        period: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cycle_step: Option<f64>,
    },
    /// External Geneva drive: `mate_a` turns the drive crank continuously,
    /// `mate_b` indexes the `slots`-slot Geneva wheel by `360° / slots` once
    /// per revolution and dwells for the rest of the turn.
    /// `crank_ratio` is `R_pin / C` (defaults to `sin(π / slots)`).
    /// `phase` (degrees) aligns `mate_a = 0°` with the mechanism's mid-index
    /// (`0°`) or dwell (`180°`); `offset` (degrees) shifts `mate_b` at zero.
    Geneva {
        slots: u32,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        crank_ratio: Option<f64>,
        #[serde(default)]
        phase: f64,
        #[serde(default)]
        offset: f64,
    },
}

impl RelationKind {
    /// Mates the relation reads besides `mate_a` / `mate_b`.
    pub fn extra_mates(&self) -> Vec<&str> {
        match self {
            RelationKind::Planetary { ring, planets, .. } => std::iter::once(ring.as_str())
                .chain(planets.iter().map(String::as_str))
                .filter(|m| !m.is_empty())
                .collect(),
            RelationKind::Cycloidal { disc, .. } if !disc.is_empty() => vec![disc.as_str()],
            _ => Vec::new(),
        }
    }
}

/// Couples the DOF values of mates. Relations act on *changes* from the
/// input pose (the pose passed to the solver is the reference state), so
/// adding a relation never snaps parts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Relation {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub kind: RelationKind,
    pub mate_a: String,
    #[serde(default)]
    pub mate_b: String,
    /// Negate the coupling (sign −1).
    #[serde(default)]
    pub reverse: bool,
    #[serde(default)]
    pub suppressed: bool,
}

/// Rigid group: members keep their relative poses.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Group {
    pub id: String,
    #[serde(default)]
    pub name: String,
    pub instances: Vec<String>,
    #[serde(default)]
    pub suppressed: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Folder {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<String>,
}

/// A named visibility state. Entries are instance ids, or paths into
/// sub-assemblies (`"<instance>/<child>/<grandchild>"`, instance ids all the
/// way down), so a state can hide one part inside a sub-assembly; an entry
/// covers everything under it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DisplayState {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub hidden: Vec<String>,
    #[serde(default)]
    pub transparent: Vec<String>,
}

fn covers(entries: &[String], path: &str) -> bool {
    entries.iter().any(|e| {
        path == e
            || path
                .strip_prefix(e.as_str())
                .is_some_and(|rest| rest.starts_with('/'))
    })
}

impl DisplayState {
    /// Whether the instance (or sub-assembly child) at `path` is hidden in this state.
    pub fn hides(&self, path: &str) -> bool {
        covers(&self.hidden, path)
    }
    /// Whether it is drawn see-through in this state.
    pub fn shows_transparent(&self, path: &str) -> bool {
        covers(&self.transparent, path)
    }
}

#[cfg(test)]
mod display_state_tests {
    use super::DisplayState;

    #[test]
    fn paths_reach_into_subassemblies() {
        let s = DisplayState {
            id: "s".into(),
            name: "Wiring".into(),
            hidden: vec!["leg1/arm".into(), "plate".into()],
            transparent: vec!["leg2".into()],
        };
        assert!(s.hides("plate"));
        assert!(s.hides("leg1/arm"));
        assert!(s.hides("leg1/arm/servo"));
        assert!(!s.hides("leg1"));
        assert!(!s.hides("leg1/armrest"));
        assert!(s.shows_transparent("leg2/arm/servo"));
        assert!(!s.shows_transparent("leg1/arm"));
    }
}

/// One exploded-view step: moves `instances` in assembly coordinates.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ExplodeStep {
    #[serde(default)]
    pub id: String,
    pub instances: Vec<String>,
    #[serde(default)]
    pub translate: [f64; 3],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_axis: Option<[f64; 3]>,
    /// Degrees.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_angle: Option<f64>,
    /// Pivot of the rotation (assembly coordinates); defaults to the origin.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rotate_origin: Option<[f64; 3]>,
}

/// What a path drive is made of; it decides the node radius rule and whether
/// the length is rounded to whole links.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PathDriveKind {
    /// A flat or timing belt: its centre line runs `thickness / 2` off each pulley.
    #[default]
    Belt,
    /// A roller chain: sprockets by tooth count, length in whole links.
    Chain,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PathNodeKind {
    #[default]
    Pulley,
    Sprocket,
    Idler,
    /// Moves along `travel` so a chain's whole-link length closes.
    Tensioner,
    /// A straight run from `center` to `end` (both ends wrapped at `radius`).
    Rail,
}

/// Which side of the path a node sits on, looking along the direction of travel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WrapSide {
    Left,
    Right,
}

/// One pulley, sprocket, idler, tensioner or rail on a path drive's route.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathNode {
    pub id: String,
    #[serde(default)]
    pub kind: PathNodeKind,
    /// The part it is; `center`/`end` are then in that part's frame, so the
    /// path follows the part when it moves.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<String>,
    /// The joint it turns on (a mate with a rotation).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mate: Option<String>,
    #[serde(default)]
    pub center: [f64; 3],
    /// Rails: the far end of the straight run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<[f64; 3]>,
    /// Outer radius (mm): a pulley's rim, an idler's, or a rail's half height.
    #[serde(default)]
    pub radius: f64,
    /// Sprockets on a chain: pitch radius = teeth · pitch / 2π.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub teeth: Option<u32>,
    /// `None` puts the node outside the loop (the usual wrap).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub side: Option<WrapSide>,
    /// Tensioners: the world direction it moves in to take up slack.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub travel: Option<[f64; 3]>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Cleats {
    /// Nominal spacing (mm); a closed belt evens it out to a whole number.
    pub spacing: f64,
    pub height: f64,
}

/// A part carried by the belt: it moves along the path with the belt, keeping
/// its offset from the path frame it sat at when attached.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathAttachment {
    pub instance: String,
    /// Local offset in the path frame (along, outward, across) used when
    /// the item was placed; kept for display, the pose itself is the state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<[f64; 3]>,
}

/// A conveyor belt or a chain round an ordered route of nodes, solved as an
/// inextensible loop: every jointed node turns at ω·r = v.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PathDrive {
    pub id: String,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub kind: PathDriveKind,
    #[serde(default = "yes")]
    pub closed: bool,
    #[serde(default)]
    pub nodes: Vec<PathNode>,
    /// Chain link pitch (mm); 12.7 for bicycle and ISO 606 08B chain.
    #[serde(default = "half_inch")]
    pub pitch: f64,
    #[serde(default)]
    pub width: f64,
    #[serde(default)]
    pub thickness: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cleats: Option<Cleats>,
    /// Surface pattern (`flat`, `ribbed`, `chevron`); display and BOM only.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tread: Option<String>,
    /// Node id of the tensioner.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tensioner: Option<String>,
    /// Node id of the driving node; default the first node with a joint.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub driver: Option<String>,
    /// Belt travel (mm) of the pattern when the driving joint is at zero.
    #[serde(default)]
    pub phase: f64,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attached: Vec<PathAttachment>,
    /// Normal of the path plane (world); default the first node part's z.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub normal: Option<[f64; 3]>,
    #[serde(default)]
    pub suppressed: bool,
}

fn yes() -> bool {
    true
}

fn half_inch() -> f64 {
    12.7
}

#[cfg(test)]
mod appearance_tests {
    use super::*;

    #[test]
    fn appearance_is_additive_and_round_trips() {
        // Documents written before appearance existed load unchanged and save without it.
        let old = r#"{"id":"i1","name":"Part 1","source":{"document":"d","tab":"t","part":"p"},"fixed":true}"#;
        let i: Instance = serde_json::from_str(old).unwrap();
        assert_eq!(i.appearance, None);
        assert!(!serde_json::to_string(&i).unwrap().contains("appearance"));

        let with = r#"{"id":"i1","source":{"document":"d","tab":"t","part":"p"},"appearance":{"opacity":0.3}}"#;
        let i: Instance = serde_json::from_str(with).unwrap();
        assert_eq!(i.appearance, Some(InstanceAppearance { opacity: 0.3 }));
        let back: Instance = serde_json::from_str(&serde_json::to_string(&i).unwrap()).unwrap();
        assert_eq!(back, i);

        // An appearance without an opacity is opaque.
        let bare: Instance = serde_json::from_str(r#"{"id":"i1","appearance":{}}"#).unwrap();
        assert_eq!(bare.appearance.unwrap().opacity, 1.0);
    }
}
