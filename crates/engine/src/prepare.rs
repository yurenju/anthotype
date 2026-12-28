//! Turns the samples of a photo into the preview: everything that does not depend on
//! the parameters, so slider changes never repeat it. Works tile by tile, so
//! the full-size photo is never on the GPU as a whole.

use crate::color_noise::{self, CELL, Cells, ColorNoise};
use crate::fine::{self, Fine, FineTile};
use crate::gpu::Gpu;
use crate::image::{self, ImageTile, Linear};
use crate::noise::Noise;
use crate::pass::Pass;
use crate::platform;
use crate::stages::{Stage, StageSink};
use anthotype_frame::{Error, ErrorCode, PhotoInfo, RawInfo, Rect, Result, Samples};
use half::f16;
use std::ops::Range;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Largest side of a tile of the full-size photo, for the preview.
const TILE: u32 = 1024;
/// Extra pixels that demosaicing and highlight recovery read around a tile.
const DEMOSAIC_BORDER: i32 = 2;
const HIGHLIGHT_BORDER: i32 = 1;
/// Extra pixels that removing the noise reads around a tile.
const NOISE_BORDER: u32 = color_noise::BORDER + fine::BORDER;

/// Side of the textures for a tile with this many pixels. There is room for the
/// pixels around it, and both ends are at a whole cell of the color noise.
pub(crate) fn side_with_border(side: u32) -> u32 {
    (side + 2 * NOISE_BORDER + CELL).next_multiple_of(CELL)
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct MosaicUniforms {
    black: [f32; 4],
    scale: [f32; 4],
    balance: [f32; 4],
    output_origin: [i32; 2],
    samples_origin: [i32; 2],
    active_origin: [i32; 2],
    active_size: [i32; 2],
    gain_origin: [f32; 2],
    gain_density: [f32; 2],
    last_stage: u32,
    padding: [u32; 3],
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct DemosaicUniforms {
    output_origin: [i32; 2],
    mosaic_origin: [i32; 2],
    red: [i32; 2],
    padding: [i32; 2],
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct ResizeUniforms {
    crop_origin: [f32; 2],
    scale: [f32; 2],
    source_origin: [i32; 2],
    is_display: u32,
    padding: u32,
}

pub(crate) struct Prepare {
    mosaic: Pass,
    demosaic: Pass,
    color_noise: ColorNoise,
    linear: Linear,
    fine: Fine,
    resize: Pass,
}

/// A photo that is ready to draw.
pub(crate) struct Prepared {
    /// Balanced camera color, or linear Rec.2020 of an image. Alpha tells how much
    /// of a pixel is blown out.
    pub preview: Texture,
    /// What denoising takes from every channel, and what sharpening adds. See
    /// fine.rs.
    pub fine: Texture,
    pub noise: Noise,
}

/// Some rows of the samples.
#[derive(Clone, Copy)]
pub(crate) struct SampleRows<'a> {
    pub first: u32,
    pub samples: Samples<'a>,
}

impl<'a> SampleRows<'a> {
    pub fn all(samples: Samples<'a>) -> Self {
        Self { first: 0, samples }
    }
}

/// The tile textures, reused for every tile.
pub(crate) struct TileTextures {
    input: Input,
    /// Like `Prepared::preview`, with all pixels.
    pub clean: Texture,
    pub fine: FineTile,
}

enum Input {
    Raw(Box<RawTile>),
    Image(Box<ImageTile>),
}

struct RawTile {
    samples: Texture,
    mosaic: Texture,
    rgb: Texture,
    cells: Cells,
    gains: Texture,
    noise: Noise,
}

impl TileTextures {
    /// For tiles of at most this size.
    pub fn new(gpu: &Gpu, info: &PhotoInfo, noise: Noise, largest: (u32, u32)) -> Result<Self> {
        let size = (side_with_border(largest.0), side_with_border(largest.1));
        let usage = TextureUsages::TEXTURE_BINDING
            | TextureUsages::RENDER_ATTACHMENT
            | TextureUsages::COPY_SRC;
        Ok(Self {
            input: match info {
                PhotoInfo::Raw(raw) => Input::Raw(Box::new(RawTile::new(gpu, raw, noise, size)?)),
                PhotoInfo::Image(image) => {
                    Input::Image(Box::new(ImageTile::new(gpu, image, noise, size)?))
                }
            },
            clean: gpu.texture("clean", size, TextureFormat::Rgba16Float, usage)?,
            fine: FineTile::new(gpu, size)?,
        })
    }
}

impl RawTile {
    fn new(gpu: &Gpu, info: &RawInfo, noise: Noise, (width, height): (u32, u32)) -> Result<Self> {
        let with_border = |border: i32| (width + 2 * border as u32, height + 2 * border as u32);
        let upload = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
        let target = TextureUsages::TEXTURE_BINDING
            | TextureUsages::RENDER_ATTACHMENT
            | TextureUsages::COPY_SRC;
        let (gain_size, gain_values) = match &info.gain_map {
            Some(map) => ((map.columns, map.rows), map.gains.as_slice()),
            None => ((1, 1), &[[1.0; 4]][..]),
        };
        let gains = gpu.texture("gains", gain_size, TextureFormat::Rgba32Float, upload)?;
        gpu.upload(&gains, gain_size, gain_values);
        Ok(Self {
            samples: gpu.texture(
                "samples",
                with_border(DEMOSAIC_BORDER + HIGHLIGHT_BORDER),
                TextureFormat::R16Uint,
                upload,
            )?,
            mosaic: gpu.texture(
                "mosaic",
                with_border(DEMOSAIC_BORDER),
                TextureFormat::Rg16Float,
                target,
            )?,
            rgb: gpu.texture("rgb", (width, height), TextureFormat::Rgba16Float, target)?,
            cells: Cells::new(gpu, (width, height))?,
            gains,
            noise,
        })
    }
}

/// Browsers would keep the memory until the next garbage collection, which does
/// not know how large the textures are.
impl Drop for TileTextures {
    fn drop(&mut self) {
        match &self.input {
            Input::Raw(raw) => {
                for texture in [&raw.samples, &raw.mosaic, &raw.rgb, &raw.gains] {
                    texture.destroy();
                }
                raw.cells.destroy();
            }
            Input::Image(image) => image.destroy(),
        }
        self.clean.destroy();
        self.fine.destroy();
    }
}

/// Size of the preview when its long edge may be at most `long_edge`.
fn preview_size(crop: Rect, long_edge: Option<u32>) -> (u32, u32) {
    scaled_size((crop.width, crop.height), long_edge)
}

/// The same shape with a long edge of at most `long_edge`.
pub(crate) fn scaled_size((width, height): (u32, u32), long_edge: Option<u32>) -> (u32, u32) {
    let long = width.max(height);
    let limit = long_edge.unwrap_or(long).clamp(1, long);
    let side = |length: u32| {
        let scaled = f64::from(length) * f64::from(limit) / f64::from(long);
        (scaled.round() as u32).max(1)
    };
    (side(width), side(height))
}

/// Pixels of the full size per pixel of the smaller one.
pub(crate) fn scale(full: (u32, u32), smaller: (u32, u32)) -> [f64; 2] {
    [
        f64::from(full.0) / f64::from(smaller.0),
        f64::from(full.1) / f64::from(smaller.1),
    ]
}

/// The pixels of the full size that an area of the smaller one needs, also
/// those that it only needs a part of.
pub(crate) fn covered(area: Rect, scale: [f64; 2], full: (u32, u32)) -> Rect {
    let range = |start: u32, length: u32, scale: f64, max: u32| {
        let from = (f64::from(start) * scale).floor() as u32;
        let to = (f64::from(start + length) * scale).ceil() as u32;
        (from, to.min(max) - from)
    };
    let (x, width) = range(area.x, area.width, scale[0], full.0);
    let (y, height) = range(area.y, area.height, scale[1], full.1);
    Rect {
        x,
        y,
        width,
        height,
    }
}

impl Prepare {
    pub fn new(gpu: &Gpu) -> Self {
        Self {
            mosaic: Pass::new(gpu, "mosaic", include_str!("mosaic.wgsl")),
            demosaic: Pass::new(gpu, "demosaic", include_str!("demosaic.wgsl")),
            color_noise: ColorNoise::new(gpu),
            linear: Linear::new(gpu),
            fine: Fine::new(gpu),
            resize: Pass::new(gpu, "resize", include_str!("resize.wgsl")),
        }
    }

    /// Returns the photo scaled to `long_edge`.
    pub async fn run(
        &mut self,
        gpu: &Gpu,
        info: &PhotoInfo,
        samples: Samples<'_>,
        long_edge: Option<u32>,
        mut sink: Option<&mut StageSink>,
    ) -> Result<Prepared> {
        check_samples(info, samples)?;
        let crop = info.crop();
        let size = preview_size(crop, long_edge);
        let preview = gpu.texture(
            "preview",
            size,
            TextureFormat::Rgba16Float,
            TextureUsages::TEXTURE_BINDING
                | TextureUsages::RENDER_ATTACHMENT
                | TextureUsages::COPY_SRC,
        )?;
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
        let fine = gpu.texture("fine", size, TextureFormat::Rg16Float, usage)?;
        let noise = match (info, samples) {
            (PhotoInfo::Raw(raw), Samples::Sixteen(samples)) => Noise::measure(raw, samples),
            (PhotoInfo::Image(image), _) => Noise::measure_image(image, samples),
            _ => return Err(wrong_samples(info)),
        };
        let tiles = TileTextures::new(
            gpu,
            info,
            noise,
            (TILE.min(crop.width), TILE.min(crop.height)),
        )?;
        gpu.check()?;

        let whole = (crop.width, crop.height);
        let scale = scale(whole, size);
        // Preview pixels per tile. A tile may start and end inside a pixel.
        let step = scale.map(|s| (f64::from(TILE - 2) / s).floor().max(1.0) as u32);
        for y in (0..size.1).step_by(step[1] as usize) {
            for x in (0..size.0).step_by(step[0] as usize) {
                let width = step[0].min(size.0 - x);
                let height = step[1].min(size.1 - y);
                let tile = Rect {
                    x,
                    y,
                    width,
                    height,
                };
                let covered = covered(tile, scale, whole);
                let area = Rect {
                    x: crop.x + covered.x,
                    y: crop.y + covered.y,
                    ..covered
                };
                let start = self.draw_tile(gpu, info, SampleRows::all(samples), &tiles, area);
                if let (Some(sink), PhotoInfo::Raw(raw)) = (&mut sink, info) {
                    self.dump_tile(gpu, raw, &tiles, area, sink).await?;
                }
                let corner = [f64::from(crop.x), f64::from(crop.y)];
                let source = [area.x as i32 - start[0], area.y as i32 - start[1]];
                let region = [x, y, width, height];
                for (from, to) in [(&tiles.clean, &preview), (&tiles.fine.fine, &fine)] {
                    self.shrink_tile(gpu, from, source, corner, scale, to, region);
                }
                gpu.check()?;
                platform::yield_now().await;
            }
        }
        if let Some(sink) = sink {
            sink.add_whole(gpu, Stage::Resize, &preview).await?;
        }
        Ok(Prepared {
            preview,
            fine,
            noise,
        })
    }

    /// Fills `region` (x, y, width, height) of the target with a part of the
    /// photo. The target starts at `corner`, and each of its pixels covers
    /// `scale`. The first texel of `tile` is at `source`.
    #[expect(clippy::too_many_arguments)]
    pub fn shrink_tile(
        &mut self,
        gpu: &Gpu,
        tile: &Texture,
        source: [i32; 2],
        corner: [f64; 2],
        scale: [f64; 2],
        target: &Texture,
        region: [u32; 4],
    ) {
        let uniforms = ResizeUniforms {
            crop_origin: corner.map(|v| v as f32),
            scale: scale.map(|v| v as f32),
            source_origin: source,
            is_display: 0,
            padding: 0,
        };
        self.resize
            .draw(gpu, &uniforms, &[tile], target, Some(region));
    }

    /// A smaller copy of a prepared photo. Each pixel is the mean of its area.
    pub fn shrink(&mut self, gpu: &Gpu, photo: &Texture, size: (u32, u32)) -> Result<Texture> {
        let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::RENDER_ATTACHMENT;
        let target = gpu.texture("shrunk", size, TextureFormat::Rgba16Float, usage)?;
        let uniforms = ResizeUniforms {
            crop_origin: [0.0; 2],
            scale: [
                photo.width() as f32 / size.0 as f32,
                photo.height() as f32 / size.1 as f32,
            ],
            source_origin: [0; 2],
            is_display: 0,
            padding: 0,
        };
        self.resize.draw(gpu, &uniforms, &[photo], &target, None);
        Ok(target)
    }

    /// Makes a part of a finished picture smaller, as a mean of its light. The
    /// first pixel starts at `origin`, and each covers `scale`.
    pub fn reduce(
        &mut self,
        gpu: &Gpu,
        picture: &Texture,
        origin: [f64; 2],
        scale: [f64; 2],
        target: &Texture,
        (width, height): (u32, u32),
    ) {
        let uniforms = ResizeUniforms {
            crop_origin: origin.map(|v| v as f32),
            scale: scale.map(|v| v as f32),
            source_origin: [0; 2],
            is_display: 1,
            padding: 0,
        };
        let region = Some([0, 0, width, height]);
        self.resize.draw(gpu, &uniforms, &[picture], target, region);
    }

    /// Fills `tiles.clean` and `tiles.fine` with this area of the samples and some
    /// pixels around it. Returns the texel where the area starts.
    pub fn draw_tile(
        &mut self,
        gpu: &Gpu,
        info: &PhotoInfo,
        rows: SampleRows,
        tiles: &TileTextures,
        area: Rect,
    ) -> [i32; 2] {
        let origin = tile_origin(area);
        match (info, &tiles.input) {
            (PhotoInfo::Raw(raw), Input::Raw(tile)) => {
                self.draw_raw_tile(gpu, raw, rows, tile, tiles, origin);
            }
            (PhotoInfo::Image(image), Input::Image(tile)) => {
                self.linear
                    .draw(gpu, image, rows, tile, &tiles.clean, origin);
                self.fine
                    .draw(gpu, tile.grain, &tiles.clean, &tile.cells, &tiles.fine);
            }
            _ => unreachable!("the textures belong to this photo"),
        }
        tile_start(area, origin)
    }

    fn draw_raw_tile(
        &mut self,
        gpu: &Gpu,
        info: &RawInfo,
        rows: SampleRows,
        tile: &RawTile,
        tiles: &TileTextures,
        origin: [i32; 2],
    ) {
        upload_samples(gpu, info, rows, &tile.samples, origin);
        let uniforms = MosaicUniforms::new(info, &tile.samples, origin);
        let inputs = [&tile.samples, &tile.gains];
        self.mosaic
            .draw(gpu, &uniforms, &inputs, &tile.mosaic, None);
        let red = channels(&info.cfa)
            .iter()
            .position(|c| *c == 0)
            .expect("Bayer patterns have red") as i32;
        let demosaic = DemosaicUniforms {
            output_origin: origin,
            mosaic_origin: uniforms.output_origin,
            red: [red % 2, red / 2],
            padding: [0; 2],
        };
        self.demosaic
            .draw(gpu, &demosaic, &[&tile.mosaic], &tile.rgb, None);
        let mut color_noise = color_noise::Uniforms::new(
            info,
            tile.noise,
            uniforms.gain_origin,
            uniforms.gain_density,
        );
        color_noise.origin = origin;
        self.color_noise.draw(
            gpu,
            &color_noise,
            &tile.rgb,
            &tile.gains,
            &tile.cells,
            &tiles.clean,
        );
        self.fine.draw(
            gpu,
            color_noise.grain(),
            &tiles.clean,
            &tile.cells.means,
            &tiles.fine,
        );
    }

    /// Adds every step of the tile that `draw_tile` has just drawn.
    async fn dump_tile(
        &mut self,
        gpu: &Gpu,
        info: &RawInfo,
        tiles: &TileTextures,
        area: Rect,
        sink: &mut StageSink,
    ) -> Result<()> {
        let origin = tile_origin(area);
        let before = tile_start(area, origin).map(|v| v as u32);
        let border = before.map(|v| v + DEMOSAIC_BORDER as u32);
        let Input::Raw(tile) = &tiles.input else {
            return Ok(());
        };
        let mut uniforms = MosaicUniforms::new(info, &tile.samples, origin);
        let inputs = [&tile.samples, &tile.gains];
        for (last_stage, stage) in [
            Stage::Normalize,
            Stage::LensShading,
            Stage::WhiteBalance,
            Stage::Highlights,
        ]
        .into_iter()
        .enumerate()
        {
            uniforms.last_stage = last_stage as u32;
            self.mosaic
                .draw(gpu, &uniforms, &inputs, &tile.mosaic, None);
            sink.add_tile(gpu, stage, &tile.mosaic, border, area)
                .await?;
        }
        sink.add_tile(gpu, Stage::Demosaic, &tile.rgb, before, area)
            .await?;
        sink.add_tile(gpu, Stage::ColorNoise, &tiles.clean, before, area)
            .await
    }
}

/// The position in the photo of the first texel of `TileTextures::clean`.
fn tile_origin(area: Rect) -> [i32; 2] {
    let cell = CELL as i32;
    [area.x, area.y].map(|v| (v as i32 - NOISE_BORDER as i32).div_euclid(cell) * cell)
}

/// The texel there where the area starts.
fn tile_start(area: Rect, origin: [i32; 2]) -> [i32; 2] {
    [area.x as i32 - origin[0], area.y as i32 - origin[1]]
}

impl MosaicUniforms {
    fn new(info: &RawInfo, samples: &Texture, origin: [i32; 2]) -> Self {
        let range = |i: usize| info.white[i] - info.black[i];
        let (gain_origin, gain_spacing) = info
            .gain_map
            .as_ref()
            .map_or(([0.0; 2], [1.0; 2]), |map| (map.origin, map.spacing));
        let held = held_samples(info, origin, (samples.width(), samples.height()));
        Self {
            black: info.black,
            scale: [0, 1, 2, 3].map(|i| 1.0 / range(i)),
            balance: channels(&info.cfa).map(|c| (1.0 / info.as_shot.neutral[c]) as f32),
            output_origin: origin.map(|v| v - DEMOSAIC_BORDER),
            samples_origin: [held.x as i32, held.y as i32],
            active_origin: [info.active_area.x as i32, info.active_area.y as i32],
            active_size: [
                info.active_area.width as i32,
                info.active_area.height as i32,
            ],
            gain_origin: gain_origin.map(|v| v as f32),
            // A map with one point has no spacing.
            gain_density: gain_spacing.map(|v| if v > 0.0 { (1.0 / v) as f32 } else { 0.0 }),
            last_stage: 3,
            padding: [0; 3],
        }
    }
}

/// Whether these are all samples of the photo.
pub(crate) fn check_samples(info: &PhotoInfo, samples: Samples) -> Result<()> {
    check_rows(info, samples, info.rows())?;
    if samples.len() == info.row() * info.rows() {
        return Ok(());
    }
    Err(wrong_samples(info))
}

/// Whether they are at least this many rows of it.
pub(crate) fn check_rows(info: &PhotoInfo, samples: Samples, rows: usize) -> Result<()> {
    let is_kind = matches!(
        (info, samples),
        (PhotoInfo::Image(_), _) | (PhotoInfo::Raw(_), Samples::Sixteen(_))
    );
    if is_kind && samples.len() >= info.row() * rows {
        return Ok(());
    }
    Err(wrong_samples(info))
}

fn wrong_samples(info: &PhotoInfo) -> Error {
    let code = match info {
        PhotoInfo::Raw(_) => ErrorCode::RawCorrupt,
        PhotoInfo::Image(_) => ErrorCode::ImageCorrupt,
    };
    let message = "the samples do not match the size of the photo";
    Error::new(code, "prepare", message)
}

/// Index of the color (0 red, 1 green, 2 blue) at each position of the block.
fn channels(cfa: &str) -> [usize; 4] {
    let mut out = [1; 4];
    for (slot, filter) in out.iter_mut().zip(cfa.bytes()) {
        *slot = match filter {
            b'R' => 0,
            b'B' => 2,
            _ => 1,
        };
    }
    out
}

/// The part of the sensor in a texture for samples of this size, for a tile that
/// starts at `origin`.
fn held_samples(info: &RawInfo, origin: [i32; 2], size: (u32, u32)) -> Rect {
    let border = DEMOSAIC_BORDER + HIGHLIGHT_BORDER;
    let active = info.active_area;
    let range = |start: i32, size: u32, first: u32, active_len: u32| {
        let from = (start - border).max(first as i32) as u32;
        let to = ((start - border + size as i32) as u32).min(first + active_len);
        (from, to - from)
    };
    let (x, width) = range(origin[0], size.0, active.x, active.width);
    let (y, height) = range(origin[1], size.1, active.y, active.height);
    Rect {
        x,
        y,
        width,
        height,
    }
}

/// The rows of samples that `draw_tile` reads for this area, with textures for
/// tiles of at most `largest` rows.
pub(crate) fn sample_rows(info: &PhotoInfo, area: Rect, largest: u32) -> Range<u32> {
    let info = match info {
        PhotoInfo::Raw(raw) => raw,
        PhotoInfo::Image(image) => {
            let side = side_with_border(largest);
            let held = image::held(image, tile_origin(area), (side, side));
            return held.y..held.y + held.height;
        }
    };
    let border = (DEMOSAIC_BORDER + HIGHLIGHT_BORDER) as u32;
    let side = side_with_border(largest) + 2 * border;
    let held = held_samples(info, tile_origin(area), (side, side));
    held.y..held.y + held.height
}

/// Uploads the samples for a tile whose textures start here.
fn upload_samples(
    gpu: &Gpu,
    info: &RawInfo,
    rows: SampleRows,
    texture: &Texture,
    origin: [i32; 2],
) {
    let Rect {
        x,
        y,
        width,
        height,
    } = held_samples(info, origin, (texture.width(), texture.height()));
    let Samples::Sixteen(samples) = rows.samples else {
        unreachable!("`check_rows` accepts no others");
    };
    let row = info.width as usize;
    let first = (y - rows.first) as usize * row + x as usize;
    let last = first + (height as usize - 1) * row + width as usize;
    gpu.queue.write_texture(
        texture.as_image_copy(),
        bytemuck::cast_slice(&samples[first..last]),
        wgpu::TexelCopyBufferLayout {
            offset: 0,
            bytes_per_row: Some(info.width * 2),
            rows_per_image: Some(height),
        },
        wgpu::Extent3d {
            width,
            height,
            depth_or_array_layers: 1,
        },
    );
}

/// Half floats to floats, keeping only the first `channels` of each texel.
pub(crate) fn to_floats(texels: &[f16], texel_channels: usize, channels: usize) -> Vec<f32> {
    texels
        .chunks_exact(texel_channels)
        .flat_map(|texel| &texel[..channels])
        .map(|v| v.to_f32())
        .collect()
}
