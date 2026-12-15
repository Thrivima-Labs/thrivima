//! Sheet furniture: border with grid zones (ISO 5457 / ASME Y14.1), title
//! block (ISO 7200-like or ASME-like), projection symbol (ISO 5456-2) and
//! revision table.

use super::draw::*;
use super::Ctx;
use crate::display::{Anchor, DisplayList, LineStyle};
use crate::format::{scale_label, substitute_fields};
use crate::geom::{Bbox, P2};
use crate::model::*;

/// Margins (left, bottom, right, top). ISO sheets keep a 20 mm filing margin.
pub fn margins(sheet: &Sheet) -> [f64; 4] {
    match sheet.size {
        SheetSize::A4 | SheetSize::A3 | SheetSize::A2 | SheetSize::A1 | SheetSize::A0 => {
            [20.0, 10.0, 10.0, 10.0]
        }
        _ => [10.0; 4],
    }
}

/// The drawing frame rectangle.
pub fn drawing_frame_rect(sheet: &Sheet, _standard: Standard) -> Bbox {
    let [w, h] = sheet.size_mm();
    let m = margins(sheet);
    [[m[0], m[1]], [w - m[2], h - m[3]]]
}

const ROW: f64 = 8.0;

fn custom_rows(sheet: &Sheet) -> f64 {
    sheet.title_block.custom.len().div_ceil(2) as f64
}

/// Title block width and height.
pub fn title_block_size(sheet: &Sheet, standard: Standard) -> [f64; 2] {
    match standard {
        Standard::Iso => [180.0, 46.0 + ROW * custom_rows(sheet)],
        Standard::Ansi => [178.0, 46.0 + 14.0 + ROW * custom_rows(sheet)],
    }
}

/// Zone letters skip I and O (they read as 1 and 0).
fn zone_letter(i: usize) -> char {
    const L: &[u8] = b"ABCDEFGHJKLMNPQRSTUVWXYZ";
    L.get(i).map(|c| *c as char).unwrap_or('?')
}

pub fn draw_border(dl: &mut DisplayList, sheet: &Sheet, standard: Standard) {
    let [w, h] = sheet.size_mm();
    let fr = drawing_frame_rect(sheet, standard);
    rect(dl, [0.0, 0.0], [w, h], LineStyle::BorderThin);
    rect(dl, fr[0], fr[1], LineStyle::Border);

    // Grid reference zones, ~50 mm each, even counts.
    let cols = (2.0 * (w / 100.0).round()).max(2.0) as usize;
    let rows = (2.0 * (h / 100.0).round()).max(2.0) as usize;
    let fw = fr[1][0] - fr[0][0];
    let fh = fr[1][1] - fr[0][1];
    let zh = 3.5f64.min(fr[0][1] * 0.6);
    let tick = 5.0f64.min(fr[0][1]);
    for i in 0..cols {
        let x0 = fr[0][0] + fw * i as f64 / cols as f64;
        let x1 = fr[0][0] + fw * (i + 1) as f64 / cols as f64;
        if i > 0 {
            line(
                dl,
                [x0, fr[0][1]],
                [x0, fr[0][1] - tick],
                LineStyle::BorderThin,
            );
            line(
                dl,
                [x0, fr[1][1]],
                [x0, fr[1][1] + tick],
                LineStyle::BorderThin,
            );
        }
        let n = match standard {
            Standard::Iso => i + 1,
            Standard::Ansi => cols - i,
        };
        let cx = (x0 + x1) / 2.0;
        text(
            dl,
            [cx, fr[0][1] - tick / 2.0 - 0.0],
            zh,
            0.0,
            Anchor::MiddleCenter,
            n.to_string(),
        );
        text(
            dl,
            [cx, fr[1][1] + tick / 2.0],
            zh,
            0.0,
            Anchor::MiddleCenter,
            n.to_string(),
        );
    }
    for j in 0..rows {
        // j counts from the top.
        let y1 = fr[1][1] - fh * j as f64 / rows as f64;
        let y0 = fr[1][1] - fh * (j + 1) as f64 / rows as f64;
        if j > 0 {
            line(
                dl,
                [fr[0][0], y1],
                [fr[0][0] - tick, y1],
                LineStyle::BorderThin,
            );
            line(
                dl,
                [fr[1][0], y1],
                [fr[1][0] + tick, y1],
                LineStyle::BorderThin,
            );
        }
        let letter = match standard {
            Standard::Iso => zone_letter(j),
            Standard::Ansi => zone_letter(rows - 1 - j),
        };
        let cy = (y0 + y1) / 2.0;
        text(
            dl,
            [fr[0][0] - tick / 2.0, cy],
            zh,
            0.0,
            Anchor::MiddleCenter,
            letter.to_string(),
        );
        text(
            dl,
            [fr[1][0] + tick / 2.0, cy],
            zh,
            0.0,
            Anchor::MiddleCenter,
            letter.to_string(),
        );
    }
    if standard == Standard::Iso {
        // Centring marks: from the trimmed edge to 5 mm inside the frame.
        let (cx, cy) = (w / 2.0, h / 2.0);
        line(dl, [cx, 0.0], [cx, fr[0][1] + 5.0], LineStyle::Border);
        line(dl, [cx, h], [cx, fr[1][1] - 5.0], LineStyle::Border);
        line(dl, [0.0, cy], [fr[0][0] + 5.0, cy], LineStyle::Border);
        line(dl, [w, cy], [fr[1][0] - 5.0, cy], LineStyle::Border);
    }
}

