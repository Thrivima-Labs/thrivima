//! Board import: a PCB as an assembly instance.
//!
//! Two sources:
//! - a **STEP** file (the board and its components, as the EDA tool exported
//!   them): a Component with an Import feature, and one instance per body,
//!   held together in a rigid group;
//! - an **outline DXF plus a JSON sidecar**: a Component built from sketches
//!   and extrudes (the board, then a block per connector and per component at
//!   the sidecar's heights), one instance.
//!
//! Either way the board keeps its own coordinate frame (the instance's
//! transform maps it into the assembly) and a record in the assembly's
//! `boards` collection stores the board description, the files it came from
//! pinned by content hash, and where it is mounted.

use crate::board::Board;
use crate::geom::{self, P2};
use crate::tree::{mm, Sk, Tree};
use gc_core::{order, Op, ParamValue, PartStudio, Tab, TabKind};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

pub const BOARDS: &str = "boards";

#[derive(Debug, Clone, thiserror::Error)]
pub enum ImportError {
    #[error("mount: {0}")]
    Mount(String),
}

/// Where the board goes in the assembly: nowhere in particular (its own frame is the assembly's),
/// an explicit transform, a position and a turn about z, or on a face.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields, default)]
pub struct Mount {
    /// Row-major 4x4, board frame to assembly.
    pub transform: Option<[f64; 16]>,
    pub position: Option<[f64; 3]>,
    pub rotation_z: Option<f64>,
    /// A point and the outward normal of the face the board sits on.
    pub origin: Option<[f64; 3]>,
    pub normal: Option<[f64; 3]>,
    /// Direction the board's x axis should point (projected onto the face).
    pub x_axis: Option<[f64; 3]>,
    /// Gap between the face and the board's underside.
    pub offset: f64,
    /// The board hangs from the face (its top towards the face) instead of standing on it.
    pub flip: bool,
    /// Which board point goes on `origin`/`position`: `origin` (the frame's 0, 0; default) or `center`.
    pub anchor: Option<String>,
    /// For the record: the face the board was mounted on ("instance:face ref").
    pub face: Option<String>,
}

type M = [f64; 16];

fn norm(v: [f64; 3]) -> Option<[f64; 3]> {
    let l = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    (l > 1e-9 && l.is_finite()).then(|| [v[0] / l, v[1] / l, v[2] / l])
}
fn cross3(a: [f64; 3], b: [f64; 3]) -> [f64; 3] {
    [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
    ]
}
fn dot3(a: [f64; 3], b: [f64; 3]) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

