//! Opens any photo that can be edited: RAW files with anthotype-raw, and images,
//! whose colors are settled, right here. The content decides, not the name.

mod format;
mod jpeg;
mod pixels;
mod png;
mod profile;
mod tiff;
mod webp;

use anthotype_frame::{Error, ErrorCode, PhotoFrame, Result};
use format::Format;

const STAGE: &str = "decode";

/// On WebAssembly a crash of a decoder cannot be caught, so the page restarts its
/// worker instead.
pub fn open(file: Vec<u8>) -> Result<PhotoFrame> {
    match Format::of(&file) {
        Some(Format::Jpeg) => jpeg::decode(&file),
        Some(Format::Tiff) => tiff::decode(file),
        Some(Format::Png) => png::decode(&file),
        Some(Format::Webp) => webp::decode(&file),
        Some(other) => Err(not_yet(other.name())),
        None => anthotype_raw::decode(file).map(PhotoFrame::from),
    }
}

fn not_yet(format: &str) -> Error {
    let message = format!("{format} cannot be edited yet");
    Error::new(ErrorCode::ImageUnsupported, STAGE, message)
}
