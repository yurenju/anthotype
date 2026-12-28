//! What texture and clarity make stronger or weaker: how much brighter each
//! place is than what is around it, once for fine and once for larger details.
//!
//! The fine ones stand out from a guided filter with a small neighborhood, see
//! surroundings.rs. The larger ones are what is left of them in a large one.
//! Neither averages across strong edges, so making them stronger gives no halo.
//!
//! The map has the same detail for every size of the picture, so an edit looks
//! the same in a small and in a large one.

use crate::gpu::Gpu;
use crate::pass::Pass;
use crate::surroundings::{Surroundings, TEXTURE_VARIANCE, radius_of};
use anthotype_frame::{Result, color};
use half::f16;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Longest side of the map. Smaller details are mostly noise.
pub(crate) const LONG_EDGE: u32 = 1280;
/// Neighborhood of the fine details in each direction, as a share of the
/// longest side.
const RADIUS: f64 = 1.0 / 320.0;
/// The same for the larger ones.
const WIDE_RADIUS: f64 = 1.0 / 32.0;

pub(crate) struct Details {
    /// Fine and larger details, in stops. First as the photo is, and then with
    /// all of its grain taken away, which must not come back as a detail.
    pub texture: Texture,
}

impl Details {
    /// A photo without details.
    pub fn none(gpu: &Gpu) -> Result<Self> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
        let texture = gpu.texture("details", (1, 1), TextureFormat::Rgba16Float, usage)?;
        gpu.upload(&texture, (1, 1), &[[f16::ZERO; 4]]);
        Ok(Self { texture })
    }
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    luminance: [f32; 4],
    radius: i32,
    variance: f32,
    wide_radius: f32,
    padding: u32,
}

/// Measures the details of a photo. Runs once per photo.
pub(crate) struct DetailPasses {
    lines: Pass,
    details: Pass,
}

impl DetailPasses {
    pub fn new(gpu: &Gpu) -> Self {
        Self {
            lines: Pass::new(gpu, "detail-lines", include_str!("detail-lines.wgsl")),
            details: Pass::new(gpu, "details", include_str!("details.wgsl")),
        }
    }

    /// Both are in linear Rec.2020, before the exposure.
    pub fn run(
        &mut self,
        gpu: &Gpu,
        photo: &Texture,
        denoised: &Texture,
        surroundings: &Surroundings,
    ) -> Result<Details> {
        let size = (photo.width(), photo.height());
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
        let lines = || gpu.texture("detail-lines", size, TextureFormat::Rgba16Float, usage);
        let (lines, denoised_lines) = (lines()?, lines()?);
        let texture = gpu.texture("details", size, TextureFormat::Rgba16Float, usage)?;
        let [r, g, b] = color::rec2020_luminance().map(|v| v as f32);
        let uniforms = Uniforms {
            luminance: [r, g, b, 0.0],
            radius: radius_of(RADIUS, size) as i32,
            variance: TEXTURE_VARIANCE as f32,
            wide_radius: WIDE_RADIUS as f32,
            padding: 0,
        };
        for (from, to) in [(photo, &lines), (denoised, &denoised_lines)] {
            self.lines.draw(gpu, &uniforms, &[from], to, None);
        }
        let inputs = [&lines, &surroundings.brightness, &denoised_lines];
        self.details.draw(gpu, &uniforms, &inputs, &texture, None);
        gpu.check()?;
        Ok(Details { texture })
    }
}
