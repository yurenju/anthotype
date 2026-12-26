//! A built-in chart with known sRGB colors. It goes through the same display
//! pass as photos, so the expected output is the definition itself.

use anthotype_frame::color;
use half::f16;
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Chart {
    patch: u32,
    columns: u32,
    pub srgb: Vec<[u8; 3]>,
}

impl Chart {
    /// `chart.json` is also read by the browser tests.
    pub fn load() -> Self {
        serde_json::from_str(include_str!("chart.json")).expect("chart.json is valid")
    }

    pub fn size(&self) -> (u32, u32) {
        let rows = (self.srgb.len() as u32).div_ceil(self.columns);
        (self.columns * self.patch, rows * self.patch)
    }

    fn pixels(&self) -> impl Iterator<Item = [u8; 3]> {
        let (width, height) = self.size();
        (0..height).flat_map(move |y| {
            (0..width)
                .map(move |x| self.srgb[(y / self.patch * self.columns + x / self.patch) as usize])
        })
    }

    /// The expected image, drawn without the GPU.
    pub fn reference_rgba8(&self) -> Vec<u8> {
        self.pixels().flat_map(|[r, g, b]| [r, g, b, 255]).collect()
    }

    pub(crate) fn linear_rec2020(&self) -> Vec<[f16; 4]> {
        let to_rec2020 = color::srgb_to_rec2020();
        self.pixels()
            .map(|srgb| {
                let linear = srgb.map(|v| color::srgb_decode(f64::from(v) / 255.0));
                let [r, g, b] = color::apply(&to_rec2020, linear);
                [r, g, b, 0.0].map(f16::from_f64)
            })
            .collect()
    }
}
