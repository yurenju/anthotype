use crate::chart::Chart;
use crate::closeup::{Closeup, Next, View};
use crate::color_mix;
use crate::crop::{Crop, Framing, Picture};
use crate::curve::Curves;
use crate::details::{self, DetailPasses, Details};
use crate::develop::{CurveTexture, Develop, DevelopSettings, LookTextures, Part, Sources};
use crate::full_size::{FullSize, FullSizeTextures, Plan};
use crate::gpu::{DeviceHandle, Gpu, GpuInfo, Readback};
use crate::haze::Haze;
use crate::histogram::{self, Histogram, Tones};
use crate::masks::{self, GpuMasks};
use crate::noise::Noise;
use crate::params::{Params, WhiteBalance};
use crate::prepare::{
    Prepare, Prepared, SampleRows, check_rows, check_samples, scale, scaled_size,
};
use crate::stages::{Stage, StageImage, StageSink};
use crate::surroundings::{self, Surroundings};
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{Error, ErrorCode, PhotoInfo, Rect, Result, Samples, temperature};
use half::f16;
use std::ops::Range;
use wgpu::{TextureFormat, TextureUsages};

/// Longest side of the sampled picture that histograms are counted from. Enough
/// for a smooth shape, and small enough to read back while dragging.
const HISTOGRAM_LONG_EDGE: u32 = 192;

/// Side of the square that a tone is picked from, in pixels of the preview.
/// Evens out noise.
const PICK_SIZE: u32 = 8;

/// Side of the square that the colors of a place are counted in, in samples.
/// Unlike for a tone, the place is as large as a finger on the screen.
const COLOR_PICK_SIZE: u32 = 32;

pub struct Rgba8Image {
    pub width: u32,
    pub height: u32,
    /// Tightly packed.
    pub pixels: Vec<u8>,
}

struct Photo {
    preview: wgpu::Texture,
    fine: wgpu::Texture,
    /// `None` for the chart, which is linear Rec.2020 already.
    info: Option<PhotoInfo>,
    look: LookTextures,
    surroundings: Surroundings,
    details: Details,
    haze: Haze,
    /// Kept between the parts of a full-size picture.
    full_size: Option<FullSizeTextures>,
    /// What the screen shows, while it shows more than the preview has.
    closeup: Option<Closeup>,
    noise: Noise,
}

