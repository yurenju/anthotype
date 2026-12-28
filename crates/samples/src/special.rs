//! Files for single tests: animations, gradients, and TIFF with a sensor inside.

use crate::dng::{self, Value};
use crate::picture::{Ink, Picture, Profile};
use crate::{HEIGHT, WIDTH};
use std::io::Write;

/// The checksum of PNG, over the name and the data of a chunk.
pub fn crc(bytes: &[u8]) -> u32 {
    let mut crc = flate2::Crc::new();
    crc.update(bytes);
    crc.sum()
}

/// A part of a PNG.
pub fn png_chunk(name: [u8; 4], data: &[u8]) -> Vec<u8> {
    let length = (data.len() as u32).to_be_bytes();
    let content = [&name, data].concat();
    let crc = crc(&content).to_be_bytes();
    [&length[..], &content, &crc].concat()
}

/// A PNG with this header. The rows start with the number of their filter.
pub fn png_of(header: &[u8], rows: &[u8]) -> Vec<u8> {
    let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), Default::default());
    encoder.write_all(rows).expect("memory has no errors");
    let rows = encoder.finish().expect("memory has no errors");
    [
        b"\x89PNG\r\n\x1a\n".to_vec(),
        png_chunk(*b"IHDR", header),
        png_chunk(*b"IDAT", &rows),
        png_chunk(*b"IEND", &[]),
    ]
    .concat()
}

/// Red, green and blue with 16 bits, row by row.
pub fn deep_png([width, height]: [u32; 2], samples: &[u16]) -> Vec<u8> {
    let mut file = Vec::new();
    let mut encoder = png::Encoder::new(&mut file, width, height);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_depth(png::BitDepth::Sixteen);
    let mut writer = encoder.write_header().expect("memory has no errors");
    let bytes: Vec<u8> = samples.iter().flat_map(|v| v.to_be_bytes()).collect();
    writer.write_image_data(&bytes).expect("the size is right");
    writer.finish().expect("memory has no errors");
    file
}

pub fn deep_tiff([width, height]: [u32; 2], samples: &[u16]) -> Vec<u8> {
    let tags = vec![
        (256, Value::Long(vec![width])),
        (257, Value::Long(vec![height])),
        (258, Value::Short(vec![16; 3])),
        (259, Value::Short(vec![1])),
        (262, Value::Short(vec![2])),
        (277, Value::Short(vec![3])),
        (278, Value::Long(vec![height])),
    ];
    dng::write(dng::MAGIC, tags, samples)
}

/// `PATCHES`, and then the same in gray.
pub fn animated_png() -> Vec<u8> {
    let pixels = |ink| {
        let picture = Picture {
            ink,
            ..Default::default()
        };
        picture.packed(u16::to_be_bytes)
    };
    let mut file = Vec::new();
    let mut encoder = png::Encoder::new(&mut file, WIDTH, HEIGHT);
    encoder.set_color(png::ColorType::Rgb);
    encoder.set_animated(2, 0).expect("two are allowed");
    let mut writer = encoder.write_header().expect("memory has no errors");
    let gray = pixels(Ink::Gray).iter().flat_map(|v| [*v; 3]).collect();
    for frame in [pixels(Ink::Rgb), gray] {
        writer.write_image_data(&frame).expect("the size is right");
    }
    writer.finish().expect("memory has no errors");
    file
}

/// `PATCHES` with losses, made once by Pillow 13 with `quality=100, method=6`,
/// because the encoder for tests only writes without. With `flags`, it gets the
/// header that names other parts, which are not there.
pub fn lossy_webp(flags: Option<u8>) -> Vec<u8> {
    let file = include_bytes!("patches.webp");
    let Some(flags) = flags else {
        return file.to_vec();
    };
    let size = |v: u32| (v - 1).to_le_bytes();
    let [w, h] = [size(WIDTH), size(HEIGHT)];
    let header = [flags, 0, 0, 0, w[0], w[1], w[2], h[0], h[1], h[2]];
    let length = file.len() as u32 - 8 + 18;
    [
        b"RIFF",
        &length.to_le_bytes()[..],
        b"WEBPVP8X",
        &(header.len() as u32).to_le_bytes(),
        &header,
        &file[12..],
    ]
    .concat()
}

/// `PATCHES`, and then the same with other colors.
pub fn animated_webp() -> Vec<u8> {
    let chunk = |name: &[u8; 4], data: &[u8]| {
        let length = (data.len() as u32).to_le_bytes();
        let padding = &[0][..data.len() % 2];
        [name, &length[..], data, padding].concat()
    };
    let size = |v: u32| (v - 1).to_le_bytes()[..3].to_vec();
    let frame = |profile| {
        let picture = Picture {
            profile,
            ..Default::default()
        };
        // Without the profile itself, its colors are other ones.
        let numbers = picture.packed(u16::to_be_bytes);
        let mut file = Vec::new();
        image_webp::WebPEncoder::new(&mut file)
            .encode(&numbers, WIDTH, HEIGHT, image_webp::ColorType::Rgb8)
            .expect("the size is right");
        // The picture comes right after the header.
        let picture = file[12..].to_vec();
        let place = [[0; 6].to_vec(), size(WIDTH), size(HEIGHT)].concat();
        // For 100 milliseconds, without mixing it with the one before.
        chunk(b"ANMF", &[place, vec![100, 0, 0, 2], picture].concat())
    };
    let header = [vec![0b10, 0, 0, 0], size(WIDTH), size(HEIGHT)].concat();
    let body = [
        b"WEBP".to_vec(),
        chunk(b"VP8X", &header),
        chunk(b"ANIM", &[0; 6]),
        frame(None),
        frame(Some(Profile::Gamma)),
    ]
    .concat();
    chunk(b"RIFF", &body)
}

/// A TIFF that starts with a picture of this kind (tag 254) and has a second
/// directory inside, with colors of a kind that only sensors have. There are no
/// samples in that one.
pub fn tiff_with_sensor(kind: u32, colors: u16) -> Vec<u8> {
    let inner = vec![
        (256, Value::Long(vec![WIDTH])),
        (257, Value::Long(vec![HEIGHT])),
        (262, Value::Short(vec![colors])),
    ];
    let tags = vec![
        (254, Value::Long(vec![kind])),
        (256, Value::Long(vec![1])),
        (257, Value::Long(vec![1])),
        (258, Value::Short(vec![16; 3])),
        (259, Value::Short(vec![1])),
        (262, Value::Short(vec![2])),
        (271, Value::Ascii("NIKON CORPORATION")),
        (272, Value::Ascii("NIKON D750")),
        (277, Value::Short(vec![3])),
        (278, Value::Long(vec![1])),
        (330, Value::Directory(inner)),
    ];
    dng::write(dng::MAGIC, tags, &[0; 3])
}
