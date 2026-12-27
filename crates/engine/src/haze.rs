//! How much haze there is at each place, for dehaze.
//!
//! Haze covers a photo with a gray veil: `seen = clear * (1 - veil) + light * veil`.
//! Without haze, almost every small area has something that is close to black in
//! at least one channel, so what is left there is the veil (He, Sun and Tang,
//! 2009, "dark channel prior"). A guided filter then fits the veil to the edges
//! of the photo, see surroundings.rs.
//!
//! The light of the haze always counts as neutral. A tinted one would explain
//! some haze better, but taking it away would tint clouds and gray walls.

use crate::gpu::Gpu;
use crate::surroundings::{box_mean, luminance};
use anthotype_frame::Result;
use half::f16;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Area that has something dark, in each direction, as a share of the longest
/// side.
const AREA_RADIUS: f64 = 1.0 / 40.0;
/// Neighborhood of the guided filter, likewise.
const FILTER_RADIUS: f64 = 1.0 / 16.0;
/// Differences of brightness well above the square root of this count as an
/// edge. The light of the haze is 1.
const EDGE_VARIANCE: f64 = 0.001;
/// The light of the haze is as bright as the thickest hundredth of it.
const LIGHT_SHARE: f64 = 0.99;
/// Haze is not darker than this in the unedited photo, where 1 is white. Without
/// a limit, a photo without any haze would lose its middle tones.
const DARKEST_LIGHT: f64 = 0.5;

pub(crate) struct Haze {
    /// Slope and offset for the root of the veil, from the root of the
    /// brightness. Both are relative to `light`.
    pub texture: Texture,
    /// Before the exposure.
    pub light: f32,
}

impl Haze {
    /// A photo without haze.
    pub fn none(gpu: &Gpu) -> Result<Self> {
        Self::upload(gpu, &[[f16::ZERO; 2]], (1, 1), 1.0)
    }

    /// From linear Rec.2020 pixels before the exposure. `baseline_gain` is what
    /// the photo asks for.
    pub fn new(
        gpu: &Gpu,
        pixels: &[[f16; 4]],
        size: (u32, u32),
        baseline_gain: f64,
    ) -> Result<Self> {
        let width = size.0 as usize;
        let radius = |share: f64| ((f64::from(size.0.max(size.1)) * share).round() as usize).max(1);
        let darkest: Vec<f64> = pixels
            .iter()
            .map(|[r, g, b, _]| r.min(*g).min(*b).to_f64().max(0.0))
            .collect();
        // The largest of the smallest values puts the edges of the dark things back
        // where they were.
        let area = radius(AREA_RADIUS);
        let veil = box_extreme(&darkest, width, area, f64::min);
        let veil = box_extreme(&veil, width, area, f64::max);
        let mut sorted = veil.clone();
        sorted.sort_by(f64::total_cmp);
        let thickest = sorted[((sorted.len() - 1) as f64 * LIGHT_SHARE) as usize];
        let light = thickest.max(DARKEST_LIGHT / baseline_gain);

        // The roots make small errors small in dark places too.
        let share = |v: f64| (v.max(0.0) / light).min(1.0).sqrt();
        let veil: Vec<f64> = veil.into_iter().map(share).collect();
        let brightness: Vec<f64> = pixels.iter().map(|p| share(luminance(p))).collect();
        let lines = fit(&brightness, &veil, width, radius(FILTER_RADIUS));
        Self::upload(gpu, &lines, size, light as f32)
    }

    fn upload(gpu: &Gpu, lines: &[[f16; 2]], size: (u32, u32), light: f32) -> Result<Self> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
        let texture = gpu.texture("haze", size, TextureFormat::Rg16Float, usage)?;
        gpu.upload(&texture, size, lines);
        Ok(Self { texture, light })
    }
}

/// Guided filter: lines from `guide` to `values`, as slope and offset.
fn fit(guide: &[f64], values: &[f64], width: usize, radius: usize) -> Vec<[f16; 2]> {
    let mean = |values: &[f64]| box_mean(values, width, radius);
    let product =
        |a: &[f64], b: &[f64]| -> Vec<f64> { a.iter().zip(b).map(|(a, b)| a * b).collect() };
    let (guide_mean, value_mean) = (mean(guide), mean(values));
    let squares = mean(&product(guide, guide));
    let products = mean(&product(guide, values));
    let (slopes, offsets): (Vec<f64>, Vec<f64>) = (0..guide.len())
        .map(|i| {
            let variance = (squares[i] - guide_mean[i].powi(2)).max(0.0);
            let slope = (products[i] - guide_mean[i] * value_mean[i]) / (variance + EDGE_VARIANCE);
            (slope, value_mean[i] - slope * guide_mean[i])
        })
        .unzip();
    let lines = mean(&slopes).into_iter().zip(mean(&offsets));
    lines
        .map(|(slope, offset)| [slope, offset].map(f16::from_f64))
        .collect()
}

/// Smallest or largest value of the square around each one.
fn box_extreme(values: &[f64], width: usize, radius: usize, pick: fn(f64, f64) -> f64) -> Vec<f64> {
    let height = values.len() / width;
    // NaN loses against every number.
    let pick_all = |values: &mut dyn Iterator<Item = f64>| values.fold(f64::NAN, pick);
    let near = |i: usize, length: usize| i.saturating_sub(radius)..(i + radius + 1).min(length);
    let rows: Vec<f64> = (0..values.len())
        .map(|i| {
            let row = i / width * width;
            pick_all(&mut near(i % width, width).map(|x| values[row + x]))
        })
        .collect();
    (0..values.len())
        .map(|i| pick_all(&mut near(i / width, height).map(|y| rows[y * width + i % width])))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_smallest_of_a_square_counts() {
        let values = [5.0, 4.0, 9.0, 8.0, 7.0, 6.0, 1.0, 9.0];
        assert_eq!(
            box_extreme(&values, 4, 1, f64::min),
            [4.0, 1.0, 1.0, 1.0, 4.0, 1.0, 1.0, 1.0]
        );
        assert_eq!(box_extreme(&values, 8, 2, f64::min)[..4], [4.0; 4]);
    }
}
