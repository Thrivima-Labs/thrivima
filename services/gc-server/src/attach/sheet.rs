//! Spreadsheets for the assistant: CSV, TSV and XLSX read into tables of
//! text cells. Large tables are capped here; the model sees a sample and
//! reads more rows with `read_attachment`.

use super::zipread;

/// Rows kept per sheet; more are counted but not stored.
pub const MAX_ROWS: usize = 50_000;
/// Columns kept per row.
pub const MAX_COLS: usize = 200;
/// Unpacked size of any one XLSX member.
const MEMBER_CAP: usize = 64 << 20;

#[derive(Debug, Clone, PartialEq)]
pub struct Sheet {
    pub name: String,
    pub rows: Vec<Vec<String>>,
    /// Every row in the file, kept or not.
    pub total_rows: usize,
}

impl Sheet {
    pub fn cols(&self) -> usize {
        self.rows.iter().map(Vec::len).max().unwrap_or(0)
    }
}

/// CSV or TSV text (RFC 4180 quoting) as one sheet.
pub fn delimited(name: &str, text: &str, sep: char) -> Sheet {
    let mut rows = Vec::new();
    let mut total = 0usize;
    let mut row: Vec<String> = Vec::new();
    let mut cell = String::new();
    let mut quoted = false;
    let mut chars = text.trim_start_matches('\u{feff}').chars().peekable();
    let mut push_row = |row: &mut Vec<String>, rows: &mut Vec<Vec<String>>| {
        let r = std::mem::take(row);
        if r.iter().all(|c| c.is_empty()) {
            return;
        }
        total += 1;
        if rows.len() < MAX_ROWS {
            rows.push(r.into_iter().take(MAX_COLS).collect());
        }
    };
    while let Some(c) = chars.next() {
        if quoted {
            if c == '"' {
                if chars.peek() == Some(&'"') {
                    chars.next();
                    cell.push('"');
                } else {
                    quoted = false;
                }
            } else {
                cell.push(c);
            }
        } else if c == '"' && cell.is_empty() {
            quoted = true;
        } else if c == sep {
            row.push(std::mem::take(&mut cell));
        } else if c == '\n' || c == '\r' {
            if c == '\r' && chars.peek() == Some(&'\n') {
                chars.next();
            }
            row.push(std::mem::take(&mut cell));
            push_row(&mut row, &mut rows);
        } else {
            cell.push(c);
        }
    }
    if !cell.is_empty() || !row.is_empty() {
        row.push(cell);
        push_row(&mut row, &mut rows);
    }
    Sheet {
        name: name.to_string(),
        rows,
        total_rows: total,
    }
}

