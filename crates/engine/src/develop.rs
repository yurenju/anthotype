use crate::color::{self, Mat3};
use crate::gpu::Gpu;
use crate::pass::Pass;
use anthotype_frame::Result;

/// How far to go. Earlier results are for `--dump-stages`.
#[derive(Clone, Copy)]
pub(crate) enum DevelopStage {
    Display = 2,
}

/// Everything the pass needs besides the preview.
#[derive(Clone)]
pub(crate) struct DevelopSettings {
    pub to_rec2020: Mat3,
    /// Stops.
    pub exposure: f64,
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    to_rec2020: [[f32; 4]; 3],
    to_srgb: [[f32; 4]; 3],
    origin: [i32; 2],
    step_x: [i32; 2],
    step_y: [i32; 2],
    last_stage: u32,
    exposure_gain: f32,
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

    pub fn draw(
        &mut self,
        gpu: &Gpu,
        preview: &wgpu::Texture,
        settings: &DevelopSettings,
        stage: DevelopStage,
        target: &wgpu::Texture,
    ) -> Result<()> {
        let uniforms = Uniforms {
            to_rec2020: gpu_rows(&settings.to_rec2020),
            to_srgb: gpu_rows(&color::rec2020_to_srgb()),
            origin: [0, 0],
            step_x: [1, 0],
            step_y: [0, 1],
            last_stage: stage as u32,
            exposure_gain: settings.exposure.exp2() as f32,
        };
        self.pass.draw(gpu, &uniforms, &[preview], target, None);
        gpu.check()
    }
}

fn gpu_rows(m: &Mat3) -> [[f32; 4]; 3] {
    m.map(|[a, b, c]| [a as f32, b as f32, c as f32, 0.0])
}
