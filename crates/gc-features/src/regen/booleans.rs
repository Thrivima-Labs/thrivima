//! Booleans that change nothing (R5 F12, F17).
//!
//! A remove, add or intersect that leaves every target's volume as it was is
//! almost always a mistake: a cut aimed away from the part, or a hole drilled
//! where material was already gone. It used to pass as a clean "ok", so the
//! mistake surfaced only much later. `apply_op` now records, per feature,
//! whether any of its booleans changed material, and `Regen::feature` turns
//! "none did" into a warning. It is not an error: a pattern or a multi-point
//! hole that partly misses is a normal thing to have while editing.
//!
//! An extrude that removes or intersects from a plane (not a model face) has
//! no "outside" to tell it which way the material is, so it tries the other
//! side when its default side has none (F17). Under `flip_rule` 2 that holds
//! for model faces too (regen.rs `extrude_flip_legacy`).
//!
//! A remove or intersect whose tool misses says where the tool and its targets
//! are and that the usual cause is the direction or the plane's offset
//! (`miss_detail`): from the API there is no preview to see it in.

use super::{bbox_overlap, BodyKind, Regen, R};
use crate::params::{parse_ref, Ref};
use gc_core::{Feature, ParamValue};
use gc_occt::{BBox, BooleanOp, BooleanOptions, Shape};
use std::collections::{HashMap, HashSet};

#[derive(Default, Clone)]
pub(super) struct Book {
    /// Per feature: what its booleans did, while it regenerates.
    effects: HashMap<String, Effect>,
    /// Sketches drawn on a model face. Their extrudes already default into
    /// the material (the face normal points out), so they keep that default.
    face_sketches: HashSet<String>,
    /// Last measured volume per body id, valid while the body's shape is the
    /// same, so a feature measures its targets once rather than twice.
    volumes: HashMap<String, (Shape, f64)>,
}

#[derive(Clone)]
struct Effect {
    op: &'static str,
    changed: u32,
    unchanged: u32,
    /// Intersects that left nothing of their targets: the tool missed them.
    emptied: u32,
    /// Where the tool and its targets were, for the first boolean that did
    /// nothing (or emptied its targets): the usual cause is a wrong side.
    detail: Option<String>,
    /// A part a boolean cut into several solids: its name and how many (usability run: a cut
    /// that split a part said nothing, Ex20, Ex43, Ex46).
    split: Option<(String, usize)>,
}

/// The phrase that ends every "the tool missed" message: a cut aimed the wrong
/// way is the common cause, and an API caller cannot see a preview to tell.
pub(super) const MISS_HINT: &str =
    "the tool does not intersect the target — check the direction/flip and the plane offset";

/// The start of the error when a remove or intersect has no target at all; holes
/// with several locations recognise it to skip one location rather than fail.
pub(super) const NO_TOUCH: &str = "the feature does not touch any part";

/// "x 0..20, y 55.5..57.5, z 0..10 mm"
pub(super) fn fmt_box(b: &BBox) -> String {
    let n = |v: f64| {
        let s = format!("{:.2}", if v.abs() < 5e-3 { 0.0 } else { v });
        s.trim_end_matches('0').trim_end_matches('.').to_string()
    };
    format!(
        "x {}..{}, y {}..{}, z {}..{} mm",
        n(b.min[0]),
        n(b.max[0]),
        n(b.min[1]),
        n(b.max[1]),
        n(b.min[2]),
        n(b.max[2])
    )
}

/// The exact box when it can be had, else the fast one; None for an empty shape.
fn exact_box(s: &Shape) -> Option<BBox> {
    s.bounding_box()
        .ok()
        .flatten()
        .or_else(|| s.bounding_box_fast().ok().flatten())
}

/// "the tool spans …; Part 1 spans …, Part 2 spans …": bodies past the sixth are counted.
pub(super) fn miss_detail(tool: &Shape, targets: &[(String, Shape)]) -> String {
    let tool_box = exact_box(tool)
        .map(|b| fmt_box(&b))
        .unwrap_or_else(|| "nothing".into());
    let mut parts: Vec<String> = targets
        .iter()
        .take(6)
        .map(|(name, s)| match exact_box(s) {
            Some(b) => format!("{name} spans {}", fmt_box(&b)),
            None => format!("{name} is empty"),
        })
        .collect();
    if targets.len() > 6 {
        parts.push(format!("and {} more", targets.len() - 6));
    }
    if parts.is_empty() {
        parts.push("there is no part yet".into());
    }
    format!(
        "{MISS_HINT}. The tool spans {tool_box}; {}",
        parts.join(", ")
    )
}

