use crate::color::{self, Mat3, Vec3};
use crate::temperature;
use serde::{Deserialize, Serialize};

/// Camera color measured under one light.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Calibration {
    /// The light, as kelvin and tint.
    pub temperature: f64,
    pub tint: f64,
    pub xyz_to_camera: Mat3,
    /// DNG `ForwardMatrix`: balanced reference camera color to XYZ under D50.
    pub forward: Option<Mat3>,
    /// DNG `AnalogBalance` x `CameraCalibration`: reference camera to this
    /// one. Already part of `xyz_to_camera`.
    pub reference_to_camera: Mat3,
}

/// One to three calibrations, sorted by temperature.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct ColorProfile {
    pub calibrations: Vec<Calibration>,
}

impl ColorProfile {
    /// Mixes the calibrations for a light.
    fn at(&self, white_xy: [f64; 2]) -> Calibration {
        let light = temperature::from_xy(white_xy);
        match self.calibrations.as_slice() {
            [a, b, c] => Self::mix_three([a, b, c], light),
            _ => self.mix_two(light),
        }
    }

    /// The closer a calibration is to the light, the more it counts. One made
    /// for exactly this light is used alone: Pixel phones store one for the
    /// light of each shot.
    fn mix_three(all: [&Calibration; 3], (kelvin, tint): (f64, f64)) -> Calibration {
        // Reciprocal megakelvin and tint. 10 of either is a similar step.
        let weights = all.map(|c| {
            let distance = (1e6 / c.temperature - 1e6 / kelvin).hypot(c.tint - tint);
            1.0 / (distance.powi(2) + 1e-6)
        });
        let sum: f64 = weights.iter().sum();
        let mix = |matrix: fn(&Calibration) -> &Mat3| {
            let mut out = [[0.0; 3]; 3];
            for (calibration, weight) in all.iter().zip(weights) {
                for (row, from) in out.iter_mut().zip(matrix(calibration)) {
                    for (value, from) in row.iter_mut().zip(from) {
                        *value += from * weight / sum;
                    }
                }
            }
            out
        };
        let has_forward = all.iter().all(|c| c.forward.is_some());
        Calibration {
            temperature: kelvin,
            tint,
            xyz_to_camera: mix(|c| &c.xyz_to_camera),
            forward: has_forward.then(|| mix(|c| c.forward.as_ref().expect("checked above"))),
            reference_to_camera: mix(|c| &c.reference_to_camera),
        }
    }

    /// Linear in 1 / temperature, as the DNG specification says (chapter 6,
    /// "Mapping Camera Color Space to CIE XYZ Space").
    fn mix_two(&self, (kelvin, tint): (f64, f64)) -> Calibration {
        let first = self.calibrations.first().expect("a profile has a matrix");
        let last = self.calibrations.last().expect("a profile has a matrix");
        let kelvin = kelvin.clamp(first.temperature, last.temperature);
        let t = if first.temperature == last.temperature {
            0.0
        } else {
            (1.0 / kelvin - 1.0 / first.temperature)
                / (1.0 / last.temperature - 1.0 / first.temperature)
        };
        let mix = |a: &Mat3, b: &Mat3| {
            let mut out = *a;
            for (row, b) in out.iter_mut().zip(b) {
                for (value, b) in row.iter_mut().zip(b) {
                    *value += (b - *value) * t;
                }
            }
            out
        };
        Calibration {
            temperature: kelvin,
            tint,
            xyz_to_camera: mix(&first.xyz_to_camera, &last.xyz_to_camera),
            forward: first.forward.zip(last.forward).map(|(a, b)| mix(&a, &b)),
            reference_to_camera: mix(&first.reference_to_camera, &last.reference_to_camera),
        }
    }

    /// Camera color of a neutral surface in this light. The largest channel
    /// is 1. `None` when the matrices make no sense for it.
    pub fn neutral(&self, white_xy: [f64; 2]) -> Option<Vec3> {
        let xyz = color::xy_to_xyz(white_xy);
        normalize_neutral(color::apply(&self.at(white_xy).xyz_to_camera, xyz))
    }

