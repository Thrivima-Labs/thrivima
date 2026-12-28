//! OCCT B-Rep regeneration for 3D-printing and mechanical features:
//!
//! - `snap_fit`: cantilever snap-fit hook with lead-in ramp
//! - `lip_groove`: perimeter mating lip or clearance groove on a planar face/rim
//! - `print_hinge`: print-in-place knuckle hinge with captive conical pin
//! - `vent_grill`: slotted, honeycomb (`hex`), or circular ventilation grill cutout array
//! - `split_with_pins`: splits a solid across a plane with tapered pins or dovetail keys
//! - `screw_boss`: reinforced screw boss with radial gusset ribs and pilot/heat-set bore
//! - `lightening_window`: recessed or through weight-reduction pocket grid with stiffening ribs
//! - `belt_pulley`: parametric toothed timing pulley (GT2, HTD3M, HTD5M, T2.5, MXL)

use super::{add, cross, dot, norm, occ, perr, propagate, scale, sub, Body, BodyKind, Params, Regen, R};
use crate::params::{parse_ref, Ref};
use crate::sketch::Frame;
use gc_core::Feature;
use gc_occt::{BooleanOp, BooleanOptions, Profile, Segment, Shape, SurfaceType, TopoKind};
use serde::Serialize;
use std::f64::consts::{PI, TAU};

/// Minimum wall / feature thickness worth printing on standard FDM nozzles (mm).
const MIN_PRINT_WALL: f64 = 0.4;

/// True when `kind` is handled by this module.
pub fn handles(kind: &str) -> bool {
    gc_core::print_catalog::is_print_feature(kind)
}

fn occ_frame(f: &Frame) -> gc_occt::Frame {
    gc_occt::Frame::with_x(f.origin, f.n, f.x)
}

fn frame_pt(f: &Frame, u: f64, v: f64, w: f64) -> [f64; 3] {
    add(
        add(add(f.origin, scale(f.x, u)), scale(f.y, v)),
        scale(f.n, w),
    )
}

fn indexed_names(shape: &Shape, fid: &str, tag: &str) -> Vec<String> {
    (0..shape.count(TopoKind::Face))
        .map(|i| format!("{fid}.{tag}.{i}"))
        .collect()
}

fn rotate_frame_in_plane(f: &Frame, angle_rad: f64) -> Frame {
    if angle_rad.abs() < 1e-12 {
        return *f;
    }
    let (s, c) = angle_rad.sin_cos();
    let x = norm(add(scale(f.x, c), scale(f.y, s)));
    let y = cross(f.n, x);
    Frame {
        origin: f.origin,
        x,
        y,
        n: f.n,
    }
}

/// Build a rounded rectangle loop centered at `(cx, cy)` with dimensions `(w, h)` and corner radius `r`.
fn rounded_rect_segments(cx: f64, cy: f64, w: f64, h: f64, r: f64) -> Vec<Segment> {
    let hw = w * 0.5;
    let hh = h * 0.5;
    let r = r.min(hw - 0.05).min(hh - 0.05);
    if r < 0.15 {
        let p0 = [cx - hw, cy - hh];
        let p1 = [cx + hw, cy - hh];
        let p2 = [cx + hw, cy + hh];
        let p3 = [cx - hw, cy + hh];
        return vec![
            Segment::Line { from: p0, to: p1 },
            Segment::Line { from: p1, to: p2 },
            Segment::Line { from: p2, to: p3 },
            Segment::Line { from: p3, to: p0 },
        ];
    }
    let x0 = cx - hw;
    let x1 = cx + hw;
    let y0 = cy - hh;
    let y1 = cy + hh;
    vec![
        Segment::Line {
            from: [x0 + r, y0],
            to: [x1 - r, y0],
        },
        Segment::ArcCenter {
            center: [x1 - r, y0 + r],
            start: [x1 - r, y0],
            end: [x1, y0 + r],
            ccw: true,
        },
        Segment::Line {
            from: [x1, y0 + r],
            to: [x1, y1 - r],
        },
        Segment::ArcCenter {
            center: [x1 - r, y1 - r],
            start: [x1, y1 - r],
            end: [x1 - r, y1],
            ccw: true,
        },
        Segment::Line {
            from: [x1 - r, y1],
            to: [x0 + r, y1],
        },
        Segment::ArcCenter {
            center: [x0 + r, y1 - r],
            start: [x0 + r, y1],
            end: [x0, y1 - r],
            ccw: true,
        },
        Segment::Line {
            from: [x0, y1 - r],
            to: [x0, y0 + r],
        },
        Segment::ArcCenter {
            center: [x0 + r, y0 + r],
            start: [x0, y0 + r],
            end: [x0 + r, y0],
            ccw: true,
        },
    ]
}

/// Build a horizontal stadium (slot with semicircular ends) centered at `(cx, cy)`.
fn stadium_segments(cx: f64, cy: f64, total_len: f64, slot_w: f64) -> Vec<Segment> {
    let r = slot_w * 0.5;
    if total_len <= slot_w + 0.1 {
        return vec![Segment::Circle {
            center: [cx, cy],
            radius: r,
        }];
    }
    let half_straight = (total_len - slot_w) * 0.5;
    let lx = cx - half_straight;
    let rx = cx + half_straight;
    vec![
        Segment::Line {
            from: [lx, cy - r],
            to: [rx, cy - r],
        },
        Segment::ArcCenter {
            center: [rx, cy],
            start: [rx, cy - r],
            end: [rx, cy + r],
            ccw: true,
        },
        Segment::Line {
            from: [rx, cy + r],
            to: [lx, cy + r],
        },
        Segment::ArcCenter {
            center: [lx, cy],
            start: [lx, cy + r],
            end: [lx, cy - r],
            ccw: true,
        },
    ]
}

// ============================================================================
// Pure B-Rep geometry builders (used by Regen and directly in unit tests)
// ============================================================================

/// Parameters for a cantilever snap-fit hook.
#[derive(Debug, Clone, Copy)]
pub struct SnapFitParams {
    pub length: f64,
    pub width: f64,
    pub thickness: f64,
    pub hook_overhang: f64,
    pub hook_height: f64,
    pub lead_in_angle_deg: f64,
    pub base_embed: f64,
}

/// Build a cantilever snap-fit hook solid standing along `+frame.n` with its
/// catch overhanging toward `+frame.x`.
pub fn build_snap_fit(frame: &Frame, cfg: &SnapFitParams) -> R<Shape> {
    if cfg.thickness < MIN_PRINT_WALL || cfg.width < MIN_PRINT_WALL {
        return Err(format!(
            "snap_fit thickness and width must be at least {MIN_PRINT_WALL} mm"
        ));
    }
    if cfg.hook_overhang <= 0.0 || cfg.hook_height <= 0.0 {
        return Err("snap_fit hook_overhang and hook_height must be positive".into());
    }
    if cfg.length <= cfg.hook_height + 0.5 {
        return Err(
            "snap_fit length must be greater than hook_height + 0.5 mm for cantilever beam flex"
                .into(),
        );
    }
    if !(5.0..=85.0).contains(&cfg.lead_in_angle_deg) {
        return Err("snap_fit lead_in_angle must be between 5° and 85°".into());
    }

    let t = cfg.thickness;
    let half_t = t * 0.5;
    let l = cfg.length;
    let oh = cfg.hook_overhang;
    let hh = cfg.hook_height;
    let z0 = -cfg.base_embed.max(0.0);
    let catch_z = l - hh;
    let alpha = cfg.lead_in_angle_deg.to_radians();
    // Vertical height consumed by the angled lead-in ramp.
    let ramp_h = (oh / alpha.tan()).min(hh);
    let flat_h = (hh - ramp_h).max(0.0);

    // Profile plane: local X = frame.x, local Y = (-frame.y) x frame.x = +frame.n,
    // normal = -frame.y (extruded symmetrically along frame.y by width).
    let prof_frame = gc_occt::Frame::with_x(frame.origin, scale(frame.y, -1.0), frame.x);
    let mut pts = vec![
        [-half_t, z0],
        [half_t, z0],
        [half_t, catch_z],
        [half_t + oh, catch_z],
    ];
    if flat_h > 0.05 {
        pts.push([half_t + oh, catch_z + flat_h]);
    }
    pts.push([half_t, l]);
    pts.push([-half_t, l]);

    let face = occ(Profile::new(prof_frame).with_polygon(&pts).face())?;
    let solid = occ(face.extrude_symmetric(scale(frame.y, cfg.width)))?.shape;
    Ok(solid)
}

