//! Sheet-metal forming features (`sheet_form`): stamped louvers (hood vents)
//! and lances (slit and bent-out tabs) on a planar face of a sheet-metal part.
//!
//! Both forms preserve the part's `SheetMetal` state and sharp-crease boundary
//! on the flat sheet face, so `sheet_unfold` / `flat_pattern` and drawings with
//! flat views continue to succeed with each form's rectangular punch slot shown
//! cleanly in the flat pattern.

use super::super::merge::unify_named;
use super::super::{
    add, cross, dot, norm, norm_len3, occ, perr, propagate, scale, sub, BodyKind,
    Frame as PlaneFrame, Params, Regen, R,
};
use gc_core::Feature;
use gc_occt::{
    BooleanOp, BooleanOptions, Frame as OccFrame, Profile, Shape, SurfaceType, TopoKind,
};

type V3 = [f64; 3];

const FUZZY: BooleanOptions = BooleanOptions {
    fuzzy: Some(1e-6),
    parallel: true,
};

struct FormTool {
    slot: Shape,
    solid: Shape,
    /// Full rectangular footprint volume on the stamp side (`L * W * t`).
    footprint_vol: f64,
    /// Extra back-face area * t created by a lance's mitered underside hinge.
    back_miter_vol: f64,
}

fn form_face_names(fid: &str, start: usize, shape: &Shape) -> Vec<String> {
    let n = shape.count(TopoKind::Face);
    (0..n).map(|i| format!("{fid}.f{}", start + i)).collect()
}

/// Build the through-slot cut tool and watertight 3D stamped louver hood solid.
#[allow(clippy::too_many_arguments)]
fn build_louver(
    origin: V3,
    u: V3,
    v: V3,
    n: V3,
    t: f64,
    length: f64,
    width: f64,
    height: f64,
    angle_deg: f64,
) -> R<FormTool> {
    if length <= 2.0 * t + 0.1 {
        return Err(format!(
            "louver length ({length:.2} mm) must be greater than twice the sheet thickness ({:.2} mm)",
            2.0 * t
        ));
    }
    let half_l = 0.5 * length;
    let half_w = 0.5 * width;
    let pad = (0.2 * t).clamp(0.1, 0.5);
    let theta = angle_deg.to_radians();
    let vertical_back = angle_deg >= 89.9;
    let run = if vertical_back {
        0.0
    } else {
        (height / theta.tan()).min(width)
    };
    let alpha = if run <= 1e-6 {
        std::f64::consts::FRAC_PI_2
    } else {
        height.atan2(run)
    };
    let half_tan = (0.5 * alpha).tan();
    let v_knee = -half_w + run;
    let v_in_back = -half_w + t * half_tan;
    let v_in_knee = v_knee + t * half_tan;
    if v_in_back >= half_w - 0.05 {
        return Err(format!(
            "louver width ({width:.2} mm) is too small for sheet thickness ({t:.2} mm)"
        ));
    }

    let outer_pts: Vec<[f64; 2]> = if run <= 1e-6 {
        vec![
            [-half_w, -t],
            [half_w, -t],
            [half_w, height],
            [-half_w, height],
        ]
    } else if run >= width - 1e-6 {
        vec![
            [-half_w, -t],
            [half_w, -t],
            [half_w, height],
            [-half_w, 0.0],
        ]
    } else {
        vec![
            [-half_w, -t],
            [half_w, -t],
            [half_w, height],
            [v_knee, height],
            [-half_w, 0.0],
        ]
    };

    let z_in_roof = height - t;
    let inner_pts: Vec<[f64; 2]> = if run <= 1e-6 {
        if z_in_roof <= -t + 0.05 {
            return Err(
                "louver height is too small for the sheet thickness to form an open vent".into(),
            );
        }
        vec![
            [v_in_back, -t - pad],
            [half_w + pad, -t - pad],
            [half_w + pad, z_in_roof],
            [v_in_back, z_in_roof],
        ]
    } else if v_in_knee < half_w - 1e-6 {
        if z_in_roof <= -t + 0.05 {
            return Err(
                "louver height is too small for the sheet thickness to form an open vent".into(),
            );
        }
        vec![
            [v_in_back, -t - pad],
            [half_w + pad, -t - pad],
            [half_w + pad, z_in_roof],
            [v_in_knee, z_in_roof],
            [v_in_back, -t],
        ]
    } else {
        let z_in_mouth = (alpha.tan() * width - t / alpha.cos()).min(z_in_roof);
        if z_in_mouth <= -t + 0.05 {
            return Err(
                "louver height is too small for the sheet thickness and width to form an open vent"
                    .into(),
            );
        }
        vec![
            [v_in_back, -t - pad],
            [half_w + pad, -t - pad],
            [half_w + pad, z_in_mouth],
            [half_w, z_in_mouth],
            [v_in_back, -t],
        ]
    };

    let outer_start = add(origin, scale(u, -half_l));
    let outer_face = occ(Profile::new(OccFrame::with_x(outer_start, u, v))
        .with_polygon(&outer_pts)
        .face())?;
    let outer_solid = occ(outer_face.extrude(scale(u, length)))?.shape;

    let inner_start = add(origin, scale(u, -half_l + t));
    let inner_face = occ(Profile::new(OccFrame::with_x(inner_start, u, v))
        .with_polygon(&inner_pts)
        .face())?;
    let inner_solid = occ(inner_face.extrude(scale(u, length - 2.0 * t)))?.shape;

    let hood =
        occ(outer_solid.boolean(BooleanOp::Cut, std::slice::from_ref(&inner_solid), &FUZZY))?.shape;

    let slot_corner = add(
        add(add(origin, scale(u, -half_l + t)), scale(v, v_in_back)),
        scale(n, -t - pad),
    );
    let slot = occ(Shape::box_at(
        &OccFrame::with_x(slot_corner, n, u),
        [length - 2.0 * t, half_w - v_in_back, t + 2.0 * pad],
    ))?;

    Ok(FormTool {
        slot,
        solid: hood,
        footprint_vol: length * width * t,
        back_miter_vol: 0.0,
    })
}