impl Photo {
    fn sources<'a>(
        &'a self,
        preview: &'a wgpu::Texture,
        fine: &'a wgpu::Texture,
        part: Part,
        curves: &'a CurveTexture,
    ) -> Sources<'a> {
        Sources {
            preview,
            fine,
            part,
            look: &self.look,
            surroundings: &self.surroundings,
            details: &self.details,
            haze: &self.haze,
            curves,
        }
    }

    /// Size of the stored photo with all its pixels, and its EXIF orientation.
    fn stored(&self) -> ((u32, u32), u8) {
        match &self.info {
            Some(info) => {
                let crop = info.crop();
                ((crop.width, crop.height), info.orientation())
            }
            None => ((self.preview.width(), self.preview.height()), 1),
        }
    }

    fn picture(&self, crop: Option<&Crop>, framing: Framing) -> Result<Picture> {
        let preview = (self.preview.width(), self.preview.height());
        let (photo, orientation) = self.stored();
        Picture::new(preview, photo, orientation, crop, framing)
    }

    /// The finished picture with all pixels of the photo.
    fn full_picture(&self, crop: Option<&Crop>) -> Result<(Picture, &PhotoInfo)> {
        let info = self.info.as_ref().ok_or_else(no_samples)?;
        let (photo, orientation) = self.stored();
        let picture = Picture::new(photo, photo, orientation, crop, Framing::Crop)?;
        Ok((picture, info))
    }

    fn settings(&self, params: &Params, framing: Framing) -> Result<DevelopSettings> {
        let picture = self.picture(params.crop.as_ref(), framing)?;
        self.settings_for(params, picture)
    }

    fn settings_for(&self, params: &Params, picture: Picture) -> Result<DevelopSettings> {
        let (size, orientation) = self.stored();
        let masks = GpuMasks::new(&params.masks, size, orientation);
        // Already linear Rec.2020, and shown as it is.
        let settled = |rebalance, params| DevelopSettings {
            rebalance,
            to_rec2020: color::diagonal([1.0; 3]),
            picture,
            baseline_exposure: 0.0,
            params,
            masks: masks.clone(),
            has_tone_curve: false,
        };
        let raw = match &self.info {
            None => {
                // The chart is neither noisy nor blurred.
                let params = Params {
                    denoise: 0.0,
                    sharpen: 0.0,
                    ..params.clone()
                };
                return Ok(settled([1.0; 3], params));
            }
            Some(PhotoInfo::Image(_)) => {
                let balance = match params.white_balance {
                    WhiteBalance::AsShot => [1.0; 3],
                    WhiteBalance::Relative { temperature, tint } => {
                        masks::relative_balance(temperature, tint)
                    }
                    WhiteBalance::Custom { .. } => return Err(wrong_mode("custom", "a RAW")),
                };
                return Ok(settled(balance, params.clone()));
            }
            Some(PhotoInfo::Raw(raw)) => raw,
        };
        let as_shot = &raw.as_shot;
        let (white_xy, neutral) = match params.white_balance {
            WhiteBalance::AsShot => (Some(as_shot.white_xy), Some(as_shot.neutral)),
            WhiteBalance::Custom { temperature, tint } => {
                let xy = temperature::to_xy(temperature, tint);
                (Some(xy), raw.color.neutral(xy))
            }
            WhiteBalance::Relative { .. } => return Err(wrong_mode("relative", "an image")),
        };
        let settings = white_xy.zip(neutral).and_then(|(xy, neutral)| {
            Some(DevelopSettings {
                rebalance: ratio(as_shot.neutral, neutral),
                to_rec2020: raw.color.balanced_to_rec2020(xy, neutral)?,
                picture,
                baseline_exposure: raw.baseline_exposure,
                params: params.clone(),
                masks,
                has_tone_curve: true,
            })
        });
        settings.ok_or_else(|| {
            let message = "this white balance is out of range for the camera";
            Error::new(ErrorCode::ParamsInvalid, "white-balance", message)
        })
    }
}

fn wrong_mode(mode: &str, kind: &str) -> Error {
    let message = format!("whiteBalance.mode is {mode}, which is only for {kind}");
    Error::new(ErrorCode::ParamsInvalid, "white-balance", message)
}

fn ratio(a: Vec3, b: Vec3) -> Vec3 {
    [a[0] / b[0], a[1] / b[1], a[2] / b[2]]
}

struct Screen {
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
}

pub struct Engine {
    gpu: Gpu,
    prepare: Prepare,
    develop: Develop,
    detail_passes: DetailPasses,
    screen: Option<Screen>,
    photo: Option<Photo>,
    params: Params,
    /// Index of the mask that is painted over what the screen shows.
    shown_mask: Option<usize>,
    /// The histogram that is on its way back from the GPU.
    histogram: Option<Readback>,
    /// The same for the place whose tones someone wants to know.
    pick: Option<Readback>,
    color_pick: Option<Readback>,
    /// Those of `params`.
    curves: CurveTexture,
}

impl Engine {
    pub async fn headless() -> Result<Self> {
        Self::new(Gpu::headless().await?, None)
    }

    /// Draws to a surface that `instance` created.
    pub async fn for_surface(
        instance: &wgpu::Instance,
        surface: wgpu::Surface<'static>,
    ) -> Result<Self> {
        let (gpu, adapter) = Gpu::open(instance, Some(&surface)).await?;
        let mut config = surface.get_default_config(&adapter, 1, 1).ok_or_else(|| {
            Error::new(
                ErrorCode::GpuUnavailable,
                "gpu-setup",
                "the adapter cannot draw to this canvas",
            )
        })?;
        // The shader encodes sRGB itself, so all backends round the same way.
        config.format = config.format.remove_srgb_suffix();
        Self::new(gpu, Some(Screen { surface, config }))
    }

    fn new(gpu: Gpu, screen: Option<Screen>) -> Result<Self> {
        Ok(Self {
            curves: CurveTexture::new(&gpu, &Curves::default())?,
            prepare: Prepare::new(&gpu),
            develop: Develop::new(&gpu),
            detail_passes: DetailPasses::new(&gpu),
            gpu,
            screen,
            photo: None,
            params: Params::default(),
            shown_mask: None,
            histogram: None,
            pick: None,
            color_pick: None,
        })
    }

