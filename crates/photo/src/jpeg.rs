use crate::pixels::{Picture, check_size, corrupt, read_exif, zeros};
use crate::profile::image_color;
use crate::{STAGE, not_yet};
use anthotype_frame::{Error, ErrorCode, PhotoFrame, Result};
use zune_core::bytestream::ZCursor;
use zune_core::colorspace::ColorSpace;
use zune_core::options::DecoderOptions;
use zune_jpeg::JpegDecoder;
use zune_jpeg::errors::DecodeErrors;

/// Of the format.
const MAX_SIDE: usize = 65_535;
const END_OF_IMAGE: [u8; 2] = [0xff, 0xd9];

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    match decode_as(file) {
        // Some programs leave out the end mark. If more is missing, this fails
        // as well.
        Err(Problem::EndsEarly(_)) => decode_as(&[file, &END_OF_IMAGE].concat()),
        result => result,
    }
    .map_err(|problem| match problem {
        Problem::EndsEarly(message) => corrupt(message),
        Problem::Final(error) => error,
    })
}

enum Problem {
    EndsEarly(String),
    Final(Error),
}

impl From<Error> for Problem {
    fn from(error: Error) -> Self {
        Self::Final(error)
    }
}

impl From<DecodeErrors> for Problem {
    fn from(error: DecodeErrors) -> Self {
        let message = error.to_string();
        let code = match error {
            _ if error.is_recoverable_eof() => return Self::EndsEarly(message),
            DecodeErrors::Unsupported(_) => {
                return Self::Final(not_yet(&format!("JPEG with {message}")));
            }
            // The decoder has no kind of its own for this.
            DecodeErrors::FormatStatic(text) if text.starts_with("Could not allocate") => {
                ErrorCode::OutOfMemory
            }
            _ => ErrorCode::ImageCorrupt,
        };
        Self::Final(Error::new(code, STAGE, message))
    }
}

fn decode_as(file: &[u8]) -> std::result::Result<PhotoFrame, Problem> {
    let options = DecoderOptions::default()
        .set_strict_mode(false)
        .set_max_width(MAX_SIDE)
        .set_max_height(MAX_SIDE)
        .jpeg_set_out_colorspace(ColorSpace::RGB);
    let mut decoder = JpegDecoder::new_with_options(ZCursor::new(file), options);
    // Files that are slightly off before the picture are common, and it is fine. In
    // the picture itself, a decoder that is not strict turns what it cannot read
    // into a gray area.
    decoder.decode_headers()?;
    decoder.set_options(options.set_strict_mode(true));
    let input = decoder.input_colorspace();
    if matches!(input, Some(ColorSpace::CMYK | ColorSpace::YCCK)) {
        let message = "the picture is in CMYK, the colors of printers";
        let error = Error::new(ErrorCode::ImageColorsUnsupported, STAGE, message);
        return Err(Problem::Final(error));
    }
    let (width, height) = decoder.dimensions().unwrap_or_default();
    let (width, height) = (width as u32, height as u32);
    let mut samples = zeros::<u8>(check_size(width, height, 1)?)?;
    decoder.decode_into(&mut samples)?;

    let mut warnings = Vec::new();
    let is_gray = input == Some(ColorSpace::Luma);
    let profile = decoder.icc_profile();
    if profile.is_none() && has_profile(file) {
        warnings.push("color profile not used: parts of it are missing".to_owned());
    }
    let color = image_color(profile.as_deref(), is_gray, &mut warnings);
    let exif = decoder.exif().map(|exif| read_exif(exif));
    Ok(Picture {
        width,
        height,
        samples: samples.into(),
        color,
        exif: exif.unwrap_or_default(),
        warnings,
    }
    .into())
}

/// Whether the file has at least a part of a color profile. The decoder does not
/// tell a broken one from none.
fn has_profile(file: &[u8]) -> bool {
    const NAME: &[u8] = b"ICC_PROFILE\0";
    // Profiles come before the picture.
    let start = &file[..file.len().min(1 << 20)];
    start.windows(NAME.len()).any(|part| part == NAME)
}
