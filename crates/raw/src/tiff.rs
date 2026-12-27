//! TIFF files as small pictures. Browsers cannot read TIFF, but they read PNG,
//! including its color profile.

use anthotype_frame::{Error, ErrorCode, Result};
use image::codecs::png::{CompressionType, FilterType, PngEncoder};
use image::codecs::tiff::TiffDecoder;
use image::{DynamicImage, ImageDecoder, ImageEncoder, ImageError, Limits};
use std::io::Cursor;

const STAGE: &str = "decode-tiff";

pub struct TiffPreview {
    /// The size of the whole picture, the way it is shown.
    pub width: u32,
    pub height: u32,
    /// Turned, at most `long_edge` long, with the color profile of the TIFF.
    pub png: Vec<u8>,
}

/// The first picture of a TIFF. Its colors stay as they are, so whoever reads
/// the PNG has to use the profile inside.
pub fn tiff_preview(file: &[u8], long_edge: u32) -> Result<TiffPreview> {
    let mut decoder = TiffDecoder::new(Cursor::new(file)).map_err(map_error)?;
    let mut limits = Limits::default();
    // The picture and its parts, both in memory at once.
    limits.max_alloc = Some(1 << 30);
    decoder.set_limits(limits).map_err(map_error)?;
    let orientation = decoder.orientation().map_err(map_error)?;
    let profile = decoder.icc_profile().map_err(map_error)?;
    let has_alpha = decoder.color_type().has_alpha();
    let picture = DynamicImage::from_decoder(decoder).map_err(map_error)?;

    let (mut width, mut height) = (picture.width(), picture.height());
    let mut small = if width.max(height) > long_edge {
        picture.thumbnail(long_edge, long_edge)
    } else {
        picture
    };
    small.apply_orientation(orientation);
    if orientation.to_exif() > 4 {
        (width, height) = (height, width);
    }

    let mut png = Vec::new();
    let mut encoder =
        PngEncoder::new_with_quality(&mut png, CompressionType::Fast, FilterType::Sub);
    if let Some(profile) = profile.filter(|profile| !profile.is_empty()) {
        // Without it, the colors are a little off, which is better than nothing.
        let _ = encoder.set_icc_profile(profile);
    }
    let written = if has_alpha {
        small.into_rgba8().write_with_encoder(encoder)
    } else {
        small.into_rgb8().write_with_encoder(encoder)
    };
    written.map_err(map_error)?;
    Ok(TiffPreview { width, height, png })
}

fn map_error(error: ImageError) -> Error {
    let code = match error {
        ImageError::Unsupported(_) => ErrorCode::RawUnsupported,
        ImageError::Limits(_) => ErrorCode::ImageTooLarge,
        _ => ErrorCode::RawCorrupt,
    };
    Error::new(code, STAGE, error.to_string())
}