    pub fn info(&self) -> &GpuInfo {
        &self.gpu.info
    }

    /// Reports errors that happened in the background, such as a lost device.
    pub fn check(&self) -> Result<()> {
        self.gpu.check()
    }

    pub fn device(&self) -> DeviceHandle {
        self.gpu.handle()
    }

    pub fn load_chart(&mut self) -> Result<()> {
        let chart = Chart::load();
        let preview = self.gpu.texture(
            "chart",
            chart.size(),
            TextureFormat::Rgba16Float,
            TextureUsages::TEXTURE_BINDING | TextureUsages::COPY_DST,
        )?;
        self.gpu
            .upload(&preview, chart.size(), &chart.linear_rec2020());
        let look = LookTextures::none(&self.gpu)?;
        let usage = TextureUsages::TEXTURE_BINDING;
        self.photo = Some(Photo {
            preview,
            fine: self
                .gpu
                .texture("no-fine", (1, 1), TextureFormat::Rg16Float, usage)?,
            info: None,
            look,
            surroundings: Surroundings::none(&self.gpu)?,
            details: Details::none(&self.gpu)?,
            haze: Haze::none(&self.gpu)?,
            full_size: None,
            closeup: None,
            noise: Noise::default(),
        });
        self.gpu.check()
    }

    /// Prepares a photo for drawing. `long_edge` limits the size of the result;
    /// `None` keeps every pixel. Returns when the GPU has the picture ready.
    pub async fn load(
        &mut self,
        info: impl Into<PhotoInfo>,
        samples: impl Into<Samples<'_>>,
        long_edge: Option<u32>,
    ) -> Result<()> {
        self.prepare(info.into(), samples.into(), long_edge, None)
            .await
    }

    /// Like `load`, and returns the result of every processing step with
    /// the current parameters.
    pub async fn dump_stages(
        &mut self,
        info: impl Into<PhotoInfo>,
        samples: impl Into<Samples<'_>>,
        long_edge: Option<u32>,
    ) -> Result<Vec<StageImage>> {
        let info = info.into();
        let mut sink = StageSink::new(info.crop());
        self.prepare(info, samples.into(), long_edge, Some(&mut sink))
            .await?;
        for stage in [
            Stage::Rec2020,
            Stage::Denoise,
            Stage::Sharpen,
            Stage::LocalGain,
            Stage::Dehaze,
            Stage::Exposure,
            Stage::HighlightsShadows,
            Stage::Details,
            Stage::LookTable,
            Stage::ToneCurve,
            Stage::Contrast,
            Stage::Saturation,
            Stage::ColorMix,
            Stage::Display,
            Stage::Curve,
        ] {
            let target = self.target(TextureFormat::Rgba16Float)?;
            self.draw(stage, Framing::Crop, &target)?;
            sink.add_whole(&self.gpu, stage, &target).await?;
        }
        Ok(sink.images)
    }

    async fn prepare(
        &mut self,
        info: PhotoInfo,
        samples: Samples<'_>,
        long_edge: Option<u32>,
        sink: Option<&mut StageSink>,
    ) -> Result<()> {
        // Frees the old photo first, so two never share the memory.
        self.photo = None;
        self.histogram = None;
        self.pick = None;
        self.color_pick = None;
        let Prepared {
            preview,
            fine,
            noise,
        } = self
            .prepare
            .run(&self.gpu, &info, samples, long_edge, sink)
            .await?;
        let look = match &info {
            PhotoInfo::Raw(raw) => LookTextures::new(&self.gpu, raw)?,
            PhotoInfo::Image(_) => LookTextures::none(&self.gpu)?,
        };
        let mut photo = Photo {
            preview,
            fine,
            info: Some(info),
            look,
            surroundings: Surroundings::none(&self.gpu)?,
            details: Details::none(&self.gpu)?,
            haze: Haze::none(&self.gpu)?,
            full_size: None,
            closeup: None,
            noise,
        };
        self.measure(&mut photo).await?;
        self.photo = Some(photo);
        Ok(())
    }

