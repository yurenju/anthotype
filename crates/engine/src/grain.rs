//! Finds the grain of a photo: how much brighter or darker every pixel is than
//! without noise. Denoising takes away as much of it as the user wants, so
//! moving the slider never repeats this.
//!
//! Every pixel becomes a mean of the pixels around it that are as bright, apart
//! from the noise. This runs a few times. Each time looks twice as far away and
//! is stricter, because there is less noise left. Edges that are stronger than
//! the noise stay where they are.
//!
//! Works with all pixels, one tile at a time, after removing the color noise.

use crate::color_noise;
use crate::gpu::Gpu;
use crate::pass::Pass;
use anthotype_frame::Result;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// The rounds of averaging: pixels from one that is read to the next, and the
/// difference that counts little, in multiples of the noise of the photo.
const ROUNDS: [(u32, f32); 4] = [(1, 2.5), (2, 1.2), (4, 0.7), (8, 0.5)];
/// Every round reads this many pixels in each direction. Same as in the shader.
const COUNT: u32 = 2;
/// Pixels around a place that its grain depends on.
pub(crate) const BORDER: u32 = COUNT * (ROUNDS[0].0 + ROUNDS[1].0 + ROUNDS[2].0 + ROUNDS[3].0);

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    luminance: [f32; 4],
    /// Variance of the brightness: shot * brightness + read.
    shot: f32,
    read: f32,
    stride: i32,
    different: f32,
}

pub(crate) struct Grain {
    brightness: Pass,
    smooth: Pass,
    difference: Pass,
}

/// Reused for every tile.
pub(crate) struct GrainTile {
    brightness: Texture,
    smoothed: [Texture; 2],
    /// The result.
    pub grain: Texture,
}

impl GrainTile {
    pub fn new(gpu: &Gpu, size: (u32, u32)) -> Result<Self> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
        let two = |label| gpu.texture(label, size, TextureFormat::Rg16Float, usage);
        Ok(Self {
            brightness: two("brightness")?,
            smoothed: [two("smoothed-a")?, two("smoothed-b")?],
            grain: gpu.texture("tile-grain", size, TextureFormat::R16Float, usage)?,
        })
    }

    /// See `TileTextures`.
    pub fn destroy(&self) {
        let [a, b] = &self.smoothed;
        for texture in [&self.brightness, a, b, &self.grain] {
            texture.destroy();
        }
    }
}

impl Grain {
    pub fn new(gpu: &Gpu) -> Self {
        Self {
            brightness: Pass::new(gpu, "brightness", include_str!("brightness.wgsl")),
            smooth: Pass::new(
                gpu,
                "brightness-smooth",
                include_str!("brightness-smooth.wgsl"),
            ),
            difference: Pass::new(gpu, "grain", include_str!("grain.wgsl")),
        }
    }

    /// Fills `tile.grain`. `photo` and `cells` are the result of removing the
    /// color noise. Pixels closer to the border than `BORDER` are not right.
    pub fn draw(
        &mut self,
        gpu: &Gpu,
        noise: &color_noise::Uniforms,
        photo: &Texture,
        cells: &Texture,
        tile: &GrainTile,
    ) {
        let (shot, read) = noise.of_brightness();
        let mut uniforms = Uniforms {
            luminance: noise.luminance,
            shot,
            read,
            stride: 0,
            different: 0.0,
        };
        let [a, b] = &tile.smoothed;
        self.brightness
            .draw(gpu, &uniforms, &[photo, cells], &tile.brightness, None);
        let steps = [(&tile.brightness, a), (a, b), (b, a), (a, b)];
        for ((stride, different), (from, to)) in ROUNDS.into_iter().zip(steps) {
            (uniforms.stride, uniforms.different) = (stride as i32, different);
            self.smooth.draw(gpu, &uniforms, &[from], to, None);
        }
        self.difference
            .draw(gpu, &uniforms, &[photo, b], &tile.grain, None);
    }
}
