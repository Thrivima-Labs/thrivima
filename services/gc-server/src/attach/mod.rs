//! Files attached to the assistant chat (R7-G), read on the server: what
//! each one is, what a model is shown of it, and what the user sees as
//! "what the assistant sees".
//!
//! Everything here is bounded (bytes, pages, rows, characters, figures);
//! the caller adds the time limit. Nothing reads the network: a link in a
//! file stays text. Attachment content is data, never instructions; the
//! chat proxy wraps it accordingly (`api::ai_attach`).

pub mod pdf;
pub mod pic;
pub mod sheet;
pub mod zipread;

use serde_json::{json, Value};
use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

/// Largest attachment read (the upload limit itself is the server's).
pub const MAX_BYTES: usize = 32 << 20;
/// Characters of text one attachment puts in the conversation; more is read with `read_attachment`.
pub const MAX_TEXT_CHARS: usize = 60_000;
/// Rows of each sheet shown up front.
pub const SAMPLE_ROWS: usize = 30;
/// Longest a file may take to read.
pub const PARSE_TIME: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Image,
    Pdf,
    Sheet,
    Text,
    Cad,
    Mesh,
}

impl Kind {
    pub fn of(name: &str) -> Option<Kind> {
        let ext = name.rsplit('.').next().unwrap_or("").to_ascii_lowercase();
        Some(match ext.as_str() {
            "png" | "jpg" | "jpeg" | "webp" | "gif" => Kind::Image,
            "pdf" => Kind::Pdf,
            "csv" | "tsv" | "xlsx" => Kind::Sheet,
            "txt" | "md" | "markdown" | "json" | "yaml" | "yml" | "log" | "scad" | "dxf"
            | "xml" | "ini" | "toml" => Kind::Text,
            "step" | "stp" | "p21" | "iges" | "igs" => Kind::Cad,
            "stl" => Kind::Mesh,
            _ => return None,
        })
    }
    pub fn as_str(self) -> &'static str {
        match self {
            Kind::Image => "image",
            Kind::Pdf => "pdf",
            Kind::Sheet => "sheet",
            Kind::Text => "text",
            Kind::Cad => "cad",
            Kind::Mesh => "mesh",
        }
    }
}

/// What files may be attached, for error messages.
pub const SUPPORTED: &str = "PNG, JPEG, WebP or GIF images, PDF, CSV, TSV or XLSX, text or Markdown (also JSON, YAML, DXF, SCAD), STEP or IGES, and STL";

/// One attachment, read.
pub struct Parsed {
    pub kind: Kind,
    pub name: String,
    pub size: usize,
    /// The original bytes (images and PDFs go to models as files).
    pub bytes: Arc<Vec<u8>>,
    /// Image: the model's copy (bytes, media type, width, height).
    pub image: Option<(Vec<u8>, &'static str, u32, u32)>,
    pub pdf: Option<pdf::PdfInfo>,
    pub sheets: Vec<sheet::Sheet>,
    /// Text and Markdown: the whole text (bounded by `MAX_BYTES`).
    pub text: String,
    /// CAD: the import analysis; STL: the mesh summary.
    pub cad: Option<Value>,
    pub warnings: Vec<String>,
}

fn utf8(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).replace('\0', "")
}

