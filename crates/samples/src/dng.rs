//! A minimal writer for uncompressed little-endian files like DNG.

pub enum Value {
    Byte(Vec<u8>),
    Ascii(&'static str),
    Short(Vec<u16>),
    Long(Vec<u32>),
    Rational(Vec<f64>),
    SRational(Vec<f64>),
    Undefined(Vec<u8>),
    Float(Vec<f32>),
    /// Another directory, which the entry points to.
    Directory(Vec<(u16, Value)>),
}

/// Of TIFF and DNG.
pub const MAGIC: [u8; 2] = [42, 0];

/// Fine enough that rounding stays far below the test tolerances.
const DENOMINATOR: i32 = 1_000_000;

impl Value {
    /// TIFF type number, count and bytes. A directory has none of its own.
    fn encode(&self) -> (u16, usize, Vec<u8>) {
        let rationals = |values: &[f64]| {
            values
                .iter()
                .flat_map(|v| [(v * f64::from(DENOMINATOR)).round() as i32, DENOMINATOR])
                .flat_map(i32::to_le_bytes)
                .collect()
        };
        match self {
            Self::Byte(v) => (1, v.len(), v.clone()),
            Self::Ascii(v) => (2, v.len() + 1, [v.as_bytes(), b"\0"].concat()),
            Self::Short(v) => (3, v.len(), v.iter().flat_map(|v| v.to_le_bytes()).collect()),
            Self::Long(v) => (4, v.len(), v.iter().flat_map(|v| v.to_le_bytes()).collect()),
            Self::Rational(v) => (5, v.len(), rationals(v)),
            Self::SRational(v) => (10, v.len(), rationals(v)),
            Self::Undefined(v) => (7, v.len(), v.clone()),
            Self::Directory(_) => (4, 1, vec![0; 4]),
            Self::Float(v) => (
                11,
                v.len(),
                v.iter().flat_map(|v| v.to_le_bytes()).collect(),
            ),
        }
    }
}

/// Writes one IFD with these tags, then the samples as a single strip. `magic`
/// comes after the byte order, and tells some makers' files apart.
pub fn write(magic: [u8; 2], mut tags: Vec<(u16, Value)>, samples: &[u16]) -> Vec<u8> {
    const STRIP_OFFSETS: u16 = 273;
    const STRIP_BYTE_COUNTS: u16 = 279;
    const HEADER: usize = 8;
    let sample_bytes: Vec<u8> = samples.iter().flat_map(|v| v.to_le_bytes()).collect();
    let mut tags_at = |strip: usize| {
        tags.retain(|(tag, _)| !matches!(*tag, STRIP_OFFSETS | STRIP_BYTE_COUNTS));
        tags.push((STRIP_OFFSETS, Value::Long(vec![strip as u32])));
        let count = sample_bytes.len() as u32;
        tags.push((STRIP_BYTE_COUNTS, Value::Long(vec![count])));
        tags.sort_by_key(|(tag, _)| *tag);
        directory(&tags, HEADER)
    };
    // Its size does not depend on where the strip is.
    let size = tags_at(0).len();
    let mut file = [&b"II"[..], &magic, &(HEADER as u32).to_le_bytes()].concat();
    file.extend(tags_at(HEADER + size));
    file.extend(sample_bytes);
    file
}

/// An IFD at this position in the file, with everything it points to.
pub fn directory(tags: &[(u16, Value)], start: usize) -> Vec<u8> {
    let mut entries = (tags.len() as u16).to_le_bytes().to_vec();
    let mut values = Vec::new();
    let values_start = start + 2 + tags.len() * 12 + 4;
    for (tag, value) in tags {
        let (kind, count, mut bytes) = value.encode();
        entries.extend(tag.to_le_bytes());
        entries.extend(kind.to_le_bytes());
        entries.extend((count as u32).to_le_bytes());
        let at = values_start + values.len();
        let is_directory = if let Value::Directory(tags) = value {
            bytes = directory(tags, at);
            true
        } else {
            false
        };
        if is_directory || bytes.len() > 4 {
            values.extend(&bytes);
            values.resize(values.len().next_multiple_of(2), 0);
            bytes = (at as u32).to_le_bytes().to_vec();
        }
        bytes.resize(4, 0);
        entries.extend(bytes);
    }
    entries.extend([0; 4]);
    [entries, values].concat()
}
