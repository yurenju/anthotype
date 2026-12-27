use crate::chart::Chart;
use crate::develop::{Develop, DevelopSettings, LookTextures, is_sideways};
use crate::gpu::{DeviceHandle, Gpu, GpuInfo, Readback};
use crate::histogram::{self, Histogram};
use crate::params::{Params, WhiteBalance};
use crate::prepare::Prepare;
use crate::stages::{Stage, StageImage, StageSink};
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{Error, ErrorCode, RawInfo, Result, temperature};
use wgpu::{TextureFormat, TextureUsages};

/// Longest side of the sampled picture that histograms are counted from. Enough
/// for a smooth shape, and small enough to read back while dragging.
const HISTOGRAM_LONG_EDGE: u32 = 192;

pub struct Rgba8Image {
    pub width: u32,
    pub height: u32,
    /// Tightly packed.
    pub pixels: Vec<u8>,
}

struct Photo {
    preview: wgpu::Texture,
    /// `None` for the chart, which is linear Rec.2020 already.
    raw: Option<RawInfo>,
    look: LookTextures,
}

impl Photo {
    fn settings(&self, params: &Params) -> Result<DevelopSettings> {
        let Some(raw) = &self.raw else {
            return Ok(DevelopSettings {
                rebalance: [1.0; 3],
                to_rec2020: color::diagonal([1.0; 3]),
                orientation: 1,
                baseline_exposure: 0.0,
                exposure: params.exposure,
                has_tone_curve: false,
            });
        };
        let as_shot = &raw.as_shot;
        let (white_xy, neutral) = match params.white_balance {
            WhiteBalance::AsShot => (Some(as_shot.white_xy), Some(as_shot.neutral)),
            WhiteBalance::Custom { temperature, tint } => {
                let xy = temperature::to_xy(temperature, tint);
                (Some(xy), raw.color.neutral(xy))
            }
        };
        let settings = white_xy.zip(neutral).and_then(|(xy, neutral)| {
            Some(DevelopSettings {
                rebalance: ratio(as_shot.neutral, neutral),
                to_rec2020: raw.color.balanced_to_rec2020(xy, neutral)?,
                orientation: raw.orientation,
                baseline_exposure: raw.baseline_exposure,
                exposure: params.exposure,
                has_tone_curve: true,
            })
        });
        settings.ok_or_else(|| {
            let message = "this white balance is out of range for the camera";
            Error::new(ErrorCode::ParamsInvalid, "white-balance", message)
        })
    }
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
    screen: Option<Screen>,
    photo: Option<Photo>,
    params: Params,
    /// The histogram that is on its way back from the GPU.
    histogram: Option<Readback>,
}

impl Engine {
    pub async fn headless() -> Result<Self> {
        Ok(Self::new(Gpu::headless().await?, None))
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
        Ok(Self::new(gpu, Some(Screen { surface, config })))
    }

    fn new(gpu: Gpu, screen: Option<Screen>) -> Self {
        Self {
            prepare: Prepare::new(&gpu),
            develop: Develop::new(&gpu),
            gpu,
            screen,
            photo: None,
            params: Params::default(),
            histogram: None,
        }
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
        self.photo = Some(Photo {
            preview,
            raw: None,
            look,
        });
        self.gpu.check()
    }

    /// Prepares a RAW for drawing. `long_edge` limits the size of the result;
    /// `None` keeps every pixel. Returns when the GPU is done.
    pub async fn load_raw(
        &mut self,
        info: RawInfo,
        samples: &[u16],
        long_edge: Option<u32>,
    ) -> Result<()> {
        self.load(info, samples, long_edge, None).await
    }

    /// Like `load_raw`, and returns the result of every processing step with
    /// the current parameters.
    pub async fn dump_stages(
        &mut self,
        info: RawInfo,
        samples: &[u16],
        long_edge: Option<u32>,
    ) -> Result<Vec<StageImage>> {
        let mut sink = StageSink::new(info.crop);
        self.load(info, samples, long_edge, Some(&mut sink)).await?;
        for stage in [
            Stage::Rec2020,
            Stage::LocalGain,
            Stage::Exposure,
            Stage::LookTable,
            Stage::ToneCurve,
            Stage::Display,
        ] {
            let target = self.target(TextureFormat::Rgba16Float)?;
            self.draw(stage, &target)?;
            sink.add_whole(&self.gpu, stage, &target).await?;
        }
        Ok(sink.images)
    }

