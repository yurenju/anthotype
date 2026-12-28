use crate::pixels::{
    Alpha, Picture, check_size, corrupt, keep_rgb, read_exif, reserve, too_large, zeros,
};
use crate::profile::image_color;
use anthotype_frame::{Error, PhotoFrame, Result};
use image_webp::{DecodingError, WebPDecoder};
use std::borrow::Cow;
use std::io::Cursor;

fn map_error(error: DecodingError) -> Error {
    match error {
        DecodingError::ImageTooLarge | DecodingError::MemoryLimitExceeded => {
            too_large(error.to_string())
        }
        _ => corrupt(error.to_string()),
    }
}

/// The header of the longer form says which parts there are. Some programs remove a
/// part and leave the header, which the decoder takes for a damaged file.
fn with_true_header(file: &[u8]) -> Cow<'_, [u8]> {
    const FLAGS: usize = 20;
    let has_header = file.get(12..16) == Some(b"VP8X");
    let Some(flags) = file.get(FLAGS).filter(|_| has_header) else {
        return Cow::Borrowed(file);
    };
    let mut missing = 0x20 | 0x10 | 0x08 | 0x04;
    let mut at = 12_usize;
    while let Some([name @ .., a, b, c, d]) = file.get(at..).and_then(|v| v.first_chunk::<8>()) {
        missing &= !match name {
            b"ICCP" => 0x20,
            // The lossless form and animations have the opacity inside.
            b"ALPH" | b"VP8L" | b"ANMF" => 0x10,
            b"EXIF" => 0x08,
            b"XMP " => 0x04,
            _ => 0,
        };
        let length = u32::from_le_bytes([*a, *b, *c, *d]) as usize;
        let next = length
            .checked_next_multiple_of(2)
            .and_then(|v| v.checked_add(at + 8));
        let Some(next) = next else { break };
        at = next;
    }
    if flags & missing == 0 {
        return Cow::Borrowed(file);
    }
    let mut file = file.to_vec();
    file[FLAGS] &= !missing;
    Cow::Owned(file)
}

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    let file = &*with_true_header(file);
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
