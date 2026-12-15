//! R7-G: reference images. A canvas and a decal make no geometry; their
//! regeneration checks what they stand on and publishes the frame the
//! viewport places the image in (`data.frame`, `data.faces`), so the app
//! and agents read one answer.

use super::{dot, scale, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use crate::sketch::Frame;
use serde_json::json;

fn frame_json(f: &Frame) -> serde_json::Value {
    json!({ "origin": f.origin, "x": f.x, "y": f.y, "n": f.n })
}

/// Shared checks: an image, a positive width, an opacity in 0..1.
fn check_image(p: &Params<'_>) -> R<()> {
    if p.text("image").trim().is_empty() {
        return Err(
            "no image: upload one (Insert image) or give `image` an uploaded file's hash".into(),
        );
    }
    let w = p.length("width").map_err(|e| e.to_string())?;
    if w <= 0.0 {
        return Err(format!("the width must be more than 0 (it is {w} mm)"));
    }
    let o = p.scalar("opacity").map_err(|e| e.to_string())?;
    if !(0.0..=1.0).contains(&o) {
        return Err(format!("opacity goes from 0 to 1 (it is {o})"));
    }
    Ok(())
}

impl Regen {
    pub(super) fn media_feature(
        &mut self,
        fid: &str,
        kind: &str,
        p: &Params<'_>,
    ) -> R<Option<String>> {
        check_image(p)?;
        match kind {
            "canvas" => {
                let plane = p
                    .refs("plane")
                    .first()
                    .cloned()
                    .unwrap_or_else(|| "plane:top".into());
                let mut frame = self
                    .plane_frame(&plane)
                    .map_err(|e| format!("the canvas plane: {e}"))?;
                // As a sketch on a face places its origin (F4): the world origin projected onto
                // the plane, so the image does not move when the face's outline changes.
                if matches!(parse_ref(&plane), Ref::Face(_) | Ref::Feature(_)) {
                    frame.origin = scale(frame.n, dot(frame.origin, frame.n));
                }
                self.feature_data
                    .insert(fid.to_string(), json!({ "frame": frame_json(&frame) }));
                Ok(None)
            }
            _ => {
                let faces = p.required_refs("faces").map_err(|e| e.to_string())?;
                let mut found = Vec::new();
                let mut lost = Vec::new();
                for f in faces {
                    match self.find_face(f) {
                        Some(_) => found.push(f.clone()),
                        None => lost.push(f.clone()),
                    }
                }
                let first = found.first().ok_or_else(|| {
                    format!(
                        "none of the decal's faces exist any more ({}); pick the faces again",
                        lost.join(", ")
                    )
                })?;
                // Projected along the first face's normal; a curved first face uses its centre's normal.
                let frame = self
                    .plane_frame(first)
                    .or_else(|_| self.face_frame_at_centre(first))?;
                self.feature_data.insert(
                    fid.to_string(),
                    json!({ "frame": frame_json(&frame), "faces": found }),
                );
                Ok((!lost.is_empty()).then(|| {
                    format!(
                        "{} of its faces no longer exist: {}",
                        lost.len(),
                        lost.join(", ")
                    )
                }))
            }
        }
    }

    /// A frame at a (possibly curved) face's centre: its normal there.
    fn face_frame_at_centre(&self, r: &str) -> R<Frame> {
        let (bi, fi) = self
            .find_face(r)
            .ok_or_else(|| format!("face `{r}` no longer exists"))?;
        let d = super::occ(self.bodies[bi].shape.faces())?;
        let fd = &d[fi as usize];
        let n = fd.normal.ok_or("the first decal face has no normal at its centre; pick a planar or smoothly curved face first")?;
        let mut f = Frame::from_normal(fd.centroid, n);
        f.origin = scale(f.n, dot(f.origin, f.n));
        Ok(f)
    }
}