    /// Finds out what the edits need to know about the places in the photo.
    /// Returns when the GPU is done with everything before.
    async fn measure(&mut self, photo: &mut Photo) -> Result<()> {
        let Ok(as_shot) = photo.settings(&Params::default(), Framing::Whole) else {
            // The light of the shot is no use. The photo still opens, for the
            // user to choose another one.
            return Ok(());
        };
        let small = self.draw_unedited(photo, &as_shot, surroundings::LONG_EDGE)?;
        let size = (small.width(), small.height());
        let pixels = self.gpu.read(&small, size).await?;
        photo.surroundings = Surroundings::new(&self.gpu, &pixels, size)?;
        let baseline_gain = as_shot.baseline_exposure.exp2();
        photo.haze = Haze::new(&self.gpu, &pixels, size, baseline_gain)?;
        let small = self.draw_unedited(photo, &as_shot, details::LONG_EDGE)?;
        let mut without_grain = as_shot;
        without_grain.params.denoise = 100.0;
        let denoised = self.draw_unedited(photo, &without_grain, details::LONG_EDGE)?;
        photo.details =
            self.detail_passes
                .run(&self.gpu, &small, &denoised, &photo.surroundings)?;
        Ok(())
    }

    /// A small picture of the photo before the exposure, not turned. Of the
    /// edits, only denoising is in it.
    fn draw_unedited(
        &mut self,
        photo: &Photo,
        as_shot: &DevelopSettings,
        long_edge: u32,
    ) -> Result<wgpu::Texture> {
        let preview = &photo.preview;
        let size = scaled_size((preview.width(), preview.height()), Some(long_edge));
        let small = self.prepare.shrink(&self.gpu, preview, size)?;
        let small_fine = self.prepare.shrink(&self.gpu, &photo.fine, size)?;
        let usage = TextureUsages::RENDER_ATTACHMENT
            | TextureUsages::COPY_SRC
            | TextureUsages::TEXTURE_BINDING;
        let target = self
            .gpu
            .texture("unedited", size, TextureFormat::Rgba16Float, usage)?;
        let settings = DevelopSettings {
            picture: Picture::stored(size),
            ..as_shot.clone()
        };
        let part = Part::whole(&small);
        let sources = photo.sources(&small, &small_fine, part, &self.curves);
        let area = [0.0, 0.0, size.0 as f32, size.1 as f32];
        self.develop.draw(
            &self.gpu,
            sources,
            &settings,
            Stage::LocalGain,
            area,
            &target,
            None,
            false,
        )?;
        Ok(target)
    }

    /// Temperature and tint of the shot, to start custom white balance from. Only
    /// a RAW has them.
    pub fn as_shot_light(&self) -> Option<(f64, f64)> {
        let Some(PhotoInfo::Raw(raw)) = &self.photo.as_ref()?.info else {
            return None;
        };
        Some(temperature::from_xy(raw.as_shot.white_xy))
    }

    /// Fails, and keeps the old parameters, when the photo cannot use them.
    pub fn set_params(&mut self, params: Params) -> Result<()> {
        if let Some(photo) = &self.photo {
            photo.settings(&params, Framing::Crop)?;
        }
        if params.curve != self.params.curve {
            self.curves = CurveTexture::new(&self.gpu, &params.curve)?;
        }
        self.params = params;
        Ok(())
    }

    /// Paints a mask of the parameters over what the screen shows, more where it
    /// applies more. Nothing else that is drawn has it.
    pub fn show_mask(&mut self, index: Option<usize>) {
        self.shown_mask = index;
    }

    /// Size of the drawn picture.
    pub fn output_size(&self, framing: Framing) -> Result<(u32, u32)> {
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let crop = self.params.crop.as_ref();
        Ok(photo.picture(crop, framing)?.size)
    }

    /// Draws the current photo to the screen.
    pub fn present(&mut self, framing: Framing) -> Result<()> {
        self.gpu.check()?;
        let size = self.output_size(framing)?;
        let area = [0.0, 0.0, size.0 as f32, size.1 as f32];
        self.present_with(size, |engine, target| {
            engine.draw_area(Stage::Curve, framing, area, engine.shown_mask, target)
        })
    }

    /// Fills the screen with a part of the picture. Uses what `compute_closeup`
    /// has, and the preview for the rest.
    pub fn present_view(&mut self, view: View) -> Result<()> {
        self.present_with(view.size, |engine, target| engine.draw_view(view, target))
    }

