//! Native `.dwg` engineering drawing exporter from [`DisplayList`].
//!
//! Two backends:
//! 1. Optional native fast path: if LibreDWG's `dxf2dwg` CLI is present on `PATH`
//!    (native targets only), converts [`crate::dxf::to_dxf`] into a DWG file and
//!    validates its DWG version header.
//! 2. Deterministic pure-Rust AutoCAD R11/R12 (`AC1009`) binary `.dwg` serializer
//!    ([`write_dwg_r12`]), working everywhere including `wasm32` with zero external
//!    dependencies.

use crate::display::{DisplayList, Item, LineStyle};
use crate::dxf::LAYERS;
use crate::geom::P2;

/// AutoCAD R11/R12 DWG binary version header (`"AC1009"`).
pub const DWG_R12_MAGIC: &[u8; 6] = b"AC1009";

/// Recognized AutoCAD DWG binary header version tags (R11/R12 through AutoCAD 2018+).
const KNOWN_DWG_MAGICS: &[&[u8; 6]] = &[
    b"AC1009", // R11 / R12
    b"AC1012", // R13
    b"AC1014", // R14
    b"AC1015", // 2000
    b"AC1018", // 2004
    b"AC1021", // 2007
    b"AC1024", // 2010
    b"AC1027", // 2013
    b"AC1032", // 2018+
];

/// R11/R12 entity type opcodes.
const ENT_LINE: u8 = 1;
const ENT_CIRCLE: u8 = 3;
const ENT_TEXT: u8 = 7;
const ENT_ARC: u8 = 8;
const ENT_SOLID: u8 = 11;

/// R11/R12 binary EOF sentinel (16 bytes).
const DWG_R12_EOF_SENTINEL: [u8; 16] = [
    0x95, 0xA0, 0x4E, 0x28, 0x99, 0x82, 0x1A, 0xE5, 0x5E, 0x41, 0xE0, 0x5F, 0x9D, 0x3A, 0x4D,
    0x00,
];

/// Returns `true` if `bytes` begins with a recognized AutoCAD `.dwg` version header.
pub fn is_valid_dwg_header(bytes: &[u8]) -> bool {
    if bytes.len() < 6 {
        return false;
    }
    let magic = &bytes[0..6];
    KNOWN_DWG_MAGICS.iter().any(|m| m.as_slice() == magic)
}

/// Export a [`DisplayList`] as a binary `.dwg` file.
///
/// On native targets, uses system `dxf2dwg` (LibreDWG) when available; otherwise
/// falls back to the deterministic pure-Rust AutoCAD R11/R12 (`AC1009`) serializer
/// [`write_dwg_r12`].
pub fn write_dwg(list: &DisplayList) -> Vec<u8> {
    #[cfg(not(target_arch = "wasm32"))]
    {
        if let Some(bytes) = try_system_dxf2dwg(list) {
            return bytes;
        }
    }
    write_dwg_r12(list)
}

#[cfg(not(target_arch = "wasm32"))]
fn try_system_dxf2dwg(list: &DisplayList) -> Option<Vec<u8>> {
    use std::process::Command;
    use std::sync::atomic::{AtomicU64, Ordering};

    static SEQ: AtomicU64 = AtomicU64::new(0);
    let id = SEQ.fetch_add(1, Ordering::Relaxed);
    let pid = std::process::id();
    let dir = std::env::temp_dir().join(format!("gc_dwg_{pid}_{id}"));
    std::fs::create_dir_all(&dir).ok()?;
    let dxf_path = dir.join("drawing.dxf");
    let dwg_path = dir.join("drawing.dwg");

    let dxf_text = crate::dxf::to_dxf(list);
    if std::fs::write(&dxf_path, dxf_text).is_err() {
        let _ = std::fs::remove_dir_all(&dir);
        return None;
    }

    let status = Command::new("dxf2dwg")
        .arg("-y")
        .arg("-o")
        .arg(&dwg_path)
        .arg(&dxf_path)
        .output()
        .ok();

    let result = status
        .filter(|o| o.status.success())
        .and_then(|_| std::fs::read(&dwg_path).ok())
        .filter(|b| is_valid_dwg_header(b) && b.len() > 64);

    let _ = std::fs::remove_dir_all(&dir);
    result
}

