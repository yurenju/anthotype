//! How bright it is around each pixel, for highlights and shadows. If they only
//! looked at single pixels, large changes would make the photo flat.
//!
//! This is a guided filter (He, Sun and Tang, 2013) of the brightness in stops.
//! It averages over a neighborhood, but not across strong edges, where an
//! average would give a halo. The result is one straight line per place,
//! `slope * brightness of the pixel + offset`, which stays sharp when a small
//! map is stretched over a large photo.

use crate::gpu::Gpu;
use anthotype_frame::{Result, color};
use half::f16;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Longest side of the map.
pub(crate) const LONG_EDGE: u32 = 320;
/// Neighborhood in each direction, as a share of the longest side.
const RADIUS: f64 = 1.0 / 32.0;
/// Differences well above the square root of this, in stops, count as an edge,
/// and those well below as texture.
pub(crate) const TEXTURE_VARIANCE: f64 = 0.15;
/// Darker pixels count as this dark. Same as in develop.wgsl and
/// detail-lines.wgsl.
const DARKEST: f64 = 1.0 / 4096.0;

pub(crate) struct Surroundings {
    /// Slope and offset.
    pub texture: Texture,
    /// What they were measured from, in stops.
    pub brightness: Texture,
}

impl Surroundings {
    /// Every pixel is its own neighborhood.
    pub fn none(gpu: &Gpu) -> Result<Self> {
        Self::upload(gpu, &[[f16::ONE, f16::ZERO]], &[0.0], (1, 1))
    }

    /// From linear Rec.2020 pixels before the exposure.
    pub fn new(gpu: &Gpu, pixels: &[[f16; 4]], size: (u32, u32)) -> Result<Self> {
        let stops: Vec<f64> = pixels
            .iter()
            .map(|pixel| luminance(pixel).max(DARKEST).log2())
            .collect();
        let lines: Vec<_> = guided_filter(
            &stops,
            &stops,
            size.0 as usize,
            radius_of(RADIUS, size),
            TEXTURE_VARIANCE,
        )
        .into_iter()
        .map(|line| line.map(f16::from_f64))
        .collect();
        Self::upload(gpu, &lines, &stops, size)
    }

    fn upload(gpu: &Gpu, lines: &[[f16; 2]], stops: &[f64], size: (u32, u32)) -> Result<Self> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
        let texture = gpu.texture("surroundings", size, TextureFormat::Rg16Float, usage)?;
        gpu.upload(&texture, size, lines);
        let brightness = gpu.texture("brightness", size, TextureFormat::R16Float, usage)?;
        let stops: Vec<_> = stops.iter().map(|v| f16::from_f64(*v)).collect();
        gpu.upload(&brightness, size, &stops);
        Ok(Self {
            texture,
            brightness,
        })
    }
}

/// Of a linear Rec.2020 pixel.
pub(crate) fn luminance(pixel: &[f16; 4]) -> f64 {
    let shares = color::rec2020_luminance();
    (0..3).map(|c| shares[c] * pixel[c].to_f64()).sum()
}

/// Lines from `guide` to `values` in the neighborhood of each pixel, as slope
/// and offset. A variance of the guide well above `edge_variance` is an edge.
pub(crate) fn guided_filter(
    guide: &[f64],
    values: &[f64],
    width: usize,
    radius: usize,
    edge_variance: f64,
) -> Vec<[f64; 2]> {
    let mean = |values: &[f64]| box_mean(values, width, radius);
    let product =
        |a: &[f64], b: &[f64]| -> Vec<f64> { a.iter().zip(b).map(|(a, b)| a * b).collect() };
    let (guide_mean, value_mean) = (mean(guide), mean(values));
    let squares = mean(&product(guide, guide));
    let products = mean(&product(guide, values));
    let (slopes, offsets): (Vec<f64>, Vec<f64>) = (0..guide.len())
        .map(|i| {
            let variance = (squares[i] - guide_mean[i].powi(2)).max(0.0);
            let slope = (products[i] - guide_mean[i] * value_mean[i]) / (variance + edge_variance);
            (slope, value_mean[i] - slope * guide_mean[i])
        })
        .unzip();
    let (slopes, offsets) = (mean(&slopes), mean(&offsets));
    slopes
        .into_iter()
        .zip(offsets)
        .map(|(slope, offset)| [slope, offset])
        .collect()
}

/// Pixels for a share of the longest side, and at least one.
pub(crate) fn radius_of(share: f64, (width, height): (u32, u32)) -> usize {
    ((f64::from(width.max(height)) * share).round() as usize).max(1)
}

/// Mean of the square around each value. At the borders, of what is there.
fn box_mean(values: &[f64], width: usize, radius: usize) -> Vec<f64> {
    let height = values.len() / width;
    let mut rows = vec![0.0; values.len()];
    for y in 0..height {
        line_mean(values, &mut rows, y * width, 1, width, radius);
    }
    let mut out = vec![0.0; values.len()];
    for x in 0..width {
        line_mean(&rows, &mut out, x, width, height, radius);
    }
    out
}

/// Mean along one line of `length` values that are `step` apart.
fn line_mean(
    from: &[f64],
    to: &mut [f64],
    start: usize,
    step: usize,
    length: usize,
    radius: usize,
) {
    let at = |i: usize| start + i * step;
    let mut sum: f64 = (0..radius.min(length)).map(|i| from[at(i)]).sum();
    let mut count = radius.min(length);
    for i in 0..length {
        if i + radius < length {
            sum += from[at(i + radius)];
            count += 1;
        }
        if i > radius {
            sum -= from[at(i - radius - 1)];
            count -= 1;
        }
        to[at(i)] = sum / count as f64;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn means_leave_out_what_is_outside() {
        let values = [1.0, 2.0, 6.0, 3.0, 5.0, 7.0];
        // One row: the neighbors of the first are only itself and the second.
        assert_eq!(
            box_mean(&values, 6, 1),
            [1.5, 3.0, 11.0 / 3.0, 14.0 / 3.0, 5.0, 6.0]
        );
        // Two rows of three, with everything in reach.
        assert_eq!(box_mean(&values, 3, 5), [4.0; 6]);
    }

    /// Brightness around each value of one row.
    fn around(values: &[f64]) -> Vec<f64> {
        let width = values.len();
        let radius = radius_of(RADIUS, (width as u32, 1));
        let lines = guided_filter(values, values, width, radius, TEXTURE_VARIANCE);
        let apply = |(v, [slope, offset]): (&f64, [f64; 2])| slope * v + offset;
        values.iter().zip(lines).map(apply).collect()
    }

    #[test]
    fn texture_is_averaged_and_edges_are_kept() {
        let texture: Vec<f64> = (0..320).map(|i| -3.0 + 0.1 * f64::from(i % 2)).collect();
        for value in around(&texture) {
            assert!((value + 2.95).abs() < 0.01, "{value}");
        }
        // Five stops, such as a roof against the sky.
        let edge: Vec<f64> = (0..320)
            .map(|i| if i < 160 { -6.0 } else { -1.0 })
            .collect();
        for (value, own) in around(&edge).iter().zip(&edge) {
            assert!((value - own).abs() < 0.15, "{own} became {value}");
        }
    }
}
