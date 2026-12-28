//! Synthetic RAW files with known contents. The generator goes from color to
//! sensor samples, the opposite way of the engine, so tests compare with the
//! colors chosen here.

mod avif;
mod dng;
pub mod heic;
mod picture;
mod random;
mod special;
mod tiff;

use anthotype_frame::color::{self, Mat3, Vec3};
use dng::Value;
pub use picture::{Alpha, Ink, OPACITY, Picture, Profile};
pub use random::Random;
pub use special::{
    animated_png, animated_webp, crc, deep_png, deep_tiff, lossy_webp, png_chunk, png_of,
    tiff_with_sensor,
};
pub use tiff::{Compression, Tiff};

/// Olympus E-M5 Mark II under D65, as published by Adobe.
pub const XYZ_TO_CAMERA: Mat3 = [
    [0.9422, -0.3258, -0.0711],
    [-0.2655, 1.0898, 0.2015],
    [-0.0512, 0.1354, 0.5512],
];

/// Size of the shown area unless `Sample::times` is larger, and the masked border around the active area.
pub const WIDTH: u32 = 96;
pub const HEIGHT: u32 = 64;
pub const PATCH: u32 = 16;

/// sRGB colors, 6 per row. No channel is at 255, so nothing is clipped.
pub const PATCHES: [[u8; 3]; 24] = [
    [115, 82, 68],
    [194, 150, 130],
    [98, 122, 157],
    [87, 108, 67],
    [133, 128, 177],
    [103, 189, 170],
    [214, 126, 44],
    [80, 91, 166],
    [193, 90, 99],
    [94, 60, 108],
    [157, 188, 64],
    [224, 163, 46],
    [56, 61, 150],
    [70, 148, 73],
    [175, 54, 60],
    [231, 199, 31],
    [187, 86, 149],
    [60, 133, 161],
    [243, 243, 242],
    [200, 200, 200],
    [160, 160, 160],
    [122, 122, 121],
    [85, 85, 85],
    [52, 52, 52],
];

#[derive(Clone, Copy, PartialEq)]
pub enum WhiteBalanceTag {
    WhiteXy,
    Neutral,
    Missing,
}

#[derive(Clone, Copy, PartialEq)]
pub enum Scene {
    /// The colors in `PATCHES`.
    Patches,
    /// Gray, from black on the left to four times saturation on the right.
    /// Channels saturate one after another.
    Overexposed,
    /// Every hue from left to right, from gray at the top to strong colors at
    /// the bottom.
    Wheel,
}

#[derive(Clone)]
pub struct Sample {
    pub scene: Scene,
    /// The photo has this many times the normal width and height.
    pub times: u32,
    /// Adds the noise of a small sensor at ISO 3200.
    pub noise: bool,
    /// Colors of the 2 x 2 block at the corner of the active area.
    pub cfa: &'static str,
    /// Left and top border outside the active area.
    pub border: [u32; 2],
    /// One value per position in the block at the corner of the active area.
    pub black: [u16; 4],
    pub white: u16,
    pub white_xy: [f64; 2],
    pub white_balance: WhiteBalanceTag,
    pub gain_map: bool,
    /// Bottom and right end of the gain maps, normally the whole active area.
    pub gain_area: [u32; 2],
    pub orientation: u16,
    /// DNG `BaselineExposure`, in stops. Left out when 0.
    pub baseline_exposure: f64,
    /// DNG `ProfileToneCurve`. A straight line keeps the colors of the scene;
    /// without any, the engine uses its own curve.
    pub tone_curve: Option<Vec<[f32; 2]>>,
    /// DNG `ProfileLookTable` with sRGB encoding, made from `look_change`.
    pub look_table: bool,
    /// DNG `ProfileGainTableMap`, made from `local_gain`.
    pub local_gain: bool,
    /// Adds a third color matrix for this light, which is the right one, and
    /// spoils the first two.
    pub own_light: Option<[f64; 2]>,
    /// Adds what a phone writes about the shot, see `shot_tags`.
    pub shot: bool,
}

