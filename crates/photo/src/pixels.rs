//! What all formats have in common once their samples are there: limits, colors
//! on white, and the frame for the engine.

use crate::STAGE;
use anthotype_frame::{
    Error, ErrorCode, ImageColor, ImageInfo, PhotoFrame, Result, SampleData, Shot,
};

/// Bytes of the decoded picture: 133 million pixels with 8 bits, 67 million with
/// 16. The page also has the file twice and a second copy of the picture for a
/// moment. That makes 1.2 GB for a TIFF without compression and 1.3 GB for a
/// progressive JPEG, or 1.7 GB with 16 bits and transparency. A page cannot rely on
/// more.
pub const MAX_BYTES: usize = 400_000_000;

pub fn corrupt(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::ImageCorrupt, STAGE, message)
}

pub fn is_cmyk() -> Error {
    let message = "the picture is in CMYK, the colors of printers";
    Error::new(ErrorCode::ImageColorsUnsupported, STAGE, message)
}

pub fn too_large(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::ImageTooLarge, STAGE, message)
}

/// The number of samples of a picture with red, green and blue. Has to come before
/// anything is decoded.
pub fn check_size(width: u32, height: u32, bytes_per_sample: usize) -> Result<usize> {
    if width == 0 || height == 0 {
        return Err(corrupt("the picture has no pixels"));
    }
    let samples = u64::from(width).saturating_mul(u64::from(height) * 3);
    if samples > (MAX_BYTES / bytes_per_sample) as u64 {
        let most = MAX_BYTES / bytes_per_sample / 3;
        return Err(too_large(format!(
            "{width} x {height} is more than {most} pixels"
        )));
    }
    Ok(samples as usize)
}

/// Room for so many samples, or an error that the page can explain. Rust ends the
/// program when it runs out of memory elsewhere.
pub fn reserve<T>(count: usize) -> Result<Vec<T>> {
    let mut room = Vec::new();
    room.try_reserve_exact(count)
        .map_err(|e| Error::new(ErrorCode::OutOfMemory, STAGE, e.to_string()))?;
    Ok(room)
}

pub fn zeros<T: Clone + Default>(count: usize) -> Result<Vec<T>> {
    let mut samples = reserve(count)?;
    samples.resize(count, T::default());
    Ok(samples)
}

pub trait Sample: bytemuck::Pod + Default {
    const WHITE: u32;
    fn from_number(v: u32) -> Self;
    fn number(self) -> u32;
    fn from_be(bytes: &[u8]) -> Self;
}

impl Sample for u8 {
    const WHITE: u32 = u8::MAX as u32;
    fn from_number(v: u32) -> Self {
        v as u8
    }
    fn number(self) -> u32 {
        self.into()
    }
    fn from_be(bytes: &[u8]) -> Self {
        bytes[0]
    }
}

impl Sample for u16 {
    const WHITE: u32 = u16::MAX as u32;
    fn from_number(v: u32) -> Self {
        v as u16
    }
    fn number(self) -> u32 {
        self.into()
    }
    fn from_be(bytes: &[u8]) -> Self {
        Self::from_be_bytes([bytes[0], bytes[1]])
    }
}

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Alpha {
    Straight,
    /// The colors are already multiplied with it.
    Premultiplied,
}

impl Alpha {
    /// The color on white paper, because an exported JPEG has no transparency. Mixes
    /// the numbers of the file instead of light, like browsers do on a white page.
    pub fn on_white<S: Sample>(self, color: S, opacity: S) -> S {
        let (color, opacity) = (color.number(), opacity.number());
        let paper = S::WHITE - opacity;
        S::from_number(match self {
            // At most the square of white, which fits even with 16 bits.
            Self::Straight => (color * opacity + S::WHITE * paper + S::WHITE / 2) / S::WHITE,
            Self::Premultiplied => (color + paper).min(S::WHITE),
        })
    }
}

/// Turns pixels with more than three samples into red, green and blue on white,
/// without a second copy of the picture. `alpha` has the place of the opacity.
pub fn keep_rgb<S: Sample>(
    mut samples: Vec<S>,
    per_pixel: usize,
    alpha: Option<(usize, Alpha)>,
) -> Vec<S> {
    let pixels = samples.len() / per_pixel;
    if per_pixel > 3 {
        for i in 0..pixels {
            let from = i * per_pixel;
            let opacity = alpha.map(|(at, alpha)| (samples[from + at], alpha));
            for channel in 0..3 {
                let color = samples[from + channel];
                samples[i * 3 + channel] = match opacity {
                    Some((opacity, alpha)) => alpha.on_white(color, opacity),
                    None => color,
                };
            }
        }
        samples.truncate(pixels * 3);
    }
    samples
}

/// The shot and the orientation in EXIF data, which some programs start with the
/// name that it has in a JPEG.
pub fn read_exif(exif: &[u8]) -> (Shot, u8) {
    let exif = exif.strip_prefix(b"Exif\0\0").unwrap_or(exif);
    anthotype_raw::read_exif(exif)
}

pub struct Picture {
    pub width: u32,
    pub height: u32,
    pub samples: SampleData,
    pub color: ImageColor,
    pub exif: (Shot, u8),
    pub warnings: Vec<String>,
}

impl From<Picture> for PhotoFrame {
    fn from(picture: Picture) -> Self {
        let (shot, orientation) = picture.exif;
        let info = ImageInfo {
            make: shot.make.clone().unwrap_or_default(),
            model: shot.model.clone().unwrap_or_default(),
            width: picture.width,
            height: picture.height,
            orientation: orientation.max(1),
            color: picture.color,
            warnings: picture.warnings,
        };
        Self {
            info: info.into(),
            samples: picture.samples,
            shot,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_on_white() {
        for (alpha, color, opacity, expected) in [
            (Alpha::Straight, 0_u16, 0_u16, 65_535),
            (Alpha::Straight, 65_535, 65_535, 65_535),
            (Alpha::Straight, 1000, 65_535, 1000),
            (Alpha::Straight, 0, 13_107, 52_428),
            (Alpha::Premultiplied, 0, 0, 65_535),
            (Alpha::Premultiplied, 1000, 65_535, 1000),
            (Alpha::Premultiplied, 13_107, 13_107, 65_535),
            // Brighter than its opacity allows.
            (Alpha::Premultiplied, 60_000, 13_107, 65_535),
        ] {
            assert_eq!(alpha.on_white(color, opacity), expected, "{alpha:?}");
        }
    }

    #[test]
    fn the_limit_counts_bytes() {
        assert_eq!(check_size(100, 100, 2).unwrap(), 30_000);
        // 100 million pixels.
        assert!(check_size(10_000, 10_000, 1).is_ok());
        for (width, height, bytes) in [
            (10_000, 10_000, 2),
            (u32::MAX, u32::MAX, 1),
            (20_000, 20_000, 1),
        ] {
            let error = check_size(width, height, bytes).unwrap_err();
            assert_eq!(error.code, ErrorCode::ImageTooLarge);
        }
        let error = check_size(0, 5, 1).unwrap_err();
        assert_eq!(error.code, ErrorCode::ImageCorrupt);
    }
}
