//! Edits that only change a part of the photo. The parts are described by a few
//! numbers and computed for every pixel, so that they look the same at every
//! size.

use crate::crop::Picture;
use crate::params::{AMOUNT_RANGE, EXPOSURE_RANGE, STRENGTH_RANGE};
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{Error, ErrorCode, Result, temperature};
use serde::{Deserialize, Serialize};
use std::ops::RangeInclusive;

/// Limits of the shader, which has room for as many. Never lower them: photos
/// that were stored with more would not open anymore.
pub const MASKS: usize = 16;
/// In all masks together.
pub const SHAPES: usize = 32;

/// A photo is 1 wide and high. Masks may reach out of it, but not without end.
const PLACE_RANGE: RangeInclusive<f64> = -10.0..=10.0;
const ANGLE_RANGE: RangeInclusive<f64> = -360.0..=360.0;
/// Shapes that are smaller than this have no size.
const SMALLEST: f64 = 1e-4;
/// The shader cannot fade over no distance at all.
const SHARPEST: f64 = 0.002;

/// What a temperature of 100 does: the photo becomes as much warmer as when the
/// light is said to be bluer by this many mired. Compared with Lightroom.
const TEMPERATURE_MIRED: f64 = 120.0;
/// The same for the tint, in its unit for the whole photo. Estimated: there was no
/// photo to compare.
const TINT: f64 = 60.0;
/// The light that both start from.
const LIGHT: f64 = 5500.0;

/// One set of edits, and the shapes that say where it applies.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Mask {
    /// Only for the page, like the number, which is a part of its name.
    pub id: String,
    pub number: u32,
    #[serde(default = "yes")]
    pub enabled: bool,
    /// The first one is always added. The others change what is there already, in
    /// their order.
    pub shapes: Vec<MaskShape>,
    #[serde(default)]
    pub amounts: MaskAmounts,
}

fn yes() -> bool {
    true
}

fn half() -> f64 {
    50.0
}

/// Places are on the photo after the orientation from the camera and before the
/// crop, from 0 to 1.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind", deny_unknown_fields)]
pub enum MaskShape {
    /// Applies fully before `from`, not at all behind `to`, and fades in between.
    Linear {
        #[serde(default)]
        op: MaskOp,
        /// Applies where it would not, and the other way round.
        #[serde(default)]
        invert: bool,
        from: [f64; 2],
        to: [f64; 2],
    },
    /// Applies inside of an ellipse.
    Radial {
        #[serde(default)]
        op: MaskOp,
        #[serde(default)]
        invert: bool,
        center: [f64; 2],
        /// Shares of the long side of the photo.
        radius: [f64; 2],
        /// Degrees clockwise.
        #[serde(default)]
        angle: f64,
        /// How far it fades from its edge towards the center, from 0 to 100.
        #[serde(default = "half")]
        softness: f64,
    },
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum MaskOp {
    #[default]
    Add,
    Subtract,
}

/// On top of the edits of the whole photo. Overlapping masks add up.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct MaskAmounts {
    /// Stops. All others are from -100 to 100.
    pub exposure: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub whites: f64,
    pub blacks: f64,
    /// Positive is warmer than the rest of the photo.
    pub temperature: f64,
    /// Positive is more magenta.
    pub tint: f64,
    pub saturation: f64,
    pub texture: f64,
    pub clarity: f64,
    pub dehaze: f64,
}

fn invalid(message: String) -> Error {
    Error::new(ErrorCode::ParamsInvalid, "params", message)
}

/// Checks everything, and says which field is wrong.
pub(crate) fn check(masks: &[Mask]) -> Result<()> {
    if masks.len() > MASKS {
        let count = masks.len();
        return Err(invalid(format!(
            "masks has {count}, expected up to {MASKS}"
        )));
    }
    let shapes: usize = masks.iter().map(|mask| mask.shapes.len()).sum();
    if shapes > SHAPES {
        return Err(invalid(format!(
            "masks has {shapes} shapes, expected up to {SHAPES}"
        )));
    }
    for (i, mask) in masks.iter().enumerate() {
        let name = format!("masks[{i}]");
        mask.amounts.check(&format!("{name}.amounts"))?;
        let Some(first) = mask.shapes.first() else {
            return Err(invalid(format!("{name}.shapes is empty")));
        };
        if first.op() != MaskOp::Add {
            return Err(invalid(format!("{name}.shapes[0].op has to be add")));
        }
        for (j, shape) in mask.shapes.iter().enumerate() {
            shape.check(&format!("{name}.shapes[{j}]"))?;
        }
    }
    Ok(())
}

fn check_range(name: &str, value: f64, range: &RangeInclusive<f64>) -> Result<()> {
    if range.contains(&value) {
        return Ok(());
    }
    let (min, max) = (range.start(), range.end());
    Err(invalid(format!(
        "{name} is {value}, expected {min} to {max}"
    )))
}