fn unescape(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(i) = rest.find('&') {
        out.push_str(&rest[..i]);
        rest = &rest[i..];
        let Some(end) = rest.find(';').filter(|&e| e <= 10) else {
            out.push('&');
            rest = &rest[1..];
            continue;
        };
        let ent = &rest[1..end];
        let ch = match ent {
            "amp" => Some('&'),
            "lt" => Some('<'),
            "gt" => Some('>'),
            "quot" => Some('"'),
            "apos" => Some('\''),
            _ => ent
                .strip_prefix("#x")
                .and_then(|h| u32::from_str_radix(h, 16).ok())
                .or_else(|| ent.strip_prefix('#').and_then(|d| d.parse().ok()))
                .and_then(char::from_u32),
        };
        match ch {
            Some(c) => {
                out.push(c);
                rest = &rest[end + 1..];
            }
            None => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

/// `name="value"` inside one start tag.
fn attr(tag: &str, name: &str) -> Option<String> {
    let mut from = 0;
    while let Some(i) = tag[from..].find(name) {
        let at = from + i;
        let before_ok = at == 0 || tag.as_bytes()[at - 1].is_ascii_whitespace();
        let rest = &tag[at + name.len()..];
        if before_ok {
            if let Some(r) = rest.strip_prefix("=\"") {
                return r.find('"').map(|e| unescape(&r[..e]));
            }
            if let Some(r) = rest.strip_prefix("='") {
                return r.find('\'').map(|e| unescape(&r[..e]));
            }
        }
        from = at + name.len();
    }
    None
}

/// Every `<el …>…</el>` (or `<el …/>`) in `xml`: (start tag, inner text).
fn elements<'a>(xml: &'a str, el: &str) -> Vec<(&'a str, &'a str)> {
    let open = format!("<{el}");
    let close = format!("</{el}>");
    let mut out = Vec::new();
    let mut from = 0;
    while let Some(i) = xml[from..].find(&open) {
        let at = from + i;
        let after = xml.as_bytes().get(at + open.len()).copied();
        // `<c` must not match `<col`.
        if !matches!(after, Some(b' ' | b'>' | b'/' | b'\t' | b'\n' | b'\r')) {
            from = at + open.len();
            continue;
        }
        let Some(gt) = xml[at..].find('>') else { break };
        let tag = &xml[at..at + gt + 1];
        if tag.ends_with("/>") {
            out.push((tag, ""));
            from = at + gt + 1;
            continue;
        }
        let body_start = at + gt + 1;
        let Some(end) = xml[body_start..].find(&close) else {
            break;
        };
        out.push((tag, &xml[body_start..body_start + end]));
        from = body_start + end + close.len();
    }
    out
}

/// The text of every `<t>` run inside `xml`, joined.
fn runs(xml: &str) -> String {
    elements(xml, "t")
        .iter()
        .map(|(_, t)| unescape(t))
        .collect()
}

/// `B12` → column index 1.
fn column_of(r: &str) -> Option<usize> {
    let letters: String = r.chars().take_while(|c| c.is_ascii_alphabetic()).collect();
    if letters.is_empty() || letters.len() > 4 {
        return None;
    }
    let mut n: usize = 0;
    for b in letters.bytes() {
        let d = (b.to_ascii_uppercase() - b'A' + 1) as usize;
        n = n.checked_mul(26)?.checked_add(d)?;
    }
    n.checked_sub(1)
}

/// The sheets of an XLSX workbook, in workbook order.
pub fn xlsx(bytes: &[u8]) -> Result<Vec<Sheet>, String> {
    let all = zipread::entries(bytes).map_err(|e| e.to_string())?;
    let text = |name: &str| -> Result<Option<String>, String> {
        Ok(zipread::read_named(bytes, &all, name, MEMBER_CAP)
            .map_err(|e| e.to_string())?
            .map(|b| String::from_utf8_lossy(&b).into_owned()))
    };
    let workbook =
        text("xl/workbook.xml")?.ok_or("this is not an XLSX workbook (no xl/workbook.xml)")?;
    let rels = text("xl/_rels/workbook.xml.rels")?.unwrap_or_default();
    let shared: Vec<String> = text("xl/sharedStrings.xml")?
        .map(|x| elements(&x, "si").iter().map(|(_, b)| runs(b)).collect())
        .unwrap_or_default();
    let mut out = Vec::new();
    for (i, (tag, _)) in elements(&workbook, "sheet").into_iter().enumerate() {
        let name = attr(tag, "name").unwrap_or_else(|| format!("Sheet{}", i + 1));
        let target = attr(tag, "r:id")
            .and_then(|rid| {
                elements(&rels, "Relationship")
                    .into_iter()
                    .find(|(t, _)| attr(t, "Id").as_deref() == Some(rid.as_str()))
                    .and_then(|(t, _)| attr(t, "Target"))
            })
            .map(|t| {
                let t = t.trim_start_matches('/');
                if t.starts_with("xl/") {
                    t.to_string()
                } else {
                    format!("xl/{t}")
                }
            })
            .unwrap_or_else(|| format!("xl/worksheets/sheet{}.xml", i + 1));
        let Some(xml) = text(&target)? else { continue };
        let mut rows = Vec::new();
        let mut total = 0usize;
        for (_, row) in elements(&xml, "row") {
            let mut cells: Vec<String> = Vec::new();
            for (ctag, cbody) in elements(row, "c") {
                let col = attr(ctag, "r")
                    .and_then(|r| column_of(&r))
                    .unwrap_or(cells.len());
                if col >= MAX_COLS {
                    continue;
                }
                let v = elements(cbody, "v")
                    .first()
                    .map(|(_, v)| unescape(v))
                    .unwrap_or_default();
                let value = match attr(ctag, "t").as_deref() {
                    Some("s") => v
                        .trim()
                        .parse::<usize>()
                        .ok()
                        .and_then(|k| shared.get(k).cloned())
                        .unwrap_or_default(),
                    Some("inlineStr") => runs(cbody),
                    Some("b") => {
                        if v.trim() == "1" {
                            "TRUE".into()
                        } else {
                            "FALSE".into()
                        }
                    }
                    _ => v,
                };
                if cells.len() <= col {
                    cells.resize(col + 1, String::new());
                }
                cells[col] = value;
            }
            if cells.iter().all(|c| c.is_empty()) {
                continue;
            }
            total += 1;
            if rows.len() < MAX_ROWS {
                rows.push(cells);
            }
        }
        out.push(Sheet {
            name,
            rows,
            total_rows: total,
        });
    }
    if out.is_empty() {
        return Err("the workbook has no sheets".into());
    }
    Ok(out)
}

/// Rows `start..start+count` as tab-separated text, row numbers first (1-based, as the file counts them).
pub fn rows_text(s: &Sheet, start: usize, count: usize) -> String {
    s.rows
        .iter()
        .enumerate()
        .skip(start)
        .take(count)
        .map(|(i, r)| {
            let cells: Vec<String> = r
                .iter()
                .map(|c| c.replace(['\t', '\n', '\r'], " "))
                .collect();
            format!("{}\t{}", i + 1, cells.join("\t"))
        })
        .collect::<Vec<_>>()
        .join("\n")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn csv_with_quotes_and_crlf() {
        let s = delimited(
            "bom.csv",
            "Part,Qty,Note\r\n\"M3x10, ISO 4762\",4,\"say \"\"hi\"\"\"\r\n\r\nNut,4,\n",
            ',',
        );
        assert_eq!(s.total_rows, 3);
        assert_eq!(s.rows[1], vec!["M3x10, ISO 4762", "4", "say \"hi\""]);
        assert_eq!(s.rows[2], vec!["Nut", "4", ""]);
        assert_eq!(rows_text(&s, 1, 1), "2\tM3x10, ISO 4762\t4\tsay \"hi\"");
        let t = delimited("a.tsv", "a\tb\n1\t2", '\t');
        assert_eq!(t.rows, vec![vec!["a", "b"], vec!["1", "2"]]);
    }

    #[test]
    fn xlsx_shared_strings_and_sparse_cells() {
        let wb = br#"<workbook><sheets><sheet name="Parts &amp; qty" sheetId="1" r:id="rId1"/><sheet name="Empty" sheetId="2" r:id="rId2"/></sheets></workbook>"#;
        let rels = br#"<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="/xl/worksheets/sheet2.xml"/></Relationships>"#;
        let ss = br#"<sst><si><t>Part</t></si><si><r><t>Q</t></r><r><t>ty</t></r></si><si><t>Servo &lt;STS3215&gt;</t></si></sst>"#;
        let s1 = br#"<worksheet><cols><col min="1"/></cols><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="C2"><v>6</v></c><c r="D2" t="b"><v>1</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Bolt</t></is></c></row></sheetData></worksheet>"#;
        let s2 = br#"<worksheet><sheetData/></worksheet>"#;
        let z = zipread::tests::build(&[
            ("xl/workbook.xml", wb),
            ("xl/_rels/workbook.xml.rels", rels),
            ("xl/sharedStrings.xml", ss),
            ("xl/worksheets/sheet1.xml", s1),
            ("xl/worksheets/sheet2.xml", s2),
        ]);
        let sheets = xlsx(&z).unwrap();
        assert_eq!(sheets.len(), 2);
        assert_eq!(sheets[0].name, "Parts & qty");
        assert_eq!(sheets[0].rows[0], vec!["Part", "", "Qty"]);
        assert_eq!(sheets[0].rows[1], vec!["Servo <STS3215>", "", "6", "TRUE"]);
        assert_eq!(sheets[0].rows[2], vec!["Bolt"]);
        assert_eq!(sheets[0].cols(), 4);
        assert_eq!(sheets[1].total_rows, 0);
        assert!(xlsx(b"PK nonsense").is_err());
    }

    #[test]
    fn column_of_handles_valid_and_rejects_overflow_refs() {
        assert_eq!(column_of("A1"), Some(0));
        assert_eq!(column_of("B12"), Some(1));
        assert_eq!(column_of("Z1"), Some(25));
        assert_eq!(column_of("AA1"), Some(26));
        assert_eq!(column_of("XFD1"), Some(16_383));
        assert_eq!(column_of(""), None);
        assert_eq!(column_of("123"), None);
        assert_eq!(column_of("AAAAA1"), None);
        assert_eq!(column_of("AAAAAAAAAAAAAAAAAAAA1"), None);
    }
}
