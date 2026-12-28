//! Removes the red, green and blue specks of dark places. The brightness of
//! every pixel stays exactly as it is, so no detail gets lost.
//!
//! The specks are wide, so a color has to be averaged over many pixels. That
//! happens in small cells: first the mean of each, then a mean of the cells
//! around it that have the same color, apart from the noise. Then every pixel
//! takes the color of the cells around it that fits. Colors that differ by more
//! than the noise never mix, so edges do not bleed and small lights stay.
//!
//! Works on balanced camera color with all pixels, one tile at a time. The cells
//! are aligned to the sensor, so the result does not depend on the tiles.

use crate::fine::Grain;
use crate::gpu::Gpu;
use crate::noise::Noise;
use crate::pass::Pass;
use anthotype_frame::{RawInfo, Result, color};
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Pixels on each side of a cell. Same as in the shaders.
pub(crate) const CELL: u32 = 4;
/// The two rounds of averaging: cells from one that is read to the next, and how
/// many of them in each direction. After the first, neighbors are nearly the
/// same, so the second can leave some out.
const ROUNDS: [(u32, u32); 2] = [(1, 6), (3, 2)];
/// Pixels around a place that its color depends on: its own cell, those next to
/// it, and the ones that are averaged for them.
pub(crate) const BORDER: u32 = (ROUNDS[0].0 * ROUNDS[0].1 + ROUNDS[1].0 * ROUNDS[1].1 + 2) * CELL;

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
pub(crate) struct Uniforms {
    luminance: [f32; 4],
    shot: [f32; 4],
    read: [f32; 4],
    pub origin: [i32; 2],
    active_origin: [i32; 2],
    active_size: [i32; 2],
    gain_origin: [f32; 2],
    gain_density: [f32; 2],
    stride: i32,
    count: i32,
}

impl Uniforms {
    /// All but the origin, which differs for each tile.
    pub fn new(
        info: &RawInfo,
        noise: Noise,
        gain_origin: [f32; 2],
        gain_density: [f32; 2],
    ) -> Self {
        let as_shot = &info.as_shot;
        let weights = info
            .color
            .balanced_to_rec2020(as_shot.white_xy, as_shot.neutral)
            .map_or([0.25, 0.5, 0.25], |to_rec2020| {
                let shares = color::rec2020_luminance();
                [0, 1, 2].map(|c| (0..3).map(|row| shares[row] * to_rec2020[row][c]).sum())
            });
        let balance = as_shot.neutral.map(|v| 1.0 / v);
        let with_zero = |[r, g, b]: [f64; 3]| [r as f32, g as f32, b as f32, 0.0];
        let active = info.active_area;
        Self {
            luminance: with_zero(weights),
            shot: with_zero(balance.map(|b| b * noise.shot)),
            read: with_zero(balance.map(|b| b * b * noise.read)),
            origin: [0; 2],
            active_origin: [active.x as i32, active.y as i32],
            active_size: [active.width as i32, active.height as i32],
            gain_origin,
            gain_density,
            stride: 0,
            count: 0,
        }
    }

    /// Of the brightness, for gray places.
    pub fn grain(&self) -> Grain {
        let sum = |parts: &[f32; 4]| (0..3).map(|c| self.luminance[c].powi(2) * parts[c]).sum();
        Grain {
            luminance: self.luminance,
            shot: sum(&self.shot),
            read: sum(&self.read),
        }
    }
}

pub(crate) struct ColorNoise {
    cells: Pass,
    smooth: Pass,
    apply: Pass,
}

/// Reused for every tile.
pub(crate) struct Cells {
    /// After `draw`, the color of every cell without noise. Alpha is the lens
    /// shading factor.
    pub means: Texture,
    smoothed: Texture,
}

impl Cells {
    /// For tiles with this size.
    pub fn new(gpu: &Gpu, (width, height): (u32, u32)) -> Result<Self> {
        let size = (width.div_ceil(CELL), height.div_ceil(CELL));
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
        let cells = |label| gpu.texture(label, size, TextureFormat::Rgba16Float, usage);
        Ok(Self {
            means: cells("cells")?,
            smoothed: cells("smoothed-cells")?,
        })
    }

    /// See `TileTextures`.
    pub fn destroy(&self) {
        self.means.destroy();
        self.smoothed.destroy();
    }
}

impl ColorNoise {
    pub fn new(gpu: &Gpu) -> Self {
        Self {
            cells: Pass::new(
                gpu,
                "color-noise-cells",
                include_str!("color-noise-cells.wgsl"),
            ),
            smooth: Pass::new(
                gpu,
                "color-noise-smooth",
                include_str!("color-noise-smooth.wgsl"),
            ),
            apply: Pass::new(gpu, "color-noise", include_str!("color-noise.wgsl")),
        }
    }

    /// `photo` and `target` have the same size. Pixels closer to the border
    /// than `BORDER` are not right yet.
    pub fn draw(
        &mut self,
        gpu: &Gpu,
        uniforms: &Uniforms,
        photo: &Texture,
        gains: &Texture,
        cells: &Cells,
        target: &Texture,
    ) {
        self.cells
            .draw(gpu, uniforms, &[photo, gains], &cells.means, None);
        let steps = [
            (&cells.means, &cells.smoothed),
            (&cells.smoothed, &cells.means),
        ];
        for ((stride, count), (from, to)) in ROUNDS.into_iter().zip(steps) {
            let uniforms = Uniforms {
                stride: stride as i32,
                count: count as i32,
                ..*uniforms
            };
            self.smooth.draw(gpu, &uniforms, &[from], to, None);
        }
        let inputs = [photo, &cells.means];
        self.apply.draw(gpu, uniforms, &inputs, target, None);
    }
}
