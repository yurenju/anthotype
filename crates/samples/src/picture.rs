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
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Ink {
    Rgb,
    /// The mean of each color.
    Gray,
    /// The same, from white to black. Only TIFF.
    InvertedGray,
    /// Numbers of the colors in a list. Only TIFF and PNG.
    Palette,
    Cmyk,
}

/// How the colors of a picture with transparent parts are stored.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Alpha {
    Straight,
    /// Already multiplied with it. Only TIFF.
    Premultiplied,
}

/// How much there is to see of each of the 6 columns of patches, up to 255.
pub const OPACITY: [u8; 6] = [255, 204, 153, 102, 51, 0];

/// `PATCHES` in a file.
#[derive(Clone)]
pub struct Picture {
    pub profile: Option<Profile>,
    pub ink: Ink,
    /// Of a sample: 8 or 16, or 4 for gray. JPEG and WebP always have 8.
    pub bits: u8,
    pub alpha: Option<Alpha>,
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
            bits: 8,
            alpha: None,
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

    /// The color that is left of one in a column of patches, on white.
    pub fn on_white(rgb: [u8; 3], column: usize) -> [u8; 3] {
        let opacity = f64::from(OPACITY[column]) / 255.0;
        rgb.map(|v| (f64::from(v) * opacity + 255.0 * (1.0 - opacity)).round() as u8)
    }

    /// The numbers in the file for an sRGB color, from 0 to 1.
    fn encode(&self, rgb: [u8; 3]) -> Vec<f64> {
        let share = |v: u8| f64::from(v) / 255.0;
        let p3 = || to_p3(rgb.map(|v| color::srgb_decode(share(v))));
        let numbers = match self.profile {
            Some(Profile::DisplayP3) => p3().map(srgb_encode),
            Some(Profile::Gamma) => p3().map(|v| v.powf(1.0 / 1.8)),
            _ => rgb.map(share),
        };
        match self.ink {
            Ink::Rgb => numbers.to_vec(),
            Ink::Gray => vec![share(Self::gray(rgb))],
            Ink::InvertedGray => vec![1.0 - share(Self::gray(rgb))],
            Ink::Palette => {
                let index = PATCHES.iter().position(|patch| *patch == rgb);
                vec![share(index.expect("it is a patch") as u8)]
            }
            Ink::Cmyk => numbers.iter().map(|v| 1.0 - v).chain([0.0]).collect(),
        }
    }

    /// All samples, from 0 to the largest number that `bits` has room for.
    pub(crate) fn samples(&self) -> Vec<u16> {
        let largest = f64::from((1_u32 << self.bits) - 1);
        let mut samples = Vec::new();
        for y in 0..HEIGHT {
            for x in 0..WIDTH {
                let column = x / PATCH;
                let mut numbers = self.encode(PATCHES[(y / PATCH * 6 + column) as usize]);
                if let Some(alpha) = self.alpha {
                    let opacity = f64::from(OPACITY[column as usize]) / 255.0;
                    if alpha == Alpha::Premultiplied {
                        numbers.iter_mut().for_each(|v| *v *= opacity);
                    }
                    numbers.push(opacity);
                }
                samples.extend(numbers.iter().map(|v| (v * largest).round() as u16));
            }
        }
        samples
    }

    /// The same in bytes, for formats that have no other form.
    fn bytes(&self) -> Vec<u8> {
        assert_eq!(self.bits, 8);
        self.samples().iter().map(|v| *v as u8).collect()
    }

    pub(crate) fn icc_profile(&self) -> Option<Vec<u8>> {
        Some(match self.profile? {
            Profile::Srgb => icc::profile("sRGB", &icc::SRGB, &Transfer::SRGB),
            Profile::DisplayP3 => icc::profile("Display P3", &icc::DISPLAY_P3, &Transfer::SRGB),
            Profile::Gamma => icc::profile("Gamma 1.8", &icc::DISPLAY_P3, &gamma()),
            Profile::Damaged => b"not a profile".repeat(20),
        })
    }

