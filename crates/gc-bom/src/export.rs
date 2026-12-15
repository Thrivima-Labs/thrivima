//! BOM export: CSV (RFC 4180), JSON and XLSX (native only, feature `xlsx`).

use crate::{fmt_num, Bom, BomView, PropValue};
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct CsvOptions {
    /// Prefix a UTF-8 byte-order mark (helps Excel detect the encoding).
    #[serde(default)]
    pub utf8_bom: bool,
    /// Append a totals row.
    #[serde(default = "yes")]
    pub totals: bool,
    /// Indent names by level in the structured view.
    #[serde(default)]
    pub indent: bool,
}

fn yes() -> bool {
    true
}

impl Default for CsvOptions {
    fn default() -> Self {
        CsvOptions {
            utf8_bom: false,
            totals: true,
            indent: false,
        }
    }
}

/// RFC 4180 field quoting: quote when the field holds a comma, quote, CR or LF.
pub fn csv_field(s: &str) -> String {
    if s.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn row(out: &mut String, fields: impl Iterator<Item = String>) {
    let v: Vec<String> = fields.map(|f| csv_field(&f)).collect();
    out.push_str(&v.join(","));
    out.push_str("\r\n");
}

/// Column index whose text is indented in the structured view.
fn name_column(bom: &Bom) -> Option<usize> {
    bom.columns.iter().position(|c| c.key == "name")
}

/// Totals row: "Total" in the first non-total column, sums under numeric columns.
fn totals_row(bom: &Bom) -> Vec<Option<f64>> {
    bom.columns
        .iter()
        .map(|c| bom.totals.get(&c.key).copied())
        .collect()
}

pub fn to_csv(bom: &Bom, opts: &CsvOptions) -> String {
    let mut out = String::new();
    if opts.utf8_bom {
        out.push('\u{feff}');
    }
    row(&mut out, bom.columns.iter().map(|c| c.label.clone()));
    let indent_col = (opts.indent && bom.view == BomView::Structured)
        .then(|| name_column(bom))
        .flatten();
    for l in &bom.lines {
        row(
            &mut out,
            l.cells.iter().enumerate().map(|(i, c)| {
                let s = c.as_ref().map(PropValue::display).unwrap_or_default();
                if Some(i) == indent_col {
                    format!("{}{s}", "  ".repeat(l.level))
                } else {
                    s
                }
            }),
        );
    }
    if opts.totals && !bom.totals.is_empty() {
        let t = totals_row(bom);
        let label_at = t.iter().position(|v| v.is_none()).unwrap_or(0);
        row(
            &mut out,
            t.iter().enumerate().map(|(i, v)| match v {
                Some(x) => fmt_num(*x),
                None if i == label_at => "Total".into(),
                None => String::new(),
            }),
        );
    }
    out
}

pub fn to_json(bom: &Bom) -> String {
    serde_json::to_string(bom).unwrap_or_default()
}

/// XLSX workbook bytes (one sheet, bold header and totals, indented names).
#[cfg(all(feature = "xlsx", not(target_arch = "wasm32")))]
pub fn to_xlsx(bom: &Bom) -> Result<Vec<u8>, crate::BomError> {
    use rust_xlsxwriter::{Format, Workbook};
    let err = |e: rust_xlsxwriter::XlsxError| crate::BomError::Xlsx(e.to_string());
    let mut wb = Workbook::new();
    let ws = wb.add_worksheet();
    ws.set_name("BOM").map_err(err)?;
    let bold = Format::new().set_bold();
    for (c, h) in bom.columns.iter().enumerate() {
        ws.write_string_with_format(0, c as u16, &h.label, &bold)
            .map_err(err)?;
    }
    let indent_col = (bom.view == BomView::Structured)
        .then(|| name_column(bom))
        .flatten();
    for (r, l) in bom.lines.iter().enumerate() {
        let row = (r + 1) as u32;
        for (c, cell) in l.cells.iter().enumerate() {
            let col = c as u16;
            match cell {
                None => {}
                Some(PropValue::Number(v)) => {
                    ws.write_number(row, col, *v).map_err(err)?;
                }
                Some(PropValue::Bool(b)) => {
                    ws.write_boolean(row, col, *b).map_err(err)?;
                }
                Some(PropValue::Text(t)) if Some(c) == indent_col && l.level > 0 => {
                    let f = Format::new().set_indent(l.level.min(15) as u8);
                    ws.write_string_with_format(row, col, t, &f).map_err(err)?;
                }
                Some(PropValue::Text(t)) => {
                    ws.write_string(row, col, t).map_err(err)?;
                }
            }
        }
    }
    if !bom.totals.is_empty() {
        let row = (bom.lines.len() + 1) as u32;
        let t = totals_row(bom);
        let label_at = t.iter().position(|v| v.is_none()).unwrap_or(0);
        for (c, v) in t.iter().enumerate() {
            match v {
                Some(x) => {
                    ws.write_number_with_format(row, c as u16, *x, &bold)
                        .map_err(err)?;
                }
                None if c == label_at => {
                    ws.write_string_with_format(row, c as u16, "Total", &bold)
                        .map_err(err)?;
                }
                None => {}
            }
        }
    }
    ws.autofit();
    wb.save_to_buffer().map_err(err)
}
