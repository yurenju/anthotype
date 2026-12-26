//! NumPy files with 32-bit floats, so stages can also be read from Python.

use anthotype_engine::StageImage;
use serde::Serialize;
use std::path::Path;

const MAGIC: &[u8] = b"\x93NUMPY\x01\x00";

pub struct Array {
    header: String,
    values: Vec<f32>,
}

pub fn encode(image: &StageImage) -> Vec<u8> {
    let shape = format!("({}, {}, {})", image.height, image.width, image.channels);
    let mut header = format!("{{'descr': '<f4', 'fortran_order': False, 'shape': {shape}, }}");
    // The values must start at a multiple of 64.
    let used = MAGIC.len() + 2 + header.len() + 1;
    header.extend(std::iter::repeat_n(' ', used.next_multiple_of(64) - used));
    header.push('\n');
    let mut out = MAGIC.to_vec();
    out.extend((header.len() as u16).to_le_bytes());
    out.extend(header.as_bytes());
    out.extend(image.values.iter().flat_map(|v| v.to_le_bytes()));
    out
}

/// Reads files written by `encode`.
pub fn read(path: &Path) -> Result<Array, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let parse = || {
        let rest = bytes.strip_prefix(MAGIC)?;
        let (length, rest) = rest.split_first_chunk()?;
        let (header, values) = rest.split_at_checked(u16::from_le_bytes(*length).into())?;
        let header = str::from_utf8(header).ok()?.trim().to_string();
        let (values, _) = values.as_chunks();
        let values = values.iter().map(|v| f32::from_le_bytes(*v)).collect();
        header.contains("'<f4'").then_some(Array { header, values })
    };
    parse().ok_or_else(|| format!("{}: not a 32-bit float .npy file", path.display()))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Difference {
    pub mean_difference: f32,
    pub max_difference: f32,
    /// Index into the flattened values.
    pub max_at: usize,
}

pub fn compare(a: &Array, b: &Array) -> Result<Difference, String> {
    if a.header != b.header || a.values.len() != b.values.len() {
        return Err(format!("shapes differ: {} and {}", a.header, b.header));
    }
    let mut result = Difference {
        mean_difference: 0.0,
        max_difference: 0.0,
        max_at: 0,
    };
    let mut sum = 0.0;
    for (i, (a, b)) in a.values.iter().zip(&b.values).enumerate() {
        let difference = (a - b).abs();
        sum += f64::from(difference);
        if difference.is_nan() || difference > result.max_difference {
            result.max_difference = difference;
            result.max_at = i;
        }
    }
    result.mean_difference = (sum / a.values.len().max(1) as f64) as f32;
    Ok(result)
}