impl MaskAmounts {
    fn check(&self, name: &str) -> Result<()> {
        check_range(&format!("{name}.exposure"), self.exposure, &EXPOSURE_RANGE)?;
        for (field, amount) in [
            ("contrast", self.contrast),
            ("highlights", self.highlights),
            ("shadows", self.shadows),
            ("whites", self.whites),
            ("blacks", self.blacks),
            ("temperature", self.temperature),
            ("tint", self.tint),
            ("saturation", self.saturation),
            ("texture", self.texture),
            ("clarity", self.clarity),
            ("dehaze", self.dehaze),
        ] {
            check_range(&format!("{name}.{field}"), amount, &AMOUNT_RANGE)?;
        }
        Ok(())
    }
}

impl MaskShape {
    fn op(&self) -> MaskOp {
        match self {
            Self::Linear { op, .. } | Self::Radial { op, .. } => *op,
        }
    }

    fn check(&self, name: &str) -> Result<()> {
        let check_place = |field: &str, place: &[f64; 2]| {
            for (i, value) in place.iter().enumerate() {
                check_range(&format!("{name}.{field}[{i}]"), *value, &PLACE_RANGE)?;
            }
            Ok(())
        };
        match self {
            Self::Linear { from, to, .. } => {
                check_place("from", from)?;
                check_place("to", to)?;
                if (to[0] - from[0]).hypot(to[1] - from[1]) < SMALLEST {
                    return Err(invalid(format!("{name}.to is the same place as from")));
                }
            }
            Self::Radial {
                center,
                radius,
                angle,
                softness,
                ..
            } => {
                check_place("center", center)?;
                for (i, value) in radius.iter().enumerate() {
                    let range = SMALLEST..=*PLACE_RANGE.end();
                    check_range(&format!("{name}.radius[{i}]"), *value, &range)?;
                }
                check_range(&format!("{name}.angle"), *angle, &ANGLE_RANGE)?;
                check_range(&format!("{name}.softness"), *softness, &STRENGTH_RANGE)?;
            }
        }
        Ok(())
    }
}

/// Same as in develop.wgsl.
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct GpuShape {
    across: [f32; 3],
    start: f32,
    down: [f32; 3],
    flags: u32,
}

const INVERTED: u32 = 1;
const SUBTRACTED: u32 = 2;

/// Same as in develop.wgsl.
#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct GpuMask {
    /// Which of the shapes are its own: from the first one to before the end.
    first: u32,
    end: u32,
    unused: [u32; 2],
    light: [f32; 4],
    color: [f32; 4],
    effects: [f32; 4],
}

/// The masks that are turned on. Those that are off are behind them, without edits,
/// because the page can still ask where they are.
#[derive(Clone)]
pub(crate) struct GpuMasks {
    pub count: u32,
    /// The one that is painted over the picture, or -1.
    pub shown: i32,
    pub masks: [GpuMask; MASKS],
    pub shapes: [GpuShape; SHAPES],
}

impl GpuMasks {
    /// `photo` is the size of the stored photo and `orientation` the EXIF one.
    pub fn new(masks: &[Mask], photo: (u32, u32), orientation: u8) -> Self {
        let mut out = Self {
            count: 0,
            shown: -1,
            masks: bytemuck::Zeroable::zeroed(),
            shapes: bytemuck::Zeroable::zeroed(),
        };
        let upright = Upright::new(photo, orientation);
        let (on, off): (Vec<_>, Vec<_>) = masks.iter().partition(|mask| mask.enabled);
        out.count = on.len() as u32;
        let mut first = 0;
        for (place, mask) in out.masks.iter_mut().zip(on.into_iter().chain(off)) {
            let amounts = if mask.enabled {
                mask.amounts
            } else {
                MaskAmounts::default()
            };
            // `check` made sure that there is room for all of them.
            let end = first + mask.shapes.len();
            for (place, shape) in out.shapes[first..end].iter_mut().zip(&mask.shapes) {
                *place = shape.for_gpu(&upright);
            }
            *place = amounts.for_gpu(first as u32, end as u32);
            first = end;
        }
        out
    }

    /// Paints one of the masks that this was made from. Only call it once.
    pub fn show(&mut self, masks: &[Mask], index: Option<usize>) {
        let Some((i, mask)) = index.and_then(|i| Some((i, masks.get(i)?))) else {
            return;
        };
        let same = |other: &&Mask| other.enabled == mask.enabled;
        let place = masks[..i].iter().filter(same).count();
        if mask.enabled {
            self.shown = place as i32;
        } else {
            let end = self.count as usize;
            self.masks[end] = self.masks[end + place];
            self.shown = end as i32;
            self.count += 1;
        }
    }
}

