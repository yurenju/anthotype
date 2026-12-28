//! Prepares denoising and sharpening, so that moving their sliders only decides
//! how much of the result is used.
//!
//! First comes the brightness of every pixel without noise. It is the mean of
//! the pixels around that are as bright, apart from the noise. This runs a few
//! times. Each time looks twice as far away and is stricter, because there is
//! less noise left. Edges that are stronger than the noise stay where they are.
//! The difference to the photo is the grain, which denoising takes away.
//!
//! Sharpening is made from the brightness without noise as well. So it leaves
//! the grain alone, and even places such as the sky do not get rougher.
//!
//! Works with all pixels, one tile at a time, after removing the color noise.

use crate::gpu::Gpu;
use crate::pass::Pass;
use anthotype_frame::Result;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// The rounds of averaging: pixels from one that is read to the next, and the
/// difference that counts little, in multiples of the noise of the photo.
const ROUNDS: [(u32, f32); 4] = [(1, 2.5), (2, 1.2), (4, 0.7), (8, 0.5)];
/// Every round reads this many pixels in each direction. Same as in the shader.
const COUNT: u32 = 2;
/// Pixels that sharpening reads in each direction. Same as in the shader.
const SHARPEN_COUNT: u32 = 2;
/// Pixels around a place that the result depends on.
pub(crate) const BORDER: u32 =
    SHARPEN_COUNT + COUNT * (ROUNDS[0].0 + ROUNDS[1].0 + ROUNDS[2].0 + ROUNDS[3].0);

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

/// How noisy the brightness of the photo is.
#[derive(Clone, Copy)]
pub(crate) struct Grain {
    /// Shares of the channels in the brightness.
    pub luminance: [f32; 4],
    /// The variance is shot * brightness + read.
    pub shot: f32,
    pub read: f32,
}

pub(crate) struct Fine {
    brightness: Pass,
    smooth: Pass,
    fine: Pass,
}

/// Reused for every tile.
pub(crate) struct FineTile {
    brightness: Texture,
    smoothed: [Texture; 2],
    /// The result: the grain, and what sharpening adds at 100.
    pub fine: Texture,
}

impl FineTile {
    pub fn new(gpu: &Gpu, size: (u32, u32)) -> Result<Self> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
        let two = |label| gpu.texture(label, size, TextureFormat::Rg16Float, usage);
        Ok(Self {
            brightness: two("brightness")?,
            smoothed: [two("smoothed-a")?, two("smoothed-b")?],
            fine: two("tile-fine")?,
        })
    }

    /// See `TileTextures`.
    pub fn destroy(&self) {
        let [a, b] = &self.smoothed;
        for texture in [&self.brightness, a, b, &self.fine] {
            texture.destroy();
        }
    }
}

impl Fine {
    pub fn new(gpu: &Gpu) -> Self {
        Self {
            brightness: Pass::new(gpu, "brightness", include_str!("brightness.wgsl")),
            smooth: Pass::new(
                gpu,
                "brightness-smooth",
                include_str!("brightness-smooth.wgsl"),
            ),
            fine: Pass::new(gpu, "fine", include_str!("fine.wgsl")),
        }
    }

    /// Fills `tile.fine`. Alpha of `cells` is the lens shading factor of each cell
    /// of `photo`. Pixels closer to the border than `BORDER` are not right.
    pub fn draw(
        &mut self,
        gpu: &Gpu,
        grain: Grain,
        photo: &Texture,
        cells: &Texture,
        tile: &FineTile,
    ) {
        let mut uniforms = Uniforms {
            luminance: grain.luminance,
            shot: grain.shot,
            read: grain.read,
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
        self.fine
            .draw(gpu, &uniforms, &[&tile.brightness, b], &tile.fine, None);
    }
}