    /// What a file says about the shot and the orientation, sorted.
    pub(crate) fn exif_tags(&self) -> Vec<(u16, Value)> {
        let mut tags = vec![(274, Value::Short(vec![self.orientation]))];
        if self.shot {
            tags.insert(0, (271, Value::Ascii("anthotype")));
            tags.insert(1, (272, Value::Ascii("Synthetic")));
            tags.extend(shot_tags(Vec::new()));
        }
        tags
    }

    pub(crate) fn exif(&self) -> Option<Vec<u8>> {
        if !self.shot && self.orientation == 1 {
            return None;
        }
        let tags = self.exif_tags();
        const HEADER: usize = 8;
        let header = [&b"II"[..], &dng::MAGIC, &(HEADER as u32).to_le_bytes()].concat();
        Some([header, dng::directory(&tags, HEADER)].concat())
    }

    pub fn to_jpeg(&self) -> Vec<u8> {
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
            other => panic!("a JPEG has no {other:?}"),
        };
        encoder
            .encode(&self.bytes(), WIDTH as u16, HEIGHT as u16, kind)
            .expect("the size is right");
        file
    }

    /// `change` gets the header before it is written.
    pub fn to_png_with(&self, change: impl FnOnce(&mut png::Info)) -> Vec<u8> {
        let mut info = png::Info::with_size(WIDTH, HEIGHT);
        info.bit_depth = png::BitDepth::from_u8(self.bits).expect("PNG has it");
        info.color_type = match (self.ink, self.alpha) {
            (Ink::Rgb, None) => png::ColorType::Rgb,
            (Ink::Rgb, Some(Alpha::Straight)) => png::ColorType::Rgba,
            (Ink::Gray, None) => png::ColorType::Grayscale,
            (Ink::Gray, Some(Alpha::Straight)) => png::ColorType::GrayscaleAlpha,
            (Ink::Palette, None) => png::ColorType::Indexed,
            other => panic!("a PNG has no {other:?}"),
        };
        if self.ink == Ink::Palette {
            info.palette = Some(PATCHES.concat().into());
        }
        info.icc_profile = self.icc_profile().map(Into::into);
        info.exif_metadata = self.exif().map(Into::into);
        change(&mut info);
        let mut file = Vec::new();
        let encoder = png::Encoder::with_info(&mut file, info).expect("the header is right");
        let mut writer = encoder.write_header().expect("memory has no errors");
        writer
            .write_image_data(&self.packed(u16::to_be_bytes))
            .expect("the size is right");
        writer.finish().expect("memory has no errors");
        file
    }

    pub fn to_png(&self) -> Vec<u8> {
        self.to_png_with(|_| {})
    }

    /// The samples as they are in files with rows of whole bytes.
    pub(crate) fn packed(&self, to_bytes: fn(u16) -> [u8; 2]) -> Vec<u8> {
        let samples = self.samples();
        match self.bits {
            16 => samples.iter().flat_map(|v| to_bytes(*v)).collect(),
            8 => self.bytes(),
            // The width is even.
            4 => samples
                .chunks(2)
                .map(|pair| (pair[0] << 4 | pair[1]) as u8)
                .collect(),
            other => panic!("no {other} bits"),
        }
    }

    /// Without losses.
    pub fn to_webp(&self) -> Vec<u8> {
        let mut file = Vec::new();
        let mut encoder = image_webp::WebPEncoder::new(&mut file);
        if let Some(profile) = self.icc_profile() {
            encoder.set_icc_profile(profile);
        }
        if let Some(exif) = self.exif() {
            encoder.set_exif_metadata(exif);
        }
        let kind = match (self.ink, self.alpha) {
            (Ink::Rgb, None) => image_webp::ColorType::Rgb8,
            (Ink::Rgb, Some(Alpha::Straight)) => image_webp::ColorType::Rgba8,
            other => panic!("a WebP has no {other:?}"),
        };
        encoder
            .encode(&self.bytes(), WIDTH, HEIGHT, kind)
            .expect("the size is right");
        file
    }
}