    fn present_with(
        &mut self,
        (width, height): (u32, u32),
        draw: impl FnOnce(&mut Self, &wgpu::Texture) -> Result<()>,
    ) -> Result<()> {
        self.gpu.check()?;
        let screen = self.screen.as_mut().ok_or_else(no_screen)?;
        if (screen.config.width, screen.config.height) != (width, height) {
            (screen.config.width, screen.config.height) = (width, height);
            screen.surface.configure(&self.gpu.device, &screen.config);
        }
        let frame = match screen.surface.get_current_texture() {
            wgpu::CurrentSurfaceTexture::Success(frame)
            | wgpu::CurrentSurfaceTexture::Suboptimal(frame) => frame,
            // The next change or animation frame draws again.
            wgpu::CurrentSurfaceTexture::Timeout | wgpu::CurrentSurfaceTexture::Occluded => {
                return Ok(());
            }
            other => {
                let message = format!("no frame to draw to: {other:?}");
                return Err(Error::new(ErrorCode::GpuDeviceLost, "present", message));
            }
        };
        draw(self, &frame.texture)?;
        self.gpu.queue.present(frame);
        self.gpu.check()
    }

    fn draw_view(&mut self, view: View, target: &wgpu::Texture) -> Result<()> {
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let (whole, _) = photo.full_picture(self.params.crop.as_ref())?;
        let picture = view.on(&whole);
        let (size, _) = photo.stored();
        let (width, height) = view.size;
        let area = [0.0, 0.0, width as f32, height as f32];
        let mut draw = |preview, fine, part: Part, is_layer: bool| {
            let corner = [part.area.x, part.area.y].map(|v| -f64::from(v));
            let picture = picture
                .on_smaller(scale(size, part.photo))
                .moved(corner)
                .aligned();
            let mut settings = photo.settings_for(&self.params, picture)?;
            settings.masks.show(&self.params.masks, self.shown_mask);
            let sources = photo.sources(preview, fine, part, &self.curves);
            let region = if is_layer {
                let Some(region) = picture.shows((part.area.width, part.area.height)) else {
                    return Ok(());
                };
                Some(region)
            } else {
                None
            };
            let stage = Stage::Curve;
            self.develop.draw(
                &self.gpu, sources, &settings, stage, area, target, region, is_layer,
            )
        };
        let closeup = photo.closeup.as_ref();
        if !closeup.is_some_and(|closeup| closeup.covers(&picture, size)) {
            let part = Part::whole(&photo.preview);
            draw(&photo.preview, &photo.fine, part, false)?;
        }
        for (closeup, part) in closeup.map_or_else(Vec::new, Closeup::layers) {
            draw(&closeup.clean, &closeup.fine, part, true)?;
        }
        Ok(())
    }

    /// Prepares to compute what a view shows from all pixels of the photo, or as
    /// many as the screen has. Keeps what is there already. Then ask
    /// `next_closeup` what to do.
    pub fn start_closeup(&mut self, view: View) -> Result<()> {
        self.gpu.check()?;
        let photo = self.photo.as_mut().ok_or_else(no_image)?;
        let last = photo.closeup.take();
        let (whole, _) = photo.full_picture(self.params.crop.as_ref())?;
        let (size, _) = photo.stored();
        let picture = view.on(&whole);
        let closeup = Closeup::new(&self.gpu, &mut self.prepare, &picture, size, last)?;
        photo.closeup = Some(closeup);
        self.gpu.check()
    }

    /// Rows of the samples that `compute_closeup` needs for the next piece. None
    /// of them while the GPU still works on the last one, and `None` when
    /// everything is there.
    pub fn next_closeup(&mut self) -> Result<Option<Range<u32>>> {
        let photo = self.photo.as_mut().ok_or_else(no_image)?;
        let (Some(closeup), Some(info)) = (&mut photo.closeup, &photo.info) else {
            return Ok(None);
        };
        Ok(match closeup.next(&self.gpu, info)? {
            Next::Wait => Some(0..0),
            Next::Rows(rows) => Some(rows),
            Next::Done => None,
        })
    }

