//! View placement: projected-view alignment, standard-scale auto layout,
//! automatic overall dimensions, and moving views with their annotations.

use crate::geom::{Bbox, ViewGeometry, P2};
use crate::model::*;
use crate::projection::{orientation_frame, projected_frame, ViewFrame, V3};
use crate::render::frame::{drawing_frame_rect, title_block_size};
use crate::{DrawingError, Result};
use serde::{Deserialize, Serialize};

/// ISO 5455 recommended scales, largest first.
pub const STANDARD_SCALES: &[f64] = &[
    50.0, 20.0, 10.0, 5.0, 2.0, 1.0, 0.5, 0.2, 0.1, 0.05, 0.02, 0.01, 0.005, 0.002, 0.001,
];

/// Sheet gap between views in an auto layout (room for dimensions).
pub const VIEW_GAP: f64 = 25.0;

/// Centre of a view projected from a parent so their facing extents are
/// `gap` apart. Extents are half-sizes in sheet mm.
pub fn projected_position(
    parent_pos: P2,
    parent_half: P2,
    child_half: P2,
    direction: ProjDir,
    gap: f64,
) -> P2 {
    let s = direction.vector();
    [
        parent_pos[0] + s[0] * (parent_half[0] + child_half[0] + gap),
        parent_pos[1] + s[1] * (parent_half[1] + child_half[1] + gap),
    ]
}

/// Keeps an orthographic projected view aligned with its parent: horizontal
/// neighbours share y, vertical neighbours share x. Diagonal (isometric)
/// views move freely.
pub fn snap_projected(parent_pos: P2, direction: ProjDir, desired: P2) -> P2 {
    match direction {
        ProjDir::Left | ProjDir::Right => [desired[0], parent_pos[1]],
        ProjDir::Up | ProjDir::Down => [parent_pos[0], desired[1]],
        _ => desired,
    }
}

/// Where a named standard view goes relative to the front view.
pub fn projected_dir_for(name: &str, projection: Projection) -> Option<ProjDir> {
    let third = projection == Projection::ThirdAngle;
    Some(match (name, third) {
        ("top", true) | ("bottom", false) => ProjDir::Up,
        ("top", false) | ("bottom", true) => ProjDir::Down,
        ("right", true) | ("left", false) => ProjDir::Right,
        ("right", false) | ("left", true) => ProjDir::Left,
        ("iso" | "isometric", true) => ProjDir::UpRight,
        ("iso" | "isometric", false) => ProjDir::DownLeft,
        _ => return None,
    })
}

fn named_orientation(name: &str) -> Option<Orientation> {
    Some(match name {
        "front" => Orientation::Front,
        "back" => Orientation::Back,
        "top" => Orientation::Top,
        "bottom" => Orientation::Bottom,
        "left" => Orientation::Left,
        "right" => Orientation::Right,
        "iso" | "isometric" => Orientation::Isometric,
        "dimetric" => Orientation::Dimetric,
        _ => return None,
    })
}

/// Size (w, h) of a model box seen through `frame`, at scale 1.
pub fn projected_extent(frame: &ViewFrame, bbox: &[V3; 2]) -> P2 {
    let mut lo = [f64::MAX; 2];
    let mut hi = [f64::MIN; 2];
    for i in 0..8 {
        let p = [bbox[i & 1][0], bbox[(i >> 1) & 1][1], bbox[(i >> 2) & 1][2]];
        let q = frame.project(p, [0.0, 0.0, 0.0]);
        for k in 0..2 {
            lo[k] = lo[k].min(q[k]);
            hi[k] = hi[k].max(q[k]);
        }
    }
    [hi[0] - lo[0], hi[1] - lo[1]]
}