/// Build the 3D solid ring for a perimeter lip (`mode == "lip"`) or mating
/// clearance groove (`mode == "groove"`) on a planar face.
pub fn build_lip_groove_tool(
    face_shape: &Shape,
    frame: &Frame,
    mode: &str,
    width: f64,
    height: f64,
    clearance: f64,
    inset: f64,
) -> R<(Shape, &'static str)> {
    if width < MIN_PRINT_WALL || height < MIN_PRINT_WALL {
        return Err(format!(
            "lip_groove width and height must be at least {MIN_PRINT_WALL} mm"
        ));
    }
    if clearance < 0.0 || inset < 0.0 {
        return Err("lip_groove clearance and inset must be non-negative".into());
    }

    let is_groove = mode == "groove";
    let outer_wire = occ(face_shape.outer_wire())?;
    let filled = occ(Shape::faces_from_wires(&outer_wire))?;

    // Lip occupies radial band [inset + c/2, inset + width + c/2];
    // Groove occupies [inset, inset + width + c], providing c/2 radial clearance on both walls.
    let (d_out, d_in) = if is_groove {
        (inset, inset + width + clearance)
    } else {
        (inset + clearance * 0.5, inset + clearance * 0.5 + width)
    };

    let outer_2d = if d_out > 1e-6 {
        occ(filled.offset_2d(-d_out, false))
            .map_err(|e| format!("lip_groove outer inset too large for face: {e}"))?
    } else {
        filled.clone()
    };
    let inner_2d = occ(filled.offset_2d(-d_in, false))
        .map_err(|e| format!("lip_groove width + inset exceeds face dimensions: {e}"))?;
    if outer_2d.count(TopoKind::Face) == 0 || inner_2d.count(TopoKind::Face) == 0 {
        return Err("lip_groove offset collapsed the face; reduce width or inset".into());
    }

    let margin = 0.05;
    if is_groove {
        let depth = height + clearance;
        let outer_start = occ(outer_2d.translated(scale(frame.n, margin)))?;
        let outer_solid = occ(outer_start.extrude(scale(frame.n, -(depth + margin))))?.shape;
        let inner_start = occ(inner_2d.translated(scale(frame.n, margin + 0.1)))?;
        let inner_solid =
            occ(inner_start.extrude(scale(frame.n, -(depth + margin + 0.2))))?.shape;
        let ring = occ(outer_solid.cut(&[inner_solid]))?.shape;
        Ok((ring, "remove"))
    } else {
        let outer_start = occ(outer_2d.translated(scale(frame.n, -margin)))?;
        let outer_solid = occ(outer_start.extrude(scale(frame.n, height + margin)))?.shape;
        let inner_start = occ(inner_2d.translated(scale(frame.n, -margin - 0.1)))?;
        let inner_solid =
            occ(inner_start.extrude(scale(frame.n, height + margin + 0.2)))?.shape;
        let mut ring = occ(outer_solid.cut(&[inner_solid]))?.shape;
        // On a shelled rim (face with inner wire), clip the raised lip to the rim footprint.
        if face_shape.count(TopoKind::Wire) > 1 {
            let rim_start = occ(face_shape.translated(scale(frame.n, -margin)))?;
            let rim_prism = occ(rim_start.extrude(scale(frame.n, height + margin)))?.shape;
            ring = occ(ring.common(&[rim_prism]))?.shape;
        }
        Ok((ring, "add"))
    }
}

/// Parameters for a print-in-place knuckle hinge.
#[derive(Debug, Clone, Copy)]
pub struct PrintHingeParams {
    pub length: f64,
    pub outer_diameter: f64,
    pub pin_diameter: f64,
    pub knuckles: usize,
    pub clearance: f64,
    pub leaf_width: f64,
    pub leaf_thickness: f64,
}

/// Build a print-in-place knuckle hinge as two non-intersecting watertight
/// solids `(leaf_a, leaf_b)` with captive conical pin bearings and printable
/// radial/axial clearances.
pub fn build_print_hinge(frame: &Frame, cfg: &PrintHingeParams) -> R<(Shape, Shape)> {
    let n = cfg.knuckles.max(3);
    let r_out = cfg.outer_diameter * 0.5;
    let r_pin = cfg.pin_diameter * 0.5;
    let c = cfg.clearance;

    if cfg.length <= 0.0 || cfg.leaf_width < MIN_PRINT_WALL {
        return Err("print_hinge length and leaf_width must be positive".into());
    }
    if c < 0.05 {
        return Err("print_hinge clearance must be at least 0.05 mm".into());
    }
    if r_pin < 0.5 {
        return Err("print_hinge pin_diameter must be at least 1.0 mm".into());
    }
    if r_pin + c + 0.6 > r_out {
        return Err(
            "print_hinge outer_diameter is too small for pin_diameter + clearance + printable wall"
                .into(),
        );
    }
    if cfg.leaf_thickness < MIN_PRINT_WALL || cfg.leaf_thickness > cfg.outer_diameter {
        return Err(format!(
            "print_hinge leaf_thickness must be between {MIN_PRINT_WALL} mm and outer_diameter"
        ));
    }

    let k = cfg.length / n as f64;
    if k <= c + 1.0 {
        return Err("print_hinge length is too short for the requested number of knuckles".into());
    }

    let opts = BooleanOptions::default();
    let ax_frame = |x_pos: f64| {
        gc_occt::Frame::with_x(frame_pt(frame, x_pos, 0.0, r_out), frame.x, frame.y)
    };
    let box_frame = |u: f64, v: f64, w: f64| {
        gc_occt::Frame::with_x(frame_pt(frame, u, v, w), frame.n, frame.x)
    };

    // Captive 45° conical bearing flare on the pin at each even/odd knuckle interface.
    let avail_radial = (r_out - r_pin - c - 0.5).max(0.0);
    let cone_flare = (avail_radial * 0.45).min(1.0);
    let cone_len = cone_flare.min(k * 0.22);
    let has_cones = cone_flare >= 0.2 && cone_len >= 0.2;

    // Base leaves resting flat on Z = 0 of the placement plane.
    let mut leaf_a = occ(Shape::box_at(
        &box_frame(0.0, -(r_out + cfg.leaf_width), 0.0),
        [cfg.length, r_out + cfg.leaf_width, cfg.leaf_thickness],
    ))?;
    let mut leaf_b = occ(Shape::box_at(
        &box_frame(0.0, 0.0, 0.0),
        [cfg.length, r_out + cfg.leaf_width, cfg.leaf_thickness],
    ))?;

    let mut a_knuckles: Vec<Shape> = Vec::new();
    let mut b_knuckles: Vec<Shape> = Vec::new();
    let mut a_cuts: Vec<Shape> = Vec::new();
    let mut b_cuts: Vec<Shape> = Vec::new();
    let mut b_cone_cuts: Vec<Shape> = Vec::new();

    for i in 0..n {
        let x0 = i as f64 * k + if i > 0 { c * 0.5 } else { 0.0 };
        let x1 = (i + 1) as f64 * k - if i + 1 < n { c * 0.5 } else { 0.0 };
        let seg_len = x1 - x0;
        let knuckle = occ(Shape::cylinder(r_out, seg_len, Some(&ax_frame(x0))))?;

        let cut_x0 = i as f64 * k - c * 0.5 - if i == 0 { 0.1 } else { 0.0 };
        let cut_x1 = (i + 1) as f64 * k + c * 0.5 + if i + 1 == n { 0.1 } else { 0.0 };
        let clear_cyl = occ(Shape::cylinder(
            r_out + c,
            cut_x1 - cut_x0,
            Some(&ax_frame(cut_x0)),
        ))?;
        let clear_slot = occ(Shape::box_at(
            &box_frame(cut_x0, -(r_out + c), -0.1),
            [cut_x1 - cut_x0, 2.0 * (r_out + c), cfg.leaf_thickness + 0.2],
        ))?;

        if i % 2 == 0 {
            a_knuckles.push(knuckle);
            b_cuts.push(clear_cyl);
            b_cuts.push(clear_slot);
            if has_cones {
                // Conical shoulder into odd knuckle i + 1 (if it exists).
                if i + 1 < n {
                    let cone_start = x1 - 0.05;
                    a_knuckles.push(occ(Shape::cone(
                        r_pin + cone_flare,
                        r_pin,
                        cone_len + 0.05,
                        Some(&ax_frame(cone_start)),
                    ))?);
                    // Parallel 45° clearance countersink in odd knuckle i + 1.
                    let pocket_r0 = r_pin + cone_flare + c * std::f64::consts::SQRT_2;
                    let pocket_r1 = r_pin + c;
                    let pocket_len = (pocket_r0 - pocket_r1).max(cone_len);
                    b_cone_cuts.push(occ(Shape::cone(
                        pocket_r0,
                        pocket_r1,
                        pocket_len,
                        Some(&ax_frame(cone_start)),
                    ))?);
                }
                // Conical shoulder into odd knuckle i - 1 (if it exists).
                if i > 0 {
                    let cone_end = x0 + 0.05;
                    let cone_start = cone_end - (cone_len + 0.05);
                    a_knuckles.push(occ(Shape::cone(
                        r_pin,
                        r_pin + cone_flare,
                        cone_len + 0.05,
                        Some(&ax_frame(cone_start)),
                    ))?);
                    let pocket_r1 = r_pin + cone_flare + c * std::f64::consts::SQRT_2;
                    let pocket_r0 = r_pin + c;
                    let pocket_len = (pocket_r1 - pocket_r0).max(cone_len);
                    b_cone_cuts.push(occ(Shape::cone(
                        pocket_r0,
                        pocket_r1,
                        pocket_len,
                        Some(&ax_frame(cone_end - pocket_len)),
                    ))?);
                }
            }
        } else {
            b_knuckles.push(knuckle);
            a_cuts.push(clear_cyl);
            a_cuts.push(clear_slot);
        }
    }

    // Central pin belongs to Leaf A and spans the entire hinge length.
    let pin = occ(Shape::cylinder(r_pin, cfg.length, Some(&ax_frame(0.0))))?;
    a_knuckles.push(pin);

    // Clear each leaf around the opposing knuckles.
    if !a_cuts.is_empty() {
        leaf_a = occ(leaf_a.boolean(BooleanOp::Cut, &a_cuts, &opts))?.shape;
    }
    if !b_cuts.is_empty() {
        leaf_b = occ(leaf_b.boolean(BooleanOp::Cut, &b_cuts, &opts))?.shape;
    }

    // Fuse each leaf with its own knuckles.
    leaf_a = occ(leaf_a.boolean(BooleanOp::Fuse, &a_knuckles, &opts))?.shape;
    leaf_b = occ(leaf_b.boolean(BooleanOp::Fuse, &b_knuckles, &opts))?.shape;

    // Bore the pin passage + conical bearing seats out of Leaf B.
    let mut bore_tools = vec![occ(Shape::cylinder(
        r_pin + c,
        cfg.length + 0.2,
        Some(&ax_frame(-0.1)),
    ))?];
    bore_tools.extend(b_cone_cuts);
    leaf_b = occ(leaf_b.boolean(BooleanOp::Cut, &bore_tools, &opts))?.shape;

    Ok((leaf_a, leaf_b))
}

