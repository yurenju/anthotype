use crate::color::Vec3;
use crate::look::Look;
use crate::profile::ColorProfile;
use crate::shot::Shot;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub width: u32,
    pub height: u32,
}

/// Where the white balance of the shot came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AsShotSource {
    /// DNG `AsShotNeutral`.
    Neutral,
    /// DNG `AsShotWhiteXY`.
    WhiteXy,
    /// Multipliers in the maker's own format.
    Camera,
    /// The file has none, so daylight is assumed.
    Daylight,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AsShot {
    pub source: AsShotSource,
    /// Camera color of a neutral surface. The largest channel is 1.
    pub neutral: Vec3,
    /// White point as CIE 1931 xy.
    pub white_xy: [f64; 2],
}

/// Lens shading correction. One grid of factors per position in the 2 x 2 CFA
/// block, spread evenly over the active area.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GainMap {
    pub columns: u32,
    pub rows: u32,
    /// Grid position of the first point and distance between points (x, y), as
    /// a fraction of the active area.
    pub origin: [f64; 2],
    pub spacing: [f64; 2],
    /// Row by row. Index in each entry: `row % 2 * 2 + column % 2`, counted
    /// from the corner of the whole sensor.
    pub gains: Vec<[f32; 4]>,
}

/// What the engine needs to know about a RAW besides the samples.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RawInfo {
    pub make: String,
    pub model: String,
    /// Size of the sample data, with masked borders.
    pub width: u32,
    pub height: u32,
    pub active_area: Rect,
    /// The part to show, in sensor coordinates.
    pub crop: Rect,
    /// EXIF orientation, 1 to 8.
    pub orientation: u8,
    /// Colors of the 2 x 2 block at the corner of the whole sensor, such as
    /// "RGGB", row by row. `black` and `white` use the same order.
    pub cfa: String,
    pub black: [f32; 4],
    pub white: [f32; 4],
    pub as_shot: AsShot,
    pub color: ColorProfile,
    pub gain_map: Option<GainMap>,
    /// Stops that belong to the normal look of the photo, from DNG
    /// `BaselineExposure` or known for the camera. The engine adds them to the
    /// exposure parameter.
    pub baseline_exposure: f64,
    pub look: Look,
    /// Things in the file that are not supported and were left out.
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct RawFrame {
    pub info: RawInfo,
    /// One value per photosite, row by row.
    pub samples: Vec<u16>,
    pub shot: Shot,
}