/// Deterministic pure-Rust AutoCAD R11/R12 (`AC1009`) binary `.dwg` serializer.
///
/// Layout:
/// - `0x00..0x06`: `"AC1009"` version magic
/// - `0x06..0x14`: R12 header flags & section count metadata
/// - `0x14..0x24`: `[entities_start, entities_end, blocks_start, blocks_end]` (`u32` LE)
/// - `0x24..0x2C`: `[extra_start, extra_end]` (`u32` LE)
/// - `0x2C..0x5E`: 5 table directory descriptors (`BLOCK`, `LAYER`, `STYLE`, `LTYPE`, `VIEW`),
///   10 bytes each (`record_size: u16, count: u16, flags: u16, offset: u32`)
/// - `0x5E..0xA0`: Drawing header extents (`$EXTMIN`, `$EXTMAX`, `$LIMMIN`, `$LIMMAX`, `$INSUNITS`)
/// - Entities section (`entities_start..entities_end`), ending with `0x00` sentinel
/// - Tables section (`BLOCK`, `LAYER`, `STYLE`, `LTYPE`, `VIEW`)
/// - Blocks section (`blocks_start..blocks_end`)
/// - 16-byte R12 EOF sentinel
pub fn write_dwg_r12(list: &DisplayList) -> Vec<u8> {
    let bbox = list.bbox().unwrap_or([[0.0, 0.0], [420.0, 297.0]]);

    // 1. Build Entities payload
    let mut entities = Vec::new();
    for item in &list.items {
        write_item_r12(&mut entities, item);
    }
    // End-of-entities marker byte.
    entities.push(0x00);

    // 2. Build Tables payloads
    let block_table: Vec<u8> = Vec::new();
    let layer_table = build_layer_table();
    let style_table = build_style_table();
    let ltype_table = build_ltype_table();
    let view_table: Vec<u8> = Vec::new();

    // 3. Build Blocks payload (empty block section sentinel)
    let blocks_data: Vec<u8> = vec![0x00];

    // 4. Compute section offsets
    const HEADER_SIZE: usize = 0xA0; // 160 bytes
    let entities_start = HEADER_SIZE as u32;
    let entities_end = entities_start + entities.len() as u32;

    let block_tbl_off = entities_end;
    let layer_tbl_off = block_tbl_off + block_table.len() as u32;
    let style_tbl_off = layer_tbl_off + layer_table.len() as u32;
    let ltype_tbl_off = style_tbl_off + style_table.len() as u32;
    let view_tbl_off = ltype_tbl_off + ltype_table.len() as u32;

    let blocks_start = view_tbl_off + view_table.len() as u32;
    let blocks_end = blocks_start + blocks_data.len() as u32;

    // 5. Assemble binary DWG buffer
    let total_est = blocks_end as usize + DWG_R12_EOF_SENTINEL.len();
    let mut out = Vec::with_capacity(total_est);

    // 0x00..0x06: Version magic
    out.extend_from_slice(DWG_R12_MAGIC);
    // 0x06..0x0C: 6 zero bytes
    out.extend_from_slice(&[0u8; 6]);
    // 0x0C..0x14: R12 flags + section count (5 tables) + codepage (30 = ANSI_1252)
    out.push(0x00);
    out.push(0x00);
    out.extend_from_slice(&5u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&30u16.to_le_bytes());

    // 0x14..0x2C: Section bounds
    out.extend_from_slice(&entities_start.to_le_bytes());
    out.extend_from_slice(&entities_end.to_le_bytes());
    out.extend_from_slice(&blocks_start.to_le_bytes());
    out.extend_from_slice(&blocks_end.to_le_bytes());
    out.extend_from_slice(&blocks_end.to_le_bytes()); // extra start
    out.extend_from_slice(&blocks_end.to_le_bytes()); // extra end

    // 0x2C..0x5E: 5 Table directory descriptors (10 bytes each = 50 bytes)
    write_table_dir(&mut out, 38, 0, block_tbl_off); // BLOCK
    write_table_dir(&mut out, 38, LAYERS.len() as u16, layer_tbl_off); // LAYER
    write_table_dir(&mut out, 44, 1, style_tbl_off); // STYLE
    write_table_dir(&mut out, 40, 5, ltype_tbl_off); // LTYPE
    write_table_dir(&mut out, 40, 0, view_tbl_off); // VIEW

    // 0x5E..0xA0: Header extents & drawing units (66 bytes)
    // $EXTMIN (x, y), $EXTMAX (x, y), $LIMMIN (x, y), $LIMMAX (x, y) as f64 (64 bytes) + $INSUNITS (u16 = 4 mm)
    write_f64(&mut out, bbox[0][0]);
    write_f64(&mut out, bbox[0][1]);
    write_f64(&mut out, bbox[1][0]);
    write_f64(&mut out, bbox[1][1]);
    write_f64(&mut out, bbox[0][0]);
    write_f64(&mut out, bbox[0][1]);
    write_f64(&mut out, bbox[1][0]);
    write_f64(&mut out, bbox[1][1]);
    out.extend_from_slice(&4u16.to_le_bytes()); // 4 = millimetres

    debug_assert_eq!(out.len(), HEADER_SIZE);

    // Entities + Tables + Blocks + EOF sentinel
    out.extend_from_slice(&entities);
    out.extend_from_slice(&block_table);
    out.extend_from_slice(&layer_table);
    out.extend_from_slice(&style_table);
    out.extend_from_slice(&ltype_table);
    out.extend_from_slice(&view_table);
    out.extend_from_slice(&blocks_data);
    out.extend_from_slice(&DWG_R12_EOF_SENTINEL);

    out
}