impl Default for Sample {
    fn default() -> Self {
        Self {
            scene: Scene::Patches,
            times: 1,
            noise: false,
            cfa: "RGGB",
            border: [0, 0],
            black: [256; 4],
            white: 16_000,
            white_xy: color::D65,
            white_balance: WhiteBalanceTag::Neutral,
            gain_map: false,
            gain_area: [HEIGHT, WIDTH],
            orientation: 1,
            baseline_exposure: 0.0,
            tone_curve: Some(vec![[0.0, 0.0], [1.0, 1.0]]),
            look_table: false,
            local_gain: false,
            own_light: None,
            shot: false,
        }
    }
}

/// Points of the gain map grid in x and y.
pub const GAIN_POINTS: [u32; 2] = [5, 4];

/// Points of the local gain map in x and y, and factors per point.
const LOCAL_GAIN_POINTS: [u32; 2] = [4, 3];
const LOCAL_GAIN_STEPS: u32 = 9;
/// Shares of red, green, blue, smallest and largest channel. All differ, so
/// mixing them up shows.
pub const LOCAL_GAIN_WEIGHTS: [f32; 5] = [0.1, 0.25, 0.05, 0.2, 0.4];

/// Hues, saturations and values of the look table.
const LOOK_SIZE: [u32; 3] = [6, 3, 5];

/// Variance of a noisy sample as `SHOT * sample + READ`. Samples go from 0 at
/// black to 1 at white.
pub const SHOT: f64 = 0.002;
pub const READ: f64 = 0.000_01;

impl Sample {
    fn size(&self) -> [u32; 2] {
        [WIDTH * self.times, HEIGHT * self.times]
    }

    /// Camera color of a neutral surface. The largest channel is 1.
    pub fn neutral(&self) -> Vec3 {
        let neutral = color::apply(&XYZ_TO_CAMERA, color::xy_to_xyz(self.white_xy));
        let max = neutral.iter().copied().fold(0.0, f64::max);
        neutral.map(|v| v / max)
    }

    /// Lens shading factor at a position in the active area, as a fraction of
    /// its size. Linear along x and along y, so a coarse grid holds it exactly.
    pub fn gain(position: usize, x: f64, y: f64) -> f64 {
        1.0 + 0.5 * x + 0.25 * y + 0.1 * position as f64 * x * y
    }

    /// Factor of the local gain map at a position in the active area and for a
    /// brightness, all from 0 to 1. Linear along each, like `gain`.
    pub fn local_gain(x: f64, y: f64, brightness: f64) -> f64 {
        (1.2 - 0.4 * x + 0.3 * y) * (1.0 - 0.5 * brightness)
    }

    /// Degrees to add to the hue, and factors on saturation and value, in the
    /// look table. Linear in saturation and encoded value, all from 0 to 1.
    pub fn look_change(saturation: f64, value: f64) -> [f64; 3] {
        [
            30.0 * saturation,
            1.0 - 0.5 * saturation,
            0.8 + 0.2 * value - 0.1 * saturation,
        ]
    }

    /// Color of the scene as linear sRGB. 1 is white at exposure 0.
    pub fn scene_color(&self, x: u32, y: u32) -> Vec3 {
        let patch = PATCH * self.times;
        match self.scene {
            Scene::Patches => {
                let index = (y / patch).min(3) * 6 + (x / patch).min(5);
                PATCHES[index as usize].map(|v| color::srgb_decode(f64::from(v) / 255.0))
            }
            Scene::Wheel => {
                let [width, height] = self.size().map(f64::from);
                let hue = 6.0 * f64::from(x) / width;
                let strength = 0.8 * f64::from(y) / height;
                [5.0, 3.0, 1.0].map(|start: f64| {
                    let k = (start + hue) % 6.0;
                    let share = k.min(4.0 - k).clamp(0.0, 1.0);
                    color::srgb_decode(0.75 * (1.0 - strength * share))
                })
            }
            Scene::Overexposed => [4.0 * f64::from(x) / f64::from(self.size()[0]); 3],
        }
    }

