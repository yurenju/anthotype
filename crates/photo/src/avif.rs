//! What an AVIF says besides its picture, which only browsers decode.

use crate::container;
use crate::pixels::{check_size, read_exif};
use anthotype_frame::{ImageColor, ImageInfo, Result, Shot};

/// The shot of a photo that the browser decodes. Has to come before that, because
/// it rejects what is too large.
pub fn read_avif(file: &[u8]) -> Result<Shot> {
    if let Some((width, height)) = container::meta(file).and_then(container::size) {
        check_size(width, height, 1)?;
    }
    let exif = container::exif(file);
    Ok(exif.map(|exif| read_exif(exif).0).unwrap_or_default())
}

/// For the picture as the browser returns it: already turned, with 8 bits, and in
/// one of these two kinds of colors.
pub fn avif_info(shot: &Shot, width: u32, height: u32, is_p3: bool) -> ImageInfo {
    ImageInfo {
        make: shot.make.clone().unwrap_or_default(),
        model: shot.model.clone().unwrap_or_default(),
        width,
        height,
        orientation: 1,
        color: if is_p3 {
            ImageColor::display_p3()
        } else {
            ImageColor::srgb()
        },
        warnings: Vec::new(),
    }
}
