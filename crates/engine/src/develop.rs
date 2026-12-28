use crate::color_mix::{COLORED, GRAY};
use crate::crop::Picture;
use crate::curve::{CURVE_SAMPLES, CurveTable, Curves};
use crate::details::Details;
use crate::gpu::Gpu;
use crate::haze::Haze;
use crate::masks::{self, GpuMask, GpuMasks, GpuShape, MASKS, SHAPES};
use crate::params::Params;
use crate::pass::Pass;
use crate::stages::Stage;
use crate::surroundings::Surroundings;
use anthotype_frame::color::{self, Mat3, Vec3};
use anthotype_frame::{RawInfo, Rect, Result};
use half::f16;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Width of the textures that hold a long list, row by row. Every device
/// supports it.
const LIST_WIDTH: usize = 1024;
/// Inputs of the tone curve texture. The curve is steep near black, where each
/// step of the display needs a few.
const TONE_SAMPLES: usize = 4096;

/// Everything the pass needs besides the preview.
#[derive(Clone)]
pub(crate) struct DevelopSettings {
    /// Factors on the as-shot balance.
    pub rebalance: Vec3,
    /// From balanced camera color.
    pub to_rec2020: Mat3,
    pub picture: Picture,
    /// Stops that the photo asks for, on top of the exposure in `params`.
    pub baseline_exposure: f64,
    pub params: Params,
    pub masks: GpuMasks,
    pub has_tone_curve: bool,
}

/// What a pass draws from.
#[derive(Clone, Copy)]
pub(crate) struct Sources<'a> {
    pub preview: &'a Texture,
    /// Where the preview is in the photo.
    pub part: Part,
    /// See fine.rs.
    pub fine: &'a Texture,
    pub look: &'a LookTextures,
    pub surroundings: &'a Surroundings,
    pub details: &'a Details,
    pub haze: &'a Haze,
    pub curves: &'a CurveTexture,
}

/// The part of a photo that a texture has.
#[derive(Clone, Copy)]
pub(crate) struct Part {
    pub area: Rect,
    /// Size of the whole photo, with pixels as large as those in the texture.
    pub photo: (u32, u32),
    /// The texel where the area starts.
    pub start: [i32; 2],
}

impl Part {
    /// All of it.
    pub fn whole(photo: &Texture) -> Self {
        let photo = (photo.width(), photo.height());
        let (width, height) = photo;
        let area = Rect {
            x: 0,
            y: 0,
            width,
            height,
        };
        Self {
            area,
            photo,
            start: [0; 2],
        }
    }
}

/// The look of one photo on the GPU.
pub(crate) struct LookTextures {
    local_gains: Texture,
    table: Texture,
    tone: Texture,
    /// Columns, rows and steps. All 0 without a map.
    local_gain_size: [u32; 3],
    /// Grid position of the corner of the preview, and its size in grid steps.
    local_gain_origin: [f32; 2],
    local_gain_extent: [f32; 2],
    local_gain_weights: [f32; 5],
    /// Hues, saturations and values. All 0 without a table.
    table_size: [u32; 3],
    table_srgb_value: bool,
}

impl LookTextures {
    /// Leaves colors as they are.
    pub fn none(gpu: &Gpu) -> Result<Self> {
        Ok(Self {
            local_gains: list(gpu, "local-gains", TextureFormat::R16Float, &[f16::ONE])?,
            table: list(
                gpu,
                "look-table",
                TextureFormat::Rgba16Float,
                &[[f16::ONE; 4]],
            )?,
            tone: list(gpu, "tone-curve", TextureFormat::R16Float, &[f16::ONE])?,
            local_gain_size: [0; 3],
            local_gain_origin: [0.0; 2],
            local_gain_extent: [0.0; 2],
            local_gain_weights: [0.0; 5],
            table_size: [0; 3],
            table_srgb_value: false,
        })
    }

    pub fn new(gpu: &Gpu, info: &RawInfo) -> Result<Self> {
        let mut out = Self::none(gpu)?;
        let tone = info.look.sample_tone(TONE_SAMPLES);
        let tone: Vec<_> = tone.into_iter().map(f16::from_f64).collect();
        out.tone = list(gpu, "tone-curve", TextureFormat::R16Float, &tone)?;
        if let Some(map) = &info.look.local_gain {
            out.local_gains = list(gpu, "local-gains", TextureFormat::R16Float, &map.gains)?;
            out.local_gain_size = [map.columns, map.rows, map.steps];
            out.local_gain_weights = map.input_weights;
            let (active, crop) = (info.active_area, info.crop);
            for (axis, (start, length, active_length)) in [
                (crop.x - active.x, crop.width, active.width),
                (crop.y - active.y, crop.height, active.height),
            ]
            .into_iter()
            .enumerate()
            {
                // A map with one point has no spacing.
                let spacing = map.spacing[axis];
                let density = if spacing > 0.0 { 1.0 / spacing } else { 0.0 };
                let fraction = |v: u32| f64::from(v) / f64::from(active_length);
                out.local_gain_origin[axis] =
                    ((fraction(start) - map.origin[axis]) * density) as f32;
                out.local_gain_extent[axis] = (fraction(length) * density) as f32;
            }
        }
        if let Some(table) = &info.look.table {
            out.table = list(
                gpu,
                "look-table",
                TextureFormat::Rgba16Float,
                &table.entries,
            )?;
            out.table_size = [table.hues, table.saturations, table.values];
            out.table_srgb_value = table.srgb_value;
        }
        Ok(out)
    }
}

