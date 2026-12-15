//! PDFs for models that cannot read them natively: the text of each page
//! and the larger embedded pictures (figures, drawings, photos). Claude gets
//! the file itself (see `api::ai_attach`); a page range is cut out here.

use super::pic;
use image::DynamicImage;
use lopdf::Document;
use std::io::Read;

/// Pages whose text is extracted.
pub const TEXT_PAGES: usize = 100;
/// Figures kept per file, largest first.
pub const MAX_FIGURES: usize = 6;
/// Smallest figure kept (icons and rules are not figures).
const MIN_FIGURE_PX: i64 = 120;

pub struct Figure {
    pub page: u32,
    pub bytes: Vec<u8>,
    pub media: &'static str,
    pub width: u32,
    pub height: u32,
}

pub struct PdfInfo {
    pub pages: usize,
    /// Text of the first [`TEXT_PAGES`] pages, one entry per page.
    pub texts: Vec<String>,
    pub figures: Vec<Figure>,
}

fn load(bytes: &[u8]) -> Result<Document, String> {
    let doc = Document::load_mem(bytes).map_err(|e| {
        let m = e.to_string();
        if m.to_ascii_lowercase().contains("decrypt") || m.to_ascii_lowercase().contains("password")
        {
            "the PDF is password-protected; attach an unprotected copy".to_string()
        } else {
            format!("the PDF could not be read ({m})")
        }
    })?;
    if doc.is_encrypted() && doc.encryption_state.is_none() {
        return Err("the PDF is password-protected; attach an unprotected copy".into());
    }
    Ok(doc)
}

/// Text cleaned for a model: no runs of blank lines, no trailing spaces.
fn tidy(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    let mut blank = 0;
    for line in s.lines() {
        let l = line.trim_end();
        if l.trim().is_empty() {
            blank += 1;
            if blank > 1 {
                continue;
            }
        } else {
            blank = 0;
        }
        out.push_str(l);
        out.push('\n');
    }
    out.trim().to_string()
}

fn figure(img: &lopdf::xobject::PdfImage<'_>) -> Option<DynamicImage> {
    if img.width < MIN_FIGURE_PX || img.height < MIN_FIGURE_PX {
        return None;
    }
    let filters = img.filters.clone().unwrap_or_default();
    if filters.iter().any(|f| f == "DCTDecode") {
        return image::load_from_memory_with_format(img.content, image::ImageFormat::Jpeg).ok();
    }
    // Flate-compressed 8-bit RGB or grey samples.
    if filters.as_slice() != ["FlateDecode"] || img.bits_per_component != Some(8) {
        return None;
    }
    let (w, h) = (
        u32::try_from(img.width).ok()?,
        u32::try_from(img.height).ok()?,
    );
    let channels = match img.color_space.as_deref() {
        Some("DeviceRGB") => 3,
        Some("DeviceGray") => 1,
        _ => return None,
    };
    let want = (w as usize) * (h as usize) * channels;
    if want > 40 << 20 {
        return None;
    }
    let mut raw = Vec::with_capacity(want);
    flate2::read::ZlibDecoder::new(img.content)
        .take(want as u64)
        .read_to_end(&mut raw)
        .ok()?;
    if raw.len() != want {
        return None;
    }
    if channels == 3 {
        image::RgbImage::from_raw(w, h, raw).map(DynamicImage::ImageRgb8)
    } else {
        image::GrayImage::from_raw(w, h, raw).map(DynamicImage::ImageLuma8)
    }
}

pub fn parse(bytes: &[u8]) -> Result<PdfInfo, String> {
    let doc = load(bytes)?;
    let pages = doc.get_pages();
    let mut texts = Vec::new();
    let mut found: Vec<(u32, DynamicImage)> = Vec::new();
    for (&n, &id) in pages.iter().take(TEXT_PAGES) {
        texts.push(doc.extract_text(&[n]).map(|t| tidy(&t)).unwrap_or_default());
        for img in doc.get_page_images(id).unwrap_or_default() {
            if found.len() >= MAX_FIGURES * 4 {
                break;
            }
            if let Some(d) = figure(&img) {
                found.push((n, d));
            }
        }
    }
    found.sort_by_key(|(_, d)| std::cmp::Reverse(u64::from(d.width()) * u64::from(d.height())));
    found.truncate(MAX_FIGURES);
    found.sort_by_key(|(p, _)| *p);
    let mut figures = Vec::new();
    for (page, d) in found {
        let (w, h) = pic::fit(d.width(), d.height(), pic::MODEL_EDGE);
        let d = if (w, h) == (d.width(), d.height()) {
            d
        } else {
            d.resize_exact(w, h, image::imageops::FilterType::Triangle)
        };
        if let Ok((bytes, media)) = pic::encode(&d, true) {
            figures.push(Figure {
                page,
                bytes,
                media,
                width: w,
                height: h,
            });
        }
    }
    Ok(PdfInfo {
        pages: pages.len(),
        texts,
        figures,
    })
}