/// Walk the R12 entities section produced by [`write_dwg_r12`] and return the number
/// of valid entity records, or `None` if the buffer is not a valid R12 DWG.
pub fn dwg_entity_count(bytes: &[u8]) -> Option<usize> {
    if bytes.len() < 0xA0 || &bytes[0..6] != DWG_R12_MAGIC {
        return None;
    }
    let start = u32::from_le_bytes(bytes[0x14..0x18].try_into().ok()?) as usize;
    let end = u32::from_le_bytes(bytes[0x18..0x1C].try_into().ok()?) as usize;
    if start < 0xA0 || end > bytes.len() || start >= end {
        return None;
    }
    let mut pos = start;
    let mut count = 0usize;
    while pos < end {
        let kind = bytes[pos];
        if kind == 0x00 {
            return (pos + 1 == end).then_some(count);
        }
        if pos + 4 > end {
            return None;
        }
        let rec_size = u16::from_le_bytes(bytes[pos + 2..pos + 4].try_into().ok()?) as usize;
        if rec_size < 8 || pos + rec_size > end {
            return None;
        }
        pos += rec_size;
        count += 1;
    }
    None
}

fn write_table_dir(buf: &mut Vec<u8>, rec_size: u16, count: u16, offset: u32) {
    buf.extend_from_slice(&rec_size.to_le_bytes());
    buf.extend_from_slice(&count.to_le_bytes());
    buf.extend_from_slice(&0u16.to_le_bytes());
    buf.extend_from_slice(&offset.to_le_bytes());
}

fn write_f64(buf: &mut Vec<u8>, v: f64) {
    let clean = if v.is_finite() { v } else { 0.0 };
    buf.extend_from_slice(&clean.to_le_bytes());
}

fn write_fixed_name(buf: &mut Vec<u8>, name: &str) {
    let mut fixed = [0u8; 32];
    let bytes = name.as_bytes();
    let n = bytes.len().min(31);
    fixed[..n].copy_from_slice(&bytes[..n]);
    buf.extend_from_slice(&fixed);
}

fn ltype_index(name: &str) -> u16 {
    match name {
        "CONTINUOUS" => 0,
        "HIDDEN" => 1,
        "DASHED" => 2,
        "CENTER" => 3,
        "PHANTOM" => 4,
        _ => 0,
    }
}

fn layer_index(style: LineStyle) -> u16 {
    let target = style.layer();
    LAYERS
        .iter()
        .position(|(name, _, _)| *name == target)
        .unwrap_or(0) as u16
}

