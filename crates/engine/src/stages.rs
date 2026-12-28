//! Results of single processing steps, to find out where a picture goes wrong.

use crate::gpu::Gpu;
use crate::prepare::to_floats;
use anthotype_frame::{Rect, Result};
use half::f16;

/// The processing steps in order.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Stage {
    Normalize,
    LensShading,
    WhiteBalance,
    Highlights,
    Demosaic,
    /// Without the color noise.
    ColorNoise,
    Resize,
    Rec2020,
    Denoise,
    Sharpen,
    LocalGain,
    Dehaze,
    Exposure,
    HighlightsShadows,
    /// Texture and clarity.
    Details,
    LookTable,
    ToneCurve,
    /// Contrast, whites and blacks.
    Contrast,
    /// Vibrance and saturation.
    Saturation,
    ColorMix,
    Display,
    /// The curves. This is the finished picture.
    Curve,
}

impl Stage {
    /// Number and name, used as the file name of a dump.
    pub fn file_stem(self) -> &'static str {
        match self {
            Self::Normalize => "01-normalize",
            Self::LensShading => "02-lens-shading",
            Self::WhiteBalance => "03-white-balance",
            Self::Highlights => "04-highlights",
            Self::Demosaic => "05-demosaic",
            Self::ColorNoise => "06-color-noise",
            Self::Resize => "07-resize",
            Self::Rec2020 => "08-rec2020",
            Self::Denoise => "09-denoise",
            Self::Sharpen => "10-sharpen",
            Self::LocalGain => "11-local-gain",
            Self::Dehaze => "12-dehaze",
            Self::Exposure => "13-exposure",
            Self::HighlightsShadows => "14-highlights-shadows",
            Self::Details => "15-details",
            Self::LookTable => "16-look-table",
            Self::ToneCurve => "17-tone-curve",
            Self::Contrast => "18-contrast",
            Self::Saturation => "19-saturation",
            Self::ColorMix => "20-color-mix",
            Self::Display => "21-display",
            Self::Curve => "22-curve",
        }
    }
}

/// The result of one step. Everything before `Display` is linear.
pub struct StageImage {
    pub stage: Stage,
    pub width: u32,
    pub height: u32,
    /// 1 before demosaicing, 3 after.
    pub channels: u32,
    pub values: Vec<f32>,
}

/// Collects the stages of one photo.
pub(crate) struct StageSink {
    crop: Rect,
    pub images: Vec<StageImage>,
}

impl StageSink {
    pub fn new(crop: Rect) -> Self {
        let images = Vec::new();
        Self { crop, images }
    }

    /// Adds a tile, skipping `border` texels at the left and at the top. `area`
    /// is its place on the sensor.
    pub async fn add_tile(
        &mut self,
        gpu: &Gpu,
        stage: Stage,
        texture: &wgpu::Texture,
        border: [u32; 2],
        area: Rect,
    ) -> Result<()> {
        let channels = match stage {
            Stage::Demosaic | Stage::ColorNoise => 3,
            _ => 1,
        };
        let (width, height) = (self.crop.width, self.crop.height);
        let index = self.images.iter().position(|i| i.stage == stage);
        let index = index.unwrap_or_else(|| {
            self.images.push(StageImage {
                stage,
                width,
                height,
                channels,
                values: vec![0.0; width as usize * height as usize * channels as usize],
            });
            self.images.len() - 1
        });
        let [left, top] = border;
        let read_width = area.width + left;
        let texels: Vec<f16> = gpu.read(texture, (read_width, area.height + top)).await?;
        let texel_channels = texels.len() / (read_width * (area.height + top)) as usize;
        let values = to_floats(&texels, texel_channels, channels as usize);

        let channels = channels as usize;
        let row = read_width as usize * channels;
        for y in 0..area.height {
            let from = (y + top) as usize * row + left as usize * channels;
            let to_row = (area.y - self.crop.y + y) as usize * width as usize;
            let to = (to_row + (area.x - self.crop.x) as usize) * channels;
            let len = area.width as usize * channels;
            self.images[index].values[to..to + len].copy_from_slice(&values[from..from + len]);
        }
        Ok(())
    }

    /// Adds a finished RGBA image.
    pub async fn add_whole(
        &mut self,
        gpu: &Gpu,
        stage: Stage,
        texture: &wgpu::Texture,
    ) -> Result<()> {
        let (width, height) = (texture.width(), texture.height());
        let texels: Vec<f16> = gpu.read(texture, (width, height)).await?;
        self.images.push(StageImage {
            stage,
            width,
            height,
            channels: 3,
            values: to_floats(&texels, 4, 3),
        });
        Ok(())
    }
}