/// A detail as a sentence after the warning: " The tool spans ….", or nothing when there is no detail.
/// Capitalises by character, not byte: a detail may be empty (holes pass none) or start with "Ø".
fn sentence(d: &str) -> String {
    let mut c = d.chars();
    match c.next() {
        Some(first) => format!(" {}{}.", first.to_uppercase(), c.as_str()),
        None => String::new(),
    }
}

/// A volume (mm³) as a person reads it, never a non-zero one as 0: from 1 cm³ in cm³ to
/// 4 places (a 3.8 cm³ part shows a 0.5 mm³ change), below that in mm³ to 3 significant
/// figures, and under 0.001 mm³ in µm³. Fifteen Ø0.3 grille holes used to read "0.00 cm³".
pub(crate) fn fmt_volume(mm3: f64) -> String {
    let a = mm3.abs();
    if a == 0.0 || !a.is_finite() {
        return "0 mm³".into();
    }
    let sig = |x: f64| -> String {
        let places = (2 - x.abs().log10().floor() as i32).clamp(0, 12) as usize;
        format!("{x:.places$}")
    };
    if a >= 1000.0 {
        format!("{:.4} cm³", mm3 / 1000.0)
    } else if a >= 1e-3 {
        format!(
            "{} mm³",
            if a >= 100.0 {
                format!("{mm3:.1}")
            } else {
                sig(mm3)
            }
        )
    } else {
        format!("{} µm³", sig(mm3 * 1e9))
    }
}

/// Volumes closer than this are "unchanged": relative to the part, with a
/// floor for tiny parts. Splitting a face (a cut that only touches) moves
/// the computed volume by far less.
fn tolerance(v: f64) -> f64 {
    1e-9 * v.abs() + 1e-7
}

/// Volume conservation for one boolean (SO-101 native rebuild): a cut removes at most the tool's
/// volume, a common keeps at most the smaller of target and tool, a fuse adds at most the tool (an
/// add of several overlapping targets may shrink, so only its upper bound is checked). OCCT
/// occasionally returns a wrong piece for a cut whose faces nearly coincide with the body's (a
/// 0.9 mm slot cut left 124 of 121 341 mm³, with no error), and the model then lost the part
/// silently. Such a result is refused, so the feature fails visibly and the body is kept.
pub(super) fn check_conservation(
    op: &str,
    before: f64,
    after: f64,
    tool: f64,
) -> Result<(), String> {
    let tol = 1e-6 * before.abs().max(tool.abs()) + 1e-3;
    let bad = match op {
        "remove" => before - after > tool + tol,
        "intersect" => after > before.min(tool) + tol,
        // Fused targets may overlap each other, so only the upper bound holds for an add.
        "add" => after - before > tool + tol,
        _ => false,
    };
    if bad {
        return Err(format!(
            "the kernel returned an impossible result for this {op} ({before:.3} mm³ became {after:.3} mm³ with a {tool:.3} mm³ tool); \
             the part was left as it was. Move the sketch slightly off the faces it touches, or split the cut"
        ));
    }
    Ok(())
}

/// An add keeps at least the largest part it fuses and the tool itself: OCCT has fused a
/// self-intersecting sweep into a part and returned nothing, reported as up to date (book 3D-33).
pub(super) fn check_add_kept(after: f64, largest: f64, tool: f64) -> Result<(), String> {
    let floor = largest.max(tool);
    let tol = 1e-6 * floor.abs() + 1e-3;
    if tool <= tol {
        return Err(format!(
            "the tool to add has no volume ({tool:.3} mm³): nothing was added, and the part was left as it was"
        ));
    }
    if after < floor - tol {
        return Err(format!(
            "the kernel returned less material than it was given ({floor:.3} mm³ became {after:.3} mm³); \
             the part was left as it was. The new shape may cross itself: check its size against the path or the part"
        ));
    }
    Ok(())
}