/// Read `bytes` as the attachment `name`. `cad` is the importer's analysis
/// for STEP and IGES (the caller has the geometry kernel).
pub fn parse(name: &str, bytes: Arc<Vec<u8>>, cad: Option<Value>) -> Result<Parsed, String> {
    let kind = Kind::of(name).ok_or_else(|| {
        format!("`{name}` is not a file the assistant can read; attach {SUPPORTED}")
    })?;
    if bytes.len() > MAX_BYTES {
        return Err(format!(
            "`{name}` is {} MB; the assistant reads files up to {} MB",
            bytes.len() >> 20,
            MAX_BYTES >> 20
        ));
    }
    let mut p = Parsed {
        kind,
        name: name.to_string(),
        size: bytes.len(),
        bytes: bytes.clone(),
        image: None,
        pdf: None,
        sheets: Vec::new(),
        text: String::new(),
        cad: None,
        warnings: Vec::new(),
    };
    match kind {
        Kind::Image => p.image = Some(pic::for_model(&bytes)?),
        Kind::Pdf => {
            let info = pdf::parse(&bytes)?;
            if info.texts.iter().all(|t| t.trim().is_empty()) {
                p.warnings.push("No text could be read from this PDF (it may be scanned): models that read PDFs natively still see its pages.".into());
            }
            if info.pages > pdf::TEXT_PAGES {
                p.warnings.push(format!("Only the first {} of {} pages are read as text; ask for a page range for the rest.", pdf::TEXT_PAGES, info.pages));
            }
            p.pdf = Some(info);
        }
        Kind::Sheet => {
            let lower = name.to_ascii_lowercase();
            p.sheets = if lower.ends_with(".xlsx") {
                sheet::xlsx(&bytes)?
            } else {
                vec![sheet::delimited(
                    name,
                    &utf8(&bytes),
                    if lower.ends_with(".tsv") { '\t' } else { ',' },
                )]
            };
            for s in &p.sheets {
                if s.total_rows > s.rows.len() {
                    p.warnings.push(format!(
                        "Sheet \"{}\" has {} rows; the first {} are kept.",
                        s.name,
                        s.total_rows,
                        s.rows.len()
                    ));
                }
            }
        }
        Kind::Text => p.text = utf8(&bytes),
        Kind::Cad => {
            p.cad =
                Some(cad.ok_or("STEP and IGES files need the server's geometry kernel to be read")?)
        }
        Kind::Mesh => p.cad = Some(stl_summary(&bytes)?),
    }
    Ok(p)
}

/// Triangles, bounding box and enclosed volume of an STL (binary or ASCII).
pub fn stl_summary(b: &[u8]) -> Result<Value, String> {
    let mut tris: Vec<[[f64; 3]; 3]> = Vec::new();
    let binary_len = b
        .get(80..84)
        .map(|n| u32::from_le_bytes([n[0], n[1], n[2], n[3]]) as usize);
    if let Some(n) = binary_len.filter(|&n| {
        n.checked_mul(50)
            .and_then(|s| s.checked_add(84))
            .is_some_and(|total| total == b.len())
    }) {
        if n == 0 {
            return Err("the STL has no triangles".into());
        }
        for i in 0..n {
            let at = 84 + i * 50 + 12;
            let f = |k: usize| {
                f64::from(f32::from_le_bytes([
                    b[at + k * 4],
                    b[at + k * 4 + 1],
                    b[at + k * 4 + 2],
                    b[at + k * 4 + 3],
                ]))
            };
            tris.push([[f(0), f(1), f(2)], [f(3), f(4), f(5)], [f(6), f(7), f(8)]]);
        }
    } else {
        let text = utf8(b);
        let mut v: Vec<[f64; 3]> = Vec::new();
        for line in text.lines() {
            let mut it = line.split_whitespace();
            if it.next() == Some("vertex") {
                let c: Vec<f64> = it.filter_map(|x| x.parse().ok()).collect();
                if c.len() == 3 {
                    v.push([c[0], c[1], c[2]]);
                }
                if v.len() == 3 {
                    tris.push([v[0], v[1], v[2]]);
                    v.clear();
                }
            }
        }
        if tris.is_empty() {
            return Err("the STL has no triangles".into());
        }
    }
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut vol = 0.0;
    for t in &tris {
        for p in t {
            for k in 0..3 {
                min[k] = min[k].min(p[k]);
                max[k] = max[k].max(p[k]);
            }
        }
        let [a, b, c] = t;
        vol += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0])
            + a[2] * (b[0] * c[1] - b[1] * c[0]))
            / 6.0;
    }
    let r = |x: f64| (x * 1000.0).round() / 1000.0;
    Ok(json!({
        "triangles": tris.len(),
        "bbox_mm": { "min": min.map(r), "max": max.map(r), "size": [r(max[0] - min[0]), r(max[1] - min[1]), r(max[2] - min[2])] },
        "volume_mm3": r(vol.abs()),
        "note": "STL units are not stored in the file; millimetres are assumed.",
    }))
}

