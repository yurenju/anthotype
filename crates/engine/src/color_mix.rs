//! Edits that change one color of the photo and leave the others alone.

use crate::params::AMOUNT_RANGE;
use anthotype_frame::color::{Mat3, Vec3, apply};
use anthotype_frame::{Error, ErrorCode, Result};
use serde::{Deserialize, Serialize};
use std::array;
use std::f64::consts::TAU;

/// One edit for each of eight colors. In between, places get a share of both.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ColorMix {
    pub red: ColorEdit,
    pub orange: ColorEdit,
    pub yellow: ColorEdit,
    pub green: ColorEdit,
    pub aqua: ColorEdit,
    pub blue: ColorEdit,
    pub purple: ColorEdit,
    pub magenta: ColorEdit,
}

/// All from -100 to 100.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct ColorEdit {
    /// The ends are the colors before and after this one.
    pub hue: f64,
    /// -100 is gray.
    pub saturation: f64,
    pub luminance: f64,
}

const COLORS: usize = 8;
/// Where the colors are, as hues of Oklab in degrees.
const HUES: [f64; COLORS] = [27.0, 55.0, 95.0, 130.0, 195.0, 262.0, 300.0, 342.0];
/// Factor for how colorful a place is at 100, minus 1.
const SATURATION_MOST: f64 = 0.9;
/// Stops at 100.
const LUMINANCE_STOPS: f64 = 0.75;

/// How colorful a place has to be, as chroma of Oklab, for its color to be
/// changed at all, and for all of the change. Gray has no hue, and close to it,
/// the hue is mostly noise.
pub(crate) const GRAY: f64 = 0.004;
pub(crate) const COLORED: f64 = 0.03;

/// How much of the edit of each color a place gets, in the order of
/// `ColorMix`. They add up to 1, and to less close to gray. `to_cones` is for
/// the space that `color` is in.
pub(crate) fn shares(to_cones: &Mat3, color: Vec3) -> [f64; COLORS] {
    let root = apply(to_cones, color).map(f64::cbrt);
    let dot = |row: Vec3| row.iter().zip(root).map(|(a, b)| a * b).sum::<f64>();
    let a = dot([1.9779984951, -2.4285922050, 0.4505937099]);
    let b = dot([0.0259040371, 0.7827717662, -0.8086757660]);
    let strength = smoothstep(GRAY, COLORED, a.hypot(b));
    let hue = b.atan2(a).to_degrees();
    let after = |color: usize| (hue - HUES[color]).rem_euclid(360.0);
    // The closest one before it.
    let low = (0..COLORS)
        .min_by(|i, j| after(*i).total_cmp(&after(*j)))
        .unwrap_or_default();
    let high = (low + 1) % COLORS;
    let share = smoothstep(0.0, (HUES[high] - HUES[low]).rem_euclid(360.0), after(low));
    let mut shares = [0.0; COLORS];
    shares[low] = strength * (1.0 - share);
    shares[high] = strength * share;
    shares
}

fn smoothstep(from: f64, to: f64, v: f64) -> f64 {
    let t = ((v - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

impl ColorMix {
    fn edits(&self) -> [(&'static str, ColorEdit); COLORS] {
        [
            ("red", self.red),
            ("orange", self.orange),
            ("yellow", self.yellow),
            ("green", self.green),
            ("aqua", self.aqua),
            ("blue", self.blue),
            ("purple", self.purple),
            ("magenta", self.magenta),
        ]
    }

    pub(crate) fn check(&self) -> Result<()> {
        for (color, edit) in self.edits() {
            for (name, value) in [
                ("hue", edit.hue),
                ("saturation", edit.saturation),
                ("luminance", edit.luminance),
            ] {
                if !AMOUNT_RANGE.contains(&value) {
                    let (min, max) = (AMOUNT_RANGE.start(), AMOUNT_RANGE.end());
                    let message =
                        format!("colorMix.{color}.{name} is {value}, expected {min} to {max}");
                    return Err(Error::new(ErrorCode::ParamsInvalid, "params", message));
                }
            }
        }
        Ok(())
    }

    pub(crate) fn is_neutral(&self) -> bool {
        *self == Self::default()
    }

    /// For the shader: how far the hue turns in radians, what the saturation
    /// adds to a factor of 1, stops, and the hue where the color is.
    pub(crate) fn for_gpu(&self) -> [[f32; 4]; COLORS] {
        let edits = self.edits();
        array::from_fn(|i| {
            let (_, edit) = edits[i];
            let distance = |from: usize, to: usize| {
                (HUES[to % COLORS] - HUES[from % COLORS]).rem_euclid(360.0)
            };
            let reach = if edit.hue < 0.0 {
                distance(i + COLORS - 1, i)
            } else {
                distance(i, i + 1)
            };
            let saturation = edit.saturation / 100.0;
            [
                edit.hue / 100.0 * reach / 360.0 * TAU,
                saturation
                    * if saturation > 0.0 {
                        SATURATION_MOST
                    } else {
                        1.0
                    },
                edit.luminance / 100.0 * LUMINANCE_STOPS,
                HUES[i] / 360.0 * TAU,
            ]
            .map(|v| v as f32)
        })
    }
}