/// The user's curves on the GPU.
pub(crate) struct CurveTexture {
    texture: Texture,
    /// `None` when all curves are straight.
    pub table: Option<CurveTable>,
}

impl CurveTexture {
    pub fn new(gpu: &Gpu, curves: &Curves) -> Result<Self> {
        let table = if curves.is_straight() {
            None
        } else {
            Some(CurveTable::new(curves)?)
        };
        let texels: Vec<_> = match &table {
            Some(table) => table
                .samples()
                .iter()
                .map(|v| v.map(f16::from_f32))
                .collect(),
            None => vec![[f16::ONE; 4]],
        };
        let texture = list(gpu, "curves", TextureFormat::Rgba16Float, &texels)?;
        Ok(Self { texture, table })
    }
}

/// A texture with these values, `LIST_WIDTH` per row.
fn list<T: bytemuck::Pod>(
    gpu: &Gpu,
    label: &str,
    format: TextureFormat,
    values: &[T],
) -> Result<Texture> {
    let rows = values.len().div_ceil(LIST_WIDTH);
    let size = (LIST_WIDTH as u32, rows as u32);
    let usage = TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST;
    let texture = gpu.texture(label, size, format, usage)?;
    let mut padded = values.to_vec();
    padded.resize(rows * LIST_WIDTH, T::zeroed());
    gpu.upload(&texture, size, &padded);
    Ok(texture)
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    rebalance: [f32; 4],
    to_rec2020: [[f32; 4]; 3],
    to_srgb: [[f32; 4]; 3],
    to_cones: [[f32; 4]; 3],
    from_cones: [[f32; 4]; 3],
    to_prophoto: [[f32; 4]; 3],
    from_prophoto: [[f32; 4]; 3],
    /// See `ColorMix::for_gpu`.
    color_mix: [[f32; 4]; 8],
    /// The last number is 1 when value is sRGB encoded.
    table_size: [u32; 4],
    local_gain_size: [u32; 4],
    /// Shares of red, green, blue and the smallest channel.
    local_gain_weights: [f32; 4],
    local_gain_origin: [f32; 2],
    local_gain_extent: [f32; 2],
    origin: [f32; 2],
    step_x: [f32; 2],
    step_y: [f32; 2],
    last_stage: u32,
    baseline_gain: f32,
    exposure_gain: f32,
    /// Share of the largest channel.
    local_gain_weight_max: f32,
    tone_samples: u32,
    curve_samples: u32,
    area_origin: [f32; 2],
    area_scale: [f32; 2],
    /// Shares of linear red, green and blue in the brightness.
    luminance: [f32; 4],
    /// The amounts of the parameters, from -1 to 1.
    highlights: f32,
    shadows: f32,
    contrast: f32,
    whites: f32,
    blacks: f32,
    vibrance: f32,
    saturation: f32,
    exposure_stops: f32,
    texture: f32,
    clarity: f32,
    dehaze: f32,
    haze_light: f32,
    /// Whether the picture has to be read between the pixels of the preview.
    is_between: u32,
    denoise: f32,
    part_origin: [f32; 2],
    photo_size: [f32; 2],
    part_size: [f32; 2],
    part_start: [i32; 2],
    sharpen: f32,
    /// Whether to leave the target as it is where the part does not reach.
    is_layer: u32,
    has_color_mix: u32,
    gray: f32,
    colored: f32,
    mask_count: u32,
    edit_stops: f32,
    shown_mask: i32,
    unused: [u32; 2],
    warmer: [f32; 4],
    more_magenta: [f32; 4],
    masks: [GpuMask; MASKS],
    shapes: [GpuShape; SHAPES],
}

pub(crate) struct Develop {
    pass: Pass,
}

impl Develop {
    pub fn new(gpu: &Gpu) -> Self {
        Self {
            pass: Pass::new(gpu, "develop", include_str!("develop.wgsl")),
        }
    }