/// Region of the sheet available for views: inside the frame, above the
/// title block.
pub fn view_area(sheet: &Sheet, standard: Standard) -> Bbox {
    let frame = drawing_frame_rect(sheet, standard);
    let tb = title_block_size(sheet, standard);
    [[frame[0][0], frame[0][1] + tb[1] + 5.0], frame[1]]
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AutoLayout {
    pub scale: f64,
    /// Ids of the created views, in the order of the requested names.
    pub views: Vec<String>,
}

fn unique_id(sheet: &Sheet, base: &str) -> String {
    if sheet.view(base).is_none() {
        return base.to_string();
    }
    (2..)
        .map(|i| format!("{base}_{i}"))
        .find(|id| sheet.view(id).is_none())
        .unwrap_or_default()
}

/// Places a standard arrangement (e.g. `["front","top","right","iso"]`) of
/// `source`, whose model bounding box is `bbox`, at the largest ISO 5455
/// scale that fits the sheet's view area. The first name (or "front" if
/// present) becomes the base view; "top"/"bottom"/"left"/"right"/"iso" are
/// projected from it per the sheet's first/third-angle convention.
pub fn auto_layout(
    sheet: &mut Sheet,
    standard: Standard,
    source: SourceRef,
    bbox: [V3; 2],
    names: &[String],
) -> Result<AutoLayout> {
    auto_layout_with_base(sheet, standard, source, bbox, names, None)
}

/// The base orientation that shows a part's largest face, as SolidWorks'
/// "best" base view does: look along the bounding box's thinnest
/// axis. A plate sketched on Top is seen face-on, not on edge. Front stays
/// unless another axis is more than 20% thinner than the depth it looks
/// along, so blocky parts keep the familiar Front.
pub fn best_base_orientation(bbox: &[V3; 2]) -> Orientation {
    let e = [0, 1, 2].map(|i| (bbox[1][i] - bbox[0][i]).abs());
    let thin = (0..3).min_by(|a, b| e[*a].total_cmp(&e[*b])).unwrap_or(1);
    if e[1] <= 1.2 * e[thin] {
        Orientation::Front
    } else if thin == 2 {
        Orientation::Top
    } else {
        Orientation::Right
    }
}

/// [`auto_layout`] with the "front" base view looking along `base` instead
/// (the arrangement still unfolds from it: it is the drawing's Front view).
pub fn auto_layout_with_base(
    sheet: &mut Sheet,
    standard: Standard,
    source: SourceRef,
    bbox: [V3; 2],
    names: &[String],
    base: Option<Orientation>,
) -> Result<AutoLayout> {
    let names: Vec<String> = names.iter().map(|n| n.to_ascii_lowercase()).collect();
    let base_name = if names.iter().any(|n| n == "front") {
        "front".to_string()
    } else {
        names
            .first()
            .cloned()
            .ok_or_else(|| DrawingError::Layout("no views requested".into()))?
    };
    let base_orientation = match base {
        Some(o) if base_name == "front" => o,
        _ => named_orientation(&base_name)
            .ok_or_else(|| DrawingError::Layout(format!("unknown view name {base_name}")))?,
    };
    let base_frame = orientation_frame(&base_orientation);

    // Cells of a 3×3 grid (col, row from the top), base in the middle.
    struct Cell {
        name: String,
        dir: Option<ProjDir>,
        col: usize,
        row: usize,
        size: P2,
    }
    let mut cells = vec![Cell {
        name: base_name.clone(),
        dir: None,
        col: 1,
        row: 1,
        size: projected_extent(&base_frame, &bbox),
    }];
    for n in &names {
        if *n == base_name {
            continue;
        }
        let dir = projected_dir_for(n, sheet.projection)
            .ok_or_else(|| DrawingError::Layout(format!("cannot project {n} from {base_name}")))?;
        let v = dir.vector();
        let col = (1.0 + v[0]) as usize;
        let row = (1.0 - v[1]) as usize;
        if cells.iter().any(|c| c.col == col && c.row == row) {
            continue;
        }
        let frame = projected_frame(&base_frame, dir, sheet.projection);
        cells.push(Cell {
            name: n.clone(),
            dir: Some(dir),
            col,
            row,
            size: projected_extent(&frame, &bbox),
        });
    }

    // Pictorial (diagonal) views do not take part in the grid: an isometric
    // view's extent is about the part's diagonal, and as a grid corner it
    // widened a column and a row enough to drop every view a scale (a jug
    // drawn at 1:5 instead of 1:2). They go where there is room afterwards.
    let pictorial = |c: &Cell| c.dir.is_some_and(|d| d.is_diagonal());
    let mut col_w = [0.0f64; 3];
    let mut row_h = [0.0f64; 3];
    for c in cells.iter().filter(|c| !pictorial(c)) {
        col_w[c.col] = col_w[c.col].max(c.size[0]);
        row_h[c.row] = row_h[c.row].max(c.size[1]);
    }
    let occupied_cols: Vec<bool> = (0..3)
        .map(|i| cells.iter().any(|c| !pictorial(c) && c.col == i))
        .collect();
    let occupied_rows: Vec<bool> = (0..3)
        .map(|i| cells.iter().any(|c| !pictorial(c) && c.row == i))
        .collect();
    let count = |v: &[bool]| v.iter().filter(|b| **b).count() as f64;
    let gaps_w = VIEW_GAP * (count(&occupied_cols) - 1.0).max(0.0);
    let gaps_h = VIEW_GAP * (count(&occupied_rows) - 1.0).max(0.0);
    let area = view_area(sheet, standard);
    let avail_w = area[1][0] - area[0][0] - 2.0 * 10.0 - gaps_w;
    let avail_h = area[1][1] - area[0][1] - 2.0 * 10.0 - gaps_h;
    let need_w: f64 = col_w.iter().sum();
    let need_h: f64 = row_h.iter().sum();
    let scale = STANDARD_SCALES
        .iter()
        .copied()
        .find(|s| need_w * s <= avail_w && need_h * s <= avail_h)
        .unwrap_or(*STANDARD_SCALES.last().unwrap_or(&1.0));

    // Column centres left→right, row centres top→bottom.
    let total_w: f64 = col_w.iter().map(|w| w * scale).sum::<f64>() + gaps_w;
    let total_h: f64 = row_h.iter().map(|h| h * scale).sum::<f64>() + gaps_h;
    let cx = (area[0][0] + area[1][0]) / 2.0;
    let cy = (area[0][1] + area[1][1]) / 2.0;
    let mut col_c = [0.0; 3];
    let mut x = cx - total_w / 2.0;
    for i in 0..3 {
        if occupied_cols[i] {
            col_c[i] = x + col_w[i] * scale / 2.0;
            x += col_w[i] * scale + VIEW_GAP;
        }
    }
    let mut row_c = [0.0; 3];
    let mut y = cy + total_h / 2.0;
    for i in 0..3 {
        if occupied_rows[i] {
            row_c[i] = y - row_h[i] * scale / 2.0;
            y -= row_h[i] * scale + VIEW_GAP;
        }
    }

    // Where the orthographic views sit (with room for their dimensions), for
    // placing the pictorial ones in what is left.
    let half_gap = VIEW_GAP / 2.0;
    let placed: Vec<Bbox> = cells
        .iter()
        .filter(|c| !pictorial(c))
        .map(|c| {
            let (x, y) = (col_c[c.col], row_c[c.row]);
            let (w, h) = (
                c.size[0] * scale / 2.0 + half_gap,
                c.size[1] * scale / 2.0 + half_gap,
            );
            [[x - w, y - h], [x + w, y + h]]
        })
        .collect();
    let base_pos = [col_c[1], row_c[1]];
    let frame = drawing_frame_rect(sheet, standard);
    let tb = title_block_size(sheet, standard);

    let base_id = unique_id(sheet, &format!("v_{base_name}"));
    let mut ids = Vec::new();
    let mut taken = placed.clone();
    for c in &cells {
        let (pos, view_scale) = match c.dir {
            Some(dir) if dir.is_diagonal() => {
                let spot = free_spot(frame, tb, &taken, base_pos, dir.vector(), c.size, scale);
                // Nowhere free even at a tenth of the sheet's scale: the lower left, small.
                let (pos, s) = spot.unwrap_or_else(|| {
                    let s = scale / 10.0;
                    (
                        [
                            frame[0][0] + 10.0 + c.size[0] * s / 2.0,
                            frame[0][1] + 10.0 + c.size[1] * s / 2.0,
                        ],
                        s,
                    )
                });
                let (w, h) = (
                    c.size[0] * s / 2.0 + half_gap,
                    c.size[1] * s / 2.0 + half_gap,
                );
                taken.push([[pos[0] - w, pos[1] - h], [pos[0] + w, pos[1] + h]]);
                (pos, s)
            }
            _ => ([col_c[c.col], row_c[c.row]], scale),
        };
        let (id, kind) = match c.dir {
            None => (
                base_id.clone(),
                ViewKind::Base {
                    source: source.clone(),
                    orientation: base_orientation,
                },
            ),
            Some(dir) => (
                unique_id(sheet, &format!("v_{}", c.name)),
                ViewKind::Projected {
                    parent: base_id.clone(),
                    direction: dir,
                },
            ),
        };
        let mut v = View::new(id.clone(), kind, pos, view_scale);
        // Hidden lines help on orthographic views, clutter pictorials.
        v.show_hidden = c.dir.is_none_or(|d| !d.is_diagonal());
        // The pictorial is shaded in the part's colours, as part drawings show it.
        v.shaded = c.dir.is_some_and(|d| d.is_diagonal());
        sheet.views.push(v);
        ids.push(id);
    }
    // The title block's SCALE stays empty: the frame then prints the first
    // base view's scale, so it follows a later rescale. A stored label went
    // stale as soon as a view was rescaled.
    sheet.title_block.scale.clear();
    Ok(AutoLayout { scale, views: ids })
}

/// Where a pictorial view of model extent `size` fits: the largest ISO 5455
/// scale up to `scale` (and no smaller than a tenth of it) at which it fits
/// inside the frame, clear of the title block (bottom right) and of `taken`;
/// among the places it fits, the one nearest the other views on the side
/// `dir` points to from the base view at `base`. The band left of the title
/// block counts as room, unlike in the grid.
fn free_spot(
    frame: Bbox,
    tb: [f64; 2],
    taken: &[Bbox],
    base: P2,
    dir: [f64; 2],
    size: P2,
    scale: f64,
) -> Option<(P2, f64)> {
    const STEP: f64 = 2.5;
    const INSET: f64 = 8.0;
    let title = [
        [frame[1][0] - tb[0] - 5.0, frame[0][1]],
        [frame[1][0], frame[0][1] + tb[1] + 5.0],
    ];
    let overlaps = |a: &Bbox, b: &Bbox| {
        a[0][0] < b[1][0] && b[0][0] < a[1][0] && a[0][1] < b[1][1] && b[0][1] < a[1][1]
    };
    // The other views' outer box: a pictorial view sits close to them.
    let group = taken.iter().fold(None::<Bbox>, |acc, r| {
        Some(match acc {
            None => *r,
            Some(g) => [
                [g[0][0].min(r[0][0]), g[0][1].min(r[0][1])],
                [g[1][0].max(r[1][0]), g[1][1].max(r[1][1])],
            ],
        })
    });
    for s in STANDARD_SCALES
        .iter()
        .copied()
        .filter(|s| *s <= scale * (1.0 + 1e-9) && *s >= scale / 10.0 - 1e-12)
    {
        let (hw, hh) = (size[0] * s / 2.0, size[1] * s / 2.0);
        let (x0, x1) = (frame[0][0] + INSET + hw, frame[1][0] - INSET - hw);
        let (y0, y1) = (frame[0][1] + INSET + hh, frame[1][1] - INSET - hh);
        if x0 > x1 || y0 > y1 {
            continue;
        }
        let mut best: Option<(f64, P2)> = None;
        let mut y = y0;
        while y <= y1 + 1e-9 {
            let mut x = x0;
            while x <= x1 + 1e-9 {
                let r = [[x - hw, y - hh], [x + hw, y + hh]];
                if !overlaps(&r, &title) && !taken.iter().any(|t| overlaps(&r, t)) {
                    // Distance from the other views, plus a penalty for the wrong side of the base view.
                    let d = group.map_or(0.0, |g| {
                        let dx = (g[0][0] - r[1][0]).max(r[0][0] - g[1][0]).max(0.0);
                        let dy = (g[0][1] - r[1][1]).max(r[0][1] - g[1][1]).max(0.0);
                        dx.hypot(dy)
                    });
                    let side = (x - base[0]) * dir[0].signum() + (y - base[1]) * dir[1].signum();
                    let score = d + if side < 0.0 { 1000.0 } else { 0.0 };
                    if best.is_none_or(|(b, _)| score < b) {
                        best = Some((score, [x, y]));
                    }
                }
                x += STEP;
            }
            y += STEP;
        }
        if let Some((_, p)) = best {
            return Some((p, s));
        }
    }
    None
}

/// Automatic dimensions with the default options (see
/// [`crate::autodim::auto_dimension_with`]).
pub fn auto_dimension(view: &View, geom: &ViewGeometry) -> Vec<Annotation> {
    crate::autodim::auto_dimension_with(view, geom, &crate::autodim::AutoDimOptions::default())
}

/// Moves a view and every annotation attached only to it (positions are
/// sheet coordinates). Projected children keep their alignment by moving
/// along the shared axis.
pub fn move_view(sheet: &mut Sheet, view_id: &str, new_pos: P2) -> Result<()> {
    // Keep orthographic projected views aligned with their parent along the shared axis.
    let new_pos = match sheet.view(view_id) {
        Some(v) => match &v.kind {
            ViewKind::Projected { parent, direction } if !direction.is_diagonal() => {
                if let Some(p) = sheet.view(parent) {
                    snap_projected(p.position, *direction, new_pos)
                } else {
                    new_pos
                }
            }
            _ => new_pos,
        },
        None => return Err(DrawingError::ViewNotFound(view_id.into())),
    };
    let v = sheet
        .view_mut(view_id)
        .ok_or_else(|| DrawingError::ViewNotFound(view_id.into()))?;
    let delta = [new_pos[0] - v.position[0], new_pos[1] - v.position[1]];
    v.position = new_pos;
    let shift = |p: &mut P2| {
        p[0] += delta[0];
        p[1] += delta[1];
    };
    for a in &mut sheet.annotations {
        let views = a.views();
        if views.is_empty() || views.iter().any(|v| *v != view_id) {
            continue;
        }
        match a {
            Annotation::Dimension(d) => shift(&mut d.text_position),
            Annotation::Datum(d) => shift(&mut d.position),
            Annotation::DatumTarget(d) => shift(&mut d.position),
            Annotation::SurfaceFinish(s) => shift(&mut s.position),
            Annotation::Balloon(b) => shift(&mut b.position),
            Annotation::HoleCallout(h) => shift(&mut h.position),
            Annotation::Note(n) => {
                shift(&mut n.position);
                if let Some(pts) = &mut n.leader {
                    for p in pts {
                        shift(p);
                    }
                }
            }
            _ => {}
        }
    }
    // Children projected from this view follow along the shared axis.
    let children: Vec<(String, ProjDir)> = sheet
        .views
        .iter()
        .filter_map(|v| match &v.kind {
            ViewKind::Projected { parent, direction } if parent == view_id => {
                Some((v.id.clone(), *direction))
            }
            _ => None,
        })
        .collect();
    for (id, dir) in children {
        if dir.is_diagonal() {
            continue;
        }
        let pos = sheet.view(&id).map(|v| v.position).unwrap_or(new_pos);
        let target = snap_projected(new_pos, dir, pos);
        if target != pos {
            move_view(sheet, &id, target)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn move_view_snaps_orthographic_projected_child_to_parent() {
        let mut sheet = Sheet::new("s1", SheetSize::A3, Projection::ThirdAngle);
        let front = View::new(
            "v_front",
            ViewKind::Base {
                source: SourceRef {
                    tab: "ps1".into(),
                    part: Some("b1".into()),
                    ..SourceRef::default()
                },
                orientation: Orientation::Front,
            },
            [100.0, 120.0],
            1.0,
        );
        let right = View::new(
            "v_right",
            ViewKind::Projected {
                parent: "v_front".into(),
                direction: ProjDir::Right,
            },
            [220.0, 120.0],
            1.0,
        );
        let iso = View::new(
            "v_iso",
            ViewKind::Projected {
                parent: "v_front".into(),
                direction: ProjDir::UpRight,
            },
            [260.0, 200.0],
            1.0,
        );
        sheet.views.extend([front, right, iso]);

        // Moving orthographic Right child off-axis snaps Y back to parent's Y = 120.
        move_view(&mut sheet, "v_right", [250.0, 185.0]).unwrap();
        assert_eq!(sheet.view("v_right").unwrap().position, [250.0, 120.0]);

        // Moving diagonal Isometric child remains unconstrained.
        move_view(&mut sheet, "v_iso", [290.0, 210.0]).unwrap();
        assert_eq!(sheet.view("v_iso").unwrap().position, [290.0, 210.0]);
    }
}
