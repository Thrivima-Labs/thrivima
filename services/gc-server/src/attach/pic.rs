//! Raster images: size probe, the copy a model is sent (long edge capped,
//! so it costs a known number of tokens), and crops of reference images
//! for the assistant's `view_canvas` and `trace_canvas`.

use image::{DynamicImage, GenericImageView, ImageFormat, ImageReader};
use std::io::Cursor;

/// Long edge of the copy a model is sent: inside every provider's limit
/// and Claude's standard resolution tier.
pub const MODEL_EDGE: u32 = 1568;
/// Pixels decoded at most (a 64-megapixel photo); larger files are refused.
const MAX_PIXELS: u64 = 64_000_000;

pub fn media_type(f: ImageFormat) -> Option<&'static str> {
    Some(match f {
        ImageFormat::Png => "image/png",
        ImageFormat::Jpeg => "image/jpeg",
        ImageFormat::WebP => "image/webp",
        ImageFormat::Gif => "image/gif",
        _ => return None,
    })
}

/// Width, height and media type, read from the header only.
pub fn probe(bytes: &[u8]) -> Result<(u32, u32, &'static str), String> {
    let r = ImageReader::new(Cursor::new(bytes))
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let fmt = r.format().ok_or("not a PNG, JPEG, WebP or GIF image")?;
    let media = media_type(fmt).ok_or("not a PNG, JPEG, WebP or GIF image")?;
    let (w, h) = r
        .into_dimensions()
        .map_err(|e| format!("the image could not be read: {e}"))?;
    Ok((w, h, media))
}

pub fn decode(bytes: &[u8]) -> Result<DynamicImage, String> {
    let (w, h, _) = probe(bytes)?;
    if u64::from(w) * u64::from(h) > MAX_PIXELS {
        return Err(format!(
            "the image is {w}×{h} px; images up to 64 megapixels are read"
        ));
    }
    image::load_from_memory(bytes).map_err(|e| format!("the image could not be decoded: {e}"))
}

/// Size after scaling the long edge down to `edge` (never up).
pub fn fit(w: u32, h: u32, edge: u32) -> (u32, u32) {
    let long = w.max(h);
    if long <= edge || long == 0 {
        return (w.max(1), h.max(1));
    }
    let s = f64::from(edge) / f64::from(long);
    (
        ((f64::from(w) * s).round() as u32).max(1),
        ((f64::from(h) * s).round() as u32).max(1),
    )
}

/// Claude's visual tokens for an image of this size: 28-px patches.
pub fn tokens(w: u32, h: u32) -> u64 {
    u64::from(w.div_ceil(28)) * u64::from(h.div_ceil(28))
}

/// Encode for a model: JPEG for photographs, PNG for everything with sharp edges or transparency.
pub fn encode(img: &DynamicImage, photo: bool) -> Result<(Vec<u8>, &'static str), String> {
    let mut out = Cursor::new(Vec::new());
    if photo && !img.color().has_alpha() {
        let rgb = DynamicImage::ImageRgb8(img.to_rgb8());
        rgb.write_to(&mut out, ImageFormat::Jpeg)
            .map_err(|e| e.to_string())?;
        Ok((out.into_inner(), "image/jpeg"))
    } else {
        img.write_to(&mut out, ImageFormat::Png)
            .map_err(|e| e.to_string())?;
        Ok((out.into_inner(), "image/png"))
    }
}

/// The copy of an uploaded image a model is sent: the original bytes when
/// they already fit, else downscaled and re-encoded.
pub fn for_model(bytes: &[u8]) -> Result<(Vec<u8>, &'static str, u32, u32), String> {
    let (w, h, media) = probe(bytes)?;
    if w.max(h) <= MODEL_EDGE && bytes.len() <= 3 << 20 && media != "image/gif" {
        return Ok((bytes.to_vec(), media, w, h));
    }
    let img = decode(bytes)?;
    let (tw, th) = fit(w, h, MODEL_EDGE);
    let small = img.resize_exact(tw, th, image::imageops::FilterType::Triangle);
    let (b, m) = encode(&small, media == "image/jpeg")?;
    Ok((b, m, tw, th))
}

