//! The photo engine. Knows nothing about browsers or files: it takes a decoded
//! frame and parameters and draws with wgpu.

pub mod chart;
pub mod color;
mod compare;
mod develop;
mod engine;
mod gpu;
mod params;
mod pass;
mod platform;

pub use compare::{Comparison, compare_rgba8};
pub use engine::{Engine, Rgba8Image};
pub use gpu::{Backend, GpuInfo};
pub use params::{Params, WhiteBalance};
pub use platform::now_ms;