    /// Computes one piece. `samples` start with the first of the rows that
    /// `next_closeup` has asked for. Does not wait for the GPU.
    pub fn compute_closeup<'a>(&mut self, samples: impl Into<Samples<'a>>) -> Result<()> {
        let samples = samples.into();
        let Some(rows) = self.next_closeup()? else {
            return Ok(());
        };
        let photo = self.photo.as_mut().ok_or_else(no_image)?;
        let (Some(closeup), Some(info)) = (&mut photo.closeup, &photo.info) else {
            return Ok(());
        };
        if rows.is_empty() {
            return Ok(());
        }
        check_rows(info, samples, rows.len())?;
        let rows = SampleRows {
            first: rows.start,
            samples,
        };
        closeup.compute(&self.gpu, &mut self.prepare, info, photo.noise, rows)
    }

    /// Frees the memory of the closeup.
    pub fn free_closeup(&mut self) {
        if let Some(photo) = &mut self.photo {
            photo.closeup = None;
        }
    }

    /// Draws a view like the screen shows it, and returns its pixels.
    pub async fn read_view(&mut self, view: View) -> Result<Rgba8Image> {
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        let format = TextureFormat::Rgba8Unorm;
        let target = self.gpu.texture("view", view.size, format, usage)?;
        self.draw_view(view, &target)?;
        Ok(Rgba8Image {
            width: view.size.0,
            height: view.size.1,
            pixels: self.gpu.read(&target, view.size).await?,
        })
    }

    /// Draws the current photo and returns its pixels.
    pub async fn read_pixels(&mut self) -> Result<Rgba8Image> {
        let size = self.output_size(Framing::Crop)?;
        let target = self.target(TextureFormat::Rgba8Unorm)?;
        self.draw(Stage::Curve, Framing::Crop, &target)?;
        Ok(Rgba8Image {
            width: size.0,
            height: size.1,
            pixels: self.gpu.read(&target, size).await?,
        })
    }

    /// Size of the finished picture when it is computed from all pixels of the
    /// photo, also when only a smaller preview was loaded.
    pub fn full_size(&self, options: FullSize) -> Result<(u32, u32)> {
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let (picture, _) = photo.full_picture(self.params.crop.as_ref())?;
        Ok(options.size(picture.size))
    }

    /// Parts for `read_full_size` that cover the whole picture, row by row. All
    /// of a row have the same height.
    pub fn full_size_tiles(&self, options: FullSize) -> Result<Vec<Rect>> {
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let (picture, _) = photo.full_picture(self.params.crop.as_ref())?;
        Ok(options.tiles(picture.size))
    }

    /// Computes a part of the finished picture from all pixels of the photo, and
    /// nothing around it. `samples` are those that the photo was loaded from.
    /// Highlights, haze and everything else that looks at the whole photo use
    /// what `load` measured, so parts fit together and look like the preview,
    /// as long as the parameters stay the same.
    ///
    /// Keeps its textures for the next part, until `free_full_size`.
    pub async fn read_full_size(
        &mut self,
        samples: impl Into<Samples<'_>>,
        options: FullSize,
        area: Rect,
    ) -> Result<Rgba8Image> {
        let samples = samples.into();
        self.gpu.check()?;
        let photo = self.photo.as_mut().ok_or_else(no_image)?;
        let kept = photo.full_size.take();
        let (picture, info) = photo.full_picture(self.params.crop.as_ref())?;
        check_samples(info, samples)?;
        check_area(area, options.size(picture.size))?;
        let (size, _) = photo.stored();
        let plan = Plan::new(&picture, size, options, area);

        let textures = match kept.filter(|kept| kept.fit(&plan)) {
            Some(kept) => kept,
            None => FullSizeTextures::new(&self.gpu, info, photo.noise, &plan)?,
        };
        self.gpu.check()?;
        let crop = info.crop();
        let in_samples = Rect {
            x: crop.x + plan.source.x,
            y: crop.y + plan.source.y,
            ..plan.source
        };
        let start = self.prepare.draw_tile(
            &self.gpu,
            info,
            SampleRows::all(samples),
            &textures.tiles,
            in_samples,
        );

        let settings = photo.settings_for(&self.params, plan.picture)?;
        let part = Part {
            area: plan.source,
            photo: size,
            start,
        };
        let developed = textures.developed.as_ref().unwrap_or(&textures.output);
        let (width, height) = (developed.width() as f32, developed.height() as f32);
        self.develop.draw(
            &self.gpu,
            photo.sources(
                &textures.tiles.clean,
                &textures.tiles.fine.fine,
                part,
                &self.curves,
            ),
            &settings,
            Stage::Curve,
            // One pixel of the target for each one of the picture.
            [0.0, 0.0, width, height],
            developed,
            Some([0, 0, plan.developed.0, plan.developed.1]),
            false,
        )?;
        if textures.developed.is_some() {
            self.prepare.reduce(
                &self.gpu,
                developed,
                plan.reduce_origin,
                plan.reduce_scale,
                &textures.output,
                (area.width, area.height),
            );
        }
        let pixels = self
            .gpu
            .read(&textures.output, (area.width, area.height))
            .await?;
        photo.full_size = Some(textures);
        Ok(Rgba8Image {
            width: area.width,
            height: area.height,
            pixels,
        })
    }

    /// Computes the finished picture tile by tile. Only the result is there as a
    /// whole, and not on the GPU.
    pub async fn read_whole_full_size(
        &mut self,
        samples: impl Into<Samples<'_>>,
        options: FullSize,
    ) -> Result<Rgba8Image> {
        let samples = samples.into();
        let (width, height) = self.full_size(options)?;
        let row = width as usize * 4;
        let mut pixels = vec![0; row * height as usize];
        for area in self.full_size_tiles(options)? {
            let tile = self.read_full_size(samples, options, area).await?;
            let tile_row = area.width as usize * 4;
            for (y, line) in (area.y as usize..).zip(tile.pixels.chunks_exact(tile_row)) {
                let start = y * row + area.x as usize * 4;
                pixels[start..start + tile_row].copy_from_slice(line);
            }
        }
        self.free_full_size();
        Ok(Rgba8Image {
            width,
            height,
            pixels,
        })
    }

    /// Frees the memory that `read_full_size` keeps.
    pub fn free_full_size(&mut self) {
        if let Some(photo) = &mut self.photo {
            photo.full_size = None;
        }
    }

    /// Starts to count the current picture. `take_histogram` has the result
    /// once the GPU is done, so drawing goes on in the meantime.
    pub fn start_histogram(&mut self) -> Result<()> {
        let size = scaled_size(self.output_size(Framing::Crop)?, Some(HISTOGRAM_LONG_EDGE));
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        let target = self
            .gpu
            .texture("histogram", size, TextureFormat::Rgba16Float, usage)?;
        self.draw(Stage::Display, Framing::Crop, &target)?;
        self.histogram = Some(self.gpu.start_read(&target, size));
        Ok(())
    }

    /// `None` while the GPU still works, or when nothing was started.
    pub fn take_histogram(&mut self) -> Result<Option<Histogram>> {
        let pixels = take(&self.gpu, &mut self.histogram)?;
        Ok(pixels.map(|pixels| histogram::count(&pixels, self.curves.table.as_ref())))
    }

    /// Starts to look up how bright the picture is around a place, from 0 to 1
    /// in both directions. `take_pick` has the result, like a histogram.
    pub fn start_pick(&mut self, x: f64, y: f64) -> Result<()> {
        let (width, height) = self.output_size(Framing::Crop)?;
        let size = (PICK_SIZE.min(width), PICK_SIZE.min(height));
        let start = |at: f64, length: u32, size: u32| {
            let first = (at * f64::from(length) - f64::from(size) / 2.0).round();
            first.clamp(0.0, f64::from(length - size)) as f32
        };
        let area = [
            start(x, width, size.0),
            start(y, height, size.1),
            size.0 as f32,
            size.1 as f32,
        ];
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        let target = self
            .gpu
            .texture("pick", size, TextureFormat::Rgba16Float, usage)?;
        self.draw_area(Stage::Display, Framing::Crop, area, None, &target)?;
        self.pick = Some(self.gpu.start_read(&target, size));
        Ok(())
    }

    /// The input that each curve has there. `None` like `take_histogram`.
    pub fn take_pick(&mut self) -> Result<Option<Tones<f32>>> {
        let pixels = take(&self.gpu, &mut self.pick)?;
        Ok(pixels.map(|pixels| {
            let mean = [0, 1, 2].map(|channel: usize| {
                let sum: f32 = pixels.iter().map(|pixel| pixel[channel].to_f32()).sum();
                sum / pixels.len() as f32
            });
            Tones::new(mean, self.curves.table.as_ref())
        }))
    }

    /// Starts to look up which colors are around a place. `width` is the side of
    /// the square to look at. All are shares of the picture, from 0 to 1.
    /// `take_color_pick` has the result, like a histogram.
    pub fn start_color_pick(&mut self, x: f64, y: f64, width: f64) -> Result<()> {
        let (columns, rows) = self.output_size(Framing::Crop)?;
        let [columns, rows] = [columns, rows].map(f64::from);
        let side = (width * columns).clamp(1.0, columns.min(rows));
        let start = |at: f64, length: f64| (at * length - side / 2.0).clamp(0.0, length - side);
        let area = [start(x, columns), start(y, rows), side, side].map(|v| v as f32);
        let size = (COLOR_PICK_SIZE, COLOR_PICK_SIZE);
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        let target = self
            .gpu
            .texture("color pick", size, TextureFormat::Rgba16Float, usage)?;
        // Before the mix, so that an edit does not change which color it is.
        self.draw_area(Stage::Saturation, Framing::Crop, area, None, &target)?;
        self.color_pick = Some(self.gpu.start_read(&target, size));
        Ok(())
    }

    /// How much of the edit of each color the place gets, in the order of
    /// `ColorMix`. The sum is 1, or less when a part is gray. `None` like
    /// `take_histogram`.
    pub fn take_color_pick(&mut self) -> Result<Option<[f64; 8]>> {
        let pixels = take(&self.gpu, &mut self.color_pick)?;
        let to_cones = color::rec2020_to_cones();
        Ok(pixels.map(|pixels| {
            let mut sum = [0.0; 8];
            for [r, g, b, _] in &pixels {
                let color = [r, g, b].map(|v| v.to_f64());
                for (sum, share) in sum.iter_mut().zip(color_mix::shares(&to_cones, color)) {
                    *sum += share / pixels.len() as f64;
                }
            }
            sum
        }))
    }

    fn draw(&mut self, stage: Stage, framing: Framing, target: &wgpu::Texture) -> Result<()> {
        let (width, height) = self.output_size(framing)?;
        let area = [0.0, 0.0, width as f32, height as f32];
        self.draw_area(stage, framing, area, None, target)
    }

    /// Fills the target with a part of the picture (x, y, width, height).
    fn draw_area(
        &mut self,
        stage: Stage,
        framing: Framing,
        area: [f32; 4],
        shown_mask: Option<usize>,
        target: &wgpu::Texture,
    ) -> Result<()> {
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let mut settings = photo.settings(&self.params, framing)?;
        settings.masks.show(&self.params.masks, shown_mask);
        self.develop.draw(
            &self.gpu,
            photo.sources(
                &photo.preview,
                &photo.fine,
                Part::whole(&photo.preview),
                &self.curves,
            ),
            &settings,
            stage,
            area,
            target,
            None,
            false,
        )
    }

    /// A texture to draw the photo into and read back.
    fn target(&self, format: TextureFormat) -> Result<wgpu::Texture> {
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        self.gpu
            .texture("output", self.output_size(Framing::Crop)?, format, usage)
    }
}