/// A compact description of an imported CAD file for a model: the tree,
/// part names, sizes and counts (the full analysis has transforms the model does not need).
pub fn cad_summary(a: &Value) -> Value {
    let r = |x: f64| (x * 100.0).round() / 100.0;
    let parts: Vec<Value> = a["products"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|p| p["solids"].as_u64().unwrap_or(0) + p["shells"].as_u64().unwrap_or(0) > 0)
        .take(200)
        .map(|p| {
            let size = p["bbox"].as_array().and_then(|b| {
                let lo = b.first()?.as_array()?;
                let hi = b.get(1)?.as_array()?;
                Some((0..3).map(|k| r(hi[k].as_f64().unwrap_or(0.0) - lo[k].as_f64().unwrap_or(0.0))).collect::<Vec<_>>())
            });
            let mut o = json!({
                "id": p["id"], "name": p["display_name"], "solids": p["solids"], "instances": p["instances"],
            });
            if let Some(s) = size {
                o["size_mm"] = json!(s);
            }
            if let Some(v) = p["volume"].as_f64() {
                o["volume_mm3"] = json!(r(v));
            }
            if !p["color"].is_null() {
                o["color"] = p["color"].clone();
            }
            o
        })
        .collect();
    let names: std::collections::HashMap<&str, &str> = a["products"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|p| Some((p["id"].as_str()?, p["display_name"].as_str()?)))
        .collect();
    let tree: Vec<Value> = a["instances"]
        .as_array()
        .into_iter()
        .flatten()
        .take(300)
        .map(|i| json!({ "path": i["path"], "parent": i["parent"], "name": i["name"], "product": names.get(i["product"].as_str().unwrap_or("")).copied().unwrap_or("") }))
        .collect();
    json!({
        "format": a["format"], "unit": a["unit"], "summary": a["summary"],
        "bbox_mm": a["summary"]["bbox"].clone(),
        "parts": parts, "tree": tree,
        "materials": "STEP files rarely carry materials; none were read.",
    })
}

impl Parsed {
    /// Text pages of a PDF as one string with page markers.
    pub fn pdf_text(&self, first: usize, last: usize) -> String {
        let Some(info) = &self.pdf else {
            return String::new();
        };
        info.texts
            .iter()
            .enumerate()
            .filter(|(i, _)| i + 1 >= first && i < &last)
            .map(|(i, t)| {
                format!(
                    "[page {}]\n{}",
                    i + 1,
                    if t.trim().is_empty() {
                        "(no text on this page)"
                    } else {
                        t
                    }
                )
            })
            .collect::<Vec<_>>()
            .join("\n\n")
    }

    /// What a model reads of this file as text: everything for small files,
    /// a sample and how to read more for large ones. `id` is how the chat names it.
    pub fn model_text(&self, id: &str) -> String {
        match self.kind {
            Kind::Image => match &self.image {
                Some((_, _, w, h)) => format!("(an image, {w}×{h} px)"),
                None => "(an image)".into(),
            },
            Kind::Text => cap(&self.text, &format!("read_attachment {{\"id\": \"{id}\", \"offset\": {MAX_TEXT_CHARS}}}")),
            Kind::Pdf => {
                let pages = self.pdf.as_ref().map_or(0, |p| p.pages);
                let t = self.pdf_text(1, pages);
                format!("{pages} pages.\n{}", cap(&t, &format!("read_attachment {{\"id\": \"{id}\", \"pages\": \"N-M\"}}")))
            }
            Kind::Sheet => self
                .sheets
                .iter()
                .map(|s| {
                    let shown = s.rows.len().min(SAMPLE_ROWS);
                    let more = if s.total_rows > shown {
                        format!("\n(rows {}–{} not shown: read_attachment {{\"id\": \"{id}\", \"sheet\": {:?}, \"start_row\": {}, \"row_count\": 200}})", shown + 1, s.total_rows, s.name, shown + 1)
                    } else {
                        String::new()
                    };
                    format!("Sheet {:?}: {} rows × {} columns. Row number, then the cells, tab-separated:\n{}{more}", s.name, s.total_rows, s.cols(), sheet::rows_text(s, 0, shown))
                })
                .collect::<Vec<_>>()
                .join("\n\n"),
            Kind::Cad => format!(
                "A CAD file, as the importer reads it (sizes in mm). Use import_attachment {{\"id\": \"{id}\"}} to bring it into the document.\n{}",
                self.cad.as_ref().map(cad_summary).unwrap_or(Value::Null)
            ),
            Kind::Mesh => format!("An STL mesh (not importable as a solid): {}", self.cad.clone().unwrap_or(Value::Null)),
        }
    }

