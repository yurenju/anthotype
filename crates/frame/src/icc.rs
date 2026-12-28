//! Writes color profiles for files with red, green and blue.

use crate::photo::Transfer;

/// Red, green and blue as XYZ, adapted to the D50 white that profiles use.
pub type Primaries = [[f64; 3]; 3];

/// IEC 61966-2-1.
pub const SRGB: Primaries = [
    [0.436_07, 0.222_49, 0.013_92],
    [0.385_15, 0.716_87, 0.097_08],
    [0.143_07, 0.060_61, 0.714_10],
];
/// As in the profile that Apple publishes.
pub const DISPLAY_P3: Primaries = [
    [0.515_12, 0.241_20, -0.001_05],
    [0.291_98, 0.692_25, 0.041_89],
    [0.157_10, 0.066_57, 0.784_07],
];
const WHITE: [f64; 3] = [0.9642, 1.0, 0.8249];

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

fn curve(transfer: &Transfer) -> Vec<u8> {
    match transfer {
        // Type 4 has all of the numbers, in this order.
        Transfer::Formula {
            gamma,
            a,
            b,
            c,
            d,
            e,
            f,
        } => [
            b"para\0\0\0\0\0\x04\0\0".to_vec(),
            fixed(&[*gamma, *a, *b, *c, *d, *e, *f]),
        ]
        .concat(),
        Transfer::Table { values } => {
            let count = (values.len() as u32).to_be_bytes();
            let values = values.iter().flat_map(|v| v.to_be_bytes());
            let mut curve = [&b"curv\0\0\0\0"[..], &count].concat();
            curve.extend(values);
            curve
        }
    }
}

/// A display profile, version 4.3 of the ICC specification.
pub fn profile(name: &str, primaries: &Primaries, transfer: &Transfer) -> Vec<u8> {
    let curve = curve(transfer);
    let [red, green, blue] = *primaries;
    let tags = [
        (b"desc", text(name)),
        (b"cprt", text("CC0")),
        (b"wtpt", xyz(WHITE)),
        (b"rXYZ", xyz(red)),
        (b"gXYZ", xyz(green)),
        (b"bXYZ", xyz(blue)),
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