    fn samples(&self) -> Vec<u16> {
        let to_xyz = color::srgb_to_xyz();
        let adapt = color::adapt(color::D65, self.white_xy);
        let to_camera = color::multiply(&XYZ_TO_CAMERA, &color::multiply(&adapt, &to_xyz));
        // Exposed so that white just saturates the strongest channel.
        let white = color::apply(&to_camera, [1.0; 3]);
        let scale = 1.0 / white.iter().copied().fold(0.0, f64::max);

        let [left, top] = self.border;
        let [width, height] = self.size();
        let mut random = Random::new(1);
        let mut out = Vec::new();
        for row in 0..height + top {
            for column in 0..width + left {
                if row < top || column < left {
                    out.push(self.black[0]);
                    continue;
                }
                let (x, y) = (column - left, row - top);
                let position = (y % 2 * 2 + x % 2) as usize;
                let channel = "RGB"
                    .find(self.cfa.as_bytes()[position] as char)
                    .expect("cfa has only R, G and B");
                let mut value = color::apply(&to_camera, self.scene_color(x, y))[channel] * scale;
                if self.gain_map {
                    let center = |v: u32, size: u32| (f64::from(v) + 0.5) / f64::from(size);
                    value /= Self::gain(position, center(x, width), center(y, height));
                }
                if self.noise {
                    value += (SHOT * value + READ).sqrt() * random.normal();
                }
                let black = f64::from(self.black[position]);
                let white = f64::from(self.white);
                out.push((black + value * (white - black)).round().clamp(0.0, white) as u16);
            }
        }
        out
    }

    /// `OpcodeList2` with one gain map per position. Always big-endian.
    fn opcodes(&self) -> Vec<u8> {
        const GAIN_MAP: u32 = 9;
        let [columns, rows] = GAIN_POINTS;
        let mut list = 4_u32.to_be_bytes().to_vec();
        for position in 0..4_u32 {
            let mut data = Vec::new();
            // Top, left, bottom, right, plane, planes, row and column pitch.
            for v in [
                position / 2,
                position % 2,
                self.gain_area[0],
                self.gain_area[1],
                0,
                1,
                2,
                2,
                rows,
                columns,
            ] {
                data.extend(v.to_be_bytes());
            }
            let spacing = [rows, columns].map(|n| 1.0 / f64::from(n - 1));
            for v in [spacing[0], spacing[1], 0.0, 0.0] {
                data.extend(v.to_be_bytes());
            }
            data.extend(1_u32.to_be_bytes());
            for row in 0..rows {
                for column in 0..columns {
                    let (x, y) = (f64::from(column) * spacing[1], f64::from(row) * spacing[0]);
                    data.extend((Self::gain(position as usize, x, y) as f32).to_be_bytes());
                }
            }
            for v in [GAIN_MAP, 0x0103_0000, 0, data.len() as u32] {
                list.extend(v.to_be_bytes());
            }
            list.extend(data);
        }
        list
    }

    /// `ProfileGainTableMap`, in the byte order of the file.
    fn local_gain_map(&self) -> Vec<u8> {
        let [columns, rows] = LOCAL_GAIN_POINTS;
        let mut data = Vec::new();
        for v in [rows, columns] {
            data.extend(v.to_le_bytes());
        }
        let spacing = [rows, columns].map(|n| 1.0 / f64::from(n - 1));
        for v in [spacing[0], spacing[1], 0.0, 0.0] {
            data.extend(v.to_le_bytes());
        }
        data.extend(LOCAL_GAIN_STEPS.to_le_bytes());
        for v in LOCAL_GAIN_WEIGHTS {
            data.extend(v.to_le_bytes());
        }
        for row in 0..rows {
            for column in 0..columns {
                let (x, y) = (f64::from(column) * spacing[1], f64::from(row) * spacing[0]);
                for step in 0..LOCAL_GAIN_STEPS {
                    // The first factor is for black. White comes one step
                    // after the last.
                    let brightness = f64::from(step) / f64::from(LOCAL_GAIN_STEPS);
                    data.extend((Self::local_gain(x, y, brightness) as f32).to_le_bytes());
                }
            }
        }
        data
    }

