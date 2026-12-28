use serde::{Deserialize, Serialize};

/// Stable codes. The page, the CLI and pasted diagnostics all show these, so
/// renaming one breaks bug reports.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ErrorCode {
    ParamsInvalid,
    /// Not a RAW file, or a camera or format the decoder does not know.
    RawUnsupported,
    /// The file decodes, but its sensor is not Bayer (X-Trans, linear RGB, ...).
    RawSensorUnsupported,
    RawCorrupt,
    /// A picture in a format that cannot be edited, or not yet.
    ImageUnsupported,
    /// A picture in colors for printing (CMYK).
    ImageColorsUnsupported,
    ImageCorrupt,
    GpuUnavailable,
    GpuDeviceLost,
    GpuOutOfMemory,
    GpuFailed,
    /// The photo is larger than this device's textures or the decoder allow.
    ImageTooLarge,
    /// Not enough memory outside of the GPU.
    OutOfMemory,
    /// The picture could not be written as a file.
    ExportFailed,
    /// The engine was asked to draw before anything was loaded.
    NoImage,
}

/// An error with the step it happened in.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Error {
    pub code: ErrorCode,
    pub stage: String,
    pub message: String,
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn new(code: ErrorCode, stage: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            code,
            stage: stage.into(),
            message: message.into(),
        }
    }

    pub fn to_json(&self) -> String {
        serde_json::to_string(self).expect("errors contain only strings")
    }
}

impl std::fmt::Display for Error {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{:?} during {}: {}", self.code, self.stage, self.message)
    }
}

impl std::error::Error for Error {}