    async fn load(
        &mut self,
        info: RawInfo,
        samples: &[u16],
        long_edge: Option<u32>,
        sink: Option<&mut StageSink>,
    ) -> Result<()> {
        // Frees the old photo first, so two never share the memory.
        self.photo = None;
        self.histogram = None;
        let preview = self
            .prepare
            .run(&self.gpu, &info, samples, long_edge, sink)
            .await?;
        let look = LookTextures::new(&self.gpu, &info)?;
        self.gpu.finish().await?;
        let raw = Some(info);
        self.photo = Some(Photo { preview, raw, look });
        Ok(())
    }

    /// Temperature and tint of the shot, to start custom white balance from.
    pub fn as_shot_light(&self) -> Option<(f64, f64)> {
        let raw = self.photo.as_ref()?.raw.as_ref()?;
        Some(temperature::from_xy(raw.as_shot.white_xy))
    }

    /// Fails, and keeps the old parameters, when the photo cannot use them.
    pub fn set_params(&mut self, params: Params) -> Result<()> {
        if let Some(photo) = &self.photo {
            photo.settings(&params)?;
        }
        self.params = params;
        Ok(())
    }

    /// Size of the drawn image.
    pub fn output_size(&self) -> Result<(u32, u32)> {
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let (width, height) = (photo.preview.width(), photo.preview.height());
        let orientation = photo.raw.as_ref().map_or(1, |raw| raw.orientation);
        Ok(if is_sideways(orientation) {
            (height, width)
        } else {
            (width, height)
        })
    }

    /// Draws the current photo to the screen.
    pub fn present(&mut self) -> Result<()> {
        self.gpu.check()?;
        let (width, height) = self.output_size()?;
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
        self.draw(Stage::Display, &frame.texture)?;
        self.gpu.queue.present(frame);
        self.gpu.check()
    }

    /// Draws the current photo and returns its pixels.
    pub async fn read_pixels(&mut self) -> Result<Rgba8Image> {
        let size = self.output_size()?;
        let target = self.target(TextureFormat::Rgba8Unorm)?;
        self.draw(Stage::Display, &target)?;
        Ok(Rgba8Image {
            width: size.0,
            height: size.1,
            pixels: self.gpu.read(&target, size).await?,
        })
    }

    /// Starts to count the current picture. `take_histogram` has the result
    /// once the GPU is done, so drawing goes on in the meantime.
    pub fn start_histogram(&mut self) -> Result<()> {
        let (width, height) = self.output_size()?;
        let scale = f64::from(HISTOGRAM_LONG_EDGE) / f64::from(width.max(height));
        let side = |v: u32| ((f64::from(v) * scale.min(1.0)).round() as u32).max(1);
        let size = (side(width), side(height));
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        let target = self
            .gpu
            .texture("histogram", size, TextureFormat::Rgba8Unorm, usage)?;
        self.draw(Stage::Display, &target)?;
        self.histogram = Some(self.gpu.start_read(&target, size));
        Ok(())
    }

    /// `None` while the GPU still works, or when nothing was started.
    pub fn take_histogram(&mut self) -> Result<Option<Histogram>> {
        let Some(readback) = self.histogram.take() else {
            return Ok(None);
        };
        let Some(pixels) = self.gpu.try_finish_read::<u8>(&readback)? else {
            self.histogram = Some(readback);
            return Ok(None);
        };
        Ok(Some(Histogram {
            display: [0, 1, 2].map(|channel| histogram::count(&pixels, channel)),
        }))
    }

    fn draw(&mut self, stage: Stage, target: &wgpu::Texture) -> Result<()> {
        let (width, height) = self.output_size()?;
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        let settings = photo.settings(&self.params)?;
        self.develop.draw(
            &self.gpu,
            &photo.preview,
            &photo.look,
            &settings,
            stage,
            [0.0, 0.0, width as f32, height as f32],
            target,
        )
    }

    /// A texture to draw the photo into and read back.
    fn target(&self, format: TextureFormat) -> Result<wgpu::Texture> {
        let usage = TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC;
        self.gpu
            .texture("output", self.output_size()?, format, usage)
    }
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