    fn look_entries() -> Vec<f32> {
        let [hues, saturations, values] = LOOK_SIZE;
        let share = |i: u32, count: u32| f64::from(i) / f64::from(count - 1);
        let mut entries = Vec::new();
        for value in 0..values {
            for _ in 0..hues {
                for saturation in 0..saturations {
                    let change =
                        Self::look_change(share(saturation, saturations), share(value, values));
                    entries.extend(change.map(|v| v as f32));
                }
            }
        }
        entries
    }

    pub fn to_dng(&self) -> Vec<u8> {
        let [left, top] = self.border;
        let [shown_width, shown_height] = self.size();
        let (width, height) = (shown_width + left, shown_height + top);
        let cfa = self.cfa.bytes().map(|c| match c {
            b'R' => 0,
            b'G' => 1,
            _ => 2,
        });
        let mut tags = vec![
            (254, Value::Long(vec![0])),
            (256, Value::Long(vec![width])),
            (257, Value::Long(vec![height])),
            (258, Value::Short(vec![16])),
            (259, Value::Short(vec![1])),
            (262, Value::Short(vec![32803])),
            (271, Value::Ascii("anthotype")),
            (272, Value::Ascii("Synthetic")),
            (274, Value::Short(vec![self.orientation])),
            (277, Value::Short(vec![1])),
            (278, Value::Long(vec![height])),
            (33421, Value::Short(vec![2, 2])),
            (33422, Value::Byte(cfa.collect())),
            (50706, Value::Byte(vec![1, 4, 0, 0])),
            (50708, Value::Ascii("anthotype Synthetic")),
            (50713, Value::Short(vec![2, 2])),
            (50714, Value::Short(self.black.to_vec())),
            (50717, Value::Long(vec![self.white.into()])),
            (50719, Value::Long(vec![0, 0])),
            (50720, Value::Long(vec![shown_width, shown_height])),
            (50829, Value::Long(vec![top, left, height, width])),
        ];
        match self.white_balance {
            WhiteBalanceTag::WhiteXy => {
                tags.push((50729, Value::Rational(self.white_xy.to_vec())));
            }
            WhiteBalanceTag::Neutral => {
                tags.push((50728, Value::Rational(self.neutral().to_vec())));
            }
            WhiteBalanceTag::Missing => {}
        }
        if self.baseline_exposure != 0.0 {
            tags.push((50730, Value::SRational(vec![self.baseline_exposure])));
        }
        if self.gain_map {
            tags.push((51009, Value::Undefined(self.opcodes())));
        }
        if let Some([x, y]) = self.own_light {
            let spoiled = XYZ_TO_CAMERA.map(|[a, b, c]| [b, a, c]).concat();
            tags.extend([
                (50721, Value::SRational(spoiled.clone())),
                (50722, Value::SRational(spoiled)),
                (52531, Value::SRational(XYZ_TO_CAMERA.concat())),
                (50778, Value::Short(vec![17])),
                (50779, Value::Short(vec![21])),
                (52529, Value::Short(vec![255])),
            ]);
            const SCALE: u32 = 1 << 30;
            let mut light = vec![0, 0];
            for v in [x, y] {
                light.extend(((v * f64::from(SCALE)) as u32).to_le_bytes());
                light.extend(SCALE.to_le_bytes());
            }
            tags.push((52535, Value::Undefined(light)));
        } else {
            tags.push((50721, Value::SRational(XYZ_TO_CAMERA.concat())));
            tags.push((50778, Value::Short(vec![21])));
        }
        if let Some(points) = &self.tone_curve {
            tags.push((50940, Value::Float(points.concat())));
        }
        if self.look_table {
            tags.push((50981, Value::Long(LOOK_SIZE.to_vec())));
            tags.push((50982, Value::Float(Self::look_entries())));
            tags.push((51108, Value::Long(vec![1])));
        }
        if self.local_gain {
            tags.push((52525, Value::Undefined(self.local_gain_map())));
        }
        if self.shot {
            tags.extend(shot_tags(Vec::new()));
        }
        dng::write(dng::MAGIC, tags, &self.samples())
    }
}

