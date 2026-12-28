//! Opens any photo that can be edited: RAW files with anthotype-raw, and images,
//! whose colors are settled, right here. The content decides, not the name.
//!
//! HEIC is the exception: crates/heic decodes it, so that only those who need that
//! decoder get it. What all formats have in common is public for that reason.

mod avif;
pub mod container;
mod format;
mod jpeg;
pub mod pixels;
mod png;
pub mod profile;
mod tiff;
mod webp;

use anthotype_frame::{Error, ErrorCode, PhotoFrame, Result};
pub use avif::{avif_info, read_avif};
use format::Format;

const STAGE: &str = "decode";

/// The name of a format that is not RAW. The start of the file is enough, except
/// for a TIFF.
pub fn format_name(file: &[u8]) -> Option<&'static str> {
    Format::of(file).map(Format::name)
}

/// On WebAssembly a crash of a decoder cannot be caught, so the page restarts its
/// worker instead.
pub fn open(file: Vec<u8>) -> Result<PhotoFrame> {
    match Format::of(&file) {
        Some(Format::Jpeg) => jpeg::decode(&file),
        Some(Format::Tiff) => tiff::decode(&file),
        Some(Format::Png) => png::decode(&file),
        Some(Format::Webp) => webp::decode(&file),
        Some(Format::Avif) => {
            let message = "AVIF can only be opened on the page, because the browser decodes it";
            Err(Error::new(ErrorCode::ImageUnsupported, STAGE, message))
        }
        Some(Format::Heic) => {
            let message = "HEIC needs the decoder in crates/heic";
            Err(Error::new(ErrorCode::ImageUnsupported, STAGE, message))
        }
        Some(other) => Err(not_yet(other.name())),
        None if tiff::has_no_directory(&file) => {
            Err(pixels::corrupt("the file ends before its directory"))
        }
        None => anthotype_raw::decode(file).map(PhotoFrame::from),
    }
}

fn not_yet(format: &str) -> Error {
    let message = format!("{format} cannot be edited yet");
    Error::new(ErrorCode::ImageUnsupported, STAGE, message)
}
