//! Which part of the photo the picture shows, and where each of its pixels is
//! in the preview.

use anthotype_frame::{Error, ErrorCode, Rect, Result};
use serde::{Deserialize, Serialize};
use std::ops::RangeInclusive;

pub const ANGLE_RANGE: RangeInclusive<f64> = -45.0..=45.0;
/// How far a frame may reach out of the photo, as a share of its size. Allows
/// for rounding, and is less than half a pixel of the preview.
const TOLERANCE: f64 = 1e-4;

/// Applies after the orientation from the camera: first `flip`, then `turns`,
/// then `angle`, then `frame`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Crop {
    /// Left and right change places.
    pub flip: bool,
    /// Quarter turns clockwise, 0 to 3.
    pub turns: u8,
    /// Degrees that the photo is turned clockwise.
    pub angle: f64,
    /// What the user keeps the frame to. Only for the page, like the next two.
    pub ratio: Ratio,
    /// Whether the long side of the ratio is horizontal.
    pub landscape: bool,
    /// The part of the photo that is left.
    pub frame: Frame,
    /// The last frame that the user chose. Turning the photo may need a smaller
    /// one, which starts from here every time.
    pub chosen: Frame,
}

/// An upright rectangle on the turned photo. Everything is a share of the width
/// or height of the photo after `Crop::turns`.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Frame {
    /// The center.
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum Ratio {
    /// The one of the photo.
    #[default]
    #[serde(rename = "original")]
    Original,
    #[serde(rename = "free")]
    Free,
    #[serde(rename = "1:1")]
    Square,
    #[serde(rename = "5:4")]
    FiveToFour,
    #[serde(rename = "4:3")]
    FourToThree,
    #[serde(rename = "3:2")]
    ThreeToTwo,
    #[serde(rename = "16:9")]
    SixteenToNine,
}

const WHOLE: Frame = Frame {
    x: 0.5,
    y: 0.5,
    width: 1.0,
    height: 1.0,
};

/// The whole photo.
impl Default for Crop {
    fn default() -> Self {
        Self {
            flip: false,
            turns: 0,
            angle: 0.0,
            ratio: Ratio::Original,
            landscape: true,
            frame: WHOLE,
            chosen: WHOLE,
        }
    }
}

fn invalid(message: String) -> Error {
    Error::new(ErrorCode::ParamsInvalid, "params", message)
}

impl Crop {
    /// Checks everything that does not depend on the photo.
    pub(crate) fn check(&self) -> Result<()> {
        let check = |name: &str, value: f64, range: RangeInclusive<f64>| {
            if range.contains(&value) {
                return Ok(());
            }
            let (min, max) = (range.start(), range.end());
            let message = format!("crop.{name} is {value}, expected {min} to {max}");
            Err(invalid(message))
        };
        check("turns", self.turns.into(), 0.0..=3.0)?;
        check("angle", self.angle, ANGLE_RANGE)?;
        for (name, frame) in [("frame", self.frame), ("chosen", self.chosen)] {
            check(&format!("{name}.x"), frame.x, 0.0..=1.0)?;
            check(&format!("{name}.y"), frame.y, 0.0..=1.0)?;
            for (side, length) in [("width", frame.width), ("height", frame.height)] {
                // Turned, a flat frame can be wider than the photo.
                if !(length > 0.0 && length.is_finite()) {
                    let message = format!("crop.{name}.{side} is {length}, expected more than 0");
                    return Err(invalid(message));
                }
            }
        }
        Ok(())
    }

    /// `size` is that of the photo after the orientation from the camera.
    fn check_inside(&self, size: (u32, u32)) -> Result<()> {
        let (width, height) = turn_size(size, self.turns);
        let (width, height) = (f64::from(width), f64::from(height));
        let frame = self.frame;
        let (sin, cos) = self.angle.to_radians().sin_cos();
        let (across, down) = (frame.width * width, frame.height * height);
        // Half of what the corners of the frame take up on the photo.
        let reach_x = (across * cos + down * sin.abs()) / 2.0 / width;
        let reach_y = (across * sin.abs() + down * cos) / 2.0 / height;
        let is_inside = |center: f64, reach: f64| (center - 0.5).abs() + reach <= 0.5 + TOLERANCE;
        if is_inside(frame.x, reach_x) && is_inside(frame.y, reach_y) {
            return Ok(());
        }
        let angle = self.angle;
        let message = format!("crop.frame reaches out of the photo at an angle of {angle}");
        Err(invalid(message))
    }
}

