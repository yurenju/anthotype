use crate::color::{self, Mat3};
use crate::raw::{RawFrame, RawInfo, Rect};
use crate::shot::Shot;
use serde::{Deserialize, Serialize};
use std::ops::Range;

/// What the engine needs to know about a file whose colors are settled, such as
/// a JPEG, besides the samples. Those are red, green and blue in turn.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    /// Empty when the file does not say, like those of most scanners.
    pub make: String,
    pub model: String,
    pub width: u32,
    pub height: u32,
    /// EXIF orientation, 1 to 8.
    pub orientation: u8,
    pub color: ImageColor,
    /// Things in the file that are not supported and were left out.
    pub warnings: Vec<String>,
}

/// What the numbers of an image mean.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageColor {
    /// Name of the color profile.
    pub profile: String,
    /// From a sample to linear light, for red, green and blue.
    pub curves: [Transfer; 3],
    /// From that light to linear Rec.2020. White stays white.
    pub to_rec2020: Mat3,
}

/// How much light a sample stands for, both from 0 to 1. In the two forms of ICC
/// profiles.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum Transfer {
    /// `(a x + b) ^ gamma + e` from `d` on, and `c x + f` below.
    Formula {
        gamma: f64,
        a: f64,
        b: f64,
        c: f64,
        d: f64,
        e: f64,
        f: f64,
    },
    /// Values for even steps, 65535 being 1. At least two.
    Table { values: Vec<u16> },
}

impl Transfer {
    /// IEC 61966-2-1.
    pub const SRGB: Self = Self::Formula {
        gamma: 2.4,
        a: 1.0 / 1.055,
        b: 0.055 / 1.055,
        c: 1.0 / 12.92,
        d: 0.04045,
        e: 0.0,
        f: 0.0,
    };

    pub const fn power(gamma: f64) -> Self {
        Self::Formula {
            gamma,
            a: 1.0,
            b: 0.0,
            c: 0.0,
            d: 0.0,
            e: 0.0,
            f: 0.0,
        }
    }

    pub fn at(&self, x: f64) -> f64 {
        let light = match self {
            Self::Formula {
                gamma,
                a,
                b,
                c,
                d,
                e,
                f,
            } => {
                if x >= *d {
                    (a * x + b).max(0.0).powf(*gamma) + e
                } else {
                    c * x + f
                }
            }
            Self::Table { values } => {
                let at = x.clamp(0.0, 1.0) * (values.len() - 1) as f64;
                let low = at as usize;
                let value = |i: usize| f64::from(values[i.min(values.len() - 1)]) / 65535.0;
                value(low) + (value(low + 1) - value(low)) * (at - low as f64)
            }
        };
        light.clamp(0.0, 1.0)
    }
}

impl ImageColor {
    pub fn srgb() -> Self {
        Self {
            profile: "sRGB".to_owned(),
            curves: [Transfer::SRGB; 3],
            to_rec2020: color::srgb_to_rec2020(),
        }
    }

    pub fn display_p3() -> Self {
        let matrix = color::to_rec2020(&color::DISPLAY_P3_PRIMARIES, color::D65);
        Self {
            profile: "Display P3".to_owned(),
            curves: [Transfer::SRGB; 3],
            to_rec2020: matrix.expect("its primaries are independent"),
        }
    }
}

/// The two kinds of photos. They differ until there is linear light, and in where
/// the edits start.
#[derive(Clone, Debug, PartialEq)]
pub enum PhotoInfo {
    Raw(RawInfo),
    Image(ImageInfo),
}

impl From<RawInfo> for PhotoInfo {
    fn from(info: RawInfo) -> Self {
        Self::Raw(info)
    }
}

impl From<ImageInfo> for PhotoInfo {
    fn from(info: ImageInfo) -> Self {
        Self::Image(info)
    }
}