/// Pages `first..=last` (1-based, clamped) as a PDF of their own.
pub fn subset(bytes: &[u8], first: usize, last: usize) -> Result<Vec<u8>, String> {
    let mut doc = load(bytes)?;
    let n = doc.get_pages().len();
    let drop: Vec<u32> = (1..=n as u32)
        .filter(|&p| (p as usize) < first || (p as usize) > last)
        .collect();
    if drop.len() == n {
        return Err(format!(
            "the PDF has {n} pages; pages {first}–{last} are outside it"
        ));
    }
    doc.delete_pages(&drop);
    doc.prune_objects();
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

/// `"3-7"`, `"5"` or `"10-"` → 1-based inclusive range within `pages`.
pub fn page_range(spec: &str, pages: usize) -> Result<(usize, usize), String> {
    let bad = || format!("pages must look like \"3-7\", \"5\" or \"10-\" (the file has {pages})");
    let s = spec.trim();
    let (a, b) = match s.split_once(['-', '–']) {
        Some((a, b)) => (a.trim(), b.trim()),
        None => (s, s),
    };
    let first: usize = if a.is_empty() {
        1
    } else {
        a.parse().map_err(|_| bad())?
    };
    let last: usize = if b.is_empty() {
        pages
    } else {
        b.parse().map_err(|_| bad())?
    };
    if first == 0 || first > last || first > pages {
        return Err(bad());
    }
    Ok((first, last.min(pages)))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use lopdf::content::{Content, Operation};
    use lopdf::{dictionary, Object, Stream};

    /// A PDF with one line of Helvetica text per page.
    pub fn make(lines: &[&str]) -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let font_id = doc.add_object(
            dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" },
        );
        let resources_id =
            doc.add_object(dictionary! { "Font" => dictionary! { "F1" => font_id } });
        let mut kids: Vec<Object> = Vec::new();
        for line in lines {
            let content = Content {
                operations: vec![
                    Operation::new("BT", vec![]),
                    Operation::new("Tf", vec!["F1".into(), 12.into()]),
                    Operation::new("Td", vec![72.into(), 720.into()]),
                    Operation::new("Tj", vec![Object::string_literal(*line)]),
                    Operation::new("ET", vec![]),
                ],
            };
            let content_id = doc.add_object(Stream::new(dictionary! {}, content.encode().unwrap()));
            let page_id = doc.add_object(dictionary! {
                "Type" => "Page", "Parent" => pages_id, "Contents" => content_id, "Resources" => resources_id,
                "MediaBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            });
            kids.push(page_id.into());
        }
        let count = kids.len() as i64;
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }),
        );
        let catalog_id = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog_id);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    #[test]
    fn text_per_page_and_subsets() {
        let pdf = make(&[
            "STS3215 stall torque 19.5 kg.cm",
            "Weight 55 g",
            "Page three",
        ]);
        let info = parse(&pdf).unwrap();
        assert_eq!(info.pages, 3);
        assert!(info.texts[0].contains("19.5 kg.cm"), "{:?}", info.texts);
        assert!(info.texts[1].contains("Weight 55 g"));
        let two = subset(&pdf, 2, 3).unwrap();
        let sub = parse(&two).unwrap();
        assert_eq!(sub.pages, 2);
        assert!(sub.texts[0].contains("Weight"));
        assert!(subset(&pdf, 5, 6).is_err());
        assert!(parse(b"%PDF-1.4 garbage").is_err());
    }

    #[test]
    fn page_ranges() {
        assert_eq!(page_range("3-7", 10).unwrap(), (3, 7));
        assert_eq!(page_range("5", 10).unwrap(), (5, 5));
        assert_eq!(page_range("8-", 10).unwrap(), (8, 10));
        assert_eq!(page_range("2-99", 10).unwrap(), (2, 10));
        assert!(page_range("0-2", 10).is_err());
        assert!(page_range("11", 10).is_err());
        assert!(page_range("x", 10).is_err());
    }
}