    /// The light in which a neutral surface has this camera color. The matrix
    /// depends on the light, so this repeats until it settles.
    pub fn white_xy(&self, neutral: Vec3) -> Option<[f64; 2]> {
        let mut xy = color::D50;
        for _ in 0..50 {
            let inverse = color::invert(&self.at(xy).xyz_to_camera)?;
            let next = color::xyz_to_xy(color::apply(&inverse, neutral))?;
            let moved = (next[0] - xy[0]).abs() + (next[1] - xy[1]).abs();
            // Half steps, because full ones can jump between two answers.
            xy = [(xy[0] + next[0]) / 2.0, (xy[1] + next[1]) / 2.0];
            if moved < 1e-9 {
                break;
            }
        }
        Some(xy)
    }

    /// Matrix from white-balanced camera color to linear Rec.2020. Balanced
    /// means divided by `neutral`, so (1, 1, 1) becomes white.
    pub fn balanced_to_rec2020(&self, white_xy: [f64; 2], neutral: Vec3) -> Option<Mat3> {
        let calibration = self.at(white_xy);
        let (camera_to_xyz, xyz_white) = match calibration.forward {
            Some(forward) => {
                let to_reference = color::invert(&calibration.reference_to_camera)?;
                let reference_neutral = color::apply(&to_reference, neutral);
                let balance = color::diagonal(reference_neutral.map(|v| 1.0 / v));
                let balanced = color::multiply(&balance, &to_reference);
                (color::multiply(&forward, &balanced), color::D50)
            }
            None => (color::invert(&calibration.xyz_to_camera)?, white_xy),
        };
        let adapt = color::adapt(xyz_white, color::D65);
        let to_rec2020 = color::multiply(&color::xyz_to_rec2020(), &adapt);
        let from_camera = color::multiply(&to_rec2020, &camera_to_xyz);
        let from_balanced = color::multiply(&from_camera, &color::diagonal(neutral));
        // Neutral must stay neutral, also when the shot's white balance and
        // the matrices disagree slightly.
        let white = color::apply(&from_balanced, [1.0; 3]);
        if white.iter().any(|v| !v.is_finite() || *v <= 0.0) {
            return None;
        }
        Some(color::multiply(
            &color::diagonal(white.map(|v| 1.0 / v)),
            &from_balanced,
        ))
    }
}

/// Scales a neutral so its largest channel is 1.
pub fn normalize_neutral(neutral: Vec3) -> Option<Vec3> {
    let max = neutral.iter().copied().fold(0.0, f64::max);
    let valid = neutral.iter().all(|v| v.is_finite() && *v > max * 1e-3);
    valid.then(|| neutral.map(|v| v / max))
}

#[cfg(test)]
mod tests {
    use super::*;

    const IDENTITY: Mat3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

    // Olympus E-M5 Mark II matrices, as published by Adobe.
    fn profile() -> ColorProfile {
        let calibration = |temperature, xyz_to_camera| Calibration {
            temperature,
            tint: 0.0,
            xyz_to_camera,
            forward: None,
            reference_to_camera: IDENTITY,
        };
        ColorProfile {
            calibrations: vec![
                calibration(
                    2856.0,
                    [
                        [1.0666, -0.4647, 0.0038],
                        [-0.3405, 1.1699, 0.1920],
                        [-0.0415, 0.1123, 0.6411],
                    ],
                ),
                calibration(
                    6504.0,
                    [
                        [0.9422, -0.3258, -0.0711],
                        [-0.2655, 1.0898, 0.2015],
                        [-0.0512, 0.1354, 0.5512],
                    ],
                ),
            ],
        }
    }

    fn assert_close<const N: usize>(actual: [f64; N], expected: [f64; N], tolerance: f64) {
        let close = actual
            .iter()
            .zip(&expected)
            .all(|(a, e)| (a - e).abs() <= tolerance);
        assert!(close, "expected {expected:?}, got {actual:?}");
    }

