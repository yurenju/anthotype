//! An ICC profile that says the numbers are sRGB. Without one, some programs
//! guess, and show other colors on screens with more of them.

/// Primaries, adapted to the D50 white that profiles use (IEC 61966-2-1).
const RED: [f64; 3] = [0.436_07, 0.222_49, 0.013_92];
const GREEN: [f64; 3] = [0.385_15, 0.716_87, 0.097_08];
const BLUE: [f64; 3] = [0.143_07, 0.060_61, 0.714_10];
const WHITE: [f64; 3] = [0.9642, 1.0, 0.8249];
/// Gamma, a, b, c and d: `(a x + b) ^ gamma` from d on, and `c x` below.
const CURVE: [f64; 5] = [2.4, 1.0 / 1.055, 0.055 / 1.055, 1.0 / 12.92, 0.04045];

const HEADER: usize = 128;

fn fixed(values: &[f64]) -> Vec<u8> {
    let encode = |v: &f64| ((v * 65536.0).round() as i32).to_be_bytes();
    values.iter().flat_map(encode).collect()
}

fn xyz(values: [f64; 3]) -> Vec<u8> {
    [b"XYZ \0\0\0\0".to_vec(), fixed(&values)].concat()
}

/// One text in English.
fn text(text: &str) -> Vec<u8> {
    let utf16: Vec<u8> = text.encode_utf16().flat_map(u16::to_be_bytes).collect();
    let number = |v: usize| (v as u32).to_be_bytes();
    [
        &b"mluc\0\0\0\0"[..],
        &number(1),
        &number(12),
        b"enUS",
        &number(utf16.len()),
        &number(28),
        &utf16,
    ]
    .concat()
}

/// A display profile, version 4.3 of the ICC specification.
pub(crate) fn icc_profile() -> Vec<u8> {
    // Type 3 is the kind of curve above.
    let curve = [b"para\0\0\0\0\0\x03\0\0".to_vec(), fixed(&CURVE)].concat();
    let tags = [
        (b"desc", text("sRGB")),
        (b"cprt", text("CC0")),
        (b"wtpt", xyz(WHITE)),
        (b"rXYZ", xyz(RED)),
        (b"gXYZ", xyz(GREEN)),
        (b"bXYZ", xyz(BLUE)),
        (b"rTRC", curve.clone()),
        (b"gTRC", curve.clone()),
        (b"bTRC", curve),
    ];
    let number = |v: usize| (v as u32).to_be_bytes();
    let mut table = number(tags.len()).to_vec();
    let mut data: Vec<u8> = Vec::new();
    let data_start = HEADER + 4 + 12 * tags.len();
    for (name, content) in tags {
        table.extend_from_slice(name);
        table.extend(number(data_start + data.len()));
        table.extend(number(content.len()));
        data.extend(content);
        data.resize(data.len().next_multiple_of(4), 0);
    }

    let mut header = [0; HEADER];
    let mut set = |at: usize, bytes: &[u8]| header[at..at + bytes.len()].copy_from_slice(bytes);
    set(0, &number(data_start + data.len()));
    set(8, &[4, 0x30]);
    set(12, b"mntrRGB XYZ ");
    // The day the format of this file was settled.
    for (i, part) in [2026_u16, 12, 28].into_iter().enumerate() {
        set(24 + 2 * i, &part.to_be_bytes());
    }
    set(36, b"acsp");
    set(68, &fixed(&WHITE));
    [header.to_vec(), table, data].concat()
}

#[cfg(test)]
mod tests {
    use super::*;
    use moxcms::{ColorProfile, Layout, TransformOptions};

    #[test]
    fn other_programs_read_it_as_srgb() {
        let ours = ColorProfile::new_from_slice(&icc_profile()).unwrap();
        let srgb = ColorProfile::new_srgb();
        let options = TransformOptions::default();
        let transform = ours
            .create_transform_8bit(Layout::Rgb, &srgb, Layout::Rgb, options)
            .unwrap();
        let steps = [0, 1, 8, 30, 90, 160, 220, 255];
        let colors: Vec<u8> = steps
            .iter()
            .flat_map(|r| steps.map(|g| steps.map(|b| [*r, g, b])))
            .flatten()
            .flatten()
            .collect();
        let mut out = vec![0; colors.len()];
        transform.transform(&colors, &mut out).unwrap();
        for (before, after) in colors.iter().zip(&out) {
            // Tables inside of the program round.
            assert!(before.abs_diff(*after) <= 1, "{before} became {after}");
        }
    }
}