/// Build the array of cutout tool solids for a ventilation grill (`"slots"`,
/// `"hex"`, or `"circles"`).
pub fn build_vent_grill_tools(
    frame: &Frame,
    pattern: &str,
    width: f64,
    height: f64,
    opening_size: f64,
    bar_width: f64,
    depth: f64,
) -> R<Vec<Shape>> {
    if width <= 0.0 || height <= 0.0 || depth <= 0.0 {
        return Err("vent_grill width, height, and depth must be positive".into());
    }
    if opening_size < MIN_PRINT_WALL || bar_width < MIN_PRINT_WALL {
        return Err(format!(
            "vent_grill opening_size and bar_width must be at least {MIN_PRINT_WALL} mm"
        ));
    }

    let over = 0.05;
    let start_frame = Frame {
        origin: add(frame.origin, scale(frame.n, over)),
        ..*frame
    };
    let occ_f = occ_frame(&start_frame);
    let cut_vec = scale(frame.n, -(depth + over));
    let mut tools: Vec<Shape> = Vec::new();

    match pattern {
        "hex" => {
            // Regular hexagons with flat-to-flat distance = opening_size.
            let r = opening_size / 3.0_f64.sqrt();
            let dx = opening_size + bar_width;
            let dy = dx * 3.0_f64.sqrt() * 0.5;
            let half_w = width * 0.5;
            let half_h = height * 0.5;
            let n_cols = ((width / dx).floor() as i32) + 2;
            let n_rows = ((height / dy).floor() as i32) + 2;
            for j in -n_rows..=n_rows {
                let cy = j as f64 * dy;
                if cy.abs() + r > half_h + 1e-6 {
                    continue;
                }
                let x_shift = if j.rem_euclid(2) == 1 { dx * 0.5 } else { 0.0 };
                for i in -n_cols..=n_cols {
                    let cx = i as f64 * dx + x_shift;
                    if cx.abs() + opening_size * 0.5 > half_w + 1e-6 {
                        continue;
                    }
                    let pts: Vec<[f64; 2]> = (0..6)
                        .map(|k| {
                            let a = (30.0 + 60.0 * k as f64).to_radians();
                            [cx + r * a.cos(), cy + r * a.sin()]
                        })
                        .collect();
                    let face = occ(Profile::new(occ_f).with_polygon(&pts).face())?;
                    tools.push(occ(face.extrude(cut_vec))?.shape);
                }
            }
        }
        "circles" => {
            let r = opening_size * 0.5;
            let pitch = opening_size + bar_width;
            let dy = pitch * 3.0_f64.sqrt() * 0.5;
            let half_w = width * 0.5;
            let half_h = height * 0.5;
            let n_cols = ((width / pitch).floor() as i32) + 2;
            let n_rows = ((height / dy).floor() as i32) + 2;
            let cut_dir = scale(frame.n, -1.0);
            for j in -n_rows..=n_rows {
                let cy = j as f64 * dy;
                if cy.abs() + r > half_h + 1e-6 {
                    continue;
                }
                let x_shift = if j.rem_euclid(2) == 1 {
                    pitch * 0.5
                } else {
                    0.0
                };
                for i in -n_cols..=n_cols {
                    let cx = i as f64 * pitch + x_shift;
                    if cx.abs() + r > half_w + 1e-6 {
                        continue;
                    }
                    let cyl_frame = gc_occt::Frame::with_x(
                        frame_pt(&start_frame, cx, cy, 0.0),
                        cut_dir,
                        frame.x,
                    );
                    tools.push(occ(Shape::cylinder(r, depth + over, Some(&cyl_frame)))?);
                }
            }
        }
        _ => {
            // Slotted grill: horizontal stadium slots stacked along Y.
            let pitch = opening_size + bar_width;
            let n_rows = ((height + bar_width) / pitch).floor() as usize;
            if n_rows == 0 {
                return Err("vent_grill height is too small for even one slot".into());
            }
            let total_span = (n_rows - 1) as f64 * pitch;
            let y_start = -total_span * 0.5;
            for j in 0..n_rows {
                let cy = y_start + j as f64 * pitch;
                let segs = stadium_segments(0.0, cy, width, opening_size);
                let face = occ(Profile::new(occ_f).with_loop(segs).face())?;
                tools.push(occ(face.extrude(cut_vec))?.shape);
            }
        }
    }

    if tools.is_empty() {
        return Err(
            "vent_grill could not fit any openings inside width × height; reduce opening_size or increase grill size"
                .into(),
        );
    }
    Ok(tools)
}

/// Parameters for splitting a body with alignment pins or dovetail keys.
#[derive(Debug, Clone, Copy)]
pub struct SplitWithPinsParams {
    pub pin_count: usize,
    pub pin_diameter: f64,
    pub pin_height: f64,
    pub clearance: f64,
}

/// Split `body_shape` across `plane` into two solids `(side_a, side_b)`:
/// `side_a` (behind the plane normal) carries the tapered pins or dovetail keys,
/// and `side_b` (in front of the plane normal) carries the matching clearance sockets.
pub fn build_split_with_pins(
    body_shape: &Shape,
    plane: &Frame,
    joint: &str,
    cfg: &SplitWithPinsParams,
) -> R<(Shape, Shape)> {
    if cfg.pin_count == 0 {
        return Err("split_with_pins pin_count must be at least 1".into());
    }
    if cfg.pin_diameter < 1.0 || cfg.pin_height < 1.0 {
        return Err("split_with_pins pin_diameter and pin_height must be at least 1.0 mm".into());
    }
    if cfg.clearance < 0.0 {
        return Err("split_with_pins clearance must be non-negative".into());
    }

    let bb = occ(body_shape.bounding_box())?.ok_or("body has no geometry to split")?;
    let sz = bb.size();
    let diag = (sz[0] * sz[0] + sz[1] * sz[1] + sz[2] * sz[2]).sqrt();
    let big = (diag * 4.0).max(500.0);

    let split_face = occ(
        Profile::new(occ_frame(plane))
            .with_rect([-big, -big], [big, big])
            .face(),
    )?;
    let split_res = occ(body_shape.split(&[split_face]))?;
    let n_solids = split_res.shape.count(TopoKind::Solid);
    if n_solids < 2 {
        return Err("the split plane does not divide the body into two halves".into());
    }

    let mut back_solids: Vec<Shape> = Vec::new();
    let mut front_solids: Vec<Shape> = Vec::new();
    for s in 0..n_solids as u32 {
        let solid = occ(split_res.shape.sub_shape(TopoKind::Solid, s))?;
        let com = occ(solid.mass_properties())?.center_of_mass;
        if dot(sub(com, plane.origin), plane.n) < 0.0 {
            back_solids.push(solid);
        } else {
            front_solids.push(solid);
        }
    }
    if back_solids.is_empty() || front_solids.is_empty() {
        return Err("the split plane does not leave material on both sides".into());
    }

    let opts = BooleanOptions::default();
    let mut side_a = if back_solids.len() == 1 {
        back_solids.remove(0)
    } else {
        let first = back_solids.remove(0);
        occ(first.boolean(BooleanOp::Fuse, &back_solids, &opts))?.shape
    };
    let mut side_b = if front_solids.len() == 1 {
        front_solids.remove(0)
    } else {
        let first = front_solids.remove(0);
        occ(first.boolean(BooleanOp::Fuse, &front_solids, &opts))?.shape
    };

    // Measure the cut cross-section extent in `plane` coordinates by inspecting
    // planar faces of `side_a` that lie on the split plane.
    let (u_min, u_max, v_min, v_max) = cut_section_bounds(&side_a, plane)?;
    let u_span = u_max - u_min;
    let v_span = v_max - v_min;
    let u_mid = 0.5 * (u_min + u_max);
    let v_mid = 0.5 * (v_min + v_max);

    // Arrange pins along whichever in-plane axis is longer.
    let (along_u, major_min, major_max, minor_mid, minor_span) = if u_span >= v_span {
        (true, u_min, u_max, v_mid, v_span)
    } else {
        (false, v_min, v_max, u_mid, u_span)
    };
    let major_span = major_max - major_min;
    let inset = (cfg.pin_diameter * 0.85).min(major_span * 0.25);
    let usable_lo = major_min + inset;
    let usable_hi = major_max - inset;

    let mut centers: Vec<[f64; 2]> = Vec::with_capacity(cfg.pin_count);
    for i in 0..cfg.pin_count {
        let major_pos = if cfg.pin_count == 1 {
            0.5 * (major_min + major_max)
        } else {
            let t = i as f64 / (cfg.pin_count - 1) as f64;
            usable_lo + t * (usable_hi - usable_lo)
        };
        if along_u {
            centers.push([major_pos, minor_mid]);
        } else {
            centers.push([minor_mid, major_pos]);
        }
    }

    let embed = 0.05;
    let mut add_to_a: Vec<Shape> = Vec::new();
    let mut cut_from_b: Vec<Shape> = Vec::new();

    if joint == "dovetail" {
        // Trapezoidal dovetail keys extending along `+plane.n` from `side_a`,
        // extruded symmetrically along the shorter transverse axis.
        let (major_dir, minor_dir) = if along_u {
            (plane.x, plane.y)
        } else {
            (plane.y, scale(plane.x, -1.0))
        };
        let key_len = (minor_span * 0.65)
            .min(cfg.pin_diameter * 2.0)
            .max(cfg.pin_diameter.min(minor_span * 0.8));
        let w_neck = cfg.pin_diameter;
        let w_tip = cfg.pin_diameter * 1.4;
        let h = cfg.pin_height;
        let c = cfg.clearance;

        for [cu, cv] in centers {
            let origin = frame_pt(plane, cu, cv, 0.0);
            // Profile plane: local X = major_dir, local Y = (-minor_dir) x major_dir = +plane.n
            // Wait: check sign of (-minor_dir) x major_dir:
            // If along_u: minor_dir = plane.y, major_dir = plane.x -> (-y) x x = +n.
            // If !along_u: minor_dir = -plane.x, major_dir = plane.y -> (+x) x y = +n.
            let prof_f = gc_occt::Frame::with_x(origin, scale(minor_dir, -1.0), major_dir);

            let key_pts = [
                [-w_neck * 0.5, -embed],
                [w_neck * 0.5, -embed],
                [w_tip * 0.5, h],
                [-w_tip * 0.5, h],
            ];
            let key_face = occ(Profile::new(prof_f).with_polygon(&key_pts).face())?;
            add_to_a.push(occ(key_face.extrude_symmetric(scale(minor_dir, key_len)))?.shape);

            let sock_pts = [
                [-(w_neck * 0.5 + c), -embed],
                [w_neck * 0.5 + c, -embed],
                [w_tip * 0.5 + c, h + c],
                [-(w_tip * 0.5 + c), h + c],
            ];
            let sock_face = occ(Profile::new(prof_f).with_polygon(&sock_pts).face())?;
            cut_from_b.push(
                occ(sock_face.extrude_symmetric(scale(minor_dir, key_len + 2.0 * c)))?.shape,
            );
        }
    } else {
        // Tapered alignment pins on side A + matching clearance sockets on side B.
        let r_base = cfg.pin_diameter * 0.5;
        let r_tip = (r_base - 0.1 * cfg.pin_height).max(r_base * 0.7);
        let h = cfg.pin_height;
        let c = cfg.clearance;

        for [cu, cv] in centers {
            let base_pt = frame_pt(plane, cu, cv, -embed);
            let pin_f = gc_occt::Frame::with_x(base_pt, plane.n, plane.x);
            add_to_a.push(occ(Shape::cone(r_base, r_tip, h + embed, Some(&pin_f)))?);
            cut_from_b.push(occ(Shape::cone(
                r_base + c,
                r_tip + c,
                h + c + embed,
                Some(&pin_f),
            ))?);
        }
    }

    if !add_to_a.is_empty() {
        side_a = occ(side_a.boolean(BooleanOp::Fuse, &add_to_a, &opts))?.shape;
    }
    if !cut_from_b.is_empty() {
        side_b = occ(side_b.boolean(BooleanOp::Cut, &cut_from_b, &opts))?.shape;
    }

    Ok((side_a, side_b))
}