impl PhotoInfo {
    /// The part to show, before the orientation turns it.
    pub fn crop(&self) -> Rect {
        match self {
            Self::Raw(raw) => raw.crop,
            Self::Image(image) => Rect {
                x: 0,
                y: 0,
                width: image.width,
                height: image.height,
            },
        }
    }

    pub fn orientation(&self) -> u8 {
        match self {
            Self::Raw(raw) => raw.orientation,
            Self::Image(image) => image.orientation,
        }
    }

    /// Samples in a row.
    pub fn row(&self) -> usize {
        match self {
            Self::Raw(raw) => raw.width as usize,
            Self::Image(image) => image.width as usize * 3,
        }
    }

    pub fn rows(&self) -> usize {
        match self {
            Self::Raw(raw) => raw.height as usize,
            Self::Image(image) => image.height as usize,
        }
    }
}

/// Row by row. RAW always has 16 bits.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum SampleData {
    Eight(Vec<u8>),
    Sixteen(Vec<u16>),
}

impl From<Vec<u8>> for SampleData {
    fn from(samples: Vec<u8>) -> Self {
        Self::Eight(samples)
    }
}

impl From<Vec<u16>> for SampleData {
    fn from(samples: Vec<u16>) -> Self {
        Self::Sixteen(samples)
    }
}

/// Borrowed `SampleData`, or some rows of it.
#[derive(Clone, Copy, Debug)]
pub enum Samples<'a> {
    Eight(&'a [u8]),
    Sixteen(&'a [u16]),
}

impl<'a> From<&'a SampleData> for Samples<'a> {
    fn from(samples: &'a SampleData) -> Self {
        match samples {
            SampleData::Eight(samples) => Self::Eight(samples),
            SampleData::Sixteen(samples) => Self::Sixteen(samples),
        }
    }
}

impl<'a> From<&'a [u8]> for Samples<'a> {
    fn from(samples: &'a [u8]) -> Self {
        Self::Eight(samples)
    }
}

impl<'a> From<&'a [u16]> for Samples<'a> {
    fn from(samples: &'a [u16]) -> Self {
        Self::Sixteen(samples)
    }
}

impl<'a> From<&'a Vec<u16>> for Samples<'a> {
    fn from(samples: &'a Vec<u16>) -> Self {
        Self::Sixteen(samples)
    }
}

impl<'a> Samples<'a> {
    pub fn len(self) -> usize {
        match self {
            Self::Eight(samples) => samples.len(),
            Self::Sixteen(samples) => samples.len(),
        }
    }

    pub fn is_empty(self) -> bool {
        self.len() == 0
    }

    pub fn part(self, range: Range<usize>) -> Samples<'a> {
        match self {
            Self::Eight(samples) => Self::Eight(&samples[range]),
            Self::Sixteen(samples) => Self::Sixteen(&samples[range]),
        }
    }
}

/// A decoded file.
#[derive(Clone, Debug, PartialEq)]
pub struct PhotoFrame {
    pub info: PhotoInfo,
    pub samples: SampleData,
    pub shot: Shot,
}

impl From<RawFrame> for PhotoFrame {
    fn from(raw: RawFrame) -> Self {
        Self {
            info: raw.info.into(),
            samples: raw.samples.into(),
            shot: raw.shot,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_table_goes_through_its_values() {
        let half = Transfer::Table {
            values: vec![0, 16384, 65535],
        };
        assert_eq!(half.at(0.0), 0.0);
        assert!((half.at(0.25) - 0.125).abs() < 1e-4);
        assert!((half.at(0.5) - 0.25).abs() < 1e-4);
        assert_eq!(half.at(1.0), 1.0);
        // Rounding in the caller.
        assert_eq!(half.at(1.1), 1.0);
    }

    #[test]
    fn the_formula_is_srgb() {
        for step in 0..=255 {
            let value = f64::from(step) / 255.0;
            let difference = Transfer::SRGB.at(value) - color::srgb_decode(value);
            assert!(difference.abs() < 1e-12, "{step}");
        }
    }
}