impl Regen {
    /// Volume of body `i`, from the cache when its shape has not changed.
    pub(super) fn body_volume(&mut self, i: usize) -> Option<f64> {
        let b = &self.bodies[i];
        if let Some((s, v)) = self.book.volumes.get(&b.id) {
            if s.is_same(&b.shape) {
                return Some(*v);
            }
        }
        let v = b.shape.volume().ok()?;
        self.book.volumes.insert(b.id.clone(), (b.shape.clone(), v));
        Some(v)
    }

    /// Volume of a boolean's result for body `id` (measured once by the
    /// caller, for the conservation check), remembered for the next feature
    /// that targets it.
    pub(super) fn result_volume(
        &mut self,
        id: &str,
        shape: &Shape,
        volume: Option<f64>,
    ) -> Option<f64> {
        let v = volume?;
        self.book.volumes.insert(id.to_string(), (shape.clone(), v));
        Some(v)
    }

    /// Record whether one boolean of feature `fid` changed its targets.
    /// `detail` is asked for only when a remove or intersect missed, since it
    /// measures exact boxes: (tool, targets as they were before the boolean).
    pub(super) fn note_effect(
        &mut self,
        fid: &str,
        op: &str,
        before: Option<f64>,
        after: Option<f64>,
        tool_volume: Option<f64>,
        detail: impl FnOnce() -> String,
    ) {
        let op = match op {
            "add" => "add",
            "intersect" => "intersect",
            _ => "remove",
        };
        // Unmeasurable (e.g. an open shell) counts as changed: never warn on a guess.
        let changed = match (before, after) {
            // A sliver (a hole's start just above the face, drilled the wrong way) is not a change:
            // under a thousandth of the tool counts as nothing (R5F-09's 0.01 mm³ "hole").
            (Some(b), Some(a)) => {
                (a - b).abs() > tolerance(b).max(1e-3 * tool_volume.unwrap_or(0.0))
            }
            _ => true,
        };
        // An intersect whose tool misses the part leaves nothing, which is a change, and the
        // part used to vanish without a word.
        let emptied = op == "intersect"
            && matches!((before, after), (Some(b), Some(a)) if b > tolerance(b) && a <= tolerance(b));
        let e = self.book.effects.entry(fid.to_string()).or_insert(Effect {
            op,
            changed: 0,
            unchanged: 0,
            emptied: 0,
            detail: None,
            split: None,
        });
        if emptied {
            e.emptied += 1;
        } else if changed {
            e.changed += 1;
        } else {
            e.unchanged += 1;
        }
        // An unchanged intersect is a part inside the tool: the boxes would not explain that.
        if (emptied || (!changed && op == "remove")) && e.detail.is_none() {
            e.detail = Some(detail());
        }
    }

    /// Record that feature `fid` made something without a boolean (a pattern's part copies): it
    /// changed the model, whatever its booleans did.
    pub(super) fn note_made(&mut self, fid: &str) {
        let e = self.book.effects.entry(fid.to_string()).or_insert(Effect {
            op: "add",
            changed: 0,
            unchanged: 0,
            emptied: 0,
            detail: None,
            split: None,
        });
        e.changed += 1;
    }

    /// Record that a boolean of feature `fid` left part `name` in `solids` separate solids,
    /// where it had fewer before. The largest count is kept.
    pub(super) fn note_split(
        &mut self,
        fid: &str,
        op: &str,
        name: &str,
        before: usize,
        after: usize,
    ) {
        if after <= before.max(1) {
            return;
        }
        let op = match op {
            "add" => "add",
            "intersect" => "intersect",
            _ => "remove",
        };
        let e = self.book.effects.entry(fid.to_string()).or_insert(Effect {
            op,
            changed: 0,
            unchanged: 0,
            emptied: 0,
            detail: None,
            split: None,
        });
        if e.split.as_ref().is_none_or(|(_, n)| after > *n) {
            e.split = Some((name.to_string(), after));
        }
    }