impl Mount {
    /// The transform from the board's frame into the assembly.
    pub fn transform(&self, board: &Board) -> Result<M, ImportError> {
        let n = [
            self.transform.is_some(),
            self.position.is_some() || self.rotation_z.is_some(),
            self.origin.is_some() || self.normal.is_some(),
        ]
        .iter()
        .filter(|b| **b)
        .count();
        if n > 1 {
            return Err(ImportError::Mount(
                "give one of transform, position (with rotation_z) or origin with normal".into(),
            ));
        }
        if let Some(t) = self.transform {
            if t.iter().any(|v| !v.is_finite()) {
                return Err(ImportError::Mount(
                    "transform has a value that is not a number".into(),
                ));
            }
            return Ok(t);
        }
        let (lo, hi) = board.bbox();
        let anchor = match self.anchor.as_deref() {
            None | Some("origin") => [0.0, 0.0, board.bottom_z],
            Some("center") => [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0, board.bottom_z],
            Some(o) => {
                return Err(ImportError::Mount(format!(
                    "anchor `{o}` is not origin or center"
                )))
            }
        };
        let (x, y, z, at) = if let (Some(o), Some(nrm)) = (self.origin, self.normal) {
            let mut z = norm(nrm)
                .ok_or_else(|| ImportError::Mount("normal must be a non-zero vector".into()))?;
            if self.flip {
                z = [-z[0], -z[1], -z[2]];
            }
            let reference = self.x_axis.and_then(norm).unwrap_or(if z[2].abs() < 0.9 {
                [0.0, 0.0, 1.0]
            } else {
                [1.0, 0.0, 0.0]
            });
            // Project the reference onto the face; for the default (world z) take the horizontal in-plane direction.
            let mut x = if self.x_axis.is_some() {
                let d = dot3(reference, z);
                [
                    reference[0] - z[0] * d,
                    reference[1] - z[1] * d,
                    reference[2] - z[2] * d,
                ]
            } else {
                cross3(reference, z)
            };
            if self.x_axis.is_none() && z[2].abs() >= 0.9 {
                x = [1.0, 0.0, 0.0];
            }
            let x = norm(x).ok_or_else(|| {
                ImportError::Mount("x_axis is parallel to the face's normal".into())
            })?;
            let y = cross3(z, x);
            let at = [
                o[0] + z[0] * self.offset,
                o[1] + z[1] * self.offset,
                o[2] + z[2] * self.offset,
            ];
            (x, y, z, at)
        } else {
            let a = self.rotation_z.unwrap_or(0.0).to_radians();
            let (s, c) = a.sin_cos();
            (
                [c, s, 0.0],
                [-s, c, 0.0],
                [0.0, 0.0, 1.0],
                self.position.unwrap_or([0.0; 3]),
            )
        };
        if self.origin.is_none() && self.position.is_none() && self.rotation_z.is_none() {
            // No placement asked for: the board's own frame is the assembly's.
            return Ok([
                1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 1.0,
            ]);
        }
        // R = [x y z]; t = at - R * anchor.
        let ra = [
            x[0] * anchor[0] + y[0] * anchor[1] + z[0] * anchor[2],
            x[1] * anchor[0] + y[1] * anchor[1] + z[1] * anchor[2],
            x[2] * anchor[0] + y[2] * anchor[1] + z[2] * anchor[2],
        ];
        let t = [at[0] - ra[0], at[1] - ra[1], at[2] - ra[2]];
        Ok([
            x[0], y[0], z[0], t[0], x[1], y[1], z[1], t[1], x[2], y[2], z[2], t[2], 0.0, 0.0, 0.0,
            1.0,
        ])
    }
}

pub fn apply_point(m: &M, p: [f64; 3]) -> [f64; 3] {
    [
        m[0] * p[0] + m[1] * p[1] + m[2] * p[2] + m[3],
        m[4] * p[0] + m[5] * p[1] + m[6] * p[2] + m[7],
        m[8] * p[0] + m[9] * p[1] + m[10] * p[2] + m[11],
    ]
}

/// A file the board was made from, pinned by its content hash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileRef {
    /// `step`, `outline` (the DXF) or `sidecar`.
    pub role: String,
    pub name: String,
    pub hash: String,
    /// Given inline (a sidecar in the request) rather than stored as a file: pinned by hash, but there is no file to move.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub inline: bool,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BodyRef {
    pub id: String,
    pub name: String,
    pub instance: String,
}

/// The `boards` collection entry.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BoardRecord {
    pub id: String,
    pub name: String,
    /// The Component the board's geometry is built in.
    pub tab: String,
    pub bodies: Vec<BodyRef>,
    /// Rigid group holding a STEP board's instances.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group: Option<String>,
    /// `step` or `dxf`.
    pub source: String,
    /// The files, pinned: a content hash never changes, so this is the version the board was imported at.
    pub pinned: Vec<FileRef>,
    pub imported_at: i64,
    /// The document version the import was made at, when the caller knows one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document_version: Option<String>,
    pub mount: Mount,
    pub board: Board,
    /// The enclosure generated for it, when there is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub enclosure: Option<Value>,
}

/// A stored file as the document lists it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StoredFile {
    pub hash: String,
    pub name: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FileStatus {
    pub role: String,
    pub name: String,
    pub pinned: String,
    /// `current`, `newer` (a file of the same name has been stored since), `missing`, or `inline` (not a stored file).
    pub state: String,
    pub newer: Option<StoredFile>,
}