    #[test]
    fn mixes_calibrations_in_reciprocal_temperature() {
        // 1 / 3969.1 is halfway between 1 / 2856 and 1 / 6504.
        let middle = profile().at(temperature::to_xy(3969.1, 0.0));
        let expected = (1.0666 + 0.9422) / 2.0;
        assert!((middle.xyz_to_camera[0][0] - expected).abs() < 1e-4);
        // Lights outside the measured range use the nearest measurement.
        let cold = profile().at(temperature::to_xy(12_000.0, 0.0));
        assert_eq!(cold.xyz_to_camera[0][0], 0.9422);
    }

    #[test]
    fn a_third_calibration_counts_most_near_its_light() {
        let mut profile = profile();
        let mut own = profile.calibrations[0].clone();
        (own.temperature, own.tint) = (4000.0, 20.0);
        own.xyz_to_camera[0][0] = 5.0;
        profile.calibrations.insert(1, own);
        let red = |temperature, tint| {
            let light = temperature::to_xy(temperature, tint);
            profile.at(light).xyz_to_camera[0][0]
        };
        assert!((red(4000.0, 20.0) - 5.0).abs() < 1e-3);
        assert!((red(2856.0, 0.0) - 1.0666).abs() < 1e-3);
        assert!((red(6504.0, 0.0) - 0.9422).abs() < 1e-3);
        // Going away from it, its share falls.
        assert!(red(4000.0, 40.0) < 5.0 && red(4000.0, 80.0) < red(4000.0, 40.0));
    }

    #[test]
    fn neutral_under_d65_by_hand() {
        // XYZ of D65 (0.95046, 1, 1.08906) times the D65 matrix, over its
        // largest channel: (0.49228, 1.05689, 0.68702) / 1.05689.
        let neutral = profile().neutral(color::D65).unwrap();
        assert_close(neutral, [0.4658, 1.0, 0.6500], 1e-3);
    }

    #[test]
    fn finds_the_light_of_a_neutral() {
        for xy in [
            [0.44757, 0.40745],
            [0.3457, 0.3585],
            [0.29, 0.30],
            [0.38, 0.40],
        ] {
            let neutral = profile().neutral(xy).unwrap();
            assert_close(profile().white_xy(neutral).unwrap(), xy, 1e-6);
        }
    }

    #[test]
    fn broken_neutrals_are_rejected() {
        assert_eq!(normalize_neutral([f64::NAN, 1.0, 1.0]), None);
        assert_eq!(normalize_neutral([0.0, 1.0, 1.0]), None);
        assert_eq!(normalize_neutral([1.0, 2.0, 0.5]), Some([0.5, 1.0, 0.25]));
    }

    #[test]
    fn forward_matrix_and_color_matrix_agree_when_built_from_each_other() {
        // A forward matrix is the inverse color matrix, adapted to D50 and
        // applied to balanced color.
        let mut profile = profile();
        profile.calibrations.remove(0);
        let xy = color::D65;
        let neutral = profile.neutral(xy).unwrap();
        let without = profile.balanced_to_rec2020(xy, neutral).unwrap();

        let calibration = &mut profile.calibrations[0];
        let inverse = color::invert(&calibration.xyz_to_camera).unwrap();
        let raw = color::apply(&calibration.xyz_to_camera, color::xy_to_xyz(xy));
        let adapted = color::multiply(&color::adapt(xy, color::D50), &inverse);
        let forward = color::multiply(&adapted, &color::diagonal(raw));
        calibration.forward = Some(forward);
        let with = profile.balanced_to_rec2020(xy, neutral).unwrap();
        for (a, b) in with.iter().zip(&without) {
            assert_close(*a, *b, 1e-9);
        }
        // White stays white.
        assert_close(color::apply(&with, [1.0; 3]), [1.0; 3], 1e-9);
    }
}