/// Labelled cell: small caption at the top-left, value below it.
fn cell(dl: &mut DisplayList, at: P2, size: P2, caption: &str, value: &str, vh: f64) {
    rect(
        dl,
        at,
        [at[0] + size[0], at[1] + size[1]],
        LineStyle::BorderThin,
    );
    let avail_w = (size[0] - 2.4).max(2.0);
    let cap_w = crate::font::text_width(caption, 1.8);
    let cap_h = if cap_w > avail_w && cap_w > 1e-6 {
        (1.8 * (avail_w / cap_w)).clamp(1.1, 1.8)
    } else {
        1.8
    };
    text(
        dl,
        [at[0] + 1.0, at[1] + size[1] - 1.0],
        cap_h,
        0.0,
        Anchor::TopLeft,
        caption,
    );
    let avail_h = (size[1] - 3.4).max(1.8);
    let (lines, fit_vh) = fit_text_lines(
        value,
        avail_w,
        avail_h,
        vh,
        if size[1] >= 8.0 { 2 } else { 1 },
    );
    let vh = if lines.len() > 1 {
        fit_vh.min(2.5)
    } else {
        fit_vh
    };
    let step = vh * 1.45;
    let top = at[1] + size[1] - 3.5;
    let base_single = at[1] + (size[1] - 2.8 - vh) / 2.0;
    for (i, l) in lines.iter().enumerate() {
        let y = if lines.len() == 1 {
            base_single
        } else {
            top - vh - step * i as f64
        };
        text(
            dl,
            [at[0] + 1.5, y],
            vh,
            0.0,
            Anchor::BottomLeft,
            l.as_str(),
        );
    }
}

/// ISO 5456-2 projection symbol (truncated cone) centred at `c`; `d` is the
/// large diameter.
pub fn projection_symbol(dl: &mut DisplayList, c: P2, d: f64, projection: Projection) {
    let small = d / 2.0;
    let len = d;
    let gap = d * 0.5;
    let total = d + gap + len;
    let left = c[0] - total / 2.0;
    let (circle_x, trap_x) = match projection {
        // Third angle: the view from the left sits on the left.
        Projection::ThirdAngle => (left + d / 2.0, left + d + gap),
        Projection::FirstAngle => (left + len + gap + d / 2.0, left),
    };
    // Narrow end of the cone on the left.
    poly(
        dl,
        vec![
            [trap_x, c[1] - small / 2.0],
            [trap_x + len, c[1] - d / 2.0],
            [trap_x + len, c[1] + d / 2.0],
            [trap_x, c[1] + small / 2.0],
        ],
        true,
        LineStyle::BorderThin,
    );
    circle(dl, [circle_x, c[1]], d / 2.0, LineStyle::BorderThin);
    circle(dl, [circle_x, c[1]], small / 2.0, LineStyle::BorderThin);
    let ext = d * 0.2;
    line(
        dl,
        [left - ext, c[1]],
        [left + total + ext, c[1]],
        LineStyle::Center,
    );
    line(
        dl,
        [circle_x, c[1] - d / 2.0 - ext],
        [circle_x, c[1] + d / 2.0 + ext],
        LineStyle::Center,
    );
}

fn tb_value(ctx: &Ctx, key: &str, v: &str) -> String {
    if v.is_empty() {
        let alias = match key {
            "title" => "name",
            k => k,
        };
        return ctx
            .props
            .get(key)
            .or_else(|| ctx.props.get(alias))
            .cloned()
            .unwrap_or_default();
    }
    substitute_fields(v, &TitleBlock::default(), ctx.props)
}

