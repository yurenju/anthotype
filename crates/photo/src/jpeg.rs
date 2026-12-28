use crate::profile::image_color;
use crate::{STAGE, not_yet};
use anthotype_frame::{Error, ErrorCode, ImageInfo, PhotoFrame, Result};
use zune_core::bytestream::ZCursor;
use zune_core::colorspace::ColorSpace;
use zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;
use zune_jpeg::errors::DecodeErrors;

/// Bytes of the decoded picture, which are 133 million pixels. Decoding takes up to
/// 1.3 GB then, and a page cannot rely on more.
const MAX_BYTES: usize = 400_000_000;
/// Of the format.
const MAX_SIDE: usize = 65_535;
const END_OF_IMAGE: [u8; 2] = [0xff, 0xd9];

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    match decode_as(file, true) {
        // Files that are slightly off are common, and the rest of the picture is
        // fine.
        Err(Problem::Damaged(_)) => decode_as(file, false),
        // Only the end mark may be missing. A less strict decoder would turn
        // everything that is missing into a gray area.
        Err(Problem::EndsEarly(_)) => decode_as(&[file, &END_OF_IMAGE].concat(), true),
        result => result,
    }
    .map_err(|problem| match problem {
        Problem::Damaged(message) | Problem::EndsEarly(message) => {
            Error::new(ErrorCode::ImageCorrupt, STAGE, message)
        }
        Problem::Final(error) => error,
    })
}

enum Problem {
    /// May work when the decoder is less strict.
    Damaged(String),
    EndsEarly(String),
    Final(Error),
}

impl From<DecodeErrors> for Problem {
    fn from(error: DecodeErrors) -> Self {
        let message = error.to_string();
        match error {
            DecodeErrors::Unsupported(_) => Self::Final(not_yet(&format!("JPEG with {message}"))),
            _ if error.is_recoverable_eof() => Self::EndsEarly(message),
            _ => Self::Damaged(message),
        }
    }
}

/// Room for so many bytes, or an error that the page can explain.
fn reserve(bytes: usize) -> std::result::Result<Vec<u8>, Problem> {
    let mut room = Vec::new();
    room.try_reserve_exact(bytes)
        .map_err(|e| Problem::Final(Error::new(ErrorCode::OutOfMemory, STAGE, e.to_string())))?;
    Ok(room)
}

fn decode_as(file: &[u8], strict: bool) -> std::result::Result<PhotoFrame, Problem> {
    let options = DecoderOptions::default()
        .set_strict_mode(strict)
        .set_max_width(MAX_SIDE)
        .set_max_height(MAX_SIDE)
        .jpeg_set_out_colorspace(ColorSpace::RGB);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(file), options);
    decoder.decode_headers()?;
    let input = decoder.input_colorspace();
    if matches!(input, Some(ColorSpace::CMYK | ColorSpace::YCCK)) {
        let message = "the picture is in CMYK, the colors of printers";
        let error = Error::new(ErrorCode::ImageColorsUnsupported, STAGE, message);
        return Err(Problem::Final(error));
    }
    let (width, height) = decoder.dimensions().unwrap_or_default();
    let bytes = width.saturating_mul(height).saturating_mul(3);
    if bytes > MAX_BYTES {
        let message = format!("{width} x {height} is more than {} pixels", MAX_BYTES / 3);
        let error = Error::new(ErrorCode::ImageTooLarge, STAGE, message);
        return Err(Problem::Final(error));
    }
    // The decoder keeps two more bytes for each sample of these. It would end the
    // program when they are not there, so this asks for them first.
    let more = match decoder.info() {
        Some(info) if info.sof.is_progressive() => 2 * bytes,
        _ => 0,
    };
    drop(reserve(bytes + more)?);
    let mut samples = reserve(bytes)?;
    samples.resize(bytes, 0);
    decoder.decode_into(&mut samples)?;

    let mut warnings = Vec::new();
    let is_gray = input == Some(ColorSpace::Luma);
    let color = image_color(decoder.icc_profile().as_deref(), is_gray, &mut warnings);
    let (shot, orientation) = decoder
        .exif()
        .map_or_else(Default::default, |exif| anthotype_raw::read_exif(exif));
    let info = ImageInfo {
        make: shot.make.clone().unwrap_or_default(),
        model: shot.model.clone().unwrap_or_default(),
        width: width as u32,
        height: height as u32,
        orientation: orientation.max(1),
        color,
        warnings,
    };
    Ok(PhotoFrame {
        info: info.into(),
        samples: samples.into(),
        shot,
    })
}
