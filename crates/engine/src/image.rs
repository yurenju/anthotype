//! The first step for images, whose colors are settled: from the samples to
//! linear light, as their color profile says. Takes the place of everything that
//! a RAW needs before its grain is found.

use crate::color_noise;
use crate::develop::gpu_rows;
use crate::fine::Grain;
use crate::gpu::Gpu;
use crate::noise::Noise;
use crate::pass::Pass;
use crate::prepare::SampleRows;
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{ImageColor, ImageInfo, Rect, Result, Samples, Transfer};
use half::f16;
use wgpu::{Texture, TextureFormat, TextureUsages};

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    to_rec2020: [[f32; 4]; 3],
    output_origin: [i32; 2],
    input_origin: [i32; 2],
    size: [i32; 2],
    padding: [i32; 2],
}

/// The light of every possible sample, for red, green and blue.
pub(crate) struct Curves([Vec<f16>; 3]);

impl Curves {
    pub fn new(color: &ImageColor) -> Self {
        let table = |curve: &Transfer| -> Vec<f16> {
            (0..=u16::MAX)
                .map(|v| f16::from_f64(curve.at(f64::from(v) / 65_535.0)))
                .collect()
        };
        let [red, green, blue] = &color.curves;
        let first = table(red);
        let other = |curve| {
            if curve == red {
                first.clone()
            } else {
                table(curve)
            }
        };
        let (green, blue) = (other(green), other(blue));
        Self([first, green, blue])
    }

    /// The light of a pixel. `at` is the index of its first sample.
    pub fn light(&self, samples: Samples, at: usize) -> [f16; 3] {
        let value = |channel: usize| match samples {
            // 255 becomes 65535.
            Samples::Eight(samples) => usize::from(samples[at + channel]) * 257,
            Samples::Sixteen(samples) => usize::from(samples[at + channel]),
        };
        [0, 1, 2].map(|channel| self.0[channel][value(channel)])
    }
}

/// Shares of the channels of an image in the brightness.
pub(crate) fn luminance(color: &ImageColor) -> Vec3 {
    let shares = color::rec2020_luminance();
    [0, 1, 2].map(|c| {
        (0..3)
            .map(|row| shares[row] * color.to_rec2020[row][c])
            .sum()
    })
}

/// Reused for every tile.
pub(crate) struct ImageTile {
    curves: Curves,
    light: Texture,
    /// Stands in for the lens shading factor, which is 1 everywhere.
    pub cells: Texture,
    pub grain: Grain,
}

impl ImageTile {
    pub fn new(gpu: &Gpu, info: &ImageInfo, noise: Noise, size: (u32, u32)) -> Result<Self> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
        let light = gpu.texture("light", size, TextureFormat::Rgba16Float, usage)?;
        let size = (
            size.0.div_ceil(color_noise::CELL),
            size.1.div_ceil(color_noise::CELL),
        );
        let cells = gpu.texture("cells", size, TextureFormat::Rgba16Float, usage)?;
        gpu.upload(
            &cells,
            size,
            &vec![f16::ONE; (size.0 * size.1 * 4) as usize],
        );
        // The noise is measured in the brightness of linear Rec.2020, and that is
        // what gets smoothed.
        let [r, g, b] = color::rec2020_luminance().map(|v| v as f32);
        Ok(Self {
            curves: Curves::new(&info.color),
            light,
            cells,
            grain: Grain {
                luminance: [r, g, b, 0.0],
                shot: noise.shot as f32,
                read: noise.read as f32,
            },
        })
    }

    /// See `TileTextures`.
    pub fn destroy(&self) {
        self.light.destroy();
        self.cells.destroy();
    }

    /// Uploads the light of a part of the photo.
    fn upload(&self, gpu: &Gpu, info: &ImageInfo, rows: SampleRows, held: Rect) {
        let row = info.width as usize * 3;
        let mut light = Vec::with_capacity((held.width * held.height * 4) as usize);
        for y in held.y..held.y + held.height {
            let first = (y - rows.first) as usize * row + held.x as usize * 3;
            for x in 0..held.width as usize {
                let [r, g, b] = self.curves.light(rows.samples, first + x * 3);
                light.extend([r, g, b, f16::ONE]);
            }
        }
        gpu.upload(&self.light, (held.width, held.height), &light);
    }
}

/// The part of the photo in a texture of this size that starts at `origin`.
pub(crate) fn held(info: &ImageInfo, origin: [i32; 2], size: (u32, u32)) -> Rect {
    let range = |start: i32, size: u32, length: u32| {
        let from = start.max(0) as u32;
        let to = (start.saturating_add_unsigned(size) as u32).min(length);
        (from, to - from)
    };
    let (x, width) = range(origin[0], size.0, info.width);
    let (y, height) = range(origin[1], size.1, info.height);
    Rect {
        x,
        y,
        width,
        height,
    }
}

pub(crate) struct Linear(Pass);

impl Linear {
    pub fn new(gpu: &Gpu) -> Self {
        Self(Pass::new(gpu, "image", include_str!("image.wgsl")))
    }

    /// Fills `target`, whose first texel is at `origin` in the photo. The border
    /// of the photo goes on outside of it.
    pub fn draw(
        &mut self,
        gpu: &Gpu,
        info: &ImageInfo,
        rows: SampleRows,
        tile: &ImageTile,
        target: &Texture,
        origin: [i32; 2],
    ) {
        let held = held(info, origin, (target.width(), target.height()));
        tile.upload(gpu, info, rows, held);
        let uniforms = Uniforms {
            to_rec2020: gpu_rows(&info.color.to_rec2020),
            output_origin: origin,
            input_origin: [held.x as i32, held.y as i32],
            size: [info.width as i32, info.height as i32],
            padding: [0; 2],
        };
        self.0.draw(gpu, &uniforms, &[&tile.light], target, None);
    }
}