    /// After feature `f` ran: remember face sketches, and the warning for a
    /// feature none of whose booleans changed any material, or one that split a part.
    pub(super) fn after_feature(&mut self, f: &Feature) -> Option<String> {
        if f.kind == "sketch" {
            let on_face = matches!(
                f.params.get("plane"),
                Some(ParamValue::Refs(v)) if v.first().is_some_and(|r| r.starts_with("face:"))
            );
            if on_face {
                self.book.face_sketches.insert(f.id.clone());
            } else {
                self.book.face_sketches.remove(&f.id);
            }
        }
        let e = self.book.effects.remove(&f.id)?;
        let name = &f.name;
        let split = e.split.as_ref().map(|(part, n)| {
            format!("{name} split {part} into {n} separate solids: check that it was meant to cut right through.")
        });
        if e.changed > 0 || e.unchanged + e.emptied == 0 {
            return split;
        }
        // A pattern whose copies all missed: said as such, not as one cut that missed (Ex91).
        if matches!(
            f.kind.as_str(),
            "linear_pattern" | "circular_pattern" | "curve_pattern" | "mirror"
        ) {
            let what = if e.op == "add" { "added" } else { "removed" };
            return Some(format!(
                "{name} changed nothing: its copies {what} no material. Check the count, the spacing and the axis, and that the copies meet the part."
            ));
        }
        // A remove that missed is usually aimed the wrong way: the app offers Flip in one click.
        if e.op != "add" && f.params.contains_key("flip") {
            self.feature_data
                .entry(f.id.clone())
                .or_insert_with(|| serde_json::json!({ "suggest": ["flip"] }));
        }
        let detail = e.detail.as_deref().map(sentence).unwrap_or_default();
        Some(match e.op {
            "add" => format!("{name} added no material: it lies inside the part."),
            "intersect" if e.emptied > 0 => {
                format!("{name} left no material: it does not meet the part.{detail}")
            }
            "intersect" => format!("{name} kept the whole part: the part lies inside it."),
            _ => format!("{name} removed no material: check that it meets the part.{detail}"),
        })
    }

    /// Whether an extrude from this profile reference has a face's outward
    /// normal to go by.
    pub(super) fn profile_on_face(&self, r: &str) -> bool {
        match parse_ref(r) {
            Ref::Face(_) => true,
            Ref::Region { sketch, .. } => self.book.face_sketches.contains(sketch),
            _ => false,
        }
    }

    /// Volume `tool` shares with the bodies a boolean would target, or None
    /// when a check fails (then nothing is decided on a guess).
    pub(super) fn material_volume(&self, tool: &Shape, scope: &[String]) -> R<Option<f64>> {
        let targets: Vec<usize> = if scope.is_empty() {
            (0..self.bodies.len())
                .filter(|&i| {
                    self.bodies[i].kind != BodyKind::Surface
                        && bbox_overlap(&self.bodies[i].shape, tool)
                })
                .collect()
        } else {
            scope
                .iter()
                .filter_map(|r| match parse_ref(r) {
                    Ref::Body(b) => self.body_index(b),
                    _ => None,
                })
                .filter(|&i| bbox_overlap(&self.bodies[i].shape, tool))
                .collect()
        };
        let mut total = 0.0;
        for i in targets {
            let common = self.bodies[i].shape.boolean(
                BooleanOp::Common,
                std::slice::from_ref(tool),
                &BooleanOptions::default(),
            );
            match common.and_then(|c| c.shape.volume()) {
                Ok(v) => total += v.max(0.0),
                Err(_) => return Ok(None),
            }
        }
        Ok(Some(total))
    }

    /// Whether there is material just beyond `at` along `dir` (a thin probe
    /// a millimetre long), as a volume; None when the check fails. Holes use
    /// it to drill into the part from whichever side the material is (R5F-09),
    /// where bounding boxes could not tell a bracket's outside from its inside.
    pub(super) fn material_beyond(&self, at: [f64; 3], dir: [f64; 3]) -> Option<f64> {
        let start = super::add(at, super::scale(dir, 1e-3));
        let probe = Shape::cylinder(0.1, 1.0, Some(&gc_occt::Frame::new(start, dir))).ok()?;
        self.material_volume(&probe, &[]).ok().flatten()
    }