fn cut_section_bounds(shape: &Shape, plane: &Frame) -> R<(f64, f64, f64, f64)> {
    let faces = occ(shape.faces())?;
    let mut bounds = (
        f64::INFINITY,
        f64::NEG_INFINITY,
        f64::INFINITY,
        f64::NEG_INFINITY,
    );

    let absorb = |b: &mut (f64, f64, f64, f64), pt: [f64; 3]| {
        let [u, v] = plane.to_plane(pt);
        b.0 = b.0.min(u);
        b.1 = b.1.max(u);
        b.2 = b.2.min(v);
        b.3 = b.3.max(v);
    };

    for fd in &faces {
        if fd.surface != SurfaceType::Plane {
            continue;
        }
        let Some(n) = fd.normal else { continue };
        if dot(n, plane.n).abs() < 0.99 {
            continue;
        }
        if dot(sub(fd.centroid, plane.origin), plane.n).abs() > 0.1 {
            continue;
        }
        let mut sampled = false;
        if let Ok(face) = shape.face(fd.index) {
            if let Ok(samples) = face.edge_samples(0.5) {
                for poly in samples {
                    for pt in poly {
                        absorb(&mut bounds, pt);
                        sampled = true;
                    }
                }
            }
        }
        // Fallback to face bbox corners in case edge_samples was empty.
        if !sampled {
            let b = fd.bbox;
            for ix in 0..2 {
                for iy in 0..2 {
                    for iz in 0..2 {
                        absorb(
                            &mut bounds,
                            [
                                if ix == 0 { b.min[0] } else { b.max[0] },
                                if iy == 0 { b.min[1] } else { b.max[1] },
                                if iz == 0 { b.min[2] } else { b.max[2] },
                            ],
                        );
                    }
                }
            }
        }
    }

    if !bounds.0.is_finite() {
        // Fallback to overall body bbox projected onto plane.
        let b = occ(shape.bounding_box())?.ok_or("could not measure split section")?;
        for ix in 0..2 {
            for iy in 0..2 {
                for iz in 0..2 {
                    absorb(
                        &mut bounds,
                        [
                            if ix == 0 { b.min[0] } else { b.max[0] },
                            if iy == 0 { b.min[1] } else { b.max[1] },
                            if iz == 0 { b.min[2] } else { b.max[2] },
                        ],
                    );
                }
            }
        }
    }
    Ok(bounds)
}

/// Parameters for a reinforced 3D-printable screw boss.
#[derive(Debug, Clone, Copy)]
pub struct ScrewBossParams {
    pub outer_diameter: f64,
    pub hole_diameter: f64,
    pub height: f64,
    pub gussets: usize,
    pub gusset_thickness: f64,
    pub gusset_length: f64,
    pub chamfer: f64,
    pub base_embed: f64,
    pub through_bore: bool,
}

/// Build a reinforced screw boss solid standing along `+frame.n` with radial
/// gusset ribs, pilot/heat-set insert bore, and entry chamfer.
pub fn build_screw_boss(frame: &Frame, cfg: &ScrewBossParams) -> R<Shape> {
    if cfg.height < MIN_PRINT_WALL {
        return Err(format!(
            "screw_boss height must be at least {MIN_PRINT_WALL} mm"
        ));
    }
    if cfg.hole_diameter < 0.0 {
        return Err("screw_boss hole_diameter must be non-negative".into());
    }
    if cfg.outer_diameter <= cfg.hole_diameter + 2.0 * MIN_PRINT_WALL {
        return Err(format!(
            "screw_boss wall thickness around bore must be at least {MIN_PRINT_WALL} mm"
        ));
    }
    if cfg.gussets > 0 && (cfg.gusset_thickness < MIN_PRINT_WALL || cfg.gusset_length < 0.5) {
        return Err(
            "screw_boss gusset_thickness (>= 0.4 mm) and gusset_length (>= 0.5 mm) are too small"
                .into(),
        );
    }

    let r_out = cfg.outer_diameter * 0.5;
    let r_hole = cfg.hole_diameter * 0.5;
    let embed = cfg.base_embed.max(0.0);
    let base_f = gc_occt::Frame::with_x(
        add(frame.origin, scale(frame.n, -embed)),
        frame.n,
        frame.x,
    );
    let mut boss = occ(Shape::cylinder(r_out, cfg.height + embed, Some(&base_f)))?;
    let opts = BooleanOptions::default();

    if cfg.gussets > 0 {
        let r_anchor = (r_hole + r_out) * 0.5;
        let gusset_h = (cfg.height * 0.75).max(1.0).min(cfg.height - 0.25);
        let mut ribs: Vec<Shape> = Vec::with_capacity(cfg.gussets);
        for k in 0..cfg.gussets {
            let theta = TAU * k as f64 / cfg.gussets as f64;
            let rad = norm(add(scale(frame.x, theta.cos()), scale(frame.y, theta.sin())));
            let side = cross(frame.n, rad);
            // Profile plane: local X = rad, local Y = (-side) x rad = +frame.n.
            let prof_f = gc_occt::Frame::with_x(frame.origin, scale(side, -1.0), rad);
            let pts = [
                [r_anchor, -embed],
                [r_out + cfg.gusset_length, -embed],
                [r_anchor, gusset_h],
            ];
            let face = occ(Profile::new(prof_f).with_polygon(&pts).face())?;
            ribs.push(occ(face.extrude_symmetric(scale(side, cfg.gusset_thickness)))?.shape);
        }
        boss = occ(boss.boolean(BooleanOp::Fuse, &ribs, &opts))?.shape;
    }

    if r_hole > 1e-6 {
        let bore_depth = if cfg.through_bore {
            cfg.height + embed + 0.2
        } else {
            cfg.height + 0.1
        };
        let top_start = add(frame.origin, scale(frame.n, cfg.height + 0.1));
        let bore_f = gc_occt::Frame::with_x(top_start, scale(frame.n, -1.0), frame.x);
        let mut cuts = vec![occ(Shape::cylinder(r_hole, bore_depth, Some(&bore_f)))?];

        // 45° entry lead-in chamfer at the top of the bore (aids heat-set inserts & screws).
        let max_ch = ((r_out - r_hole) * 0.75).min(cfg.height * 0.45);
        let ch = cfg.chamfer.clamp(0.0, max_ch);
        if ch >= 0.1 {
            let ch_start = add(frame.origin, scale(frame.n, cfg.height - ch));
            let ch_f = gc_occt::Frame::with_x(ch_start, frame.n, frame.x);
            cuts.push(occ(Shape::cone(
                r_hole,
                r_hole + ch + 0.05,
                ch + 0.05,
                Some(&ch_f),
            ))?);
        }
        boss = occ(boss.boolean(BooleanOp::Cut, &cuts, &opts))?.shape;
    }

    Ok(boss)
}

