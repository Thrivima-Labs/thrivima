//! Weldments (R7-C), modelled on SolidWorks Weldments:
//! the profile library (profiles.rs), trim/extend and coping (trim.rs), end
//! caps and gussets (plates.rs) and weld beads (bead.rs). Frames themselves
//! are built in regen/frame.rs, which records each member's geometry here so
//! later weldment features can trim, cap and weld it.

mod bead;
mod plates;
pub(super) mod profiles;
mod trim;

use super::{add, dot, occ, scale, sub, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::{Feature, PartStudio};
use gc_occt::{Profile, Shape};
use profiles::Section;
use std::collections::BTreeMap;
use std::rc::Rc;

/// Feature kinds this module builds.
pub(super) fn handles(kind: &str) -> bool {
    matches!(kind, "trim_extend" | "end_cap" | "gusset" | "weld_bead")
}

/// The Component collection holding the user's profile library.
pub const LIBRARY: &str = "weld_profiles";

/// A trim plane: keep the side where (x − p)·n ≤ 0.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(super) struct Cut {
    pub p: [f64; 3],
    pub n: [f64; 3],
}

/// What later weldment features need to know about a member.
#[derive(Debug, Clone)]
pub(super) struct MemberGeo {
    /// Segment start (on the profile origin after the pierce point) and unit direction.
    pub a: [f64; 3],
    pub d: [f64; 3],
    /// Profile axes in the world: x across, y up.
    pub x: [f64; 3],
    pub y: [f64; 3],
    /// Segment length.
    pub len: f64,
    pub section: Rc<Section>,
    /// The planes each end is cut to now (start, end).
    pub cuts: [Cut; 2],
}

impl MemberGeo {
    pub fn world(&self, q: [f64; 2]) -> [f64; 3] {
        add(scale(self.x, q[0]), scale(self.y, q[1]))
    }

    /// The axis parameter of each outline point where end `end`'s plane cuts it.
    fn end_params(&self, end: usize) -> Vec<f64> {
        let c = self.cuts[end];
        let dn = dot(self.d, c.n);
        self.section
            .outline()
            .iter()
            .map(|q| dot(sub(sub(c.p, self.a), self.world(*q)), c.n) / dn)
            .collect()
    }

    /// The outermost point of an end along the axis (tip of a mitre).
    pub fn tip(&self, end: usize) -> f64 {
        let t = self.end_params(end);
        if end == 0 {
            t.into_iter().fold(f64::MAX, f64::min)
        } else {
            t.into_iter().fold(f64::MIN, f64::max)
        }
    }

    /// The innermost point of an end (heel of a mitre).
    pub fn heel(&self, end: usize) -> f64 {
        let t = self.end_params(end);
        if end == 0 {
            t.into_iter().fold(f64::MIN, f64::max)
        } else {
            t.into_iter().fold(f64::MAX, f64::min)
        }
    }

    /// Cut length, tip to tip.
    pub fn length(&self) -> f64 {
        self.tip(1) - self.tip(0)
    }

    /// Angle of an end from square, degrees (0.01 resolution).
    pub fn angle(&self, end: usize) -> f64 {
        let a = dot(self.cuts[end].n, self.d)
            .abs()
            .clamp(0.0, 1.0)
            .acos()
            .to_degrees();
        (a * 100.0).round() / 100.0
    }

    /// Largest distance of the outline from the axis.
    pub fn radius(&self) -> f64 {
        self.section
            .outline()
            .iter()
            .map(|q| q[0].hypot(q[1]))
            .fold(0.0, f64::max)
    }

    /// Extent of the outline along a world direction w: (min, max) of q·w.
    pub fn extent(&self, w: [f64; 3]) -> (f64, f64) {
        self.section
            .outline()
            .iter()
            .map(|q| dot(self.world(*q), w))
            .fold((f64::MAX, f64::MIN), |(lo, hi), v| (lo.min(v), hi.max(v)))
    }

    /// The profile's face at axis parameter t (outer loop only with `outer`).
    pub fn face_at(&self, t: f64, outer: bool) -> R<Shape> {
        let origin = add(self.a, scale(self.d, t));
        let mut prof = Profile::new(gc_occt::Frame::with_x(origin, self.d, self.x));
        for (i, l) in self.section.loops.iter().enumerate() {
            if outer && i > 0 {
                break;
            }
            prof = prof.with_loop(l.clone());
        }
        occ(prof.face())
    }
}

#[derive(Default, Clone)]
pub(crate) struct State {
    /// The Component's profile library: name → entry.
    pub library: BTreeMap<String, serde_json::Value>,
    /// Geometry of each member, by body id.
    pub geo: BTreeMap<String, MemberGeo>,
}

impl State {
    pub(crate) fn new(ps: &PartStudio) -> State {
        let library = ps
            .collections
            .get(LIBRARY)
            .map(|m| {
                m.values()
                    .filter_map(|v| Some((v.get("name")?.as_str()?.to_string(), v.clone())))
                    .collect()
            })
            .unwrap_or_default();
        State {
            library,
            geo: BTreeMap::new(),
        }
    }
}

