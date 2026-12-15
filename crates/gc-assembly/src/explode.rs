//! Exploded views: pure functions over instance transforms.

use crate::math::{rot_axis, Frame, V3};
use crate::model::{Assembly, ExplodeStep, Transform};
use std::collections::BTreeMap;

/// Motion of one step at fraction `f` ∈ [0, 1], in assembly coordinates.
fn step_frame(s: &ExplodeStep, f: f64) -> Frame {
    let mut m = Frame::translation(V3::from(s.translate) * f);
    if let (Some(axis), Some(angle)) = (s.rotate_axis, s.rotate_angle) {
        let c = V3::from(s.rotate_origin.unwrap_or([0.0; 3]));
        let r = Frame::rotation(rot_axis(V3::from(axis), angle.to_radians() * f));
        m = m
            .mul(&Frame::translation(c))
            .mul(&r)
            .mul(&Frame::translation(-c));
    }
    m
}

/// Apply the assembly's explode steps to `transforms`.
///
/// `t` runs from 0 (assembled) to `explode_steps.len()` (fully exploded);
/// step `i` is applied with fraction `clamp(t − i, 0, 1)`, so steps play in
/// sequence when `t` is animated. Steps compose in order, in assembly space.
pub fn explode(
    asm: &Assembly,
    transforms: &BTreeMap<String, Transform>,
    t: f64,
) -> BTreeMap<String, Transform> {
    let mut out = transforms.clone();
    for (i, s) in asm.explode_steps.iter().enumerate() {
        let f = (t - i as f64).clamp(0.0, 1.0);
        if f == 0.0 {
            continue;
        }
        let m = step_frame(s, f);
        for id in &s.instances {
            if let Some(tr) = out.get_mut(id) {
                *tr = m.mul(&Frame::from_transform(tr)).to_transform();
            }
        }
    }
    out
}

/// [`explode`] starting from the instances' stored transforms.
pub fn exploded_transforms(asm: &Assembly, t: f64) -> BTreeMap<String, Transform> {
    let base = asm
        .instances
        .iter()
        .map(|i| (i.id.clone(), i.transform))
        .collect();
    explode(asm, &base, t)
}