/// A crop of an image: `rect` in source pixels (x, y, w, h; clamped to the
/// image), mirrored as asked, scaled so its long edge is at most `edge`.
#[derive(Debug, Clone, Copy)]
pub struct Crop {
    pub rect: Option<[f64; 4]>,
    pub flip_h: bool,
    pub flip_v: bool,
    pub edge: u32,
}

pub struct Cropped {
    pub img: DynamicImage,
    /// The source rectangle actually used (x, y, w, h).
    pub rect: [u32; 4],
}

pub fn crop(img: &DynamicImage, c: Crop) -> Result<Cropped, String> {
    let (w, h) = img.dimensions();
    let [x, y, cw, ch] = c.rect.unwrap_or([0.0, 0.0, f64::from(w), f64::from(h)]);
    let x0 = x.floor().clamp(0.0, f64::from(w)) as u32;
    let y0 = y.floor().clamp(0.0, f64::from(h)) as u32;
    let x1 = (x + cw).ceil().clamp(0.0, f64::from(w)) as u32;
    let y1 = (y + ch).ceil().clamp(0.0, f64::from(h)) as u32;
    if x1 <= x0 || y1 <= y0 {
        return Err("the crop does not overlap the image".into());
    }
    let mut out = img.crop_imm(x0, y0, x1 - x0, y1 - y0);
    if c.flip_h {
        out = out.fliph();
    }
    if c.flip_v {
        out = out.flipv();
    }
    let (tw, th) = fit(out.width(), out.height(), c.edge.clamp(16, 4096));
    if (tw, th) != (out.width(), out.height()) {
        out = out.resize_exact(tw, th, image::imageops::FilterType::Triangle);
    }
    Ok(Cropped {
        img: out,
        rect: [x0, y0, x1 - x0, y1 - y0],
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    pub fn png(w: u32, h: u32) -> Vec<u8> {
        let img = DynamicImage::ImageRgb8(image::RgbImage::from_fn(w, h, |x, y| {
            image::Rgb([(x % 256) as u8, (y % 256) as u8, 0])
        }));
        encode(&img, false).unwrap().0
    }

    #[test]
    fn probe_fit_and_model_copy() {
        let p = png(4000, 1000);
        assert_eq!(probe(&p).unwrap(), (4000, 1000, "image/png"));
        assert_eq!(fit(4000, 1000, 1568), (1568, 392));
        assert_eq!(fit(100, 50, 1568), (100, 50));
        let (b, m, w, h) = for_model(&p).unwrap();
        assert_eq!((m, w, h), ("image/png", 1568, 392));
        assert_eq!(probe(&b).unwrap().0, 1568);
        // 1000×1000 is 36×36 patches, as the vision docs count.
        assert_eq!(tokens(1000, 1000), 1296);
        assert!(probe(b"GIF89a nonsense").is_err() || probe(b"nope").is_err());
    }

    #[test]
    fn crops_clamp_and_flip() {
        let img = decode(&png(200, 100)).unwrap();
        let c = crop(
            &img,
            Crop {
                rect: Some([150.0, -10.0, 100.0, 50.0]),
                flip_h: true,
                flip_v: false,
                edge: 4096,
            },
        )
        .unwrap();
        assert_eq!(c.rect, [150, 0, 50, 40]);
        // Mirrored: the left column is the source's x = 199.
        assert_eq!(c.img.to_rgb8().get_pixel(0, 0)[0], 199);
        assert!(crop(
            &img,
            Crop {
                rect: Some([300.0, 0.0, 10.0, 10.0]),
                flip_h: false,
                flip_v: false,
                edge: 100
            }
        )
        .is_err());
    }
}