/// A box on the removed side of a trim plane, big enough for `size`.
pub(super) fn half_space(c: &Cut, size: f64) -> R<Shape> {
    let big = size * 20.0 + 100.0;
    let x = super::r6::perpendicular(c.n);
    let y = super::cross(c.n, x);
    let origin = sub(sub(c.p, scale(x, big)), scale(y, big));
    occ(Shape::box_at(
        &gc_occt::Frame::with_x(origin, c.n, x),
        [2.0 * big, 2.0 * big, big],
    ))
}

impl Regen {
    pub(super) fn weld_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "trim_extend" => self.trim_extend(f, p),
            "end_cap" => self.end_cap(f, p),
            "gusset" => self.gusset(f, p),
            "weld_bead" => self.weld_bead(f, p),
            other => Err(format!("unknown feature type `{other}`")),
        }
    }

    /// The section a frame's parameters name.
    pub(super) fn weld_section(&self, p: &Params<'_>) -> R<Section> {
        let family = p.choice("profile");
        let size_key = match family {
            "shs" => "shs_size",
            "rhs" => "rhs_size",
            "chs" => "chs_size",
            "angle_eq" => "angle_size",
            "channel" => "channel_size",
            "ibeam" => "ibeam_size",
            "flat" => "flat_size",
            _ => "",
        };
        if family == "custom" {
            let name = p.text("custom_profile");
            let name = name.trim();
            if name.is_empty() {
                return Err("pick a library profile (Custom profile is empty)".into());
            }
            let entry = self.r6.weld.library.get(name).ok_or_else(|| {
                let names: Vec<&str> = self.r6.weld.library.keys().map(String::as_str).collect();
                format!(
                    "no library profile `{name}`; {}",
                    if names.is_empty() {
                        "the library is empty: add one with Weldment › Profiles (add_profile)"
                            .to_string()
                    } else {
                        format!("the library has {}", names.join(", "))
                    }
                )
            })?;
            return self.library_section(name, entry);
        }
        let size = if size_key.is_empty() {
            String::new()
        } else {
            p.choice(size_key).to_string()
        };
        let typed = |k: &str| -> R<f64> {
            if matches!(family, "square_tube" | "round_tube" | "angle") {
                p.length(k).map_err(super::perr)
            } else {
                Ok(0.0)
            }
        };
        profiles::standard(family, &size, typed("size")?, typed("wall")?)
    }

    /// A library entry's section: live from its sketch region when it names
    /// one in this Component, else from the loops stored with it.
    fn library_section(&self, name: &str, entry: &serde_json::Value) -> R<Section> {
        if let Some(r) = entry.get("region").and_then(|v| v.as_str()) {
            if let Ref::Region { sketch, region } = parse_ref(r) {
                if let Some(sk) = self.sketches.get(sketch) {
                    let reg = sk.region(region).ok_or_else(|| format!("library profile `{name}`: region `{region}` no longer exists in its sketch"))?;
                    let mut loops = vec![reg
                        .outer
                        .segs
                        .iter()
                        .map(super::seg_to_occ)
                        .collect::<Vec<_>>()];
                    loops.extend(
                        reg.holes
                            .iter()
                            .map(|h| h.segs.iter().map(super::seg_to_occ).collect()),
                    );
                    return Ok(Section {
                        label: name.to_string(),
                        designation: name.to_string(),
                        loops,
                    });
                }
            }
        }
        profiles::from_entry(name, entry)
    }

    /// The member a body ref names, with its body id.
    pub(super) fn member_of(&self, r: &str) -> R<(String, MemberGeo)> {
        let id = match parse_ref(r) {
            Ref::Body(b) => b.to_string(),
            Ref::Face(f) => {
                let name = f.strip_prefix("face:").unwrap_or(f);
                let (bi, _) = self
                    .find_face(name)
                    .ok_or_else(|| format!("face `{name}` no longer exists"))?;
                self.bodies[bi].id.clone()
            }
            _ => return Err(format!("`{r}` is not a frame member (body:<frame>.m<k>)")),
        };
        let geo = self.r6.weld.geo.get(&id).cloned().ok_or_else(|| {
            let name = self
                .body_index(&id)
                .map(|i| self.bodies[i].name.clone())
                .unwrap_or_else(|| id.clone());
            format!(
                "{name} is not a frame member; pick members made by a Frame feature (list_members)"
            )
        })?;
        Ok((id, geo))
    }

    /// Refresh the cut list entry of a member after a weldment feature changed it.
    pub(super) fn member_changed(&mut self, id: &str, geo: MemberGeo, by: &str) {
        let length = (geo.length() * 1e4).round() / 1e4;
        let angles = [geo.angle(0), geo.angle(1)];
        if let Some(m) = self.r6.members.get_mut(id) {
            m.length = length;
            m.angles = angles;
            if !m.trimmed_by.iter().any(|f| f == by) {
                m.trimmed_by.push(by.to_string());
            }
        }
        self.r6.weld.geo.insert(id.to_string(), geo);
    }
}
