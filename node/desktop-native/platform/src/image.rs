use super::{Result, Size};
use fast_image_resize::{
    images::{Image, ImageRef},
    FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
};
use jpeg_encoder::{ColorType, Encoder};

const INVALID: &str = "Invalid desktop image";
const MAX_JPEG: usize = 254 * 1024;

pub(super) fn video_size(w: u32, h: u32) -> Result<()> {
    if w.min(h) >= 2 && w.min(h) <= 1080 && w.max(h) <= 1920 && (w | h) & 1 == 0 {
        Ok(())
    } else {
        Err("Invalid desktop video dimensions".into())
    }
}

fn scale(pixels: &[u8], (w, h): Size, (width, height): Size) -> Result<Vec<u8>> {
    let source = ImageRef::new(w, h, pixels, PixelType::U8x4).map_err(|_| INVALID)?;
    let mut dest = Image::new(width, height, PixelType::U8x4);
    // GDI, X11 and PipeWire may leave padding bytes zero. Never premultiply them.
    let options = ResizeOptions::new()
        .resize_alg(ResizeAlg::Interpolation(FilterType::Bilinear))
        .use_alpha(false);
    Resizer::new()
        .resize(&source, &mut dest, &options)
        .map_err(|_| INVALID)?;
    Ok(dest.into_vec())
}

pub(super) fn rgba(pixels: &[u8], source: Size, size: Size) -> Result<Vec<u8>> {
    let mut output = scale(pixels, source, size)?;
    for pixel in output.chunks_exact_mut(4) {
        pixel.swap(0, 2);
        pixel[3] = 255;
    }
    Ok(output)
}

pub(super) fn jpeg(
    pixels: &[u8],
    source: Size,
    limit: u32,
    mut quality: u8,
) -> Result<(Size, Vec<u8>)> {
    let mut width = source.0.min(limit);
    while width > 0 {
        let height = ((source.1 * width + source.0 / 2) / source.0).max(1);
        let scaled;
        let frame = if (width, height) == source {
            pixels
        } else {
            scaled = scale(pixels, source, (width, height))?;
            &scaled
        };
        let mut data = Vec::new();
        Encoder::new(&mut data, quality)
            .encode(frame, width as u16, height as u16, ColorType::Bgra)
            .map_err(|_| INVALID)?;
        if data.len() <= MAX_JPEG {
            return Ok(((width, height), data));
        }
        width = width * 3 / 4;
        quality = quality.saturating_sub(10).max(25);
    }
    Err(INVALID.into())
}