pub(crate) fn draw_title_block(
    dl: &mut DisplayList,
    ctx: &Ctx,
    sheet_index: usize,
    sheet_count: usize,
) {
    let sheet = ctx.sheet;
    let standard = ctx.standard();
    let tb = &sheet.title_block;
    let fr = drawing_frame_rect(sheet, standard);
    let [tw, th] = title_block_size(sheet, standard);
    let x0 = fr[1][0] - tw;
    let y0 = fr[0][1];
    let val = |key: &str| tb_value(ctx, key, tb.field(key).unwrap_or_default());
    let sheet_no = if tb.sheet.is_empty() {
        match standard {
            Standard::Iso => format!("{}/{}", sheet_index + 1, sheet_count),
            Standard::Ansi => format!("{} OF {}", sheet_index + 1, sheet_count),
        }
    } else {
        val("sheet")
    };
    let scale = if tb.scale.is_empty() {
        sheet
            .views
            .iter()
            .find(|v| matches!(v.kind, ViewKind::Base { .. }))
            .map(|v| scale_label(v.effective_scale()))
            .unwrap_or_default()
    } else {
        val("scale")
    };
    let units = match ctx.drawing.units {
        Units::Mm => "MILLIMETERS",
        Units::In => "INCHES",
    };
    let h = ctx.h;
    let custom_y = match standard {
        Standard::Iso => {
            let mut y = y0;
            // Identification row.
            let sym_c = [x0 + 15.0, y + 5.0];
            rect(dl, [x0, y], [x0 + 30.0, y + 10.0], LineStyle::BorderThin);
            projection_symbol(dl, sym_c, 6.0, sheet.projection);
            cell(
                dl,
                [x0 + 30.0, y],
                [90.0, 10.0],
                "DOCUMENT / PART NUMBER",
                &val("part_number"),
                h,
            );
            cell(
                dl,
                [x0 + 120.0, y],
                [20.0, 10.0],
                "REV",
                &val("revision"),
                h,
            );
            cell(dl, [x0 + 140.0, y], [40.0, 10.0], "SHEET", &sheet_no, h);
            y += 10.0;
            cell(dl, [x0, y], [60.0, 12.0], "OWNER", &val("company"), h);
            cell(
                dl,
                [x0 + 60.0, y],
                [120.0, 12.0],
                "TITLE",
                &val("title"),
                h * 10.0 / 7.0,
            );
            y += 12.0;
            cell(
                dl,
                [x0, y],
                [45.0, ROW],
                "CREATED BY",
                &val("drawn_by"),
                h * 0.8,
            );
            cell(
                dl,
                [x0 + 45.0, y],
                [45.0, ROW],
                "CHECKED BY",
                &val("checked_by"),
                h * 0.8,
            );
            cell(
                dl,
                [x0 + 90.0, y],
                [45.0, ROW],
                "APPROVED BY",
                &val("approved_by"),
                h * 0.8,
            );
            cell(
                dl,
                [x0 + 135.0, y],
                [45.0, ROW],
                "DATE OF ISSUE",
                &val("date"),
                h * 0.8,
            );
            y += ROW;
            cell(
                dl,
                [x0, y],
                [100.0, ROW],
                "MATERIAL",
                &val("material"),
                h * 0.8,
            );
            cell(
                dl,
                [x0 + 100.0, y],
                [40.0, ROW],
                "MASS",
                &val("mass"),
                h * 0.8,
            );
            cell(dl, [x0 + 140.0, y], [40.0, ROW], "SCALE", &scale, h * 0.8);
            y += ROW;
            let tol = val("general_tolerances");
            cell(
                dl,
                [x0, y],
                [100.0, ROW],
                "GENERAL TOLERANCES",
                &tol,
                h * 0.8,
            );
            cell(
                dl,
                [x0 + 100.0, y],
                [80.0, ROW],
                "SURFACE FINISH",
                &val("finish"),
                h * 0.8,
            );
            y + ROW
        }
        Standard::Ansi => {
            // Left: tolerances, material, finish.
            let tol = val("general_tolerances");
            let spec = format!("DIMENSIONS ARE IN\n{units}\n{tol}");
            cell(
                dl,
                [x0, y0 + 24.0],
                [60.0, 22.0],
                "UNLESS OTHERWISE SPECIFIED:",
                &spec,
                2.5,
            );
            cell(
                dl,
                [x0, y0 + 12.0],
                [60.0, 12.0],
                "MATERIAL",
                &val("material"),
                h * 0.8,
            );
            cell(
                dl,
                [x0, y0],
                [60.0, 12.0],
                "FINISH",
                &val("finish"),
                h * 0.8,
            );
            // Middle: sign-off.
            let rows = [
                ("DRAWN", val("drawn_by")),
                ("CHECKED", val("checked_by")),
                ("APPROVED", val("approved_by")),
                ("DATE", val("date")),
            ];
            for (i, (cap, v)) in rows.iter().enumerate() {
                let y = y0 + 46.0 - 11.5 * (i + 1) as f64;
                cell(dl, [x0 + 60.0, y], [40.0, 11.5], cap, v, h * 0.75);
            }
            // Right: identification.
            let xr = x0 + 100.0;
            cell(dl, [xr, y0 + 34.0], [78.0, 12.0], "", &val("company"), h);
            cell(
                dl,
                [xr, y0 + 20.0],
                [78.0, 14.0],
                "TITLE",
                &val("title"),
                h * 10.0 / 7.0,
            );
            cell(
                dl,
                [xr, y0 + 10.0],
                [14.0, 10.0],
                "SIZE",
                sheet.size.name(),
                h,
            );
            cell(
                dl,
                [xr + 14.0, y0 + 10.0],
                [46.0, 10.0],
                "DWG NO",
                &val("part_number"),
                h,
            );
            cell(
                dl,
                [xr + 60.0, y0 + 10.0],
                [18.0, 10.0],
                "REV",
                &val("revision"),
                h,
            );
            cell(dl, [xr, y0], [26.0, 10.0], "SCALE", &scale, h * 0.8);
            cell(
                dl,
                [xr + 26.0, y0],
                [26.0, 10.0],
                "WEIGHT",
                &val("mass"),
                h * 0.8,
            );
            cell(
                dl,
                [xr + 52.0, y0],
                [26.0, 10.0],
                "SHEET",
                &sheet_no,
                h * 0.8,
            );
            // Projection block above.
            let y = y0 + 46.0;
            let caption = match sheet.projection {
                Projection::ThirdAngle => "THIRD ANGLE PROJECTION",
                Projection::FirstAngle => "FIRST ANGLE PROJECTION",
            };
            rect(dl, [x0, y], [x0 + tw, y + 14.0], LineStyle::BorderThin);
            text(dl, [x0 + 1.0, y + 13.0], 1.8, 0.0, Anchor::TopLeft, caption);
            projection_symbol(dl, [x0 + 20.0, y + 6.0], 7.0, sheet.projection);
            y + 14.0
        }
    };
    for (i, (k, v)) in tb.custom.iter().enumerate() {
        let x = x0 + (i % 2) as f64 * tw / 2.0;
        let y = custom_y + (i / 2) as f64 * ROW;
        let value = substitute_fields(v, &TitleBlock::default(), ctx.props);
        cell(
            dl,
            [x, y],
            [tw / 2.0, ROW],
            &k.to_uppercase(),
            &value,
            h * 0.8,
        );
    }
    rect(dl, [x0, y0], [x0 + tw, y0 + th], LineStyle::Border);
}