    /// Material a remove or intersect from a plane meets on each side: if the
    /// default side has none and the other has some, the other side (F17); if
    /// both have some, the default side with a warning that says so, offering
    /// Flip or Symmetric (R5F-08). Returns whether to use the other side.
    pub(super) fn side_with_material(
        &mut self,
        fid: &str,
        name: &str,
        here: &Shape,
        there: &Shape,
        scope: &[String],
    ) -> R<(bool, Option<String>)> {
        let (Some(a), Some(b)) = (
            self.material_volume(here, scope)?,
            self.material_volume(there, scope)?,
        ) else {
            return Ok((false, None));
        };
        let none = |v: f64, tool: &Shape| v <= tolerance(tool.volume().unwrap_or(0.0)).max(1e-6);
        if none(a, here) && !none(b, there) {
            return Ok((true, None));
        }
        if !none(a, here) && !none(b, there) {
            // Merged, not replaced: a cut carried through a Deform has already noted that.
            let data = self
                .feature_data
                .entry(fid.to_string())
                .or_insert_with(|| serde_json::json!({}));
            if data.is_object() {
                data["suggest"] = serde_json::json!(["flip", "symmetric"]);
                data["sides"] = serde_json::json!({ "cut": a, "other": b });
            }
            return Ok((
                false,
                Some(format!(
                    "{name} has material on both sides of its sketch plane: it cut {} on one side, and {} lie on the other. Flip it to cut the other side, or make it symmetric.",
                    fmt_volume(a),
                    fmt_volume(b)
                )),
            ));
        }
        Ok((false, None))
    }
}

#[cfg(test)]
mod conservation_tests {
    use super::{check_add_kept, check_conservation, sentence};

    #[test]
    fn a_missing_detail_or_a_non_ascii_one_never_panics() {
        assert_eq!(sentence(""), "");
        assert_eq!(sentence("the tool spans x"), " The tool spans x.");
        assert_eq!(sentence("Ø6 boss"), " Ø6 boss.");
        assert_eq!(sentence("é"), " É.");
    }

    #[test]
    fn a_cut_cannot_remove_more_than_its_tool() {
        // The SO-101 upper arm: a 0.9 mm slot cut that left a sliver of the part.
        assert!(check_conservation("remove", 121_341.04, 123.998, 26.0).is_err());
        assert!(check_conservation("remove", 121_341.04, 121_315.1, 26.0).is_ok());
        assert!(check_conservation("remove", 1000.0, 1000.0, 26.0).is_ok()); // a miss is a warning elsewhere
    }

    #[test]
    fn common_and_fuse_bounds() {
        assert!(check_conservation("intersect", 1000.0, 400.0, 500.0).is_ok());
        assert!(check_conservation("intersect", 1000.0, 600.0, 500.0).is_err());
        assert!(check_conservation("add", 1000.0, 1400.0, 500.0).is_ok());
        assert!(check_conservation("add", 1000.0, 1600.0, 500.0).is_err());
    }

    #[test]
    fn an_add_never_loses_material() {
        // Book 3D-33: an auger shaft of 235 mm³ fused with its blade became 0 mm³.
        assert!(check_add_kept(0.0, 235.0, 573.0).is_err());
        assert!(check_add_kept(700.0, 235.0, 573.0).is_ok());
        // Overlapping targets may merge below their sum, never below the largest.
        assert!(check_add_kept(1200.0, 1000.0, 500.0).is_ok());
        assert!(check_add_kept(10.0, 0.0, -573.0).is_err());
    }
}

#[cfg(test)]
mod tests {
    use super::fmt_volume;

    #[test]
    fn small_volumes_never_read_as_zero() {
        // Fifteen Ø0.3 × 0.5 mm grille holes in a 3.8 cm³ body (the report's case).
        let holes = 15.0 * std::f64::consts::PI * 0.15f64.powi(2) * 0.5;
        assert_eq!(fmt_volume(holes), "0.530 mm³");
        assert_eq!(fmt_volume(3800.0), "3.8000 cm³");
        assert_eq!(fmt_volume(3800.0 - holes), "3.7995 cm³");
        assert_eq!(fmt_volume(860.0), "860.0 mm³");
        assert_eq!(fmt_volume(12.345), "12.3 mm³");
        assert_eq!(fmt_volume(0.0004), "400000 µm³");
        assert_eq!(fmt_volume(-0.25), "-0.250 mm³");
        assert_eq!(fmt_volume(0.0), "0 mm³");
    }
}
