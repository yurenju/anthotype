use crate::gpu::Gpu;
use crate::pass::Pass;
use crate::stages::Stage;
use anthotype_frame::Result;
use anthotype_frame::color::{self, Mat3, Vec3};

/// Everything the pass needs besides the preview.
#[derive(Clone)]
pub(crate) struct DevelopSettings {
    /// Factors on the as-shot balance.
    pub rebalance: Vec3,
    /// From balanced camera color.
    pub to_rec2020: Mat3,
    /// EXIF, 1 to 8.
    pub orientation: u8,
    /// Stops.
    pub exposure: f64,
}

#[repr(C)]
#[derive(Clone, Copy, bytemuck::Pod, bytemuck::Zeroable)]
struct Uniforms {
    rebalance: [f32; 4],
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
        stage: Stage,
        target: &wgpu::Texture,
    ) -> Result<()> {
        let [r, g, b] = settings.rebalance.map(|v| v as f32);
        let size = (preview.width(), preview.height());
        let [origin, step_x, step_y] = orient(settings.orientation, size);
        let uniforms = Uniforms {
            rebalance: [r, g, b, 1.0],
            to_rec2020: gpu_rows(&settings.to_rec2020),
            to_srgb: gpu_rows(&color::rec2020_to_srgb()),
            origin,
            step_x,
            step_y,
            last_stage: match stage {
                Stage::Rec2020 => 0,
                Stage::Exposure => 1,
                _ => 2,
            },
            exposure_gain: settings.exposure.exp2() as f32,
        };
        self.pass.draw(gpu, &uniforms, &[preview], target, None);
        gpu.check()
    }
}

fn gpu_rows(m: &Mat3) -> [[f32; 4]; 3] {
    m.map(|[a, b, c]| [a as f32, b as f32, c as f32, 0.0])
}

/// Whether an orientation swaps width and height.
pub(crate) fn is_sideways(orientation: u8) -> bool {
    orientation >= 5
}

/// Where the first output pixel is in the stored image of this size, and the
/// steps in it for one pixel to the right and one down.
fn orient(orientation: u8, (width, height): (u32, u32)) -> [[i32; 2]; 3] {
    let (right, bottom) = (width as i32 - 1, height as i32 - 1);
    match orientation {
        2 => [[right, 0], [-1, 0], [0, 1]],
        3 => [[right, bottom], [-1, 0], [0, -1]],
        4 => [[0, bottom], [1, 0], [0, -1]],
        5 => [[0, 0], [0, 1], [1, 0]],
        6 => [[0, bottom], [0, -1], [1, 0]],
        7 => [[right, bottom], [0, -1], [-1, 0]],
        8 => [[right, 0], [0, 1], [-1, 0]],
        _ => [[0, 0], [1, 0], [0, 1]],
    }
}