/// Compare a board's pinned files with what the document stores now. A file moved on when the store has a
/// different file of the same name, stored later; it is missing when the pinned one is gone altogether.
pub fn source_status(rec: &BoardRecord, stored: &[StoredFile]) -> Vec<FileStatus> {
    rec.pinned
        .iter()
        .map(|f| {
            if f.inline {
                return FileStatus {
                    role: f.role.clone(),
                    name: f.name.clone(),
                    pinned: f.hash.clone(),
                    state: "inline".into(),
                    newer: None,
                };
            }
            let pinned = stored.iter().find(|s| s.hash == f.hash);
            let since = pinned.map(|s| s.created_at).unwrap_or(i64::MIN);
            let newer = stored
                .iter()
                .filter(|s| s.name == f.name && s.hash != f.hash && s.created_at > since)
                .max_by_key(|s| s.created_at)
                .cloned();
            let state = match (&newer, pinned) {
                (Some(_), _) => "newer",
                (None, Some(_)) => "current",
                (None, None) => "missing",
            };
            FileStatus {
                role: f.role.clone(),
                name: f.name.clone(),
                pinned: f.hash.clone(),
                state: state.into(),
                newer,
            }
        })
        .collect()
}

pub fn slug(name: &str) -> String {
    let s: String = name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() {
                c.to_ascii_lowercase()
            } else {
                '_'
            }
        })
        .collect();
    let s = s.trim_matches('_').to_string();
    let mut out = String::new();
    for c in s.chars() {
        if !(c == '_' && out.ends_with('_')) {
            out.push(c);
        }
    }
    if out.is_empty() {
        "board".into()
    } else {
        out
    }
}

/// What the import needs to know of the document.
#[derive(Debug, Clone, Default)]
pub struct Context {
    pub document_id: String,
    /// The assembly tab to put the instances in; created when `None`.
    pub assembly_tab: Option<String>,
    pub existing_tabs: Vec<String>,
    pub existing_boards: Vec<String>,
    pub last_tab_order: Option<String>,
    /// Instances already in the assembly (the first one placed is fixed).
    pub assembly_has_instances: bool,
    pub now: i64,
}

pub struct TabOps {
    pub tab: String,
    pub board_id: String,
    pub ops: Vec<Op>,
}

fn unique(base: &str, taken: &[String]) -> String {
    let mut id = base.to_string();
    let mut n = 2;
    while taken.iter().any(|t| t == &id) {
        id = format!("{base}_{n}");
        n += 1;
    }
    id
}

fn new_tab(id: &str, name: &str, ctx: &Context) -> Op {
    Op::CreateTab {
        tab: Tab {
            id: id.into(),
            name: name.into(),
            order: order::key_between(ctx.last_tab_order.as_deref(), None),
            kind: TabKind::PartStudio(PartStudio::default()),
        },
    }
}

/// The Component for a STEP board: one Import feature.
pub fn step_tab(ctx: &Context, name: &str, file_name: &str, hash: &str) -> TabOps {
    let board_id = unique(&slug(name), &ctx.existing_boards);
    let tab = unique(&format!("brd_{board_id}"), &ctx.existing_tabs);
    let mut t = Tree::new(None);
    t.add(
        "brd_import",
        &format!("Import {file_name}"),
        "import",
        vec![
            ("blob", ParamValue::Text(hash.into())),
            ("file_name", ParamValue::Text(file_name.into())),
            ("format", ParamValue::Choice("step".into())),
            ("product", ParamValue::Text(String::new())),
            ("placement", ParamValue::Choice("instances".into())),
            ("heal", ParamValue::Bool(true)),
            ("colors", ParamValue::Bool(true)),
        ],
    );
    let mut ops = vec![new_tab(&tab, &format!("Board: {name}"), ctx)];
    ops.extend(t.into_ops(&tab));
    TabOps { tab, board_id, ops }
}