/// Parameters for a lightening window cutout grid.
#[derive(Debug, Clone, Copy)]
pub struct LighteningWindowParams {
    pub width: f64,
    pub height: f64,
    pub depth: f64,
    pub margin: f64,
    pub rib_thickness: f64,
    pub rows: usize,
    pub cols: usize,
}

/// Build the `rows * cols` pocket solids for a lightening window cutout grid.
pub fn build_lightening_window_tools(
    frame: &Frame,
    cfg: &LighteningWindowParams,
) -> R<Vec<Shape>> {
    if cfg.width <= 0.0 || cfg.height <= 0.0 || cfg.depth <= 0.0 {
        return Err("lightening_window width, height, and depth must be positive".into());
    }
    if cfg.margin < 0.0 || cfg.rib_thickness < MIN_PRINT_WALL {
        return Err(format!(
            "lightening_window rib_thickness must be at least {MIN_PRINT_WALL} mm"
        ));
    }
    if cfg.rows == 0 || cfg.cols == 0 {
        return Err("lightening_window rows and cols must be at least 1".into());
    }

    let inner_w = cfg.width - 2.0 * cfg.margin;
    let inner_h = cfg.height - 2.0 * cfg.margin;
    let cell_w = (inner_w - (cfg.cols - 1) as f64 * cfg.rib_thickness) / cfg.cols as f64;
    let cell_h = (inner_h - (cfg.rows - 1) as f64 * cfg.rib_thickness) / cfg.rows as f64;
    if cell_w < 1.0 || cell_h < 1.0 {
        return Err(
            "lightening_window cells are smaller than 1 mm; reduce margin, rib_thickness, or grid count"
                .into(),
        );
    }

    let corner_r = (cell_w.min(cell_h) * 0.15).clamp(0.0, 3.0);
    let over = 0.05;
    let start_frame = Frame {
        origin: add(frame.origin, scale(frame.n, over)),
        ..*frame
    };
    let occ_f = occ_frame(&start_frame);
    let cut_vec = scale(frame.n, -(cfg.depth + over));
    let mut tools: Vec<Shape> = Vec::with_capacity(cfg.rows * cfg.cols);

    for r in 0..cfg.rows {
        let cy = -inner_h * 0.5 + cell_h * 0.5 + r as f64 * (cell_h + cfg.rib_thickness);
        for c in 0..cfg.cols {
            let cx = -inner_w * 0.5 + cell_w * 0.5 + c as f64 * (cell_w + cfg.rib_thickness);
            let segs = rounded_rect_segments(cx, cy, cell_w, cell_h, corner_r);
            let face = occ(Profile::new(occ_f).with_loop(segs).face())?;
            tools.push(occ(face.extrude(cut_vec))?.shape);
        }
    }

    Ok(tools)
}

/// Engineering specification for a standard timing belt profile.
#[derive(Debug, Clone, Copy)]
pub struct BeltProfileSpec {
    pub id: &'static str,
    pub pitch_mm: f64,
    /// Pitch line differential (distance from pulley OD to belt pitch line, mm).
    pub pld_mm: f64,
    pub tooth_depth_mm: f64,
    pub curvilinear: bool,
}

/// Look up standard pitch, pitch-line differential, and tooth depth for a belt profile.
pub fn belt_profile_spec(profile: &str) -> R<BeltProfileSpec> {
    match profile.to_ascii_lowercase().as_str() {
        "gt2" | "2gt" => Ok(BeltProfileSpec {
            id: "gt2",
            pitch_mm: 2.0,
            pld_mm: 0.254,
            tooth_depth_mm: 0.76,
            curvilinear: true,
        }),
        "htd3m" | "3m" => Ok(BeltProfileSpec {
            id: "htd3m",
            pitch_mm: 3.0,
            pld_mm: 0.381,
            tooth_depth_mm: 1.14,
            curvilinear: true,
        }),
        "htd5m" | "5m" => Ok(BeltProfileSpec {
            id: "htd5m",
            pitch_mm: 5.0,
            pld_mm: 0.5715,
            tooth_depth_mm: 1.93,
            curvilinear: true,
        }),
        "t2_5" | "t2.5" => Ok(BeltProfileSpec {
            id: "t2_5",
            pitch_mm: 2.5,
            pld_mm: 0.30,
            tooth_depth_mm: 0.70,
            curvilinear: false,
        }),
        "mxl" => Ok(BeltProfileSpec {
            id: "mxl",
            pitch_mm: 2.032,
            pld_mm: 0.254,
            tooth_depth_mm: 0.51,
            curvilinear: false,
        }),
        other => Err(format!(
            "unknown belt pulley profile `{other}` (expected gt2, htd3m, htd5m, t2_5, or mxl)"
        )),
    }
}

/// Parameters for a toothed timing pulley.
#[derive(Debug, Clone, Copy)]
pub struct BeltPulleyParams<'a> {
    pub profile: &'a str,
    pub teeth: usize,
    pub belt_width: f64,
    pub bore_diameter: f64,
    pub hub_diameter: f64,
    pub hub_height: f64,
    pub flanges: bool,
    pub flange_thickness: f64,
}

/// Computed timing pulley dimensions stored in feature metadata and checked in tests.
#[derive(Debug, Clone, Serialize)]
pub struct BeltPulleyInfo {
    pub profile: String,
    pub teeth: usize,
    pub pitch_mm: f64,
    pub pitch_diameter_mm: f64,
    pub outside_diameter_mm: f64,
    pub root_diameter_mm: f64,
    pub flange_diameter_mm: Option<f64>,
    pub total_height_mm: f64,
}

/// Build a parametric toothed timing pulley solid with accurate pitch diameter
/// `D_p = teeth * pitch / pi`, toothed rim, center bore, optional hub, and
/// optional retention flanges.
pub fn build_belt_pulley(
    frame: &Frame,
    cfg: &BeltPulleyParams<'_>,
) -> R<(Shape, BeltPulleyInfo)> {
    let spec = belt_profile_spec(cfg.profile)?;
    if cfg.teeth < 8 || cfg.teeth > 200 {
        return Err("belt_pulley teeth must be between 8 and 200".into());
    }
    if cfg.belt_width < 1.0 {
        return Err("belt_pulley belt_width must be at least 1.0 mm".into());
    }
    if cfg.bore_diameter < 0.0 {
        return Err("belt_pulley bore_diameter must be non-negative".into());
    }
    if cfg.flanges && cfg.flange_thickness < MIN_PRINT_WALL {
        return Err(format!(
            "belt_pulley flange_thickness must be at least {MIN_PRINT_WALL} mm"
        ));
    }

    let pitch_d = cfg.teeth as f64 * spec.pitch_mm / PI;
    let outer_d = pitch_d - 2.0 * spec.pld_mm;
    let root_d = outer_d - 2.0 * spec.tooth_depth_mm;
    if root_d <= cfg.bore_diameter + 1.0 {
        return Err(format!(
            "belt_pulley root diameter ({root_d:.2} mm) is too small for bore diameter ({:.2} mm); increase teeth or reduce bore",
            cfg.bore_diameter
        ));
    }

    let r_o = outer_d * 0.5;
    let r_r = root_d * 0.5;
    let r_mid = 0.5 * (r_o + r_r);
    let belt_h = cfg.belt_width + 1.0; // standard 1 mm axial running clearance
    let fl_t = if cfg.flanges { cfg.flange_thickness } else { 0.0 };
    let fl_d = outer_d + 2.0 * (spec.pitch_mm * 0.9).clamp(1.5, 4.0);
    let has_hub = cfg.hub_height > 0.2 && cfg.hub_diameter > cfg.bore_diameter + 1.0;

    // Build closed star-shaped toothed perimeter with strictly increasing angle.
    let dtheta = TAU / cfg.teeth as f64;
    let mut poly: Vec<[f64; 2]> = Vec::with_capacity(cfg.teeth * 8);
    for i in 0..cfg.teeth {
        let a0 = i as f64 * dtheta;
        let pts: &[(f64, f64)] = if spec.curvilinear {
            // Smooth curvilinear tooth crest and rounded root groove (GT2 / HTD).
            &[
                (r_o, 0.04),
                (r_o, 0.34),
                (r_mid, 0.44),
                (r_r + spec.tooth_depth_mm * 0.12, 0.54),
                (r_r, 0.68),
                (r_r + spec.tooth_depth_mm * 0.12, 0.82),
                (r_mid, 0.92),
            ]
        } else {
            // Trapezoidal timing profile (T2.5 / MXL).
            &[
                (r_o, 0.04),
                (r_o, 0.38),
                (r_r, 0.50),
                (r_r, 0.86),
            ]
        };
        for &(rad, frac) in pts {
            let a = a0 + frac * dtheta;
            poly.push([rad * a.cos(), rad * a.sin()]);
        }
    }

    let z_frame = |z: f64| {
        gc_occt::Frame::with_x(add(frame.origin, scale(frame.n, z)), frame.n, frame.x)
    };
    let overlap = 0.02;
    let rim_z0 = if cfg.flanges { fl_t - overlap } else { 0.0 };
    let rim_h = if cfg.flanges {
        belt_h + 2.0 * overlap
    } else {
        belt_h
    };
    let rim_face = occ(Profile::new(z_frame(rim_z0)).with_polygon(&poly).face())?;
    let mut pulley = occ(rim_face.extrude(scale(frame.n, rim_h)))?.shape;

    let mut additions: Vec<Shape> = Vec::new();
    let mut top_z = belt_h;
    if cfg.flanges {
        additions.push(occ(Shape::cylinder(fl_d * 0.5, fl_t, Some(&z_frame(0.0))))?);
        additions.push(occ(Shape::cylinder(
            fl_d * 0.5,
            fl_t,
            Some(&z_frame(fl_t + belt_h)),
        ))?);
        top_z = 2.0 * fl_t + belt_h;
    }
    if has_hub {
        additions.push(occ(Shape::cylinder(
            cfg.hub_diameter * 0.5,
            cfg.hub_height + overlap,
            Some(&z_frame(top_z - overlap)),
        ))?);
        top_z += cfg.hub_height;
    }

    let opts = BooleanOptions::default();
    if !additions.is_empty() {
        pulley = occ(pulley.boolean(BooleanOp::Fuse, &additions, &opts))?.shape;
    }

    if cfg.bore_diameter > 1e-6 {
        let bore = occ(Shape::cylinder(
            cfg.bore_diameter * 0.5,
            top_z + 0.4,
            Some(&z_frame(-0.2)),
        ))?;
        pulley = occ(pulley.boolean(BooleanOp::Cut, &[bore], &opts))?.shape;
    }

    let info = BeltPulleyInfo {
        profile: spec.id.to_string(),
        teeth: cfg.teeth,
        pitch_mm: spec.pitch_mm,
        pitch_diameter_mm: pitch_d,
        outside_diameter_mm: outer_d,
        root_diameter_mm: root_d,
        flange_diameter_mm: cfg.flanges.then_some(fl_d),
        total_height_mm: top_z,
    };
    Ok((pulley, info))
}

