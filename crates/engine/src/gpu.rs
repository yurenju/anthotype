use crate::platform;
use anthotype_frame::{Error, ErrorCode, Result};
use serde::Serialize;
use std::sync::{Arc, Mutex, MutexGuard};

/// The graphics API the engine draws with.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Backend {
    Webgpu,
    Webgl2,
    /// Vulkan, Metal or DirectX, used by the command line and Rust tests.
    Native,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpuInfo {
    pub backend: Backend,
    pub name: String,
    pub driver: String,
    pub max_texture_size: u32,
    pub max_buffer_size: u64,
}

#[derive(Default)]
struct Faults {
    lost: Option<String>,
    first_error: Option<Error>,
}

/// A device and the errors it reported in the background.
pub struct Gpu {
    pub(crate) device: wgpu::Device,
    pub(crate) queue: wgpu::Queue,
    pub info: GpuInfo,
    faults: Arc<Mutex<Faults>>,
}

/// Ends a device from outside, also while the engine is busy with it.
#[derive(Clone)]
pub struct DeviceHandle {
    device: wgpu::Device,
    faults: Arc<Mutex<Faults>>,
}

impl DeviceHandle {
    /// Makes the device unusable, as a driver reset would.
    pub fn destroy(&self) {
        self.device.destroy();
        self.mark_lost("destroyed on request");
    }

    /// Reports a loss that wgpu does not notice, such as a WebGL context that
    /// the browser took away. Everything that waits for the GPU then fails.
    pub fn mark_lost(&self, reason: &str) {
        lock(&self.faults)
            .lost
            .get_or_insert_with(|| reason.to_owned());
    }
}