/// Build the rectangular through-slot and bent-out angled sheet tab for a lance.
#[allow(clippy::too_many_arguments)]
fn build_lance(
    origin: V3,
    u: V3,
    v: V3,
    n: V3,
    t: f64,
    length: f64,
    width: f64,
    height: f64,
    angle_deg: f64,
) -> R<FormTool> {
    let gap = (0.1 * t).clamp(0.05, 0.25);
    let overlap = (0.2 * t).clamp(0.1, 0.5);
    let pad = (0.2 * t).clamp(0.1, 0.5);
    if length <= 2.0 * gap + 0.1 {
        return Err(format!(
            "lance length ({length:.2} mm) is too small for sheet thickness ({t:.2} mm)"
        ));
    }
    if width <= 0.5 * t + 0.1 {
        return Err(format!(
            "lance width ({width:.2} mm) is too small for sheet thickness ({t:.2} mm)"
        ));
    }

    let half_l = 0.5 * length;
    let half_w = 0.5 * width;
    let theta = angle_deg.to_radians();
    let (sin_t, cos_t) = theta.sin_cos();
    let half_tan = (0.5 * theta).tan();
    let v_in_back = -half_w + t * half_tan;

    let mut tab_len = (height / sin_t).min(width);
    if cos_t > 1e-4 && tab_len * sin_t <= t * cos_t + 0.05 {
        let max_clear = (width - gap - t * sin_t) / cos_t;
        if max_clear < tab_len {
            tab_len = max_clear;
        }
    }
    if tab_len <= t * half_tan + 0.05 {
        return Err(
            "lance height or width is too small for the sheet thickness and bend angle".into(),
        );
    }

    let p_top = [-half_w + tab_len * cos_t, tab_len * sin_t];
    let p_bot = [p_top[0] + t * sin_t, p_top[1] - t * cos_t];
    let tab_pts = [
        [-half_w - overlap, -t],
        [v_in_back, -t],
        p_bot,
        p_top,
        [-half_w, 0.0],
        [-half_w - overlap, 0.0],
    ];

    let tab_width = length - 2.0 * gap;
    let tab_start = add(origin, scale(u, -half_l + gap));
    let tab_face = occ(Profile::new(OccFrame::with_x(tab_start, u, v))
        .with_polygon(&tab_pts)
        .face())?;
    let tab = occ(tab_face.extrude(scale(u, tab_width)))?.shape;

    let slot_corner = add(
        add(add(origin, scale(u, -half_l)), scale(v, -half_w)),
        scale(n, -t - pad),
    );
    let slot = occ(Shape::box_at(
        &OccFrame::with_x(slot_corner, n, u),
        [length, width, t + 2.0 * pad],
    ))?;

    Ok(FormTool {
        slot,
        solid: tab,
        footprint_vol: length * width * t,
        back_miter_vol: tab_width * (t * half_tan) * t,
    })
}

/// Fallback sheet thickness measurement from the nearest opposite parallel face.
fn measure_sheet_thickness(
    fds: &[gc_occt::FaceDescriptor],
    fd: &gc_occt::FaceDescriptor,
    face_n: V3,
) -> Option<f64> {
    let t = fds
        .iter()
        .filter(|d| {
            d.surface == SurfaceType::Plane && d.normal.is_some_and(|m| dot(m, face_n) < -0.9999)
        })
        .map(|d| dot(sub(fd.centroid, d.centroid), face_n))
        .filter(|&x| x > 1e-6)
        .fold(f64::MAX, f64::min);
    (t > 0.0 && t < f64::MAX).then_some(t)
}

