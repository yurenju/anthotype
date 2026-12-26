//! How a photo looks before any edit: the part of a camera profile that is a
//! matter of taste, not of measuring color. All of it works on linear ProPhoto
//! RGB, as the DNG specification defines.

use half::f16;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Look {
    /// DNG `ProfileGainTableMap`, applied before the exposure.
    pub local_gain: Option<LocalGainMap>,
    /// DNG `ProfileLookTable`, applied after the exposure.
    pub table: Option<LookTable>,
    /// DNG `ProfileToneCurve`, applied last: at least two points from linear
    /// input to linear output, with rising input. `None` means `default_tone`.
    pub tone_curve: Option<Vec<[f64; 2]>>,
}

/// Brightness factors that depend on the place in the photo and on how bright
/// the pixel is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalGainMap {
    pub columns: u32,
    pub rows: u32,
    /// Grid position of the first point and distance between points (x, y), as
    /// a fraction of the active area.
    pub origin: [f64; 2],
    pub spacing: [f64; 2],
    /// Number of factors per point, from black to white.
    pub steps: u32,
    /// Shares of red, green, blue, the smallest and the largest channel in the
    /// brightness that selects a factor.
    pub input_weights: [f32; 5],
    /// Point by point, row by row.
    #[serde(with = "packed")]
    pub gains: Vec<f16>,
}

/// Changes to hue, saturation and value (HSV).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LookTable {
    pub hues: u32,
    pub saturations: u32,
    pub values: u32,
    /// Whether value goes through the sRGB curve before and back after.
    pub srgb_value: bool,
    /// Degrees to add to the hue, factors on saturation and value, and an
    /// unused number. Saturation changes fastest, then hue, then value.
    #[serde(with = "packed")]
    pub entries: Vec<[f16; 4]>,
}

/// The tone curve for files without their own. Brightens the middle, and keeps
/// black, white and detail near them.
///
/// The three constants were fitted to how Lightroom renders photos with its
/// default settings.
pub fn default_tone(x: f64) -> f64 {
    const TOE: f64 = 0.2;
    const A: f64 = 3.0;
    const B: f64 = 24.5;
    let x = x.clamp(0.0, 1.0);
    x * (TOE + (1.0 + A + B - TOE) * x) / (1.0 + A * x + B * x * x)
}

impl Look {
    /// The tone curve at `count` evenly spaced inputs from 0 to 1.
    pub fn sample_tone(&self, count: usize) -> Vec<f64> {
        let inputs = (0..count).map(|i| i as f64 / (count - 1) as f64);
        match &self.tone_curve {
            None => inputs.map(default_tone).collect(),
            Some(points) => {
                let bends = spline_bends(points);
                inputs
                    .map(|x| spline(points, &bends, x).clamp(0.0, 1.0))
                    .collect()
            }
        }
    }
}

/// Second derivatives of the natural cubic spline through the points.
fn spline_bends(points: &[[f64; 2]]) -> Vec<f64> {
    let n = points.len();
    let mut bends = vec![0.0; n];
    // Thomas algorithm for the tridiagonal system.
    let mut upper = vec![0.0; n];
    for i in 1..n - 1 {
        let [x0, y0] = points[i - 1];
        let [x1, y1] = points[i];
        let [x2, y2] = points[i + 1];
        let (left, right) = (x1 - x0, x2 - x1);
        let target = 6.0 * ((y2 - y1) / right - (y1 - y0) / left);
        let pivot = 2.0 * (left + right) - left * upper[i - 1];
        upper[i] = right / pivot;
        bends[i] = (target - left * bends[i - 1]) / pivot;
    }
    for i in (1..n - 1).rev() {
        bends[i] -= upper[i] * bends[i + 1];
    }
    bends
}

/// Flat outside the points.
fn spline(points: &[[f64; 2]], bends: &[f64], x: f64) -> f64 {
    let next = points.partition_point(|p| p[0] < x);
    if next == 0 {
        return points[0][1];
    }
    if next == points.len() {
        return points[next - 1][1];
    }
    let ([x0, y0], [x1, y1]) = (points[next - 1], points[next]);
    let width = x1 - x0;
    let (a, b) = ((x1 - x) / width, (x - x0) / width);
    let bend = (a.powi(3) - a) * bends[next - 1] + (b.powi(3) - b) * bends[next];
    a * y0 + b * y1 + bend * width * width / 6.0
}

/// Large tables as base64 of their little-endian bytes. As lists of numbers
/// they would make the JSON several times larger and slow to read.
mod packed {
    use base64::prelude::{BASE64_STANDARD, Engine};
    use serde::{Deserialize, Deserializer, Serializer, de::Error};

    pub fn serialize<T: bytemuck::Pod, S: Serializer>(
        values: &[T],
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        serializer.serialize_str(&BASE64_STANDARD.encode(bytemuck::cast_slice::<T, u8>(values)))
    }

    pub fn deserialize<'de, T: bytemuck::Pod, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Vec<T>, D::Error> {
        let text = String::deserialize(deserializer)?;
        let bytes = BASE64_STANDARD.decode(text).map_err(D::Error::custom)?;
        if bytes.len() % size_of::<T>() != 0 {
            return Err(D::Error::custom("the table is cut short"));
        }
        Ok(bytemuck::pod_collect_to_vec(&bytes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_tone_rises_from_black_to_white() {
        assert_eq!(default_tone(0.0), 0.0);
        assert!((default_tone(1.0) - 1.0).abs() < 1e-12);
        let samples = Look::default().sample_tone(1000);
        assert!(samples.is_sorted_by(|a, b| a < b));
    }

    #[test]
    fn tone_curve_follows_its_points() {
        // By hand: with one inner point, the spline bends there by
        // 6 * ((0.2 / 0.5) - (0.8 / 0.5)) / 2 = -3.6. A quarter of the way,
        // that adds (0.125 - 0.5) * -3.6 * 0.25 / 6 = 0.05625 to 0.4.
        let look = Look {
            tone_curve: Some(vec![[0.0, 0.0], [0.5, 0.8], [1.0, 1.0]]),
            ..Default::default()
        };
        let samples = look.sample_tone(5);
        for (actual, expected) in samples.iter().zip([0.0, 0.45625, 0.8, 0.95625, 1.0]) {
            assert!((actual - expected).abs() < 1e-9, "{samples:?}");
        }
    }

    #[test]
    fn tables_survive_json() {
        let look = Look {
            local_gain: Some(LocalGainMap {
                columns: 1,
                rows: 1,
                origin: [0.0; 2],
                spacing: [1.0; 2],
                steps: 3,
                input_weights: [0.2; 5],
                gains: [0.5, 1.0, 2.0].map(f16::from_f32).to_vec(),
            }),
            table: Some(LookTable {
                hues: 1,
                saturations: 2,
                values: 1,
                srgb_value: true,
                entries: vec![[f16::ONE; 4], [f16::NEG_ONE; 4]],
            }),
            tone_curve: None,
        };
        let json = serde_json::to_string(&look).unwrap();
        assert_eq!(serde_json::from_str::<Look>(&json).unwrap(), look);
    }
}