fn build_layer_table() -> Vec<u8> {
    let mut out = Vec::with_capacity(LAYERS.len() * 38);
    for (name, color, lt) in LAYERS {
        out.push(0x00); // flag
        write_fixed_name(&mut out, name); // 32 bytes
        out.push(0x01); // used
        out.extend_from_slice(&(*color as i16).to_le_bytes()); // 2 bytes
        out.extend_from_slice(&ltype_index(lt).to_le_bytes()); // 2 bytes
    }
    out
}

fn build_style_table() -> Vec<u8> {
    let mut out = Vec::with_capacity(44);
    out.push(0x00); // flag
    write_fixed_name(&mut out, "STANDARD"); // 32 bytes
    out.push(0x01); // used
    out.extend_from_slice(&0u16.to_le_bytes()); // flags
    write_f64(&mut out, 3.5); // fixed height hint (8 bytes) -> total 44
    out
}

fn build_ltype_table() -> Vec<u8> {
    let names = ["CONTINUOUS", "HIDDEN", "DASHED", "CENTER", "PHANTOM"];
    let mut out = Vec::with_capacity(names.len() * 40);
    for (idx, name) in names.iter().enumerate() {
        out.push(0x00); // flag
        write_fixed_name(&mut out, name); // 32 bytes
        out.push(0x01); // used
        out.extend_from_slice(&(idx as u16).to_le_bytes()); // 2 bytes
        out.extend_from_slice(&0u32.to_le_bytes()); // pattern ref (4 bytes) -> total 40
    }
    out
}

/// Write a single R11/R12 binary entity record:
/// `[kind: u8, opt1: u8, size: u16, layer: u16, opt2: u16, payload...]`
fn write_entity_record(buf: &mut Vec<u8>, kind: u8, style: LineStyle, payload: &[u8]) {
    let rec_size = (8 + payload.len()) as u16;
    buf.push(kind);
    buf.push(0x00); // opt1
    buf.extend_from_slice(&rec_size.to_le_bytes());
    buf.extend_from_slice(&layer_index(style).to_le_bytes());
    buf.extend_from_slice(&0u16.to_le_bytes()); // opt2
    buf.extend_from_slice(payload);
}

fn write_line_r12(buf: &mut Vec<u8>, a: P2, b: P2, style: LineStyle) {
    let mut p = Vec::with_capacity(48);
    write_f64(&mut p, a[0]);
    write_f64(&mut p, a[1]);
    write_f64(&mut p, 0.0);
    write_f64(&mut p, b[0]);
    write_f64(&mut p, b[1]);
    write_f64(&mut p, 0.0);
    write_entity_record(buf, ENT_LINE, style, &p);
}

fn encode_dwg_text(s: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '⌀' => out.extend_from_slice(b"%%c"),
            '°' => out.extend_from_slice(b"%%d"),
            '±' => out.extend_from_slice(b"%%p"),
            '−' => out.push(b'-'),
            c if (' '..='~').contains(&c) => out.push(c as u8),
            c => {
                let esc = format!("\\U+{:04X}", c as u32);
                out.extend_from_slice(esc.as_bytes());
            }
        }
    }
    out
}