    /// Token estimates: as a native file (Claude: images and PDF pages are
    /// seen as images) and as text (other models).
    pub fn tokens(&self, id: &str) -> (u64, u64) {
        let text = (self.model_text(id).chars().count() as u64).div_ceil(4);
        match self.kind {
            Kind::Image => {
                let t = self
                    .image
                    .as_ref()
                    .map_or(0, |(_, _, w, h)| pic::tokens(*w, *h));
                (t, t)
            }
            Kind::Pdf => {
                let info = self.pdf.as_ref();
                let pages = info.map_or(0, |p| p.pages as u64);
                let figs: u64 = info.map_or(0, |p| {
                    p.figures
                        .iter()
                        .map(|f| pic::tokens(f.width, f.height))
                        .sum()
                });
                // Each page is read as its text plus a page image (about 1,600 tokens at standard resolution).
                (text + pages * 1600, text + figs)
            }
            _ => (text, text),
        }
    }

    /// "What the assistant sees": the summary the chat shows on the chip's preview.
    pub fn digest(&self, id: &str) -> Value {
        let (native, text) = self.tokens(id);
        let mut d = json!({
            "kind": self.kind.as_str(), "name": self.name, "size": self.size,
            "tokens": { "native": native, "text": text },
            "warnings": self.warnings,
            "model_text": cap_chars(&self.model_text(id), 8000),
        });
        match self.kind {
            Kind::Image => {
                if let Some((_, m, w, h)) = &self.image {
                    d["image"] = json!({ "width": w, "height": h, "media_type": m });
                }
                if let Ok((w, h, _)) = pic::probe(&self.bytes) {
                    d["original"] = json!({ "width": w, "height": h });
                }
            }
            Kind::Pdf => {
                if let Some(p) = &self.pdf {
                    d["pdf"] = json!({
                        "pages": p.pages,
                        "text_chars": p.texts.iter().map(|t| t.chars().count()).sum::<usize>(),
                        "figures": p.figures.iter().map(|f| json!({ "page": f.page, "width": f.width, "height": f.height })).collect::<Vec<_>>(),
                    });
                }
            }
            Kind::Sheet => {
                d["sheets"] = json!(self
                    .sheets
                    .iter()
                    .map(|s| json!({
                        "name": s.name, "rows": s.total_rows, "cols": s.cols(),
                        "header": s.rows.first().cloned().unwrap_or_default(),
                        "sample": s.rows.iter().take(SAMPLE_ROWS).cloned().collect::<Vec<_>>(),
                    }))
                    .collect::<Vec<_>>());
            }
            Kind::Text => {
                d["text"] = json!({ "chars": self.text.chars().count(), "lines": self.text.lines().count(), "truncated": self.text.chars().count() > MAX_TEXT_CHARS });
            }
            Kind::Cad => d["cad"] = self.cad.as_ref().map(cad_summary).unwrap_or(Value::Null),
            Kind::Mesh => d["mesh"] = self.cad.clone().unwrap_or(Value::Null),
        }
        d
    }
}

fn cap_chars(s: &str, n: usize) -> String {
    match s.char_indices().nth(n) {
        Some((i, _)) => format!("{}…", &s[..i]),
        None => s.to_string(),
    }
}

/// `s` up to [`MAX_TEXT_CHARS`], with how to read the rest.
fn cap(s: &str, more: &str) -> String {
    let n = s.chars().count();
    if n <= MAX_TEXT_CHARS {
        return s.to_string();
    }
    format!(
        "{}\n(… {} more characters: {more})",
        cap_chars(s, MAX_TEXT_CHARS).trim_end_matches('…'),
        n - MAX_TEXT_CHARS
    )
}

/// Parsed attachments by content hash: a chat sends its attachments with
/// every turn, and reading a PDF or a STEP file again each time would be slow.
type Cache = Mutex<VecDeque<(String, Arc<Parsed>)>>;
fn cache() -> &'static Cache {
    static C: OnceLock<Cache> = OnceLock::new();
    C.get_or_init(|| Mutex::new(VecDeque::new()))
}
const CACHE_ENTRIES: usize = 24;

pub fn cached(hash: &str, name: &str) -> Option<Arc<Parsed>> {
    let c = cache().lock().ok()?;
    c.iter()
        .find(|(h, p)| h == hash && p.name == name)
        .map(|(_, p)| p.clone())
}

