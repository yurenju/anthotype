//! Synthetic RAW files with known contents. The generator goes from color to
//! sensor samples, the opposite way of the engine, so tests compare with the
//! colors chosen here.

mod dng;

use anthotype_frame::color::{self, Mat3, Vec3};
use dng::Value;

/// Olympus E-M5 Mark II under D65, as published by Adobe.
pub const XYZ_TO_CAMERA: Mat3 = [
    [0.9422, -0.3258, -0.0711],
    [-0.2655, 1.0898, 0.2015],
    [-0.0512, 0.1354, 0.5512],
];

/// Size of the shown area, and the masked border around the active area.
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
}

#[derive(Clone)]
pub struct Sample {
    pub scene: Scene,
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
}

impl Default for Sample {
    fn default() -> Self {
        Self {
            scene: Scene::Patches,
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
        }
    }
}

/// Points of the gain map grid in x and y.
pub const GAIN_POINTS: [u32; 2] = [5, 4];

impl Sample {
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

    /// Color of the scene as linear sRGB. 1 is white at exposure 0.
    pub fn scene_color(&self, x: u32, y: u32) -> Vec3 {
        match self.scene {
            Scene::Patches => {
                let index = (y / PATCH).min(3) * 6 + (x / PATCH).min(5);
                PATCHES[index as usize].map(|v| color::srgb_decode(f64::from(v) / 255.0))
            }
            Scene::Overexposed => [4.0 * f64::from(x) / f64::from(WIDTH); 3],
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
        let mut out = Vec::new();
        for row in 0..HEIGHT + top {
            for column in 0..WIDTH + left {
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
                    value /= Self::gain(position, center(x, WIDTH), center(y, HEIGHT));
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

    pub fn to_dng(&self) -> Vec<u8> {
        let [left, top] = self.border;
        let (width, height) = (WIDTH + left, HEIGHT + top);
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
            (50720, Value::Long(vec![WIDTH, HEIGHT])),
            (50721, Value::SRational(XYZ_TO_CAMERA.concat())),
            (50778, Value::Short(vec![21])),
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
        dng::write(tags, &self.samples())
    }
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
    dng::write(tags, &[1000; 144])
}

/// The files in `samples/`, by name.
pub fn files() -> Vec<(&'static str, Vec<u8>)> {
    let white_xy = Sample {
        white_balance: WhiteBalanceTag::WhiteXy,
        // Warm light, far enough from daylight that mixing them up shows.
        white_xy: [0.4000, 0.3900],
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
    let mut damaged = neutral.to_dng();
    damaged.truncate(damaged.len() / 2);
    vec![
        ("white-xy.dng", white_xy.to_dng()),
        ("neutral.dng", neutral.to_dng()),
        ("gain-map.dng", gain_map.to_dng()),
        ("overexposed.dng", overexposed.to_dng()),
        ("damaged.dng", damaged),
        ("x-trans.dng", x_trans_dng()),
    ]
}