fn write_item_r12(buf: &mut Vec<u8>, item: &Item) {
    match item {
        Item::Image { .. } => {}
        Item::Line { a, b, style } => {
            write_line_r12(buf, *a, *b, *style);
        }
        Item::Polyline { pts, closed, style } => {
            if pts.len() < 2 {
                return;
            }
            for w in pts.windows(2) {
                write_line_r12(buf, w[0], w[1], *style);
            }
            if *closed && pts.len() >= 3 {
                write_line_r12(buf, *pts.last().unwrap(), pts[0], *style);
            }
        }
        Item::Circle {
            center,
            radius,
            style,
        } => {
            let mut p = Vec::with_capacity(32);
            write_f64(&mut p, center[0]);
            write_f64(&mut p, center[1]);
            write_f64(&mut p, 0.0);
            write_f64(&mut p, *radius);
            write_entity_record(buf, ENT_CIRCLE, *style, &p);
        }
        Item::Arc {
            center,
            radius,
            start,
            end,
            style,
        } => {
            let mut p = Vec::with_capacity(48);
            write_f64(&mut p, center[0]);
            write_f64(&mut p, center[1]);
            write_f64(&mut p, 0.0);
            write_f64(&mut p, *radius);
            write_f64(&mut p, start.rem_euclid(360.0).to_radians());
            write_f64(&mut p, end.rem_euclid(360.0).to_radians());
            write_entity_record(buf, ENT_ARC, *style, &p);
        }
        Item::Text {
            pos,
            height,
            rotation,
            anchor,
            text,
            style,
        } => {
            let encoded = encode_dwg_text(text);
            let text_len = encoded.len().min(u16::MAX as usize - 64);
            let mut p = Vec::with_capacity(36 + text_len);
            write_f64(&mut p, pos[0]);
            write_f64(&mut p, pos[1]);
            write_f64(&mut p, *height);
            write_f64(&mut p, rotation.rem_euclid(360.0).to_radians());
            p.push(anchor.h());
            p.push(anchor.v());
            p.extend_from_slice(&(text_len as u16).to_le_bytes());
            p.extend_from_slice(&encoded[..text_len]);
            write_entity_record(buf, ENT_TEXT, *style, &p);
        }
        Item::FilledPolygon { pts, style } => {
            for k in 1..pts.len().saturating_sub(1) {
                let (a, b, c) = (pts[0], pts[k], pts[k + 1]);
                let mut p = Vec::with_capacity(64);
                for pt in [a, b, c, c] {
                    write_f64(&mut p, pt[0]);
                    write_f64(&mut p, pt[1]);
                }
                write_entity_record(buf, ENT_SOLID, *style, &p);
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::display::Anchor;

    fn sample_display_list() -> DisplayList {
        let mut dl = DisplayList::default();
        dl.push(Item::Line {
            a: [0.0, 0.0],
            b: [100.0, 0.0],
            style: LineStyle::Visible,
        });
        dl.push(Item::Polyline {
            pts: vec![[0.0, 0.0], [100.0, 0.0], [100.0, 50.0], [0.0, 50.0]],
            closed: true,
            style: LineStyle::Border,
        });
        dl.push(Item::Circle {
            center: [50.0, 25.0],
            radius: 10.0,
            style: LineStyle::Visible,
        });
        dl.push(Item::Arc {
            center: [25.0, 25.0],
            radius: 8.0,
            start: 0.0,
            end: 90.0,
            style: LineStyle::Center,
        });
        dl.push(Item::Text {
            pos: [50.0, 42.0],
            height: 3.5,
            rotation: 0.0,
            anchor: Anchor::MiddleCenter,
            text: "⌀20 ±0.1".into(),
            style: LineStyle::Text,
        });
        dl.push(Item::FilledPolygon {
            pts: vec![[0.0, 0.0], [3.0, 1.0], [3.0, -1.0]],
            style: LineStyle::Dimension,
        });
        dl
    }

    #[test]
    fn r12_dwg_has_valid_header_entities_and_determinism() {
        let dl = sample_display_list();
        let a = write_dwg_r12(&dl);
        let b = write_dwg_r12(&dl);
        assert_eq!(a, b, "R12 DWG serialization must be byte-for-byte deterministic");
        assert!(is_valid_dwg_header(&a));
        assert_eq!(&a[0..6], b"AC1009");
        assert!(a.ends_with(&DWG_R12_EOF_SENTINEL));

        // 1 Line + 4 Polyline edges + 1 Circle + 1 Arc + 1 Text + 1 Solid = 9 entities.
        assert_eq!(dwg_entity_count(&a), Some(9));
    }

    #[test]
    fn write_dwg_produces_valid_dwg() {
        let dl = sample_display_list();
        let bytes = write_dwg(&dl);
        assert!(is_valid_dwg_header(&bytes));
        assert!(bytes.len() > 160);
    }

    #[test]
    fn header_validator_rejects_non_dwg() {
        assert!(!is_valid_dwg_header(b""));
        assert!(!is_valid_dwg_header(b"0\nSECTION\n"));
        assert!(is_valid_dwg_header(b"AC1009\0\0\0\0"));
        assert!(is_valid_dwg_header(b"AC1032\0\0\0\0"));
    }
}