fn turn_size((width, height): (u32, u32), turns: u8) -> (u32, u32) {
    if turns % 2 == 1 {
        (height, width)
    } else {
        (width, height)
    }
}

/// What to show of a photo.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Framing {
    /// The finished picture.
    Crop,
    /// The photo with its flip and quarter turns, but without angle and frame.
    /// This is what the frame is chosen on.
    Whole,
}

/// Where the pixels of a picture are in the preview. Positions are in pixels
/// and count from the corner, so the middle of the first pixel is at 0.5.
#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) struct Picture {
    pub size: (u32, u32),
    /// The position of the picture's corner in the preview, and the steps
    /// there for one pixel to the right and one down.
    pub origin: [f64; 2],
    pub step_x: [f64; 2],
    pub step_y: [f64; 2],
    /// Whether the pixels are between those of the preview.
    pub is_between: bool,
}

impl Picture {
    /// The preview as it is stored.
    pub fn stored(size: (u32, u32)) -> Self {
        Self {
            size,
            origin: [0.0, 0.0],
            step_x: [1.0, 0.0],
            step_y: [0.0, 1.0],
            is_between: false,
        }
    }

    /// A stored photo of this size as the camera was held.
    pub fn upright(size: (u32, u32), orientation: u8) -> Self {
        Self::stored(size).orient(orientation)
    }

    /// `photo` is the size of the stored photo with all its pixels, and
    /// `orientation` the EXIF one, 1 to 8.
    pub fn new(
        preview: (u32, u32),
        photo: (u32, u32),
        orientation: u8,
        crop: Option<&Crop>,
        framing: Framing,
    ) -> Result<Self> {
        let oriented = Self::upright(preview, orientation);
        let Some(crop) = crop else {
            return Ok(oriented);
        };
        let mut picture = oriented;
        if crop.flip {
            picture = picture.flip();
        }
        for _ in 0..crop.turns {
            picture = picture.turn();
        }
        if framing == Framing::Whole {
            return Ok(picture);
        }
        crop.check_inside(turn_size(photo, u8::from(orientation >= 5)))?;
        Ok(picture.cut(crop.frame, crop.angle))
    }

    fn orient(self, orientation: u8) -> Self {
        // As turns after a flip.
        let (is_flipped, turns) = match orientation {
            2 => (true, 0),
            3 => (false, 2),
            4 => (true, 2),
            5 => (true, 3),
            6 => (false, 1),
            7 => (true, 1),
            8 => (false, 3),
            _ => (false, 0),
        };
        let start = if is_flipped { self.flip() } else { self };
        (0..turns).fold(start, |picture, _| picture.turn())
    }

    fn at(&self, x: f64, y: f64) -> [f64; 2] {
        [0, 1].map(|i| self.origin[i] + x * self.step_x[i] + y * self.step_y[i])
    }

    /// Only this part of the picture.
    pub fn part(self, area: Rect) -> Self {
        Self {
            size: (area.width, area.height),
            origin: self.at(area.x.into(), area.y.into()),
            ..self
        }
    }

    /// A part that starts at `corner` and has `size` pixels, each `scale` as large
    /// as those of this picture.
    pub fn section(&self, corner: [f64; 2], scale: [f64; 2], size: (u32, u32)) -> Self {
        Self {
            size,
            origin: self.at(corner[0], corner[1]),
            step_x: self.step_x.map(|v| v * scale[0]),
            step_y: self.step_y.map(|v| v * scale[1]),
            is_between: true,
        }
    }

    /// The same picture on a photo with fewer pixels, `scale` of these for each.
    pub fn on_smaller(self, scale: [f64; 2]) -> Self {
        let shrink = |v: [f64; 2]| [v[0] / scale[0], v[1] / scale[1]];
        Self {
            origin: shrink(self.origin),
            step_x: shrink(self.step_x),
            step_y: shrink(self.step_y),
            ..self
        }
    }