/// The Component for a DXF + sidecar board: the board, then a block for every connector and component.
pub fn dxf_tab(ctx: &Context, board: &Board) -> TabOps {
    let board_id = unique(&slug(&board.name), &ctx.existing_boards);
    let tab = unique(&format!("brd_{board_id}"), &ctx.existing_tabs);
    let mut t = Tree::new(None);
    let bz = board.bottom_z;
    t.plane_z("brd_pl_bottom", "Board underside", bz);
    let mut sk = Sk::new();
    sk.polygon(&board.outline);
    for h in &board.holes {
        sk.circle([h.x, h.y], h.diameter / 2.0);
    }
    let region = sk
        .regions()
        .into_iter()
        .max_by(|a, b| a.area.total_cmp(&b.area))
        .map(|r| r.id)
        .unwrap_or_default();
    t.sketch("brd_sk_outline", "Board outline", "brd_pl_bottom", &sk);
    t.extrude(
        "brd_ex_board",
        "Board",
        "brd_sk_outline",
        &[region],
        "new",
        board.thickness,
        &[],
    );

    // Blocks by (bottom, height): one plane, sketch and extrude per group.
    struct Block {
        bottom: f64,
        height: f64,
        shapes: Vec<Vec<P2>>,
    }
    let mut groups: Vec<Block> = Vec::new();
    let mut put = |bottom: f64, height: f64, shape: Vec<P2>| {
        let (bottom, height) = (geom::r3(bottom), geom::r3(height));
        match groups
            .iter_mut()
            .find(|g| g.bottom == bottom && g.height == height)
        {
            Some(g) => g.shapes.push(shape),
            None => groups.push(Block {
                bottom,
                height,
                shapes: vec![shape],
            }),
        }
    };
    for c in &board.connectors {
        put(board.top_z() + c.z, c.height, board.connector_footprint(c));
    }
    for c in &board.components {
        put(
            board.top_z(),
            c.height,
            geom::rotated_rect(c.at, c.size, c.rotation),
        );
    }
    for (k, g) in groups.iter().enumerate() {
        let pl = format!("brd_pl_{}", k + 1);
        t.plane_z(&pl, &format!("Parts at {} mm", mm(g.bottom)), g.bottom);
        let mut sk = Sk::new();
        for s in &g.shapes {
            sk.polygon(s);
        }
        let regions: Vec<String> = g
            .shapes
            .iter()
            .filter_map(|s| crate::tree::solid_region_in(&sk, s))
            .collect();
        let skid = format!("brd_sk_parts_{}", k + 1);
        t.sketch(
            &skid,
            &format!("Connectors and components, {} mm tall", mm(g.height)),
            &pl,
            &sk,
        );
        // Blocks overlapping the board are fused with it; others (a part on the underside) are bodies of their own.
        t.extrude(
            &format!("brd_ex_parts_{}", k + 1),
            &format!("Parts {} mm tall", mm(g.height)),
            &skid,
            &regions,
            "add",
            g.height,
            &["brd_ex_board"],
        );
    }
    let mut ops = vec![new_tab(&tab, &format!("Board: {}", board.name), ctx)];
    ops.extend(t.into_ops(&tab));
    ops.push(Op::SetEntry {
        tab: tab.clone(),
        collection: "parts".into(),
        id: "brd_ex_board".into(),
        value: Some(json!({ "name": format!("PCB {}", board.name) })),
    });
    TabOps { tab, board_id, ops }
}

pub struct Finished {
    pub ops: Vec<Op>,
    pub record: BoardRecord,
    pub assembly_tab: String,
}

