//! Opens any photo that can be edited: RAW files with anthotype-raw, and images,
//! whose colors are settled, right here. The content decides, not the name.

mod format;
mod jpeg;
mod profile;

use anthotype_frame::{Error, ErrorCode, PhotoFrame, Result};
use format::Format;

const STAGE: &str = "decode";

/// On WebAssembly a crash of a decoder cannot be caught, so the page restarts its
/// worker instead.
pub fn open(file: Vec<u8>) -> Result<PhotoFrame> {
    match Format::of(&file) {
        Some(Format::Jpeg) => jpeg::decode(&file),
        Some(other) => Err(not_yet(other.name())),
        None => {
            let is_tiff = anthotype_raw::is_picture_tiff(&file);
            match anthotype_raw::decode(file) {
                Err(_) if is_tiff => Err(not_yet("TIFF")),
                result => result.map(PhotoFrame::from),
            }
        }
    }
}

fn not_yet(format: &str) -> Error {
    let message = format!("{format} cannot be edited yet");
    Error::new(ErrorCode::ImageUnsupported, STAGE, message)
}
