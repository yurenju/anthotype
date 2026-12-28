use serde::{Deserialize, Serialize};
use std::fmt;

/// Numerator and denominator, the way cameras write them. Never divided by 0.
pub type Fraction = [u32; 2];

/// What the camera wrote about the moment of the shot, for an exported file.
/// Fields that the original does not have are `None`. This is not a part of
/// `RawInfo`, because that ends up in reports and this has the place.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Shot {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens_make: Option<String>,
    pub lens_model: Option<String>,
    /// Clock at the place of the shot, as "2026:06:18 08:47:35".
    pub time: Option<String>,
    /// Digits after the decimal point of the seconds.
    pub subseconds: Option<String>,
    /// Of the clock from UTC, as "+08:00".
    pub offset: Option<String>,
    /// Seconds.
    pub exposure_time: Option<Fraction>,
    pub aperture: Option<Fraction>,
    pub iso: Option<u32>,
    /// In stops.
    pub exposure_compensation: Option<[i32; 2]>,
    /// Millimeters.
    pub focal_length: Option<Fraction>,
    pub place: Option<Place>,
}

#[derive(Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Place {
    /// Degrees, minutes and seconds.
    pub latitude: [Fraction; 3],
    pub is_south: bool,
    pub longitude: [Fraction; 3],
    pub is_west: bool,
    /// Meters.
    pub altitude: Option<Fraction>,
    pub is_below_sea: bool,
}

/// Without the values, so that no message can have them.
impl fmt::Debug for Place {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Place(hidden)")
    }
}
