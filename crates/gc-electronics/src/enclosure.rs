//! The enclosure generator: a board and parameters in, a two-part enclosure
//! (base and lid) out, as an ordinary Component feature tree.
//!
//! Everything is built in the board's own frame, so the enclosure's parts go
//! into the assembly with the same transform as the board and fit it exactly.
//!
//! The tree (ids are `enc_…`; [`FeatureInfo::part`] says what each is for):
//!
//! | part | features |
//! |---|---|
//! | reference | planes at the floor, the board's underside and top, the lid's lip, underside and top |
//! | base | Base outline sketch → Base walls extrude (new body) → Base floor extrude |
//! | base | Standoffs sketch + extrude (at the board's mounting holes), Pilot holes sketch + extrude (remove) |
//! | base | per wall with openings: a wall plane, Openings sketch, Openings extrude (remove): connectors and cable pass-throughs |
//! | lid | Lid lip sketch → extrude (new body), Lid plate sketch + extrude, Screw bosses sketch + extrude |
//! | lid | Screw holes sketch + extrude (remove), Vents sketch + extrude (remove) when asked for |
//!
//! Nothing is hidden: every sketch is an ordinary sketch and every extrude an
//! ordinary extrude, so editing the result means editing those.

use crate::aperture::{self, Aperture, Keepout, Shape as ApShape, Status};
use crate::board::{Board, Edge};
use crate::geom::{self, P2};
use crate::params::{EnclosureParams, Shell};
use crate::tree::{circle_region, mm, ring_region, solid_region_in, Sk, Tree};
use gc_core::{Op, PartStudio, Tab, TabKind};
use serde::{Deserialize, Serialize};
use serde_json::json;

pub const BASE_BODY: &str = "enc_ex_walls";
pub const LID_BODY: &str = "enc_ex_lip";