/// Texts that name a person, a device or the place, and must not get into an
/// exported file. All start with this.
pub const PRIVATE: &str = "PRIVATE";

/// The tags about the shot in the first directory of a file. `more` goes into
/// the EXIF directory.
fn shot_tags(more: Vec<(u16, Value)>) -> Vec<(u16, Value)> {
    let mut exif = vec![
        (33434, Value::Rational(vec![0.008])),
        (33437, Value::Rational(vec![1.7])),
        (34855, Value::Short(vec![125])),
        (36867, Value::Ascii("2026:06:18 08:47:35")),
        (36881, Value::Ascii("+08:00")),
        (37380, Value::SRational(vec![-0.7])),
        (37386, Value::Rational(vec![6.9])),
        (
            37510,
            Value::Undefined(b"ASCII\0\0\0PRIVATE comment".to_vec()),
        ),
        (37521, Value::Ascii("240")),
        (42032, Value::Ascii("PRIVATE owner")),
        (42033, Value::Ascii("PRIVATE serial number")),
        (42035, Value::Ascii("Google")),
        (42036, Value::Ascii("Synthetic back camera 6.9mm f/1.7 ")),
        (42037, Value::Ascii("PRIVATE lens serial number")),
    ];
    exif.extend(more);
    exif.sort_by_key(|(tag, _)| *tag);
    let gps = vec![
        (0, Value::Byte(vec![2, 3, 0, 0])),
        (1, Value::Ascii("N")),
        (2, Value::Rational(vec![25.0, 2.0, 12.34])),
        (3, Value::Ascii("W")),
        (4, Value::Rational(vec![121.0, 33.0, 56.78])),
        (5, Value::Byte(vec![1])),
        (6, Value::Rational(vec![12.3])),
        (7, Value::Rational(vec![0.0, 47.0, 35.0])),
        (27, Value::Undefined(b"ASCII\0\0\0PRIVATE method".to_vec())),
        (29, Value::Ascii("2026:06:18")),
    ];
    vec![
        (315, Value::Ascii("PRIVATE artist")),
        (
            700,
            Value::Byte(b"<x:xmpmeta>PRIVATE place</x:xmpmeta>".to_vec()),
        ),
        (33432, Value::Ascii("PRIVATE copyright")),
        (34665, Value::Directory(exif)),
        (34853, Value::Directory(gps)),
    ]
}

/// A gray photo in the format of an Olympus E-M5 Mark II, with what the camera
/// writes about the shot.
pub fn orf() -> Vec<u8> {
    // The multipliers of red and blue, 256 being 1.
    let maker = vec![
        (0x1017, Value::Short(vec![480, 64])),
        (0x1018, Value::Short(vec![420, 64])),
    ];
    let maker_note = Value::Undefined(dng::directory(&maker, 0));
    let mut tags = vec![
        (256, Value::Long(vec![WIDTH])),
        (257, Value::Long(vec![HEIGHT])),
        (258, Value::Short(vec![16])),
        (259, Value::Short(vec![1])),
        (262, Value::Short(vec![1])),
        (271, Value::Ascii("OLYMPUS IMAGING CORP.  ")),
        (272, Value::Ascii("E-M5MarkII      ")),
        (274, Value::Short(vec![8])),
        (277, Value::Short(vec![1])),
        (278, Value::Long(vec![HEIGHT])),
    ];
    tags.extend(shot_tags(vec![(37500, maker_note)]));
    // 12 bits, with four empty ones below.
    dng::write(*b"RO", tags, &[1000 << 4; (WIDTH * HEIGHT) as usize])
}

