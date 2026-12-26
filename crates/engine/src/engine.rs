use crate::chart::Chart;
use crate::color;
use crate::develop::{Develop, DevelopSettings, DevelopStage};
use crate::gpu::{Gpu, GpuInfo};
use crate::params::Params;
use anthotype_frame::{Error, ErrorCode, Result};
use wgpu::{TextureFormat, TextureUsages};

pub struct Rgba8Image {
    pub width: u32,
    pub height: u32,
    /// Tightly packed.
    pub pixels: Vec<u8>,
}

struct Photo {
    preview: wgpu::Texture,
}

struct Screen {
    surface: wgpu::Surface<'static>,
    config: wgpu::SurfaceConfiguration,
}

pub struct Engine {
    gpu: Gpu,
    develop: Develop,
    screen: Option<Screen>,
    photo: Option<Photo>,
    params: Params,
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
            develop: Develop::new(&gpu),
            gpu,
            screen,
            photo: None,
            params: Params::default(),
        }
    }

    pub fn info(&self) -> &GpuInfo {
        &self.gpu.info
    }

    /// Reports errors that happened in the background, such as a lost device.
    pub fn check(&self) -> Result<()> {
        self.gpu.check()
    }

    pub fn simulate_device_loss(&self) {
        self.gpu.destroy();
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
        self.photo = Some(Photo { preview });
        self.gpu.check()
    }

    pub fn set_params(&mut self, params: Params) {
        self.params = params;
    }

    /// Size of the drawn image.
    pub fn output_size(&self) -> Result<(u32, u32)> {
        let preview = &self.photo()?.preview;
        Ok((preview.width(), preview.height()))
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
        self.draw(DevelopStage::Display, &frame.texture)?;
        self.gpu.queue.present(frame);
        self.gpu.check()
    }

    /// Draws the current photo and returns its pixels.
    pub async fn read_pixels(&mut self) -> Result<Rgba8Image> {
        let size = self.output_size()?;
        let target = self.gpu.texture(
            "output",
            size,
            TextureFormat::Rgba8Unorm,
            TextureUsages::RENDER_ATTACHMENT | TextureUsages::COPY_SRC,
        )?;
        self.draw(DevelopStage::Display, &target)?;
        Ok(Rgba8Image {
            width: size.0,
            height: size.1,
            pixels: self.gpu.read(&target, size).await?,
        })
    }

    fn draw(&mut self, stage: DevelopStage, target: &wgpu::Texture) -> Result<()> {
        let settings = DevelopSettings {
            to_rec2020: color::diagonal([1.0; 3]),
            exposure: self.params.exposure,
        };
        let photo = self.photo.as_ref().ok_or_else(no_image)?;
        self.develop
            .draw(&self.gpu, &photo.preview, &settings, stage, target)
    }

    fn photo(&self) -> Result<&Photo> {
        self.photo.as_ref().ok_or_else(no_image)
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
