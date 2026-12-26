//! A minimal writer for uncompressed little-endian DNG files.

pub enum Value {
    Byte(Vec<u8>),
    Ascii(&'static str),
    Short(Vec<u16>),
    Long(Vec<u32>),
    Rational(Vec<f64>),
    SRational(Vec<f64>),
    Undefined(Vec<u8>),
    Float(Vec<f32>),
}

/// Fine enough that rounding stays far below the test tolerances.
const DENOMINATOR: i32 = 1_000_000;

impl Value {
    /// TIFF type number, count and bytes.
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
            Self::Float(v) => (
                11,
                v.len(),
                v.iter().flat_map(|v| v.to_le_bytes()).collect(),
            ),
        }
    }
}

/// Writes one IFD with these tags, then the samples as a single strip.
pub fn write(mut tags: Vec<(u16, Value)>, samples: &[u16]) -> Vec<u8> {
    const STRIP_OFFSETS: u16 = 273;
    const STRIP_BYTE_COUNTS: u16 = 279;
    let sample_bytes: Vec<u8> = samples.iter().flat_map(|v| v.to_le_bytes()).collect();
    tags.push((STRIP_OFFSETS, Value::Long(vec![0])));
    tags.push((
        STRIP_BYTE_COUNTS,
        Value::Long(vec![sample_bytes.len() as u32]),
    ));
    tags.sort_by_key(|(tag, _)| *tag);

    let header = 8;
    let directory = 2 + tags.len() * 12 + 4;
    let encoded: Vec<_> = tags.iter().map(|(tag, v)| (*tag, v.encode())).collect();
    let outside = |bytes: &[u8]| {
        let len = if bytes.len() > 4 { bytes.len() } else { 0 };
        len.next_multiple_of(2)
    };
    let extra: usize = encoded.iter().map(|(_, (_, _, b))| outside(b)).sum();
    let strip = (header + directory + extra) as u32;

    let mut file = b"II\x2a\0\x08\0\0\0".to_vec();
    file.extend((encoded.len() as u16).to_le_bytes());
    let mut values = Vec::new();
    for (tag, (kind, count, bytes)) in encoded {
        file.extend(tag.to_le_bytes());
        file.extend(kind.to_le_bytes());
        file.extend((count as u32).to_le_bytes());
        let mut field = if tag == STRIP_OFFSETS {
            strip.to_le_bytes().to_vec()
        } else if bytes.len() > 4 {
            let offset = (header + directory + values.len()) as u32;
            values.extend(&bytes);
            values.resize(values.len().next_multiple_of(2), 0);
            offset.to_le_bytes().to_vec()
        } else {
            bytes
        };
        field.resize(4, 0);
        file.extend(field);
    }
    file.extend([0; 4]);
    file.extend(values);
    file.extend(sample_bytes);
    file
}