impl MaskAmounts {
    fn for_gpu(&self, first: u32, end: u32) -> GpuMask {
        let amounts = |v: [f64; 4]| v.map(|v| (v / 100.0) as f32);
        let light = [self.contrast, self.highlights, self.shadows];
        let [contrast, highlights, shadows] = light.map(|v| (v / 100.0) as f32);
        GpuMask {
            first,
            end,
            unused: [0; 2],
            light: [self.exposure as f32, contrast, highlights, shadows],
            color: amounts([self.whites, self.blacks, self.temperature, self.tint]),
            effects: amounts([self.saturation, self.texture, self.clarity, self.dehaze]),
        }
    }
}

/// The photo as the user sees it before the crop. Lengths are shares of its long
/// side, so that they are the same in both directions.
struct Upright {
    size: [f64; 2],
    /// Rows of the matrix from a place in the stored photo, from 0 to 1.
    from_stored: [Vec3; 2],
}

impl Upright {
    fn new(photo: (u32, u32), orientation: u8) -> Self {
        let long = f64::from(photo.0.max(photo.1));
        let picture = Picture::upright(photo, orientation);
        let row = |step: [f64; 2]| {
            // The steps are at right angles, so their transpose is the way back.
            let origin = picture.origin[0] * step[0] + picture.origin[1] * step[1];
            [
                step[0] * f64::from(photo.0) / long,
                step[1] * f64::from(photo.1) / long,
                -origin / long,
            ]
        };
        Self {
            size: [picture.size.0, picture.size.1].map(|v| f64::from(v) / long),
            from_stored: [row(picture.step_x), row(picture.step_y)],
        }
    }

    fn at(&self, place: [f64; 2]) -> [f64; 2] {
        [place[0] * self.size[0], place[1] * self.size[1]]
    }

    /// Row for how far a place is from `start` in a direction.
    fn row(&self, start: [f64; 2], direction: [f64; 2]) -> [f32; 3] {
        let [x, y] = self.from_stored;
        let mut row = [0, 1, 2].map(|i| x[i] * direction[0] + y[i] * direction[1]);
        row[2] -= start[0] * direction[0] + start[1] * direction[1];
        row.map(|v| v as f32)
    }
}

impl MaskShape {
    fn for_gpu(&self, photo: &Upright) -> GpuShape {
        let (Self::Linear { invert, .. } | Self::Radial { invert, .. }) = self;
        let mut flags = if *invert { INVERTED } else { 0 };
        if self.op() == MaskOp::Subtract {
            flags |= SUBTRACTED;
        }
        match self {
            Self::Linear { from, to, .. } => {
                let (from, to) = (photo.at(*from), photo.at(*to));
                let (x, y) = (to[0] - from[0], to[1] - from[1]);
                let length = x * x + y * y;
                GpuShape {
                    across: photo.row(from, [x / length, y / length]),
                    start: -1.0,
                    down: [0.0; 3],
                    flags,
                }
            }
            Self::Radial {
                center,
                radius,
                angle,
                softness,
                ..
            } => {
                let center = photo.at(*center);
                let (sin, cos) = angle.to_radians().sin_cos();
                GpuShape {
                    across: photo.row(center, [cos / radius[0], sin / radius[0]]),
                    start: (1.0 - (softness / 100.0).max(SHARPEST)) as f32,
                    down: photo.row(center, [-sin / radius[1], cos / radius[1]]),
                    flags,
                }
            }
        }
    }
}

/// Factors for linear Rec.2020 that make a whole photo warmer and more magenta, by
/// amounts from -100 to 100. Gray keeps its brightness. Same as in develop.wgsl.
pub(crate) fn relative_balance(temperature: f64, tint: f64) -> Vec3 {
    let [warmer, more_magenta] = balance_for_gpu().map(|v| v.map(f64::from));
    let balance =
        [0, 1, 2].map(|i| ((temperature * warmer[i] + tint * more_magenta[i]) / 100.0).exp2());
    let shares = color::rec2020_luminance();
    let brightness: f64 = (0..3).map(|i| shares[i] * balance[i]).sum();
    balance.map(|v| v / brightness)
}

/// Exponents of 2 for linear Rec.2020 that make a photo warmer and more magenta.
/// Gray gets as much brighter or darker, which the shader takes back.
pub(crate) fn balance_for_gpu() -> [[f32; 4]; 2] {
    let white = |mired: f64, tint: f64| {
        let xyz = color::xy_to_xyz(temperature::to_xy(1e6 / mired, tint));
        color::apply(&color::xyz_to_rec2020(), xyz)
    };
    let from = white(1e6 / LIGHT, 0.0);
    [
        white(1e6 / LIGHT - TEMPERATURE_MIRED, 0.0),
        white(1e6 / LIGHT, TINT),
    ]
    .map(|light| {
        let [r, g, b] = [0, 1, 2].map(|i| (from[i] / light[i]).log2() as f32);
        [r, g, b, 0.0]
    })
}