pub(crate) const REV_WIDTHS: [f64; 4] = [15.0, 70.0, 25.0, 20.0];
const REV_ROW_H: f64 = 6.0;

/// Bounding box `[min, max]` of the sheet's revision table when non-empty.
pub fn revision_table_bbox(sheet: &Sheet, standard: Standard) -> Option<Bbox> {
    if sheet.revision_table.is_empty() {
        return None;
    }
    let fr = drawing_frame_rect(sheet, standard);
    let total_w: f64 = REV_WIDTHS.iter().sum();
    let total_h = REV_ROW_H * (sheet.revision_table.len() + 2) as f64;
    Some([
        [fr[1][0] - total_w, fr[1][1] - total_h],
        [fr[1][0], fr[1][1]],
    ])
}

pub(crate) fn draw_revision_table(dl: &mut DisplayList, ctx: &Ctx) {
    let Some(bb) = revision_table_bbox(ctx.sheet, ctx.standard()) else {
        return;
    };
    let rows = &ctx.sheet.revision_table;
    let total: f64 = REV_WIDTHS.iter().sum();
    let top_left = [bb[0][0], bb[1][1]];
    let rh = REV_ROW_H;
    rect(
        dl,
        [top_left[0], top_left[1] - rh],
        [bb[1][0], top_left[1]],
        LineStyle::Visible,
    );
    text(
        dl,
        [top_left[0] + total / 2.0, top_left[1] - rh / 2.0],
        2.5,
        0.0,
        Anchor::MiddleCenter,
        "REVISIONS",
    );
    let mut cells = vec![vec![
        "REV".to_string(),
        "DESCRIPTION".to_string(),
        "DATE".to_string(),
        "BY".to_string(),
    ]];
    cells.extend(rows.iter().map(|r| {
        vec![
            r.rev.clone(),
            r.description.clone(),
            r.date.clone(),
            r.author.clone(),
        ]
    }));
    table(
        dl,
        [top_left[0], top_left[1] - rh],
        &REV_WIDTHS,
        &cells,
        rh,
        2.5,
    );
}