#[derive(Debug, Clone, thiserror::Error)]
pub enum PlanError {
    #[error("the enclosure parameters are not valid: {}", .0.join("; "))]
    Invalid(Vec<String>),
    #[error("{0}")]
    Geometry(String),
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FeatureInfo {
    pub id: String,
    pub name: String,
    pub kind: String,
    /// `reference`, `base` or `lid`.
    pub part: String,
    pub what: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Standoff {
    pub hole: usize,
    pub x: f64,
    pub y: f64,
    pub hole_diameter: f64,
    pub outer_diameter: f64,
    pub pilot_diameter: f64,
    pub pilot_depth: f64,
    pub bottom_z: f64,
    pub top_z: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Boss {
    pub hole: usize,
    pub x: f64,
    pub y: f64,
    pub outer_diameter: f64,
    pub hole_diameter: f64,
    pub bottom_z: f64,
    pub top_z: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VentSlot {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

/// What did not come out as asked, by kind.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct Report {
    /// Connectors and pass-throughs whose opening meets something: still cut, but check them.
    pub blocked: Vec<ApertureIssue>,
    /// Connectors that are not on the board: no opening was made.
    pub outside: Vec<ApertureIssue>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ApertureIssue {
    pub id: String,
    pub name: String,
    pub wall: String,
    pub issues: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct EnclosurePlan {
    pub tab_id: String,
    pub tab_name: String,
    pub ops: Vec<Op>,
    /// The features created, in order, with what each is for.
    pub features: Vec<FeatureInfo>,
    /// Body ids: base and lid.
    pub base_body: String,
    pub lid_body: String,
    pub standoffs: Vec<Standoff>,
    pub bosses: Vec<Boss>,
    pub vents: Vec<VentSlot>,
    pub apertures: Vec<Aperture>,
    pub shell: Shell,
    pub report: Report,
}

/// What the plan needs to know of the document it will be added to.
#[derive(Debug, Clone, Default)]
pub struct Context {
    /// Tabs that exist already; a Component of the same id is replaced.
    pub existing_tabs: Vec<String>,
    /// Order key of the last tab, so the new one goes after it.
    pub last_tab_order: Option<String>,
}

/// Keep-out circles for the standoffs and bosses, for the aperture checks.
fn keepouts(board: &Board, p: &EnclosureParams) -> Vec<Keepout> {
    board
        .holes
        .iter()
        .enumerate()
        .map(|(i, h)| {
            (
                [h.x, h.y],
                p.standoff_diameter.max(p.boss_diameter) / 2.0,
                format!("the standoff at mounting hole {}", i + 1),
            )
        })
        .collect()
}

pub fn plan(board: &Board, p: &EnclosureParams, ctx: &Context) -> Result<EnclosurePlan, PlanError> {
    let bad = p.validate(board);
    if !bad.is_empty() {
        return Err(PlanError::Invalid(bad));
    }
    let shell = Shell::new(board, p).map_err(PlanError::Geometry)?;
    let mut report = Report::default();

    // Standoffs and bosses must lie inside the outside wall: otherwise they stick out of the box.
    let mut standoffs = Vec::new();
    let mut bosses = Vec::new();
    let pilot_depth = p.pilot_depth.min(p.standoff_height + p.floor - 0.8);
    if pilot_depth < p.pilot_depth {
        report.warnings.push(format!(
            "pilot_depth: {} mm would go through the floor; {:.1} mm is used",
            p.pilot_depth, pilot_depth
        ));
    }
    for (i, h) in board.holes.iter().enumerate() {
        let c = [h.x, h.y];
        let r = p.standoff_diameter.max(p.boss_diameter) / 2.0;
        if geom::boundary_dist(&shell.outer, c) < r || !geom::contains(&shell.outer, c) {
            return Err(PlanError::Geometry(format!(
                "the standoff at mounting hole {} ({:.1}, {:.1}) would stick out through the outer wall: use a smaller standoff_diameter and boss_diameter, or a larger clearance or wall",
                i + 1, h.x, h.y
            )));
        }
        standoffs.push(Standoff {
            hole: i + 1,
            x: h.x,
            y: h.y,
            hole_diameter: h.diameter,
            outer_diameter: p.standoff_diameter,
            pilot_diameter: p.pilot_diameter,
            pilot_depth,
            bottom_z: shell.z_floor_top,
            top_z: shell.z_board_bottom,
        });
        bosses.push(Boss {
            hole: i + 1,
            x: h.x,
            y: h.y,
            outer_diameter: p.boss_diameter,
            hole_diameter: p.screw_clearance,
            bottom_z: shell.z_board_top,
            top_z: shell.z_lid_under,
        });
    }

    let aps = aperture::apertures(board, &shell, p, &keepouts(board, p));
    for a in &aps {
        let issue = ApertureIssue {
            id: a.id.clone(),
            name: a.name.clone(),
            wall: a.wall_name(),
            issues: a.issues.clone(),
        };
        match a.status {
            Status::Blocked => report.blocked.push(issue),
            Status::Outside => report.outside.push(issue),
            Status::Ok => {}
        }
    }

    // ------------------------------------------------------------ the tree
    let mut infos: Vec<FeatureInfo> = Vec::new();
    let mut t = Tree::new(None);
    let mut note = |t: &mut Tree, id: String, part: &str, what: &str| {
        let f = t.features.iter().find(|f| f.id == id).expect("just added");
        infos.push(FeatureInfo {
            id,
            name: f.name.clone(),
            kind: f.kind.clone(),
            part: part.into(),
            what: what.into(),
        });
    };

    let planes = [
        (
            "enc_pl_floor",
            "Floor level",
            shell.z_floor_bottom,
            "underside of the base",
        ),
        (
            "enc_pl_floortop",
            "Standoff base",
            shell.z_floor_top,
            "top of the floor, where the standoffs start",
        ),
        (
            "enc_pl_boardbottom",
            "Board underside",
            shell.z_board_bottom,
            "the board's underside, top of the standoffs",
        ),
        (
            "enc_pl_boardtop",
            "Board top",
            shell.z_board_top,
            "the board's top, bottom of the lid's screw bosses",
        ),
        (
            "enc_pl_lipbottom",
            "Lid lip bottom",
            shell.z_lip_bottom,
            "bottom of the lid's lip",
        ),
        (
            "enc_pl_lidunder",
            "Lid underside",
            shell.z_lid_under,
            "top of the base wall, underside of the lid plate",
        ),
        (
            "enc_pl_lidtop",
            "Lid top",
            shell.z_lid_top,
            "top of the lid",
        ),
    ];
    for (id, name, z, what) in planes {
        let f = t.plane_z(id, name, z);
        note(&mut t, f, "reference", what);
    }
    let region_err =
        |what: &str| PlanError::Geometry(format!("internal: no sketch region for {what}"));

    // Base: walls and floor.
    let mut sk = Sk::new();
    sk.polygon(&shell.outer);
    sk.polygon(&shell.inner);
    let ring = ring_region(&sk).ok_or_else(|| region_err("the base wall"))?;
    let floor = solid_region_in(&sk, &shell.inner).ok_or_else(|| region_err("the base floor"))?;
    let s = t.sketch("enc_sk_base", "Base outline", "enc_pl_floor", &sk);
    note(&mut t, s, "base", "outside and inside of the base wall, from the board outline offset by the clearance and the wall");
    let f = t.extrude(
        BASE_BODY,
        "Base walls",
        "enc_sk_base",
        &[ring],
        "new",
        shell.z_lid_under - shell.z_floor_bottom,
        &[],
    );
    note(
        &mut t,
        f,
        "base",
        "the base wall, up to the underside of the lid",
    );
    let f = t.extrude(
        "enc_ex_floor",
        "Base floor",
        "enc_sk_base",
        &[floor],
        "add",
        p.floor,
        &[BASE_BODY],
    );
    note(&mut t, f, "base", "the base floor");

    // Standoffs and their pilot holes.
    if !board.holes.is_empty() {
        let mut sk = Sk::new();
        for h in &board.holes {
            sk.circle([h.x, h.y], p.standoff_diameter / 2.0);
        }
        let regs: Vec<String> = board
            .holes
            .iter()
            .filter_map(|h| circle_region(&sk, [h.x, h.y], p.standoff_diameter / 2.0))
            .collect();
        if regs.len() != board.holes.len() {
            return Err(region_err("a standoff"));
        }
        t.sketch("enc_sk_standoffs", "Standoffs", "enc_pl_floortop", &sk);
        note(
            &mut t,
            "enc_sk_standoffs".into(),
            "base",
            "one circle per mounting hole",
        );
        let f = t.extrude(
            "enc_ex_standoffs",
            "Standoffs",
            "enc_sk_standoffs",
            &regs,
            "add",
            p.standoff_height,
            &[BASE_BODY],
        );
        note(
            &mut t,
            f,
            "base",
            "standoffs from the floor to the board's underside",
        );

        let mut sk = Sk::new();
        for h in &board.holes {
            sk.circle([h.x, h.y], p.pilot_diameter / 2.0);
        }
        let regs: Vec<String> = board
            .holes
            .iter()
            .filter_map(|h| circle_region(&sk, [h.x, h.y], p.pilot_diameter / 2.0))
            .collect();
        t.sketch("enc_sk_pilots", "Pilot holes", "enc_pl_boardbottom", &sk);
        note(
            &mut t,
            "enc_sk_pilots".into(),
            "base",
            "one circle per standoff, the self-tapping pilot",
        );
        let f = t.extrude(
            "enc_ex_pilots",
            "Pilot holes",
            "enc_sk_pilots",
            &regs,
            "remove",
            pilot_depth,
            &[BASE_BODY],
        );
        note(&mut t, f, "base", "pilot holes down into the standoffs");
    }

    // Openings, one plane + sketch + extrude per wall.
    for edge in [Edge::North, Edge::South, Edge::East, Edge::West] {
        let here: Vec<&Aperture> = aps
            .iter()
            .filter(|a| a.edge == edge && a.status != Status::Outside)
            .collect();
        if here.is_empty() {
            continue;
        }
        // Group by the wall's position: a notched board can have walls at different depths on one side.
        let mut groups: Vec<(f64, Vec<&Aperture>)> = Vec::new();
        for a in here {
            match groups.iter_mut().find(|(m, _)| (m - a.mid()).abs() < 0.01) {
                Some(g) => g.1.push(a),
                None => groups.push((a.mid(), vec![a])),
            }
        }
        for (k, (mid, list)) in groups.iter().enumerate() {
            let tag = format!(
                "{}{}",
                edge.name(),
                if k == 0 {
                    String::new()
                } else {
                    format!("_{}", k + 1)
                }
            );
            let pl = format!("enc_pl_wall_{tag}");
            let plane = if edge.along_x() {
                t.plane_y(&pl, &format!("{} wall", tag), *mid)
            } else {
                t.plane_x(&pl, &format!("{} wall", tag), *mid)
            };
            note(
                &mut t,
                plane,
                "base",
                "the middle of the wall the openings go through",
            );
            let mut sk = Sk::new();
            for a in list {
                match a.shape {
                    ApShape::Rect => sk.polygon(&geom::rect(
                        a.u - a.w / 2.0,
                        a.v0(),
                        a.u + a.w / 2.0,
                        a.v1(),
                    )),
                    ApShape::Circle => sk.circle([a.u, a.v], a.w / 2.0),
                }
            }
            let regs: Vec<String> = list
                .iter()
                .filter_map(|a| match a.shape {
                    ApShape::Rect => solid_region_in(
                        &sk,
                        &geom::rect(a.u - a.w / 2.0, a.v0(), a.u + a.w / 2.0, a.v1()),
                    ),
                    ApShape::Circle => circle_region(&sk, [a.u, a.v], a.w / 2.0),
                })
                .collect();
            if regs.len() != list.len() {
                return Err(region_err("an opening"));
            }
            let skid = format!("enc_sk_open_{tag}");
            t.sketch(&skid, &format!("Openings, {tag} wall"), &pl, &sk);
            let names: Vec<&str> = list.iter().map(|a| a.name.as_str()).collect();
            note(
                &mut t,
                skid.clone(),
                "base",
                &format!("openings for {}", names.join(", ")),
            );
            // Cut through the wall and half a millimetre into the cavity on each side: symmetric about the wall's middle.
            let wall = (list[0].outer - list[0].inner).abs() + 1.0;
            let f = t.extrude_symmetric(
                &format!("enc_ex_open_{tag}"),
                &format!("Openings, {tag} wall"),
                &skid,
                &regs,
                "remove",
                wall,
                &[BASE_BODY],
            );
            note(&mut t, f, "base", "cuts the openings through the wall");
        }
    }

    // Lid: lip, plate, bosses, screw holes, vents.
    let mut sk = Sk::new();
    sk.polygon(&shell.lip_outer);
    sk.polygon(&shell.lip_inner);
    let lip = ring_region(&sk).ok_or_else(|| region_err("the lid lip"))?;
    t.sketch("enc_sk_lip", "Lid lip", "enc_pl_lipbottom", &sk);
    note(
        &mut t,
        "enc_sk_lip".into(),
        "lid",
        "the lip's outline: the cavity outline inset by the fit gap, and by the lip thickness",
    );
    let f = t.extrude(
        LID_BODY,
        "Lid lip",
        "enc_sk_lip",
        &[lip],
        "new",
        p.lip_height,
        &[],
    );
    note(&mut t, f, "lid", "the lip that centres the lid in the base");

    let mut sk = Sk::new();
    sk.polygon(&shell.outer);
    let plate = solid_region_in(&sk, &shell.outer).ok_or_else(|| region_err("the lid plate"))?;
    t.sketch("enc_sk_plate", "Lid plate", "enc_pl_lidunder", &sk);
    note(
        &mut t,
        "enc_sk_plate".into(),
        "lid",
        "the outside outline, as the base's",
    );
    let f = t.extrude(
        "enc_ex_plate",
        "Lid plate",
        "enc_sk_plate",
        &[plate],
        "add",
        p.lid_thickness,
        &[LID_BODY],
    );
    note(&mut t, f, "lid", "the lid plate");

    if !board.holes.is_empty() {
        let mut sk = Sk::new();
        for h in &board.holes {
            sk.circle([h.x, h.y], p.boss_diameter / 2.0);
        }
        let regs: Vec<String> = board
            .holes
            .iter()
            .filter_map(|h| circle_region(&sk, [h.x, h.y], p.boss_diameter / 2.0))
            .collect();
        t.sketch("enc_sk_bosses", "Screw bosses", "enc_pl_boardtop", &sk);
        note(
            &mut t,
            "enc_sk_bosses".into(),
            "lid",
            "one circle per standoff, aligned with it",
        );
        let f = t.extrude(
            "enc_ex_bosses",
            "Screw bosses",
            "enc_sk_bosses",
            &regs,
            "add",
            shell.z_lid_under - shell.z_board_top,
            &[LID_BODY],
        );
        note(
            &mut t,
            f,
            "lid",
            "bosses from the lid down to the board's top, over the standoffs",
        );

        let mut sk = Sk::new();
        for h in &board.holes {
            sk.circle([h.x, h.y], p.screw_clearance / 2.0);
        }
        let regs: Vec<String> = board
            .holes
            .iter()
            .filter_map(|h| circle_region(&sk, [h.x, h.y], p.screw_clearance / 2.0))
            .collect();
        t.sketch("enc_sk_screwholes", "Screw holes", "enc_pl_lidtop", &sk);
        note(
            &mut t,
            "enc_sk_screwholes".into(),
            "lid",
            "one circle per boss, the screw's clearance hole",
        );
        let f = t.extrude(
            "enc_ex_screwholes",
            "Screw holes",
            "enc_sk_screwholes",
            &regs,
            "remove",
            shell.z_lid_top - shell.z_board_top,
            &[LID_BODY],
        );
        note(
            &mut t,
            f,
            "lid",
            "clearance holes through the lid and the bosses",
        );
    }

    let mut vent_slots = Vec::new();
    if let Some(v) = &p.vents {
        let (lo, hi) = geom::bbox(&shell.inner);
        let centre = [(lo[0] + hi[0]) / 2.0, (lo[1] + hi[1]) / 2.0];
        let (sw, sl) = if v.along_x {
            (v.slot_width, v.slot_length)
        } else {
            (v.slot_length, v.slot_width)
        };
        let total = (v.count as f64 - 1.0) * v.pitch;
        let mut skipped = 0;
        for i in 0..v.count {
            let off = -total / 2.0 + i as f64 * v.pitch;
            let c = if v.along_x {
                [centre[0], centre[1] + off]
            } else {
                [centre[0] + off, centre[1]]
            };
            let slot = geom::rect(
                c[0] - sl.max(sw) * 0.0 - (if v.along_x { sl } else { sw }) / 2.0,
                c[1] - (if v.along_x { sw } else { sl }) / 2.0,
                c[0] + (if v.along_x { sl } else { sw }) / 2.0,
                c[1] + (if v.along_x { sw } else { sl }) / 2.0,
            );
            // Inside the lip, clear of the screw bosses and of the connector openings' reach.
            let inside = slot.iter().all(|q| geom::contains(&shell.lip_inner, *q));
            let near_boss = board.holes.iter().any(|h| {
                geom::loop_gap(
                    &slot,
                    &[
                        [h.x - p.boss_diameter / 2.0, h.y - p.boss_diameter / 2.0],
                        [h.x + p.boss_diameter / 2.0, h.y - p.boss_diameter / 2.0],
                        [h.x + p.boss_diameter / 2.0, h.y + p.boss_diameter / 2.0],
                        [h.x - p.boss_diameter / 2.0, h.y + p.boss_diameter / 2.0],
                    ],
                ) < 1.0
            });
            if inside && !near_boss {
                vent_slots.push(VentSlot {
                    x: c[0],
                    y: c[1],
                    w: if v.along_x { sl } else { sw },
                    h: if v.along_x { sw } else { sl },
                });
            } else {
                skipped += 1;
            }
        }
        if skipped > 0 {
            report.warnings.push(format!("vents: {skipped} of {} slots would reach the lip or a screw boss and were left out", v.count));
        }
        if !vent_slots.is_empty() {
            let mut sk = Sk::new();
            for s in &vent_slots {
                sk.polygon(&geom::rect(
                    s.x - s.w / 2.0,
                    s.y - s.h / 2.0,
                    s.x + s.w / 2.0,
                    s.y + s.h / 2.0,
                ));
            }
            let regs: Vec<String> = vent_slots
                .iter()
                .filter_map(|s| {
                    solid_region_in(
                        &sk,
                        &geom::rect(
                            s.x - s.w / 2.0,
                            s.y - s.h / 2.0,
                            s.x + s.w / 2.0,
                            s.y + s.h / 2.0,
                        ),
                    )
                })
                .collect();
            t.sketch("enc_sk_vents", "Vents", "enc_pl_lidtop", &sk);
            note(
                &mut t,
                "enc_sk_vents".into(),
                "lid",
                "the vent slots, centred on the lid",
            );
            let f = t.extrude(
                "enc_ex_vents",
                "Vents",
                "enc_sk_vents",
                &regs,
                "remove",
                p.lid_thickness,
                &[LID_BODY],
            );
            note(
                &mut t,
                f,
                "lid",
                "cuts the vent slots through the lid plate",
            );
        }
    }

    // ------------------------------------------------------------ ops
    let mut ops = Vec::new();
    if ctx.existing_tabs.iter().any(|x| x == &p.tab_id) {
        ops.push(Op::DeleteTab {
            tab: p.tab_id.clone(),
        });
    }
    ops.push(Op::CreateTab {
        tab: Tab {
            id: p.tab_id.clone(),
            name: p.tab_name.clone(),
            order: gc_core::order::key_between(ctx.last_tab_order.as_deref(), None),
            kind: TabKind::PartStudio(PartStudio::default()),
        },
    });
    ops.extend(t.into_ops(&p.tab_id));
    for (body, name) in [(BASE_BODY, "Enclosure base"), (LID_BODY, "Enclosure lid")] {
        ops.push(Op::SetEntry {
            tab: p.tab_id.clone(),
            collection: "parts".into(),
            id: body.into(),
            value: Some(json!({ "name": name })),
        });
    }

    let _ = mm;
    Ok(EnclosurePlan {
        tab_id: p.tab_id.clone(),
        tab_name: p.tab_name.clone(),
        ops,
        features: infos,
        base_body: BASE_BODY.into(),
        lid_body: LID_BODY.into(),
        standoffs,
        bosses,
        vents: vent_slots,
        apertures: aps,
        shell,
        report,
    })
}

/// Walls named by the edge they stand on, for a caller that lists them.
pub fn wall_of(a: &Aperture) -> P2 {
    [a.u, a.v]
}