    /// The pixels (x, y, width, height) that can show something of a photo with
    /// this size. `None` when there are none.
    pub fn shows(&self, photo: (u32, u32)) -> Option<[u32; 4]> {
        let [[a, b], [c, d]] = [self.step_x, self.step_y];
        let determinant = a * d - b * c;
        let corners = [(0, 0), (photo.0, 0), (0, photo.1), photo].map(|(x, y)| {
            let (x, y) = (f64::from(x) - self.origin[0], f64::from(y) - self.origin[1]);
            [(d * x - c * y) / determinant, (a * y - b * x) / determinant]
        });
        let range = |i: usize, length: u32| {
            let ends = corners.map(|corner| corner[i]);
            let low = ends.into_iter().fold(f64::INFINITY, f64::min);
            let high = ends.into_iter().fold(f64::NEG_INFINITY, f64::max);
            // One more on each side, for rounding.
            let from = (low.floor() - 1.0).clamp(0.0, length.into()) as u32;
            let to = (high.ceil() + 1.0).clamp(0.0, length.into()) as u32;
            (from < to).then(|| (from, to - from))
        };
        let (x, width) = range(0, self.size.0)?;
        let (y, height) = range(1, self.size.1)?;
        Some([x, y, width, height])
    }

    /// Finds out whether its pixels are exactly those of the photo. Reading
    /// between them would make them softer.
    pub fn aligned(self) -> Self {
        let is_whole = |v: f64| (v - v.round()).abs() < 1e-4;
        let is_step =
            |[x, y]: [f64; 2]| is_whole(x) && is_whole(y) && (x.abs() + y.abs()).round() == 1.0;
        let is_aligned =
            self.origin.into_iter().all(is_whole) && is_step(self.step_x) && is_step(self.step_y);
        let whole = |v: [f64; 2]| if is_aligned { v.map(f64::round) } else { v };
        Self {
            origin: whole(self.origin),
            step_x: whole(self.step_x),
            step_y: whole(self.step_y),
            is_between: !is_aligned,
            ..self
        }
    }

    /// The same picture on a preview whose corner is somewhere else.
    pub fn moved(self, by: [f64; 2]) -> Self {
        Self {
            origin: [0, 1].map(|i| self.origin[i] + by[i]),
            ..self
        }
    }

    /// The smallest and the largest position in the preview, for x and y.
    pub fn reach(&self) -> [(f64, f64); 2] {
        let (width, height) = (f64::from(self.size.0), f64::from(self.size.1));
        [0, 1].map(|i| {
            let ends = [width * self.step_x[i], height * self.step_y[i]];
            let low: f64 = ends.iter().map(|v| v.min(0.0)).sum();
            let high: f64 = ends.iter().map(|v| v.max(0.0)).sum();
            (self.origin[i] + low, self.origin[i] + high)
        })
    }

    /// Left and right change places.
    fn flip(self) -> Self {
        Self {
            origin: self.at(self.size.0.into(), 0.0),
            step_x: self.step_x.map(|v| -v),
            ..self
        }
    }

    /// A quarter turn clockwise.
    fn turn(self) -> Self {
        Self {
            size: (self.size.1, self.size.0),
            origin: self.at(0.0, self.size.1.into()),
            step_x: self.step_y.map(|v| -v),
            step_y: self.step_x,
            ..self
        }
    }

    fn cut(self, frame: Frame, angle: f64) -> Self {
        let (width, height) = (f64::from(self.size.0), f64::from(self.size.1));
        if angle == 0.0 {
            // On whole pixels, so that nothing gets softer.
            let side = |center: f64, share: f64, length: f64| {
                let start = ((center - share / 2.0) * length).round();
                let end = ((center + share / 2.0) * length).round();
                let start = start.clamp(0.0, length - 1.0);
                (start, end.clamp(start + 1.0, length))
            };
            let (left, right) = side(frame.x, frame.width, width);
            let (top, bottom) = side(frame.y, frame.height, height);
            return Self {
                size: ((right - left) as u32, (bottom - top) as u32),
                origin: self.at(left, top),
                ..self
            };
        }
        let (across, down) = (frame.width * width, frame.height * height);
        let whole = |length: f64| length.round().max(1.0);
        let size = (whole(across), whole(down));
        let (sin, cos) = angle.to_radians().sin_cos();
        // The picture is a whole number of pixels, so these are not exactly
        // as large as those of the preview.
        let (scale_x, scale_y) = (across / size.0, down / size.1);
        let direction = |x: f64, y: f64| [0, 1].map(|i| x * self.step_x[i] + y * self.step_y[i]);
        // The photo turns clockwise, so the picture turns the other way on it.
        let step_x = direction(cos * scale_x, -sin * scale_x);
        let step_y = direction(sin * scale_y, cos * scale_y);
        let center = self.at(frame.x * width, frame.y * height);
        let origin =
            [0, 1].map(|i| center[i] - step_x[i] * size.0 / 2.0 - step_y[i] * size.1 / 2.0);
        Self {
            size: (size.0 as u32, size.1 as u32),
            origin,
            step_x,
            step_y,
            is_between: true,
        }
    }
}