/// A DNG with a 6 x 6 X-Trans pattern, which this project does not support.
pub fn x_trans_dng() -> Vec<u8> {
    let pattern = "GGRGGBGGBGGRBRGRBGGGBGGRGGRGGBRBGBRG";
    let tags = vec![
        (254, Value::Long(vec![0])),
        (256, Value::Long(vec![12])),
        (257, Value::Long(vec![12])),
        (258, Value::Short(vec![16])),
        (259, Value::Short(vec![1])),
        (262, Value::Short(vec![32803])),
        (271, Value::Ascii("anthotype")),
        (272, Value::Ascii("Synthetic X-Trans")),
        (277, Value::Short(vec![1])),
        (278, Value::Long(vec![12])),
        (33421, Value::Short(vec![6, 6])),
        (
            33422,
            Value::Byte(
                pattern
                    .chars()
                    .map(|c| "RGB".find(c).unwrap_or(1) as u8)
                    .collect(),
            ),
        ),
        (50706, Value::Byte(vec![1, 4, 0, 0])),
        (50721, Value::SRational(XYZ_TO_CAMERA.concat())),
        (50778, Value::Short(vec![21])),
    ];
    dng::write(dng::MAGIC, tags, &[1000; 144])
}

/// The files in `samples/`, by name.
pub fn files() -> Vec<(&'static str, Vec<u8>)> {
    let white_xy = Sample {
        white_balance: WhiteBalanceTag::WhiteXy,
        // Warm light, far enough from daylight that mixing them up shows.
        white_xy: [0.4000, 0.3900],
        ..Default::default()
    };
    // Large enough to measure the noise.
    let noisy = Sample {
        times: 3,
        noise: true,
        ..Default::default()
    };
    let neutral = Sample {
        cfa: "GRBG",
        // Every position differs, and the odd border shifts the pattern.
        border: [3, 5],
        black: [256, 260, 264, 268],
        white_xy: color::D50,
        ..Default::default()
    };
    let gain_map = Sample {
        cfa: "BGGR",
        gain_map: true,
        ..Default::default()
    };
    let overexposed = Sample {
        scene: Scene::Overexposed,
        cfa: "GBRG",
        ..Default::default()
    };
    // Everything that shapes the look, and the engine's own tone curve.
    let look = Sample {
        look_table: true,
        local_gain: true,
        tone_curve: None,
        baseline_exposure: 0.5,
        orientation: 6,
        white_balance: WhiteBalanceTag::WhiteXy,
        white_xy: color::D50,
        own_light: Some(color::D50),
        ..Default::default()
    };
    // What a phone writes.
    let photo = Picture {
        profile: Some(Profile::DisplayP3),
        orientation: 6,
        shot: true,
        ..Default::default()
    };
    let mut damaged = neutral.to_dng();
    damaged.truncate(damaged.len() / 2);
    vec![
        ("noisy.dng", noisy.to_dng()),
        ("white-xy.dng", white_xy.to_dng()),
        ("neutral.dng", neutral.to_dng()),
        ("gain-map.dng", gain_map.to_dng()),
        ("overexposed.dng", overexposed.to_dng()),
        ("look.dng", look.to_dng()),
        ("damaged.dng", damaged),
        ("photo.jpg", photo.to_jpeg()),
        ("photo.avif", photo.to_avif()),
        ("photo.heic", heic::TILES.to_vec()),
        ("x-trans.dng", x_trans_dng()),
    ]
}
