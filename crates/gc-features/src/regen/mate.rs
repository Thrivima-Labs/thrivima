//! Mate (Component): place a part against another the way an assembly mate
//! does, as a feature in the history.
//!
//! Each pick becomes a connector with the Assembly tab's default rules
//! (ai-core connectorAttach.ts): a planar face at its centre along its
//! outward normal, a round face on its axis, a sphere at its centre, a
//! circular edge at its centre along its axis, a straight edge at its middle
//! along it, a vertex or sketch point at the point, a plane as it is. The two
//! parts then go into a two-instance assembly (the stay part fixed) and the
//! assembly's own solver (gc-assembly) places the moving part, so every mate
//! type means exactly what it means in an assembly.
//!
//! What a type leaves free (a hinge's turn, a slider's travel, a ball's
//! rotations) stays where the part already is: the solver starts from the
//! part's current pose and moves it as little as it can, and the moving
//! connector's X is chosen so that fastening adds no twist. `turn` and
//! `slide` then drive the free motion from there, `angle` and `offset` are
//! the mate's own angle and offset, and `flip` turns the part over.
//!
//! Two faces meet face to face (their outward normals opposed); an axis, an
//! edge or a point keeps whichever direction moves the part least.

use super::{occ, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_assembly::math::{Frame as AFrame, M3, V3};
use gc_assembly::{
    animate_mates, apply_result, solve_with, Assembly, Dof, Instance, Mate, MateConnector,
    MateKind, MateStatus, SolveOptions, IDENTITY,
};
use gc_core::Feature;
use serde_json::json;

/// A connector found from a pick: on a part (its index) or fixed in space.
pub(super) struct Pick {
    body: Option<usize>,
    pub(super) o: V3,
    pub(super) z: V3,
    /// A planar face or a plane: meets another face face to face.
    pub(super) flat: bool,
}

fn v(a: [f64; 3]) -> V3 {
    V3::new(a[0], a[1], a[2])
}
fn arr(a: &V3) -> [f64; 3] {
    [a.x, a.y, a.z]
}

/// X perpendicular to `z` by the connector rule (ai-core `perpendicular`).
fn perpendicular(z: &V3) -> V3 {
    let r = if z.z.abs() < 0.9 { V3::z() } else { V3::x() };
    r.cross(z).normalize()
}

/// The rotation turning unit `a` onto unit `b` by the shortest arc.
fn shortest_arc(a: &V3, b: &V3) -> M3 {
    let c = a.cross(b);
    let s = c.norm();
    let d = a.dot(b).clamp(-1.0, 1.0);
    if s < 1e-12 {
        if d > 0.0 {
            return M3::identity();
        }
        return gc_assembly::math::rot_axis(perpendicular(a), std::f64::consts::PI);
    }
    gc_assembly::math::rot_axis(c / s, s.atan2(d))
}

fn kind_of(name: &str) -> R<MateKind> {
    serde_json::from_value(json!(name)).map_err(|_| format!("unknown mate type `{name}`"))
}

impl Regen {
    /// The connector a pick makes (see the module docs).
    pub(super) fn mate_pick(&self, r: &str) -> R<Pick> {
        match parse_ref(r) {
            Ref::Face(f) => {
                let (bi, fi) = self
                    .find_face(f)
                    .ok_or_else(|| format!("face `{f}` no longer exists"))?;
                let d = occ(self.bodies[bi].shape.faces_at(&[fi]))?;
                let fd = d
                    .first()
                    .ok_or_else(|| format!("face `{f}` no longer exists"))?;
                use gc_occt::SurfaceType as S;
                let c = v(fd.centroid);
                match (fd.surface, fd.axis) {
                    (S::Plane, _) => {
                        let n = fd.normal.ok_or("the face has no normal")?;
                        Ok(Pick {
                            body: Some(bi),
                            o: c,
                            z: v(n).normalize(),
                            flat: true,
                        })
                    }
                    (S::Sphere, Some(ax)) => Ok(Pick {
                        body: Some(bi),
                        o: v(ax.origin),
                        z: v(ax.dir).normalize(),
                        flat: false,
                    }),
                    (_, Some(ax)) => {
                        let d = v(ax.dir).normalize();
                        let o = v(ax.origin);
                        Ok(Pick {
                            body: Some(bi),
                            o: o + d * (c - o).dot(&d),
                            z: d,
                            flat: false,
                        })
                    }
                    (_, None) => {
                        let n = fd
                            .normal
                            .ok_or("pick a planar or round face, an edge or a vertex")?;
                        Ok(Pick {
                            body: Some(bi),
                            o: c,
                            z: v(n).normalize(),
                            flat: false,
                        })
                    }
                }
            }
            Ref::Edge(e) => {
                let (bi, ei) = self
                    .find_edge(e)
                    .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                let d = occ(self.bodies[bi].shape.edges())?;
                let ed = d
                    .get(ei as usize)
                    .ok_or_else(|| format!("edge `{e}` no longer exists"))?;
                if let Some(c) = &ed.circle {
                    return Ok(Pick {
                        body: Some(bi),
                        o: v(c.center),
                        z: v(c.axis).normalize(),
                        flat: false,
                    });
                }
                let dir = ed
                    .direction
                    .map(v)
                    .unwrap_or_else(|| v(ed.end) - v(ed.start));
                if dir.norm() < 1e-12 {
                    return Err("pick a straight or circular edge".into());
                }
                Ok(Pick {
                    body: Some(bi),
                    o: v(ed.mid),
                    z: dir.normalize(),
                    flat: false,
                })
            }
            Ref::Vertex(name) => {
                let name = name.strip_prefix("vertex:").unwrap_or(name);
                for (bi, b) in self.bodies.iter().enumerate() {
                    if let Some(n) = super::vertices::vertex_names(b)
                        .into_iter()
                        .find(|n| n.name == name)
                    {
                        return Ok(Pick {
                            body: Some(bi),
                            o: v(n.point),
                            z: V3::z(),
                            flat: false,
                        });
                    }
                }
                Err(format!("vertex `{name}` no longer exists"))
            }
            Ref::SketchPoint { .. } | Ref::Context(_) if self.point_at(r).is_ok() => Ok(Pick {
                body: None,
                o: v(self.point_at(r)?),
                z: V3::z(),
                flat: false,
            }),
            Ref::Plane(_) | Ref::Feature(_) | Ref::Frame(_) => {
                let f = self.plane_frame(r)?;
                Ok(Pick {
                    body: None,
                    o: v(f.origin),
                    z: v(f.n).normalize(),
                    flat: true,
                })
            }
            _ => Err(format!(
                "`{r}` can't hold a connector: pick a face, edge, vertex or plane"
            )),
        }
    }

    pub(super) fn mate(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let kind_name = p.choice("type");
        let kind = kind_of(kind_name)?;
        let a = self.mate_pick(Self::first_ref(p, "first")?)?;
        let b = self.mate_pick(Self::first_ref(p, "second")?)?;
        let bi = b
            .body
            .ok_or("the second pick must be on the part that moves")?;
        if a.body == Some(bi) {
            return Err("both picks are on the same part: pick the part that stays first, then the part that moves".into());
        }
        let width = kind == MateKind::Width;
        let c = if width {
            Some(self.mate_pick(Self::first_ref(p, "third")?)?)
        } else {
            None
        };
        if let Some(c) = &c {
            if c.body == Some(bi) {
                return Err(
                    "Width: both faces it is centred between must be on the part that stays".into(),
                );
            }
        }

        // The moving connector: face to face when both are flat, else the direction that turns the part least.
        let mut bz = if (a.flat && b.flat) || b.z.dot(&a.z) < 0.0 {
            -b.z
        } else {
            b.z
        };
        if p.bool("flip") {
            bz = -bz;
        }
        let ax = perpendicular(&a.z);
        // X on the moving part: what the stay connector's X is once the part has turned the least, so fastening adds no twist.
        let to_a = shortest_arc(&bz, &a.z);
        let bx = to_a.transpose() * ax;
        let bx = (bx - bz * bx.dot(&bz))
            .try_normalize(1e-12)
            .unwrap_or_else(|| perpendicular(&bz));

        let conn = |id: &str, inst: &str, o: V3, x: V3, z: V3| MateConnector {
            id: id.into(),
            instance: inst.into(),
            origin: arr(&o),
            x_axis: arr(&x),
            z_axis: arr(&z),
            attach: None,
            reference: None,
        };
        let inst = |id: &str, fixed: bool, t: gc_assembly::Transform| -> R<Instance> {
            serde_json::from_value(json!({ "id": id, "name": id, "transform": t, "fixed": fixed }))
                .map_err(|e| e.to_string())
        };
        // The moving part's own frame sits on its connector: the solver turns a part about its
        // origin, and a part far from the world origin would otherwise swing a long way.
        let home = AFrame::from_axes(arr(&b.o), arr(&bx), arr(&bz));
        let mut connectors = vec![
            conn("a", "stay", a.o, ax, a.z),
            conn("b", "moving", V3::zeros(), V3::x(), V3::z()),
        ];
        if let Some(c) = &c {
            connectors.push(conn("c", "stay", c.o, perpendicular(&c.z), c.z));
        }
        let opt_len = |k: &str| -> R<f64> {
            if f.params.contains_key(k) {
                p.length(k).map_err(super::perr)
            } else {
                Ok(0.0)
            }
        };
        let opt_ang = |k: &str| -> R<f64> {
            if f.params.contains_key(k) {
                p.angle(k).map_err(super::perr)
            } else {
                Ok(0.0)
            }
        };
        let ox = opt_len("offset_x")?;
        let oy = opt_len("offset_y")?;
        let ax = opt_ang("angle_x")?;
        let ay = opt_ang("angle_y")?;
        let (offset, angle, rotation_offset) = match kind {
            MateKind::Distance => (
                [ox, oy, p.length("distance").map_err(super::perr)?],
                0.0,
                [ax, ay, 0.0],
            ),
            _ => (
                [
                    ox,
                    oy,
                    if has_offset(kind) || f.params.contains_key("offset") {
                        opt_len("offset")?
                    } else {
                        0.0
                    },
                ],
                if has_angle(kind) || f.params.contains_key("angle") {
                    opt_ang("angle")?
                } else {
                    0.0
                },
                [ax, ay, 0.0],
            ),
        };
        let mate = Mate {
            id: "m".into(),
            name: f.name.clone(),
            kind,
            // Width centres a's origin between b and c: the moving part's pick between the two stay faces.
            a: if width { "b".into() } else { "a".into() },
            b: if width { "a".into() } else { "b".into() },
            c: width.then(|| "c".into()),
            offset,
            angle_offset: angle,
            rotation_offset,
            flip: false,
            limits: vec![],
            suppressed: false,
        };
        let asm = Assembly {
            instances: vec![
                inst("stay", true, IDENTITY)?,
                inst("moving", false, home.to_transform())?,
            ],
            connectors,
            mates: vec![mate],
            ..Default::default()
        };
        let opts = SolveOptions::default();
        let mut res = solve_with(&asm, &opts);
        let check = |res: &gc_assembly::SolveResult| -> R<()> {
            match res.mates.first() {
                Some(m) if matches!(m.status, MateStatus::Satisfied | MateStatus::Redundant) => {
                    Ok(())
                }
                Some(m) => Err(m.message.clone().unwrap_or_else(|| {
                    format!(
                        "the {kind_name} mate can't be met with these picks (off by {:.3})",
                        m.residual
                    )
                })),
                None => Err("the mate did not solve".into()),
            }
        };
        check(&res)?;

        // Turn and Slide: the free motion driven from where the part landed.
        let mut drives = Vec::new();
        let now = |dof: Dof| {
            res.mates[0]
                .values
                .iter()
                .find(|d| d.dof == dof)
                .map(|d| d.value)
        };
        if has_turn(kind) {
            let t = p.angle("turn").map_err(super::perr)?;
            if t != 0.0 {
                drives.push((
                    "m".to_string(),
                    Some(Dof::Rz),
                    now(Dof::Rz).unwrap_or(0.0) + t,
                ));
            }
        }
        if has_slide(kind) {
            let s = p.length("slide").map_err(super::perr)?;
            let dof = if kind == MateKind::PinSlot {
                Dof::Tx
            } else {
                Dof::Tz
            };
            if s != 0.0 {
                drives.push(("m".to_string(), Some(dof), now(dof).unwrap_or(0.0) + s));
            }
        }
        if !drives.is_empty() {
            let placed = apply_result(&asm, &res);
            res = animate_mates(&placed, &drives, &opts).map_err(|e| e.to_string())?;
            check(&res)?;
        }

        let placed = res
            .transform("moving")
            .copied()
            .ok_or("the mate did not place the part")?;
        // World motion of the part: from its connector frame before to after.
        let moved = AFrame::from_transform(&placed).mul(&home.inverse());
        let t = moved.to_transform();
        if (moved.r - M3::identity()).norm() > 1e-12 || moved.o.norm() > 1e-12 {
            let shape = occ(self.bodies[bi].shape.transform(&t))?.shape;
            self.bodies[bi].shape = shape;
        }
        let free = kind.free_dofs();
        let at = |o: &V3, z: &V3| json!({ "origin": arr(o), "z": arr(z) });
        let placed_b = moved.r * bz;
        let placed_o = moved.r * b.o + moved.o;
        self.feature_data.insert(
            fid.to_string(),
            json!({
                "moved": self.bodies[bi].id,
                "stay": a.body.map(|i| self.bodies[i].id.clone()),
                "type": kind_name,
                "free": free,
                "connectors": [at(&a.o, &a.z), at(&placed_o, &placed_b)],
            }),
        );
        Ok(None)
    }
}

/// The mate types whose own offset along z is meaningful (z is not free).
fn has_offset(k: MateKind) -> bool {
    use MateKind::*;
    matches!(
        k,
        Fastened | Lock | Revolute | Planar | Ball | Universal | Tangent | Coincident | PinSlot
    )
}
/// The mate types whose own angle about z is meaningful.
fn has_angle(k: MateKind) -> bool {
    use MateKind::*;
    matches!(k, Fastened | Lock | Slider | Universal | Angle)
}
fn has_turn(k: MateKind) -> bool {
    use MateKind::*;
    matches!(k, Revolute | Cylindrical | PinSlot | Concentric)
}
fn has_slide(k: MateKind) -> bool {
    use MateKind::*;
    matches!(k, Slider | Cylindrical | PinSlot | Concentric)
}