/// The assembly side: the instances, their group, and the record. `bodies` are (body id, name) of the board's Component.
#[allow(clippy::too_many_arguments)]
pub fn finish(
    ctx: &Context,
    tabs: &TabOps,
    board: &Board,
    bodies: &[(String, String)],
    source: &str,
    pinned: Vec<FileRef>,
    mount: &Mount,
    document_version: Option<String>,
) -> Result<Finished, ImportError> {
    let transform = mount.transform(board)?;
    let mut ops = Vec::new();
    let asm = match &ctx.assembly_tab {
        Some(t) => t.clone(),
        None => {
            let id = unique("assembly", &ctx.existing_tabs);
            ops.push(Op::CreateTab {
                tab: Tab {
                    id: id.clone(),
                    name: "Assembly".into(),
                    order: order::key_between(ctx.last_tab_order.as_deref(), None),
                    kind: TabKind::Assembly(gc_core::model::DataTab::default()),
                },
            });
            id
        }
    };
    let mut instances = Vec::new();
    for (k, (body, name)) in bodies.iter().enumerate() {
        let id = if bodies.len() == 1 {
            format!("{}_i", tabs.board_id)
        } else {
            format!("{}_i{}", tabs.board_id, k + 1)
        };
        let inst = json!({
            "id": id,
            "name": if bodies.len() == 1 { board.name.clone() } else { name.clone() },
            "kind": "part",
            "source": { "document": ctx.document_id, "tab": tabs.tab, "part": body, "configuration": null },
            "transform": transform,
            "fixed": !ctx.assembly_has_instances && k == 0,
            "suppressed": false,
            "hidden": false,
        });
        ops.push(Op::SetEntry {
            tab: asm.clone(),
            collection: "instances".into(),
            id: id.clone(),
            value: Some(inst),
        });
        instances.push(BodyRef {
            id: body.clone(),
            name: name.clone(),
            instance: id,
        });
    }
    // Several bodies: one rigid group, so the board moves as one and its parts are not compared with each other.
    let group = (instances.len() > 1).then(|| format!("{}_g", tabs.board_id));
    if let Some(g) = &group {
        ops.push(Op::SetEntry { tab: asm.clone(), collection: "groups".into(), id: g.clone(), value: Some(json!({ "id": g, "name": board.name, "instances": instances.iter().map(|i| i.instance.clone()).collect::<Vec<_>>() })) });
    }
    let record = BoardRecord {
        id: tabs.board_id.clone(),
        name: board.name.clone(),
        tab: tabs.tab.clone(),
        bodies: instances,
        group,
        source: source.into(),
        pinned,
        imported_at: ctx.now,
        document_version,
        mount: mount.clone(),
        board: board.clone(),
        enclosure: None,
    };
    ops.push(Op::SetEntry {
        tab: asm.clone(),
        collection: BOARDS.into(),
        id: record.id.clone(),
        value: Some(serde_json::to_value(&record).expect("record")),
    });
    Ok(Finished {
        ops,
        record,
        assembly_tab: asm,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::board::Sidecar;

    fn board() -> Board {
        let sc: Sidecar =
            serde_json::from_str(include_str!("../tests/synthetic-board.json")).unwrap();
        Board::from_sidecar(&sc, None).unwrap()
    }

    #[test]
    fn mounting_on_a_face_puts_the_boards_underside_on_it() {
        let b = board();
        // A wall facing +x at x = 100: the board stands on it, 2 mm off, its origin at (100, 10, 5).
        let m = Mount {
            origin: Some([100.0, 10.0, 5.0]),
            normal: Some([1.0, 0.0, 0.0]),
            offset: 2.0,
            ..Default::default()
        };
        let t = m.transform(&b).unwrap();
        // The board's z axis points along the face normal.
        assert_eq!([t[2], t[6], t[10]], [1.0, 0.0, 0.0]);
        let o = apply_point(&t, [0.0, 0.0, 0.0]);
        assert!(
            (o[0] - 102.0).abs() < 1e-9 && (o[1] - 10.0).abs() < 1e-9 && (o[2] - 5.0).abs() < 1e-9,
            "{o:?}"
        );
        // The top of the board is further from the face than its underside.
        let top = apply_point(&t, [0.0, 0.0, 1.6]);
        assert!((top[0] - 103.6).abs() < 1e-9);
        // Anchored on its centre.
        let m = Mount {
            origin: Some([0.0, 0.0, 0.0]),
            normal: Some([0.0, 0.0, 1.0]),
            anchor: Some("center".into()),
            ..Default::default()
        };
        let c = apply_point(&m.transform(&b).unwrap(), [30.0, 20.0, 0.0]);
        assert!(c.iter().all(|v| v.abs() < 1e-9), "{c:?}");
    }

    #[test]
    fn no_placement_keeps_the_board_where_its_frame_is_and_conflicts_are_refused() {
        let b = board();
        let t = Mount::default().transform(&b).unwrap();
        assert_eq!(apply_point(&t, [7.0, 8.0, 9.0]), [7.0, 8.0, 9.0]);
        let bad = Mount {
            position: Some([1.0, 2.0, 3.0]),
            normal: Some([0.0, 0.0, 1.0]),
            origin: Some([0.0; 3]),
            ..Default::default()
        };
        assert!(bad.transform(&b).is_err());
        let z = Mount {
            origin: Some([0.0; 3]),
            normal: Some([0.0; 3]),
            ..Default::default()
        };
        assert!(z.transform(&b).is_err());
    }

    fn record(hash: &str) -> BoardRecord {
        let b = board();
        let ctx = Context {
            document_id: "doc".into(),
            ..Default::default()
        };
        let tabs = dxf_tab(&ctx, &b);
        finish(
            &ctx,
            &tabs,
            &b,
            &[("brd_ex_board".into(), "PCB".into())],
            "dxf",
            vec![FileRef {
                role: "outline".into(),
                name: "board.dxf".into(),
                hash: hash.into(),
                inline: false,
            }],
            &Mount::default(),
            None,
        )
        .unwrap()
        .record
    }

    #[test]
    fn a_source_that_moved_on_is_detected_and_a_deleted_one_too() {
        let rec = record("h1");
        let f = |h: &str, n: &str, at: i64| StoredFile {
            hash: h.into(),
            name: n.into(),
            created_at: at,
        };
        let s = source_status(&rec, &[f("h1", "board.dxf", 10)]);
        assert_eq!(s[0].state, "current");
        // The same name stored again, later, with other contents: the source moved.
        let s = source_status(
            &rec,
            &[
                f("h1", "board.dxf", 10),
                f("h2", "board.dxf", 20),
                f("h3", "other.dxf", 30),
            ],
        );
        assert_eq!(
            (
                s[0].state.as_str(),
                s[0].newer.as_ref().map(|n| n.hash.as_str())
            ),
            ("newer", Some("h2"))
        );
        // An older file of the same name is not newer.
        assert_eq!(
            source_status(&rec, &[f("h1", "board.dxf", 10), f("h0", "board.dxf", 5)])[0].state,
            "current"
        );
        assert_eq!(
            source_status(&rec, &[f("x", "elsewhere.dxf", 1)])[0].state,
            "missing"
        );
    }

    #[test]
    fn the_dxf_board_is_sketches_and_extrudes_at_the_sidecars_heights() {
        let b = board();
        let ctx = Context {
            document_id: "doc".into(),
            ..Default::default()
        };
        let tabs = dxf_tab(&ctx, &b);
        let mut d = gc_core::Document::new("doc", "t");
        for op in &tabs.ops {
            gc_core::apply(&mut d, op).unwrap();
        }
        let ps = match &d.tabs[&tabs.tab].kind {
            TabKind::PartStudio(p) => p,
            _ => unreachable!(),
        };
        assert!(ps
            .features
            .values()
            .all(|f| ["plane", "sketch", "extrude"].contains(&f.kind.as_str())));
        assert!(ps.features.contains_key("brd_ex_board"));
        assert_eq!(tabs.tab, "brd_synthetic_board");
        assert_eq!(slug("My  Board #2!"), "my_board_2");
    }
}