impl Regen {
    pub(super) fn sheet_form(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let form_type = match p.choice("form_type") {
            "" | "louver" => "louver",
            "lance" => "lance",
            other => {
                return Err(format!(
                    "unknown sheet form type `{other}` (use louver or lance)"
                ))
            }
        };
        let face_ref = Self::first_ref(p, "face")?;
        let (bi, fi) = self
            .find_face(face_ref)
            .ok_or_else(|| format!("face `{face_ref}` no longer exists — reselect it"))?;
        if self.bodies[bi].kind == BodyKind::Surface {
            return Err("sheet form needs a solid or sheet-metal part, not a surface".into());
        }
        let shape_orig = self.bodies[bi].shape.clone();
        let fds = occ(shape_orig.faces())?;
        let fd = fds
            .get(fi as usize)
            .ok_or_else(|| format!("face `{face_ref}` is out of range"))?;
        let (SurfaceType::Plane, Some(face_n_raw)) = (fd.surface, fd.normal) else {
            return Err("sheet form needs a planar face".into());
        };
        let face_n = norm(face_n_raw);

        let t = match &self.bodies[bi].sheet {
            Some(sm) => sm.thickness,
            None => measure_sheet_thickness(&fds, fd, face_n).ok_or_else(|| {
                format!(
                    "cannot determine sheet thickness from face `{face_ref}`: no parallel opposite face found"
                )
            })?,
        };
        if t.is_nan() || t <= 0.0 {
            return Err("sheet thickness must be positive".into());
        }

        let length = p.length("length").map_err(perr)?;
        let width = p.length("width").map_err(perr)?;
        let height = p.length("height").map_err(perr)?;
        let angle = p.angle("angle").map_err(perr)?;
        let direction_angle = p.angle("direction_angle").map_err(perr)?;
        let flip = p.bool("flip");

        if length.is_nan() || length <= 0.0 {
            return Err("sheet form length must be positive".into());
        }
        if width.is_nan() || width <= 0.0 {
            return Err("sheet form width must be positive".into());
        }
        if height.is_nan() || height <= 0.0 {
            return Err("sheet form height must be positive".into());
        }
        if !(angle > 1.0 && angle <= 90.0) {
            return Err("sheet form angle must be between 1° and 90°".into());
        }

        let point_refs = p.required_refs("points").map_err(perr)?;
        let locs = self.hole_locations(point_refs)?;
        if locs.is_empty() {
            return Err("pick at least one sketch point or sketch for Locations".into());
        }

        // Face-local orthonormal frame aligned with the face's sketch coordinates,
        // rotated counter-clockwise by `direction_angle` about the outward face normal.
        let base_frame = PlaneFrame::from_normal(fd.centroid, face_n);
        let (sa, ca) = direction_angle.to_radians().sin_cos();
        let u_face = add(scale(base_frame.x, ca), scale(base_frame.y, sa));
        let v_face = add(scale(base_frame.x, -sa), scale(base_frame.y, ca));
        let (u, v, n) = if flip {
            let n_flip = scale(face_n, -1.0);
            // Keep +v pointing along the same in-plane direction while staying right-handed (u × v = n).
            (norm(cross(v_face, n_flip)), v_face, n_flip)
        } else {
            (u_face, v_face, face_n)
        };

        let mut projected: Vec<V3> = Vec::new();
        let mut skipped = 0usize;
        for loc in &locs {
            let proj = sub(loc.at, scale(face_n, dot(sub(loc.at, fd.centroid), face_n)));
            if projected.iter().any(|&q| norm_len3(sub(q, proj)) < 1e-5) {
                continue;
            }
            let on_face = shape_orig
                .face_distance_to_point(fi, proj)
                .map(|d| d.distance < 1e-2)
                .unwrap_or(true);
            if !on_face {
                skipped += 1;
                continue;
            }
            projected.push(proj);
        }
        if projected.is_empty() {
            return Err("none of the selected locations lie on the target planar face".into());
        }

        let mut built: Vec<FormTool> = Vec::with_capacity(projected.len());
        for &proj in &projected {
            let origin = if flip {
                sub(proj, scale(face_n, t))
            } else {
                proj
            };
            let tool = match form_type {
                "louver" => build_louver(origin, u, v, n, t, length, width, height, angle)?,
                "lance" => build_lance(origin, u, v, n, t, length, width, height, angle)?,
                _ => unreachable!(),
            };
            built.push(tool);
        }

        let vol_before = shape_orig.volume().unwrap_or(0.0);
        let orig_faces = self.bodies[bi].faces.clone();
        let mut next_face_idx = 0usize;

        // Step A: cut all rectangular through-slots through the sheet.
        let mut slot_shapes: Vec<Shape> = Vec::with_capacity(built.len());
        let mut slot_names: Vec<Vec<String>> = Vec::with_capacity(built.len());
        for ft in &built {
            let names = form_face_names(fid, next_face_idx, &ft.slot);
            next_face_idx += names.len();
            slot_shapes.push(ft.slot.clone());
            slot_names.push(names);
        }
        let cut_res = occ(shape_orig.boolean(BooleanOp::Cut, &slot_shapes, &FUZZY))?;
        let vol_after_cut = cut_res.shape.volume().unwrap_or(0.0);
        if vol_before > 1e-6 && vol_after_cut >= vol_before - 1e-6 {
            return Err("the sheet form locations missed the sheet material".into());
        }
        let mut cut_inputs: Vec<&[String]> = Vec::with_capacity(1 + slot_names.len());
        cut_inputs.push(&orig_faces);
        for sn in &slot_names {
            cut_inputs.push(sn);
        }
        let cut_faces = propagate(&cut_res, &cut_inputs, &[], fid, "f");

        // Step B: fuse all formed hoods/tabs cleanly into the sheet solid.
        let mut form_shapes: Vec<Shape> = Vec::with_capacity(built.len());
        let mut form_names: Vec<Vec<String>> = Vec::with_capacity(built.len());
        for ft in &built {
            let names = form_face_names(fid, next_face_idx, &ft.solid);
            next_face_idx += names.len();
            form_shapes.push(ft.solid.clone());
            form_names.push(names);
        }

        let (fused_shape, fused_faces) = {
            let batch = cut_res.shape.boolean(BooleanOp::Fuse, &form_shapes, &FUZZY);
            let batch_ok = batch
                .as_ref()
                .ok()
                .is_some_and(|r| r.shape.volume().unwrap_or(0.0) > vol_after_cut + 1e-6);
            if batch_ok {
                let res = batch.expect("checked ok");
                let mut fuse_inputs: Vec<&[String]> = Vec::with_capacity(1 + form_names.len());
                fuse_inputs.push(&cut_faces);
                for fn_list in &form_names {
                    fuse_inputs.push(fn_list);
                }
                let names = propagate(&res, &fuse_inputs, &[], fid, "f");
                (res.shape, names)
            } else {
                // Fall back to sequential per-form union if batched fuse fails.
                let mut cur_shape = cut_res.shape.clone();
                let mut cur_faces = cut_faces;
                for (sh, nm) in form_shapes.iter().zip(&form_names) {
                    let step =
                        occ(cur_shape.boolean(BooleanOp::Fuse, std::slice::from_ref(sh), &FUZZY))?;
                    let next_names = propagate(&step, &[&cur_faces, nm], &[], fid, "f");
                    cur_shape = step.shape;
                    cur_faces = next_names;
                }
                (cur_shape, cur_faces)
            }
        };

        let vol_after_fuse = fused_shape.volume().unwrap_or(0.0);
        if vol_after_fuse <= vol_after_cut + 1e-6 {
            return Err("fusing the sheet form geometry failed to add material".into());
        }

        let (final_shape, final_faces, aliases) = unify_named(&fused_shape, &fused_faces, fid)?;
        self.r6.aliases.extend(aliases);
        let final_vol = final_shape.volume().unwrap_or(vol_after_fuse);

        let total_footprint_vol: f64 = built.iter().map(|ft| ft.footprint_vol).sum();
        let total_back_miter_vol: f64 = built.iter().map(|ft| ft.back_miter_vol).sum();
        let min_extra = (final_vol - vol_after_cut - total_back_miter_vol).max(0.0);
        let max_extra = (final_vol - (vol_before - total_footprint_vol)).max(min_extra);

        let body = &mut self.bodies[bi];
        body.shape = final_shape;
        body.faces = final_faces;
        if let Some(sm) = body.sheet.as_mut() {
            sm.model.formed_volume_min += min_extra;
            sm.model.formed_volume_max += max_extra;
        }

        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({
                "form_type": form_type,
                "count": built.len(),
                "length_mm": length,
                "width_mm": width,
                "height_mm": height,
                "angle_deg": angle,
                "direction_angle_deg": direction_angle,
                "flip": flip,
                "thickness_mm": t,
            }),
        );

        let warning = (skipped > 0).then(|| {
            format!(
                "{skipped} of {} location(s) lay outside the selected face and were skipped",
                skipped + built.len()
            )
        });
        Ok(warning)
    }
}
