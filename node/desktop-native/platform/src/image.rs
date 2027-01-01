use super::{Region, Result, Size};
use fast_image_resize::{
    images::{Image, ImageRef},
    FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
};
use jpeg_encoder::{ColorType, Encoder};
use std::cell::RefCell;

thread_local! {
    static RESIZER: RefCell<Resizer> = RefCell::new(Resizer::new());
}

const INVALID: &str = "Invalid desktop image";
const MAX_JPEG: usize = 254 * 1024;

pub(super) fn video_size(w: u32, h: u32) -> Result<()> {
    if w.min(h) >= 2
        && w.max(h) <= 16384
        && u64::from(w) * u64::from(h) <= 139_264 * 256
        && (w | h) & 1 == 0
    {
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
    RESIZER
        .with(|resizer| resizer.borrow_mut().resize(&source, &mut dest, &options))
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

pub(super) fn crop(pixels: &[u8], (w, h): Size, region: Region) -> Result<(Size, Vec<u8>)> {
    let Region {
        x,
        y,
        width,
        height,
    } = region;
    if width == 0
        || height == 0
        || x.checked_add(width).is_none_or(|end| end > w)
        || y.checked_add(height).is_none_or(|end| end > h)
        || pixels.len() as u64 != u64::from(w) * u64::from(h) * 4
    {
        return Err(INVALID.into());
    }
    let stride = w as usize * 4;
    let offset = x as usize * 4;
    let row_width = width as usize * 4;
    let mut cropped = Vec::with_capacity(row_width * height as usize);
    for row in pixels
        .chunks_exact(stride)
        .skip(y as usize)
        .take(height as usize)
    {
        cropped.extend_from_slice(&row[offset..offset + row_width]);
    }
    Ok(((width, height), cropped))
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
        let mut encoder = Encoder::new(&mut data, quality);
        if quality >= 90 {
            encoder.set_optimized_huffman_tables(true);
        }
        encoder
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
