//! The photo engine. Knows nothing about browsers or files: it takes a decoded
//! frame and parameters and draws with wgpu.

pub mod chart;
mod closeup;
mod color_mix;
mod color_noise;
mod compare;
mod crop;
mod curve;
mod details;
mod develop;
mod engine;
mod fine;
mod full_size;
mod gpu;
mod haze;
mod histogram;
mod image;
mod masks;
mod noise;
mod params;
mod pass;
mod platform;
mod prepare;
mod stages;
mod surroundings;

pub use closeup::View;
pub use color_mix::{ColorEdit, ColorMix};
pub use compare::{Comparison, color_cast, compare_rgba8};
pub use crop::{Crop, Frame, Framing, Ratio};
pub use curve::{Curve, CurvePoint, Curves};
pub use engine::{Engine, Rgba8Image};
pub use full_size::{FullSize, TILE_ROWS};
pub use gpu::{Backend, DeviceHandle, GpuInfo};
pub use histogram::{HISTOGRAM_BINS, Histogram, Tones};
pub use masks::{MASKS, Mask, MaskAmounts, MaskOp, MaskShape, SHAPES};
pub use params::{Params, WhiteBalance};
pub use stages::{Stage, StageImage};