// ============================================================================
// Regen integration
// ============================================================================

impl Regen {
    /// Dispatch any of the 8 3D-printing and mechanical features.
    pub fn print_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        match f.kind.as_str() {
            "snap_fit" => self.snap_fit_feature(f, p),
            "lip_groove" => self.lip_groove_feature(f, p),
            "print_hinge" => self.print_hinge_feature(f, p),
            "vent_grill" => self.vent_grill_feature(f, p),
            "split_with_pins" => self.split_with_pins_feature(f, p),
            "screw_boss" => self.screw_boss_feature(f, p),
            "lightening_window" => self.lightening_window_feature(f, p),
            "belt_pulley" => self.belt_pulley_feature(f, p),
            other => Err(format!("unknown print feature `{other}`")),
        }
    }

    fn resolve_planar_face(&self, face_ref: &str) -> R<(usize, u32, Shape, Frame)> {
        let face_name = match parse_ref(face_ref) {
            Ref::Face(name) => name,
            _ => return Err(format!("`{face_ref}` is not a planar face reference")),
        };
        let (bi, fi) = self
            .find_face(face_name)
            .ok_or_else(|| format!("face `{face_name}` no longer exists"))?;
        let faces = occ(self.bodies[bi].shape.faces())?;
        let fd = faces
            .get(fi as usize)
            .ok_or_else(|| format!("face `{face_name}` no longer exists"))?;
        if fd.surface != SurfaceType::Plane {
            return Err(format!("face `{face_name}` must be planar"));
        }
        let n = fd.normal.ok_or("face has no planar normal")?;
        let shape = occ(self.bodies[bi].shape.face(fi))?;
        Ok((bi, fi, shape, Frame::from_normal(fd.centroid, n)))
    }

    fn snap_fit_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let op = match p.choice("operation") {
            "new" => "new",
            _ => "add",
        };
        let mut scope: Vec<String> = Vec::new();
        let base_frame = if let Some(target_ref) = p.refs("target").first() {
            match parse_ref(target_ref) {
                Ref::Face(name) => {
                    let (bi, _, _, fr) = self.resolve_planar_face(target_ref)?;
                    let _ = name;
                    scope.push(format!("body:{}", self.bodies[bi].id));
                    fr
                }
                Ref::Body(bid) => {
                    let bi = self
                        .body_index(bid)
                        .ok_or_else(|| format!("body `{bid}` no longer exists"))?;
                    scope.push(format!("body:{bid}"));
                    let bb = occ(self.bodies[bi].shape.bounding_box())?
                        .ok_or("target body has no geometry")?;
                    let c = bb.center();
                    Frame {
                        origin: [c[0], c[1], bb.max[2]],
                        ..Frame::TOP
                    }
                }
                _ => self.plane_frame(target_ref)?,
            }
        } else {
            Frame::TOP
        };

        let ox = p.length("x").map_err(perr)?;
        let oy = p.length("y").map_err(perr)?;
        let oz = p.length("z").map_err(perr)?;
        let angle = p.angle("angle").map_err(perr)?.to_radians();
        let mut frame = rotate_frame_in_plane(&base_frame, angle);
        frame.origin = frame_pt(&base_frame, ox, oy, oz);

        let clearance = p.length("clearance").map_err(perr)?;
        let cfg = SnapFitParams {
            length: p.length("length").map_err(perr)?,
            width: p.length("width").map_err(perr)?,
            thickness: p.length("thickness").map_err(perr)?,
            hook_overhang: p.length("hook_overhang").map_err(perr)?,
            hook_height: p.length("hook_height").map_err(perr)?,
            lead_in_angle_deg: p.angle("lead_in_angle").map_err(perr)?,
            base_embed: if op == "add" && !self.bodies.is_empty() {
                0.05
            } else {
                0.0
            },
        };
        let shape = build_snap_fit(&frame, &cfg)?;
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({
                "snap_fit": {
                    "length_mm": cfg.length,
                    "width_mm": cfg.width,
                    "thickness_mm": cfg.thickness,
                    "hook_overhang_mm": cfg.hook_overhang,
                    "mating_slot_width_mm": cfg.width + 2.0 * clearance,
                    "mating_slot_thickness_mm": cfg.thickness + 2.0 * clearance,
                }
            }),
        );
        let names = indexed_names(&shape, fid, "snap_fit");
        self.apply_op(fid, op, shape, names, &scope)?;
        Ok(None)
    }

    fn lip_groove_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let face_ref = Self::first_ref(p, "face")?;
        let (bi, _, face_shape, frame) = self.resolve_planar_face(face_ref)?;
        let mode = match p.choice("mode") {
            "groove" => "groove",
            _ => "lip",
        };
        let width = p.length("width").map_err(perr)?;
        let height = p.length("height").map_err(perr)?;
        let clearance = p.length("clearance").map_err(perr)?;
        let inset = p.length("inset").map_err(perr)?;

        let (tool, op) =
            build_lip_groove_tool(&face_shape, &frame, mode, width, height, clearance, inset)?;
        let names = indexed_names(&tool, fid, mode);
        let scope = vec![format!("body:{}", self.bodies[bi].id)];
        self.apply_op(fid, op, tool, names, &scope)?;
        Ok(None)
    }

    fn print_hinge_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let frame = match p.refs("plane").first() {
            Some(r) => self.plane_frame(r)?,
            None => Frame::TOP,
        };
        let cfg = PrintHingeParams {
            length: p.length("length").map_err(perr)?,
            outer_diameter: p.length("outer_diameter").map_err(perr)?,
            pin_diameter: p.length("pin_diameter").map_err(perr)?,
            knuckles: p.count("knuckles").map_err(perr)?,
            clearance: p.length("clearance").map_err(perr)?,
            leaf_width: p.length("leaf_width").map_err(perr)?,
            leaf_thickness: p.length("leaf_thickness").map_err(perr)?,
        };
        let (leaf_a, leaf_b) = build_print_hinge(&frame, &cfg)?;
        let names_a = indexed_names(&leaf_a, fid, "hinge_a");
        let names_b = indexed_names(&leaf_b, fid, "hinge_b");
        self.push_new(&format!("{fid}.a"), "Hinge A", leaf_a, names_a, BodyKind::Solid)?;
        self.push_new(&format!("{fid}.b"), "Hinge B", leaf_b, names_b, BodyKind::Solid)?;
        Ok(None)
    }

    fn vent_grill_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let face_ref = Self::first_ref(p, "face")?;
        let (bi, _, _, frame) = self.resolve_planar_face(face_ref)?;
        let pattern = p.choice("pattern");
        let width = p.length("width").map_err(perr)?;
        let height = p.length("height").map_err(perr)?;
        let opening_size = p.length("opening_size").map_err(perr)?;
        let bar_width = p.length("bar_width").map_err(perr)?;
        let depth = p.length("depth").map_err(perr)?;

        let tools = build_vent_grill_tools(
            &frame,
            pattern,
            width,
            height,
            opening_size,
            bar_width,
            depth,
        )?;
        self.cut_tools_from_body(fid, bi, &tools, "vent")?;
        Ok(None)
    }

    fn split_with_pins_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let body_ref = Self::first_ref(p, "body")?;
        let bid = match parse_ref(body_ref) {
            Ref::Body(b) => b.to_string(),
            _ => return Err(format!("`{body_ref}` is not a body reference")),
        };
        let bi = self
            .body_index(&bid)
            .ok_or_else(|| format!("body `{bid}` no longer exists"))?;

        let offset = p.length("offset").map_err(perr)?;
        let mut plane = if let Some(pr) = p.refs("plane").first() {
            self.plane_frame(pr)?
        } else {
            let bb = occ(self.bodies[bi].shape.bounding_box())?
                .ok_or("target body has no geometry")?;
            let center = bb.center();
            let normal = match p.choice("axis") {
                "y" => [0.0, 1.0, 0.0],
                "z" => [0.0, 0.0, 1.0],
                _ => [1.0, 0.0, 0.0],
            };
            Frame::from_normal(center, normal)
        };
        plane.origin = add(plane.origin, scale(plane.n, offset));

        let joint = p.choice("joint");
        let cfg = SplitWithPinsParams {
            pin_count: p.count("pin_count").map_err(perr)?,
            pin_diameter: p.length("pin_diameter").map_err(perr)?,
            pin_height: p.length("pin_height").map_err(perr)?,
            clearance: p.length("clearance").map_err(perr)?,
        };

        let (side_a, side_b) = build_split_with_pins(&self.bodies[bi].shape, &plane, joint, &cfg)?;
        let old = self.bodies.remove(bi);
        let faces_a = indexed_names(&side_a, fid, "half_a");
        let faces_b = indexed_names(&side_b, fid, "half_b");
        self.bodies.insert(
            bi,
            Body {
                id: old.id.clone(),
                name: format!("{} (Half A)", old.name),
                shape: side_a,
                faces: faces_a,
                kind: old.kind,
                sheet: None,
                color: old.color,
                pre: None,
            },
        );
        self.bodies.insert(
            bi + 1,
            Body {
                id: format!("{}.{fid}", old.id),
                name: format!("{} (Half B)", old.name),
                shape: side_b,
                faces: faces_b,
                kind: old.kind,
                sheet: None,
                color: old.color,
                pre: None,
            },
        );
        Ok(None)
    }

    fn screw_boss_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let op = match p.choice("operation") {
            "new" => "new",
            _ => "add",
        };
        let mut scope: Vec<String> = Vec::new();
        let base_frame = if let Some(face_ref) = p.refs("face").first() {
            let (bi, _, _, fr) = self.resolve_planar_face(face_ref)?;
            scope.push(format!("body:{}", self.bodies[bi].id));
            fr
        } else {
            Frame::TOP
        };
        let ox = p.length("x").map_err(perr)?;
        let oy = p.length("y").map_err(perr)?;
        let frame = Frame {
            origin: frame_pt(&base_frame, ox, oy, 0.0),
            ..base_frame
        };
        let gussets_f = p.scalar("gussets").map_err(perr)?;
        if gussets_f < 0.0 || gussets_f.fract().abs() > 1e-9 || gussets_f > 32.0 {
            return Err("screw_boss gussets must be a whole number between 0 and 32".into());
        }
        let attached = op == "add" && !self.bodies.is_empty();
        let cfg = ScrewBossParams {
            outer_diameter: p.length("outer_diameter").map_err(perr)?,
            hole_diameter: p.length("hole_diameter").map_err(perr)?,
            height: p.length("height").map_err(perr)?,
            gussets: gussets_f as usize,
            gusset_thickness: p.length("gusset_thickness").map_err(perr)?,
            gusset_length: p.length("gusset_length").map_err(perr)?,
            chamfer: p.length("chamfer").map_err(perr)?,
            base_embed: if attached { 0.05 } else { 0.0 },
            through_bore: !attached,
        };
        let shape = build_screw_boss(&frame, &cfg)?;
        let names = indexed_names(&shape, fid, "boss");
        self.apply_op(fid, op, shape, names, &scope)?;
        Ok(None)
    }

    fn lightening_window_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let face_ref = Self::first_ref(p, "face")?;
        let (bi, _, _, frame) = self.resolve_planar_face(face_ref)?;
        let cfg = LighteningWindowParams {
            width: p.length("width").map_err(perr)?,
            height: p.length("height").map_err(perr)?,
            depth: p.length("depth").map_err(perr)?,
            margin: p.length("margin").map_err(perr)?,
            rib_thickness: p.length("rib_thickness").map_err(perr)?,
            rows: p.count("rows").map_err(perr)?,
            cols: p.count("cols").map_err(perr)?,
        };
        let tools = build_lightening_window_tools(&frame, &cfg)?;
        self.cut_tools_from_body(fid, bi, &tools, "window")?;
        Ok(None)
    }

    fn belt_pulley_feature(&mut self, f: &Feature, p: &Params<'_>) -> R<Option<String>> {
        let fid = f.id.as_str();
        let frame = match p.refs("plane").first() {
            Some(r) => self.plane_frame(r)?,
            None => Frame::TOP,
        };
        let cfg = BeltPulleyParams {
            profile: p.choice("profile"),
            teeth: p.count("teeth").map_err(perr)?,
            belt_width: p.length("belt_width").map_err(perr)?,
            bore_diameter: p.length("bore_diameter").map_err(perr)?,
            hub_diameter: p.length("hub_diameter").map_err(perr)?,
            hub_height: p.length("hub_height").map_err(perr)?,
            flanges: p.bool("flanges"),
            flange_thickness: p.length("flange_thickness").map_err(perr)?,
        };
        let (shape, info) = build_belt_pulley(&frame, &cfg)?;
        self.feature_data.insert(
            fid.to_string(),
            serde_json::json!({ "belt_pulley": info }),
        );
        let names = indexed_names(&shape, fid, "pulley");
        let op = match p.choice("operation") {
            "add" => "add",
            _ => "new",
        };
        self.apply_op(fid, op, shape, names, &[])?;
        Ok(None)
    }

    /// Cut a batch of disjoint tool solids from `self.bodies[bi]` in one OCCT boolean pass.
    fn cut_tools_from_body(
        &mut self,
        fid: &str,
        bi: usize,
        tools: &[Shape],
        tag: &str,
    ) -> R<()> {
        let opts = BooleanOptions::default();
        let res = occ(self.bodies[bi].shape.boolean(BooleanOp::Cut, tools, &opts))?;
        let mut in_faces: Vec<&[String]> = vec![&self.bodies[bi].faces];
        let empty: &[String] = &[];
        for _ in tools {
            in_faces.push(empty);
        }
        let names = propagate(&res, &in_faces, &[], fid, tag);
        let (shape, names, aliases) = super::merge::unify_named(&res.shape, &names, fid)?;
        self.r6.aliases.extend(aliases);
        self.bodies[bi].shape = shape;
        self.bodies[bi].faces = names;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn top_face_of(shape: &Shape) -> (Shape, Frame) {
        let faces = shape.faces().unwrap();
        let top = faces
            .iter()
            .find(|f| f.surface == SurfaceType::Plane && f.normal.is_some_and(|n| n[2] > 0.99))
            .expect("box should have a +Z top face");
        let fshape = shape.face(top.index).unwrap();
        (fshape, Frame::from_normal(top.centroid, top.normal.unwrap()))
    }

    fn assert_valid_solid(shape: &Shape, label: &str) {
        assert!(!shape.is_null(), "{label}: shape is null");
        assert!(shape.is_valid().unwrap(), "{label}: shape is invalid B-Rep");
        let v = shape.mass_properties().unwrap().volume;
        assert!(v > 0.0, "{label}: volume should be > 0, got {v}");
        let bb = shape.bounding_box().unwrap().expect("bbox must exist");
        let sz = bb.size();
        assert!(
            sz[0] > 0.0 && sz[1] > 0.0 && sz[2] > 0.0,
            "{label}: degenerate bbox {sz:?}"
        );
    }

    #[test]
    fn snap_fit_standalone_and_fused() {
        let cfg = SnapFitParams {
            length: 12.0,
            width: 6.0,
            thickness: 2.0,
            hook_overhang: 1.5,
            hook_height: 2.5,
            lead_in_angle_deg: 30.0,
            base_embed: 0.0,
        };
        let hook = build_snap_fit(&Frame::TOP, &cfg).unwrap();
        assert_valid_solid(&hook, "snap_fit standalone");
        let bb = hook.bounding_box().unwrap().unwrap();
        assert!((bb.size()[0] - 3.5).abs() < 0.05, "x size: {}", bb.size()[0]);
        assert!((bb.size()[1] - 6.0).abs() < 0.05, "y size: {}", bb.size()[1]);
        assert!((bb.size()[2] - 12.0).abs() < 0.05, "z size: {}", bb.size()[2]);

        // Fuse onto a base plate.
        let plate = Shape::cuboid([-10.0, -10.0, -4.0], [20.0, 20.0, 4.0]).unwrap();
        let hook_add = build_snap_fit(&Frame::TOP, &SnapFitParams { base_embed: 0.05, ..cfg }).unwrap();
        let fused = plate.fuse(&[hook_add]).unwrap().shape;
        assert_valid_solid(&fused, "snap_fit fused");
        assert!(fused.mass_properties().unwrap().volume > plate.mass_properties().unwrap().volume);
    }

    #[test]
    fn lip_and_groove_on_box_and_rim() {
        let base = Shape::cuboid([0.0, 0.0, 0.0], [40.0, 30.0, 10.0]).unwrap();
        let base_vol = base.mass_properties().unwrap().volume;
        let (top_face, top_frame) = top_face_of(&base);

        let (lip, op_lip) =
            build_lip_groove_tool(&top_face, &top_frame, "lip", 1.6, 2.0, 0.25, 0.0).unwrap();
        assert_eq!(op_lip, "add");
        assert_valid_solid(&lip, "lip tool");
        let with_lip = base.fuse(&[lip]).unwrap().shape;
        assert_valid_solid(&with_lip, "box with lip");
        assert!(with_lip.mass_properties().unwrap().volume > base_vol);
        assert!(
            (with_lip.bounding_box().unwrap().unwrap().max[2] - 12.0).abs() < 0.05,
            "lip should raise top Z by 2 mm"
        );

        let (groove, op_gr) =
            build_lip_groove_tool(&top_face, &top_frame, "groove", 1.6, 2.0, 0.25, 0.0).unwrap();
        assert_eq!(op_gr, "remove");
        assert_valid_solid(&groove, "groove tool");
        let with_groove = base.cut(&[groove]).unwrap().shape;
        assert_valid_solid(&with_groove, "box with groove");
        assert!(with_groove.mass_properties().unwrap().volume < base_vol);
    }

    #[test]
    fn print_hinge_produces_two_cleared_leaves_with_captive_pin() {
        let cfg = PrintHingeParams {
            length: 30.0,
            outer_diameter: 8.0,
            pin_diameter: 4.0,
            knuckles: 5,
            clearance: 0.35,
            leaf_width: 10.0,
            leaf_thickness: 3.0,
        };
        let (a, b) = build_print_hinge(&Frame::TOP, &cfg).unwrap();
        assert_valid_solid(&a, "print_hinge leaf A");
        assert_valid_solid(&b, "print_hinge leaf B");
        assert_eq!(a.count(TopoKind::Solid), 1, "leaf A must be one connected solid");
        assert_eq!(b.count(TopoKind::Solid), 1, "leaf B must be one connected solid");

        // Verify zero geometric overlap between leaf A and leaf B (printable clearance!).
        let overlap = a.common(std::slice::from_ref(&b)).unwrap().shape;
        let overlap_vol = overlap.mass_properties().map(|m| m.volume).unwrap_or(0.0);
        assert!(
            overlap_vol < 1e-4,
            "print-in-place hinge leaves must not intersect (overlap volume = {overlap_vol})"
        );
        let bb_a = a.bounding_box().unwrap().unwrap();
        assert!((bb_a.size()[0] - 30.0).abs() < 0.05);
    }

    #[test]
    fn vent_grill_all_three_patterns_cut_plate() {
        let plate = Shape::cuboid([-30.0, -20.0, 0.0], [60.0, 40.0, 4.0]).unwrap();
        let orig_vol = plate.mass_properties().unwrap().volume;
        let (_, top_frame) = top_face_of(&plate);

        for pattern in ["slots", "hex", "circles"] {
            let tools =
                build_vent_grill_tools(&top_frame, pattern, 40.0, 25.0, 3.0, 1.8, 5.0).unwrap();
            assert!(!tools.is_empty(), "{pattern} should produce vent cutouts");
            let cut = plate
                .boolean(BooleanOp::Cut, &tools, &BooleanOptions::default())
                .unwrap()
                .shape;
            assert_valid_solid(&cut, &format!("vent_grill {pattern}"));
            let vol = cut.mass_properties().unwrap().volume;
            assert!(
                vol < orig_vol * 0.95,
                "{pattern} should remove significant volume: {vol} vs {orig_vol}"
            );
        }
    }

    #[test]
    fn split_with_pins_and_dovetail_produce_two_valid_halves() {
        let block = Shape::cuboid([-30.0, -20.0, 0.0], [60.0, 40.0, 20.0]).unwrap();
        let orig_vol = block.mass_properties().unwrap().volume;
        let split_plane = Frame::from_normal([0.0, 0.0, 10.0], [1.0, 0.0, 0.0]);
        let cfg = SplitWithPinsParams {
            pin_count: 2,
            pin_diameter: 5.0,
            pin_height: 6.0,
            clearance: 0.25,
        };

        for joint in ["pins", "dovetail"] {
            let (a, b) = build_split_with_pins(&block, &split_plane, joint, &cfg).unwrap();
            assert_valid_solid(&a, &format!("split_with_pins {joint} half A"));
            assert_valid_solid(&b, &format!("split_with_pins {joint} half B"));
            let va = a.mass_properties().unwrap().volume;
            let vb = b.mass_properties().unwrap().volume;
            // Side A gained pins/keys, side B lost slightly larger sockets.
            assert!(va > orig_vol * 0.5, "{joint}: half A should include protruding pins/keys");
            assert!(vb < orig_vol * 0.5, "{joint}: half B should have recessed sockets");
            // Halves must not intersect (clearance gap!).
            let overlap = a.common(std::slice::from_ref(&b)).unwrap().shape;
            let ov = overlap.mass_properties().map(|m| m.volume).unwrap_or(0.0);
            assert!(
                ov < 1e-3,
                "{joint}: halves should fit with clearance without overlapping (ov = {ov})"
            );
        }
    }

    #[test]
    fn screw_boss_with_gussets_and_chamfer() {
        let cfg = ScrewBossParams {
            outer_diameter: 8.0,
            hole_diameter: 3.2,
            height: 10.0,
            gussets: 4,
            gusset_thickness: 1.5,
            gusset_length: 5.0,
            chamfer: 0.5,
            base_embed: 0.0,
            through_bore: true,
        };
        let boss = build_screw_boss(&Frame::TOP, &cfg).unwrap();
        assert_valid_solid(&boss, "screw_boss standalone");
        let bb = boss.bounding_box().unwrap().unwrap();
        // Outer diameter 8 + 2 * 5 mm gusset length = 18 mm span.
        assert!((bb.size()[0] - 18.0).abs() < 0.1, "x span: {}", bb.size()[0]);
        assert!((bb.size()[2] - 10.0).abs() < 0.05, "z height: {}", bb.size()[2]);

        // Also test attached onto a plate.
        let plate = Shape::cuboid([-15.0, -15.0, -3.0], [30.0, 30.0, 3.0]).unwrap();
        let boss_on = build_screw_boss(
            &Frame::TOP,
            &ScrewBossParams {
                base_embed: 0.05,
                through_bore: false,
                ..cfg
            },
        )
        .unwrap();
        let fused = plate.fuse(&[boss_on]).unwrap().shape;
        assert_valid_solid(&fused, "screw_boss fused");
    }

    #[test]
    fn lightening_window_recessed_and_through() {
        let plate = Shape::cuboid([-30.0, -25.0, 0.0], [60.0, 50.0, 10.0]).unwrap();
        let orig_vol = plate.mass_properties().unwrap().volume;
        let (_, top_frame) = top_face_of(&plate);

        let cfg = LighteningWindowParams {
            width: 40.0,
            height: 30.0,
            depth: 5.0,
            margin: 3.0,
            rib_thickness: 2.0,
            rows: 2,
            cols: 2,
        };
        let tools = build_lightening_window_tools(&top_frame, &cfg).unwrap();
        assert_eq!(tools.len(), 4);
        let pocketed = plate
            .boolean(BooleanOp::Cut, &tools, &BooleanOptions::default())
            .unwrap()
            .shape;
        assert_valid_solid(&pocketed, "lightening_window recessed");
        let vol = pocketed.mass_properties().unwrap().volume;
        assert!(vol < orig_vol - 2000.0 && vol > orig_vol * 0.5);
    }

    #[test]
    fn belt_pulley_exact_pitch_diameter_across_profiles() {
        for (profile, pitch, teeth) in [
            ("gt2", 2.0, 20usize),
            ("htd3m", 3.0, 16usize),
            ("htd5m", 5.0, 14usize),
            ("t2_5", 2.5, 20usize),
            ("mxl", 2.032, 24usize),
        ] {
            let cfg = BeltPulleyParams {
                profile,
                teeth,
                belt_width: 6.0,
                bore_diameter: 5.0,
                hub_diameter: 12.0,
                hub_height: 6.0,
                flanges: true,
                flange_thickness: 1.2,
            };
            let (pulley, info) = build_belt_pulley(&Frame::TOP, &cfg).unwrap();
            assert_valid_solid(&pulley, &format!("belt_pulley {profile}"));
            let expected_dp = teeth as f64 * pitch / PI;
            assert!(
                (info.pitch_diameter_mm - expected_dp).abs() < 1e-9,
                "{profile}: pitch diameter mismatch {} vs {expected_dp}",
                info.pitch_diameter_mm
            );
            let bb = pulley.bounding_box().unwrap().unwrap();
            let fl_d = info.flange_diameter_mm.unwrap();
            assert!(
                (bb.size()[0] - fl_d).abs() < 0.05,
                "{profile}: flange diameter bbox {} vs {fl_d}",
                bb.size()[0]
            );
            // Total height = 2 * 1.2 (flanges) + (6.0 + 1.0) (belt zone) + 6.0 (hub) = 15.4 mm.
            assert!(
                (bb.size()[2] - 15.4).abs() < 0.05,
                "{profile}: height bbox {} vs 15.4",
                bb.size()[2]
            );
        }
    }
}