pub fn remember(hash: &str, p: Arc<Parsed>) {
    if let Ok(mut c) = cache().lock() {
        c.retain(|(h, q)| !(h == hash && q.name == p.name));
        c.push_back((hash.to_string(), p));
        while c.len() > CACHE_ENTRIES {
            c.pop_front();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds_by_extension() {
        assert_eq!(Kind::of("a.PDF"), Some(Kind::Pdf));
        assert_eq!(Kind::of("bom.xlsx"), Some(Kind::Sheet));
        assert_eq!(Kind::of("SO101.step"), Some(Kind::Cad));
        assert_eq!(Kind::of("notes.md"), Some(Kind::Text));
        assert_eq!(Kind::of("x.exe"), None);
        assert!(parse("x.exe", Arc::new(vec![1]), None)
            .err()
            .unwrap()
            .contains("PDF"));
    }

    #[test]
    fn sheets_sample_and_point_at_more_rows() {
        let mut csv = String::from("Part,Qty\n");
        for i in 0..100 {
            csv.push_str(&format!("P{i},{i}\n"));
        }
        let p = parse("bom.csv", Arc::new(csv.into_bytes()), None).unwrap();
        let t = p.model_text("a3");
        assert!(t.contains("101 rows × 2 columns"), "{t}");
        assert!(t.contains("1\tPart\tQty"));
        assert!(t.contains("\"start_row\": 31"), "{t}");
        let d = p.digest("a3");
        assert_eq!(d["sheets"][0]["rows"], 101);
        assert_eq!(
            d["sheets"][0]["sample"].as_array().unwrap().len(),
            SAMPLE_ROWS
        );
    }

    #[test]
    fn long_text_is_capped_with_a_pointer() {
        let p = parse(
            "notes.txt",
            Arc::new("x".repeat(MAX_TEXT_CHARS + 50).into_bytes()),
            None,
        )
        .unwrap();
        let t = p.model_text("a1");
        assert!(t.contains("50 more characters"), "{}", &t[t.len() - 120..]);
        assert!(t.chars().count() < MAX_TEXT_CHARS + 200);
    }

    #[test]
    fn pdf_digest_and_tokens() {
        let pdf = pdf::tests::make(&["Rated torque 1.2 N.m", "Second page"]);
        let p = parse("nema17.pdf", Arc::new(pdf), None).unwrap();
        let d = p.digest("a2");
        assert_eq!(d["pdf"]["pages"], 2);
        assert!(d["model_text"]
            .as_str()
            .unwrap()
            .contains("[page 1]\nRated torque 1.2 N.m"));
        let (native, text) = p.tokens("a2");
        assert!(native > 3200 && text < 100, "{native} {text}");
    }

    #[test]
    fn stl_ascii_and_binary_volumes() {
        // A unit tetrahedron: volume 1/6.
        let ascii = "solid t\nfacet normal 0 0 0\nouter loop\nvertex 0 0 0\nvertex 0 1 0\nvertex 1 0 0\nendloop\nendfacet\nfacet normal 0 0 0\nouter loop\nvertex 0 0 0\nvertex 1 0 0\nvertex 0 0 1\nendloop\nendfacet\nfacet normal 0 0 0\nouter loop\nvertex 0 0 0\nvertex 0 0 1\nvertex 0 1 0\nendloop\nendfacet\nfacet normal 0 0 0\nouter loop\nvertex 1 0 0\nvertex 0 1 0\nvertex 0 0 1\nendloop\nendfacet\nendsolid\n";
        let s = stl_summary(ascii.as_bytes()).unwrap();
        assert_eq!(s["triangles"], 4);
        assert_eq!(s["volume_mm3"], 0.167);
        assert_eq!(s["bbox_mm"]["size"], json!([1.0, 1.0, 1.0]));
        let mut bin = vec![0u8; 80];
        bin.extend_from_slice(&1u32.to_le_bytes());
        bin.extend_from_slice(&[0; 12]);
        for v in [[0f32, 0., 0.], [2., 0., 0.], [0., 3., 0.]] {
            for c in v {
                bin.extend_from_slice(&c.to_le_bytes());
            }
        }
        bin.extend_from_slice(&[0, 0]);
        let b = stl_summary(&bin).unwrap();
        assert_eq!(b["bbox_mm"]["size"], json!([2.0, 3.0, 0.0]));
        // Zero-triangle 84-byte binary STL must be rejected instead of producing ±Infinity bbox.
        let empty_bin = vec![0u8; 84];
        assert!(stl_summary(&empty_bin).is_err());
    }
}