    /// `area` is the part of the picture (x, y, width, height) that fills the
    /// target. When it is larger than the target, pixels in between are left out.
    /// With `region`, only that part (x, y, width, height) of the target changes.
    /// With `is_layer`, only places that `Sources::part` has do.
    #[expect(clippy::too_many_arguments)]
    pub fn draw(
        &mut self,
        gpu: &Gpu,
        sources: Sources,
        settings: &DevelopSettings,
        stage: Stage,
        area: [f32; 4],
        target: &wgpu::Texture,
        region: Option<[u32; 4]>,
        is_layer: bool,
    ) -> Result<()> {
        let Sources {
            preview,
            part,
            fine,
            look,
            surroundings,
            details,
            haze,
            curves,
        } = sources;
        let params = &settings.params;
        let amount = |v: f64| (v / 100.0) as f32;
        let exposure_stops = settings.baseline_exposure + params.exposure;
        let [r, g, b] = settings.rebalance.map(|v| v as f32);
        let picture = &settings.picture;
        let to_gpu = |v: [f64; 2]| v.map(|v| v as f32);
        let [hues, saturations, values] = look.table_size;
        let [columns, rows, steps] = look.local_gain_size;
        let [red, green, blue, smallest, largest] = look.local_gain_weights;
        let [warmer, more_magenta] = masks::balance_for_gpu();
        let uniforms = Uniforms {
            rebalance: [r, g, b, 1.0],
            to_rec2020: gpu_rows(&settings.to_rec2020),
            to_srgb: gpu_rows(&color::rec2020_to_srgb()),
            to_cones: gpu_rows(&color::rec2020_to_cones()),
            from_cones: gpu_rows(&color::cones_to_rec2020()),
            to_prophoto: gpu_rows(&color::rec2020_to_prophoto()),
            from_prophoto: gpu_rows(&color::prophoto_to_rec2020()),
            color_mix: params.color_mix.for_gpu(),
            table_size: [hues, saturations, values, look.table_srgb_value.into()],
            local_gain_size: [columns, rows, steps, 0],
            local_gain_weights: [red, green, blue, smallest],
            local_gain_origin: look.local_gain_origin,
            local_gain_extent: look.local_gain_extent,
            origin: to_gpu(picture.origin),
            step_x: to_gpu(picture.step_x),
            step_y: to_gpu(picture.step_y),
            last_stage: match stage {
                Stage::Rec2020 | Stage::Denoise | Stage::Sharpen => 0,
                Stage::LocalGain => 1,
                Stage::Dehaze => 2,
                Stage::Exposure => 3,
                Stage::HighlightsShadows => 4,
                Stage::Details => 5,
                Stage::LookTable => 6,
                Stage::ToneCurve => 7,
                Stage::Contrast => 8,
                Stage::Saturation => 9,
                Stage::ColorMix => 10,
                Stage::Display => 11,
                _ => 12,
            },
            baseline_gain: settings.baseline_exposure.exp2() as f32,
            exposure_gain: exposure_stops.exp2() as f32,
            local_gain_weight_max: largest,
            tone_samples: if settings.has_tone_curve {
                TONE_SAMPLES as u32
            } else {
                0
            },
            curve_samples: if curves.table.is_some() {
                CURVE_SAMPLES as u32
            } else {
                0
            },
            area_origin: [area[0], area[1]],
            area_scale: [
                area[2] / target.width() as f32,
                area[3] / target.height() as f32,
            ],
            luminance: {
                let [r, g, b] = color::rec2020_luminance().map(|v| v as f32);
                [r, g, b, 0.0]
            },
            highlights: amount(params.highlights),
            shadows: amount(params.shadows),
            contrast: amount(params.contrast),
            whites: amount(params.whites),
            blacks: amount(params.blacks),
            vibrance: amount(params.vibrance),
            saturation: amount(params.saturation),
            exposure_stops: exposure_stops as f32,
            texture: amount(params.texture),
            clarity: amount(params.clarity),
            dehaze: amount(params.dehaze),
            haze_light: haze.light,
            is_between: picture.is_between.into(),
            denoise: match stage {
                Stage::Rec2020 => 0.0,
                _ => amount(params.denoise),
            },
            part_origin: [part.area.x as f32, part.area.y as f32],
            photo_size: [part.photo.0 as f32, part.photo.1 as f32],
            part_size: [part.area.width as f32, part.area.height as f32],
            part_start: part.start,
            sharpen: match stage {
                Stage::Rec2020 | Stage::Denoise => 0.0,
                _ => amount(params.sharpen),
            },
            is_layer: is_layer.into(),
            has_color_mix: (!params.color_mix.is_neutral()).into(),
            gray: GRAY as f32,
            colored: COLORED as f32,
            mask_count: settings.masks.count,
            edit_stops: params.exposure as f32,
            shown_mask: settings.masks.shown,
            unused: [0; 2],
            warmer,
            more_magenta,
            masks: settings.masks.masks,
            shapes: settings.masks.shapes,
        };
        let inputs = [
            preview,
            &look.local_gains,
            &look.table,
            &look.tone,
            &surroundings.texture,
            &curves.texture,
            &details.texture,
            &haze.texture,
            fine,
        ];
        self.pass.draw(gpu, &uniforms, &inputs, target, region);
        gpu.check()
    }
}

pub(crate) fn gpu_rows(m: &Mat3) -> [[f32; 4]; 3] {
    m.map(|[a, b, c]| [a as f32, b as f32, c as f32, 0.0])
}