fn lock(faults: &Mutex<Faults>) -> MutexGuard<'_, Faults> {
    faults
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl Gpu {
    /// Opens a device without a window.
    pub async fn headless() -> Result<Self> {
        let instance =
            wgpu::Instance::new(wgpu::InstanceDescriptor::new_without_display_handle_from_env());
        let (gpu, _) = Self::open(&instance, None).await?;
        Ok(gpu)
    }

    pub(crate) async fn open(
        instance: &wgpu::Instance,
        surface: Option<&wgpu::Surface<'_>>,
    ) -> Result<(Self, wgpu::Adapter)> {
        let unavailable =
            |message: String| Error::new(ErrorCode::GpuUnavailable, "gpu-setup", message);
        let adapter = instance
            .request_adapter(&wgpu::RequestAdapterOptions {
                power_preference: wgpu::PowerPreference::HighPerformance,
                compatible_surface: surface,
                ..Default::default()
            })
            .await
            .map_err(|e| unavailable(e.to_string()))?;

        // Ask for what WebGL2 offers on every backend, so a shader that needs
        // more fails everywhere instead of only on old devices.
        let available = adapter.limits();
        let mut limits =
            wgpu::Limits::downlevel_webgl2_defaults().using_resolution(available.clone());
        limits.max_buffer_size = available.max_buffer_size;
        let (device, queue) = adapter
            .request_device(&wgpu::DeviceDescriptor {
                label: Some("anthotype"),
                required_limits: limits,
                ..Default::default()
            })
            .await
            .map_err(|e| unavailable(e.to_string()))?;

        let faults = Arc::new(Mutex::new(Faults::default()));
        let sink = faults.clone();
        device.set_device_lost_callback(move |reason, message| {
            lock(&sink).lost = Some(format!("{reason:?}: {message}"));
        });
        let sink = faults.clone();
        device.on_uncaptured_error(Arc::new(move |error: wgpu::Error| {
            let code = match error {
                wgpu::Error::OutOfMemory { .. } => ErrorCode::GpuOutOfMemory,
                _ => ErrorCode::GpuFailed,
            };
            let error = Error::new(code, "gpu", error.to_string());
            lock(&sink).first_error.get_or_insert(error);
        }));

        let adapter_info = adapter.get_info();
        let info = GpuInfo {
            backend: match adapter_info.backend {
                wgpu::Backend::BrowserWebGpu => Backend::Webgpu,
                wgpu::Backend::Gl => Backend::Webgl2,
                _ => Backend::Native,
            },
            name: adapter_info.name,
            driver: format!("{} {}", adapter_info.driver, adapter_info.driver_info)
                .trim()
                .to_string(),
            max_texture_size: device.limits().max_texture_dimension_2d,
            max_buffer_size: device.limits().max_buffer_size,
        };
        let gpu = Self {
            device,
            queue,
            info,
            faults,
        };
        Ok((gpu, adapter))
    }

    /// Returns the first problem since the last check. A lost device stays lost.
    pub fn check(&self) -> Result<()> {
        let mut faults = lock(&self.faults);
        if let Some(reason) = &faults.lost {
            let message = reason.clone();
            return Err(Error::new(ErrorCode::GpuDeviceLost, "gpu", message));
        }
        faults.first_error.take().map_or(Ok(()), Err)
    }

    pub fn handle(&self) -> DeviceHandle {
        DeviceHandle {
            device: self.device.clone(),
            faults: self.faults.clone(),
        }
    }

    pub(crate) fn texture(
        &self,
        label: &str,
        (width, height): (u32, u32),
        format: wgpu::TextureFormat,
        usage: wgpu::TextureUsages,
    ) -> Result<wgpu::Texture> {
        let max = self.info.max_texture_size;
        if width > max || height > max {
            return Err(Error::new(
                ErrorCode::ImageTooLarge,
                label,
                format!("{width} x {height} exceeds the texture limit of {max}"),
            ));
        }
        Ok(self.device.create_texture(&wgpu::TextureDescriptor {
            label: Some(label),
            size: wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
            mip_level_count: 1,
            sample_count: 1,
            dimension: wgpu::TextureDimension::D2,
            format,
            usage,
            view_formats: &[],
            texture_binding_view_dimension: None,
        }))
    }

    /// Writes tightly packed pixels into the top left corner of a texture.
    pub(crate) fn upload<T: bytemuck::Pod>(
        &self,
        texture: &wgpu::Texture,
        (width, height): (u32, u32),
        pixels: &[T],
    ) {
        self.queue.write_texture(
            texture.as_image_copy(),
            bytemuck::cast_slice(pixels),
            wgpu::TexelCopyBufferLayout {
                offset: 0,
                bytes_per_row: Some(width * texel_size(texture.format())),
                rows_per_image: Some(height),
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
    }

    /// Copies the top left corner of a texture back, tightly packed.
    pub(crate) async fn read<T: bytemuck::Pod>(
        &self,
        texture: &wgpu::Texture,
        size: (u32, u32),
    ) -> Result<Vec<T>> {
        let readback = self.start_read(texture, size);
        loop {
            if let Some(result) = readback.result() {
                if let Err(error) = result {
                    // A lost device fails this first and reports the loss a
                    // moment later. The loss is the error that matters.
                    platform::yield_now().await;
                    self.check()?;
                    return Err(read_failed(error.to_string()));
                }
                break;
            }
            self.check()?;
            self.poll()?;
            platform::yield_now().await;
        }
        let pixels = readback.pixels()?;
        // Frees the memory now and not with the next garbage collection.
        readback.buffer.destroy();
        self.check()?;
        Ok(pixels)
    }

    /// Like `read`, without waiting for the result.
    pub(crate) fn start_read(
        &self,
        texture: &wgpu::Texture,
        (width, height): (u32, u32),
    ) -> Readback {
        let row = width * texel_size(texture.format());
        let padded_row = row.next_multiple_of(wgpu::COPY_BYTES_PER_ROW_ALIGNMENT);
        let buffer = self.device.create_buffer(&wgpu::BufferDescriptor {
            label: Some("readback"),
            size: u64::from(padded_row) * u64::from(height),
            usage: wgpu::BufferUsages::COPY_DST | wgpu::BufferUsages::MAP_READ,
            mapped_at_creation: false,
        });
        let mut encoder = self.device.create_command_encoder(&Default::default());
        encoder.copy_texture_to_buffer(
            texture.as_image_copy(),
            wgpu::TexelCopyBufferInfo {
                buffer: &buffer,
                layout: wgpu::TexelCopyBufferLayout {
                    offset: 0,
                    bytes_per_row: Some(padded_row),
                    rows_per_image: Some(height),
                },
            },
            wgpu::Extent3d {
                width,
                height,
                depth_or_array_layers: 1,
            },
        );
        self.queue.submit([encoder.finish()]);

        let mapped = Arc::new(Mutex::new(None));
        let sink = mapped.clone();
        buffer.map_async(wgpu::MapMode::Read, .., move |result| {
            *sink.lock().expect("no panic while held") = Some(result);
        });
        Readback {
            buffer,
            mapped,
            row,
            padded_row,
            failed: false,
        }
    }

    /// The pixels of a finished `start_read`, or `None` while it still runs.
    /// Never waits.
    pub(crate) fn try_finish_read<T: bytemuck::Pod>(
        &self,
        readback: &mut Readback,
    ) -> Result<Option<Vec<T>>> {
        self.check()?;
        self.device
            .poll(wgpu::PollType::Poll)
            .map_err(|e| read_failed(e.to_string()))?;
        match readback.result() {
            None => Ok(None),
            Some(Ok(())) => readback.pixels().map(Some),
            // A lost device fails this first and reports the loss a moment
            // later, so the next call finds the error that matters.
            Some(Err(_)) if !readback.failed => {
                readback.failed = true;
                Ok(None)
            }
            Some(Err(error)) => Err(read_failed(error.to_string())),
        }
    }

    fn poll(&self) -> Result<()> {
        let poll_type = if cfg!(target_arch = "wasm32") {
            wgpu::PollType::Poll
        } else {
            wgpu::PollType::wait_indefinitely()
        };
        self.device
            .poll(poll_type)
            .map(drop)
            .map_err(|e| Error::new(ErrorCode::GpuFailed, "poll", e.to_string()))
    }
}

/// Pixels on their way back from the GPU.
pub(crate) struct Readback {
    buffer: wgpu::Buffer,
    mapped: Arc<Mutex<Option<MapResult>>>,
    row: u32,
    padded_row: u32,
    /// Whether `try_finish_read` has seen an error.
    failed: bool,
}

type MapResult = std::result::Result<(), wgpu::BufferAsyncError>;

impl Readback {
    /// `None` while the GPU is not done.
    fn result(&self) -> Option<MapResult> {
        self.mapped.lock().expect("no panic while held").clone()
    }

    fn pixels<T: bytemuck::Pod>(&self) -> Result<Vec<T>> {
        let view = self
            .buffer
            .get_mapped_range(..)
            .map_err(|e| read_failed(e.to_string()))?;
        let bytes: Vec<u8> = view
            .chunks_exact(self.padded_row as usize)
            .flat_map(|line| &line[..self.row as usize])
            .copied()
            .collect();
        Ok(bytemuck::pod_collect_to_vec(&bytes))
    }
}

fn read_failed(message: String) -> Error {
    Error::new(ErrorCode::GpuFailed, "readback", message)
}

fn texel_size(format: wgpu::TextureFormat) -> u32 {
    format
        .block_copy_size(None)
        .expect("only plain color formats are used")
}
