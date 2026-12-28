//! Files whose colors are settled, like JPEG.

use crate::dng::{self, Value};
use crate::{HEIGHT, PATCH, PATCHES, WIDTH, shot_tags};
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{Transfer, icc};
use jpeg_encoder::{ColorType, Encoder, SamplingFactor};

#[derive(Clone, Copy, PartialEq)]
pub enum Profile {
    Srgb,
    /// The same colors in other numbers.
    DisplayP3,
    /// Display P3 with a plain gamma of 1.8, stored as a table.
    Gamma,
    /// Not a profile at all.
    Damaged,
}

/// The channels of the file.
#[derive(Clone, Copy, PartialEq)]
pub enum Ink {
    Rgb,
    /// The mean of each color.
    Gray,
    Cmyk,
}

/// `PATCHES` in a file with 8 bits.
#[derive(Clone)]
pub struct Picture {
    pub profile: Option<Profile>,
    pub ink: Ink,
    pub orientation: u16,
    /// Adds what a phone writes about the shot. Without it there is no EXIF,
    /// unless the orientation needs it.
    pub shot: bool,
}

impl Default for Picture {
    fn default() -> Self {
        Self {
            profile: None,
            ink: Ink::Rgb,
            orientation: 1,
            shot: false,
        }
    }
}

fn gamma() -> Transfer {
    let value = |i: u32| (f64::from(i) / 1023.0).powf(1.8);
    Transfer::Table {
        values: (0..1024)
            .map(|i| (value(i) * 65_535.0).round() as u16)
            .collect(),
    }
}

fn to_byte(v: f64) -> u8 {
    (v * 255.0).round() as u8
}

/// The opposite of `srgb_decode`.
fn srgb_encode(v: f64) -> f64 {
    if v <= 0.003_130_8 {
        12.92 * v
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

/// Linear sRGB to linear Display P3. From CSS Color 4.
fn to_p3([r, g, b]: Vec3) -> Vec3 {
    [
        0.822_461_97 * r + 0.177_538_03 * g,
        0.033_194_20 * r + 0.966_805_80 * g,
        0.017_082_63 * r + 0.072_397_44 * g + 0.910_519_93 * b,
    ]
}

impl Picture {
    pub fn gray([r, g, b]: [u8; 3]) -> u8 {
        ((u16::from(r) + u16::from(g) + u16::from(b)) / 3) as u8
    }

    /// The numbers in the file for an sRGB color.
    fn encode(&self, rgb: [u8; 3]) -> Vec<u8> {
        let p3 = || to_p3(rgb.map(|v| color::srgb_decode(f64::from(v) / 255.0)));
        let rgb = match self.profile {
            Some(Profile::DisplayP3) => p3().map(|v| to_byte(srgb_encode(v))),
            Some(Profile::Gamma) => p3().map(|v| to_byte(v.powf(1.0 / 1.8))),
            _ => rgb,
        };
        match self.ink {
            Ink::Rgb => rgb.to_vec(),
            Ink::Gray => vec![Self::gray(rgb)],
            Ink::Cmyk => rgb.iter().map(|v| 255 - v).chain([0]).collect(),
        }
    }

    fn icc_profile(&self) -> Option<Vec<u8>> {
        Some(match self.profile? {
            Profile::Srgb => icc::profile("sRGB", &icc::SRGB, &Transfer::SRGB),
            Profile::DisplayP3 => icc::profile("Display P3", &icc::DISPLAY_P3, &Transfer::SRGB),
            Profile::Gamma => icc::profile("Gamma 1.8", &icc::DISPLAY_P3, &gamma()),
            Profile::Damaged => b"not a profile".repeat(20),
        })
    }

    fn exif(&self) -> Option<Vec<u8>> {
        let mut tags = vec![(274, Value::Short(vec![self.orientation]))];
        if self.shot {
            tags.insert(0, (271, Value::Ascii("anthotype")));
            tags.insert(1, (272, Value::Ascii("Synthetic")));
            tags.extend(shot_tags(Vec::new()));
        } else if self.orientation == 1 {
            return None;
        }
        const HEADER: usize = 8;
        let header = [&b"II"[..], &dng::MAGIC, &(HEADER as u32).to_le_bytes()].concat();
        Some([header, dng::directory(&tags, HEADER)].concat())
    }

    pub fn to_jpeg(&self) -> Vec<u8> {
        let mut pixels = Vec::new();
        for y in 0..HEIGHT {
            for x in 0..WIDTH {
                let patch = PATCHES[(y / PATCH * 6 + x / PATCH) as usize];
                pixels.extend(self.encode(patch));
            }
        }
        let mut file = Vec::new();
        let mut encoder = Encoder::new(&mut file, 100);
        encoder.set_sampling_factor(SamplingFactor::F_1_1);
        if let Some(exif) = self.exif() {
            encoder.add_exif_metadata(&exif).expect("it is short");
        }
        if let Some(profile) = self.icc_profile() {
            encoder.add_icc_profile(&profile).expect("it is short");
        }
        let kind = match self.ink {
            Ink::Rgb => ColorType::Rgb,
            Ink::Gray => ColorType::Luma,
            Ink::Cmyk => ColorType::Cmyk,
        };
        encoder
            .encode(&pixels, WIDTH as u16, HEIGHT as u16, kind)
            .expect("the size is right");
        file
    }
}
