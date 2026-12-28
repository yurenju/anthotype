use crate::pixels::{
    Alpha, Picture, check_size, corrupt, keep_rgb, read_exif, reserve, too_large, zeros,
};
use crate::profile::image_color;
use anthotype_frame::{Error, PhotoFrame, Result};
use image_webp::{DecodingError, WebPDecoder};
use std::io::Cursor;

fn map_error(error: DecodingError) -> Error {
    match error {
        DecodingError::ImageTooLarge | DecodingError::MemoryLimitExceeded => {
            too_large(error.to_string())
        }
        _ => corrupt(error.to_string()),
    }
}

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    let mut decoder = WebPDecoder::new(Cursor::new(file)).map_err(map_error)?;
    // For the parts besides the picture, which cannot be longer than the file.
    decoder.set_memory_limit(file.len());
    let (width, height) = decoder.dimensions();
    let pixels = check_size(width, height, 1)? / 3;
    let channels = if decoder.has_alpha() { 4 } else { 3 };
    let mut samples = zeros::<u8>(pixels * channels)?;
    // The decoder ends the program when it runs out of memory. It needs one more
    // copy with transparency, and for an animation two.
    let workspace = if decoder.is_animated() { 8 } else { 4 };
    drop(reserve::<u8>(pixels * workspace)?);
    // Of an animation this is the first picture.
    decoder.read_image(&mut samples).map_err(map_error)?;
    let samples = keep_rgb(samples, channels, Some((3, Alpha::Straight)));

    let mut warnings = Vec::new();
    // What cannot be read counts as damaged.
    let profile = decoder.icc_profile().unwrap_or_else(|_| Some(Vec::new()));
    let color = image_color(profile.as_deref(), false, &mut warnings);
    let exif = decoder.exif_metadata().ok().flatten();
    let exif = exif.map_or_else(Default::default, |exif| read_exif(&exif));
    Ok(Picture {
        width,
        height,
        samples: samples.into(),
        color,
        exif,
        warnings,
    }
    .into())
}
