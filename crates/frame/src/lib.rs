//! Types shared by the RAW decoder and the engine: the decoded frame, the
//! color math that describes a camera, and errors.

pub mod color;
mod error;
mod look;
mod profile;
mod raw;
mod shot;
pub mod temperature;

pub use error::{Error, ErrorCode, Result};
pub use look::{LocalGainMap, Look, LookTable, default_tone};
pub use profile::{Calibration, ColorProfile, normalize_neutral};
pub use raw::{AsShot, AsShotSource, GainMap, RawFrame, RawInfo, Rect};
pub use shot::{Fraction, Place, Shot};