/// The pixels of a read that is done. Otherwise it stays for the next time.
fn take(gpu: &Gpu, readback: &mut Option<Readback>) -> Result<Option<Vec<[f16; 4]>>> {
    let Some(mut running) = readback.take() else {
        return Ok(None);
    };
    let pixels = gpu.try_finish_read(&mut running)?;
    if pixels.is_none() {
        *readback = Some(running);
    }
    Ok(pixels)
}

fn check_area(area: Rect, (width, height): (u32, u32)) -> Result<()> {
    let fits = |start: u32, length: u32, max: u32| {
        length > 0 && start.checked_add(length).is_some_and(|end| end <= max)
    };
    if fits(area.x, area.width, width) && fits(area.y, area.height, height) {
        return Ok(());
    }
    let message = format!("{area:?} is not inside of a picture of {width} x {height}");
    Err(Error::new(ErrorCode::ParamsInvalid, "full-size", message))
}

fn no_samples() -> Error {
    let message = "the test chart has no full size";
    Error::new(ErrorCode::NoImage, "full-size", message)
}

fn no_image() -> Error {
    Error::new(ErrorCode::NoImage, "render", "no photo is loaded")
}

fn no_screen() -> Error {
    Error::new(
        ErrorCode::GpuUnavailable,
        "present",
        "the engine is headless",
    )
}
