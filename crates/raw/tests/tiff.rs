//! TIFF files that are made here, so all colors are known.

use anthotype_frame::ErrorCode;
use anthotype_raw::tiff_preview;
use image::codecs::png::PngDecoder;
use image::{DynamicImage, ImageDecoder, RgbImage};
use std::io::Cursor;

const RED: [u16; 3] = [0xffff, 0, 0];
const GREEN: [u16; 3] = [0, 0xffff, 0];

/// 16 bits, uncompressed. The left half is red and the right half green.
fn tiff(width: u32, height: u32, orientation: u16, profile: &[u8]) -> Vec<u8> {
    let pixels: Vec<u8> = (0..width * height)
        .flat_map(|i| if i % width < width / 2 { RED } else { GREEN })
        .flat_map(u16::to_le_bytes)
        .collect();
    let bits_at = 8;
    let profile_at = bits_at + 6;
    let pixels_at = profile_at + profile.len() as u32;
    let entries: [(u16, u16, u32, u32); 10] = [
        (256, 4, 1, width),
        (257, 4, 1, height),
        (258, 3, 3, bits_at),
        (259, 3, 1, 1),
        (262, 3, 1, 2),
        (273, 4, 1, pixels_at),
        (274, 3, 1, orientation.into()),
        (277, 3, 1, 3),
        (279, 4, 1, pixels.len() as u32),
        (34675, 7, profile.len() as u32, profile_at),
    ];
    let mut file = b"II\x2a\0".to_vec();
    file.extend((pixels_at + pixels.len() as u32).to_le_bytes());
    file.extend([16u16; 3].iter().flat_map(|bits| bits.to_le_bytes()));
    file.extend(profile);
    file.extend(&pixels);
    file.extend((entries.len() as u16).to_le_bytes());
    for (tag, kind, count, value) in entries {
        file.extend(tag.to_le_bytes());
        file.extend(kind.to_le_bytes());
        file.extend(count.to_le_bytes());
        file.extend(value.to_le_bytes());
    }
    file.extend([0; 4]);
    file
}

fn read(png: &[u8]) -> (RgbImage, Option<Vec<u8>>) {
    let mut decoder = PngDecoder::new(Cursor::new(png)).unwrap();
    let profile = decoder.icc_profile().unwrap();
    let picture = DynamicImage::from_decoder(decoder).unwrap().into_rgb8();
    (picture, profile)
}

#[test]
fn a_tiff_becomes_a_small_picture_with_its_profile() {
    let profile = b"a color profile, which is only passed on";
    let preview = tiff_preview(&tiff(300, 200, 1, profile), 30).unwrap();
    assert_eq!((preview.width, preview.height), (300, 200));
    let (picture, kept) = read(&preview.png);
    assert_eq!(picture.dimensions(), (30, 20));
    assert_eq!(picture.get_pixel(2, 10).0, [255, 0, 0]);
    assert_eq!(picture.get_pixel(27, 10).0, [0, 255, 0]);
    assert_eq!(kept.as_deref(), Some(&profile[..]));
}

#[test]
fn a_turned_tiff_stands_upright() {
    // 6: the left side of the stored picture is the top of the shown one.
    let preview = tiff_preview(&tiff(60, 40, 6, b"p"), 2560).unwrap();
    assert_eq!((preview.width, preview.height), (40, 60));
    let (picture, _) = read(&preview.png);
    assert_eq!(picture.dimensions(), (40, 60));
    assert_eq!(picture.get_pixel(20, 5).0, [255, 0, 0]);
    assert_eq!(picture.get_pixel(20, 55).0, [0, 255, 0]);
}

#[test]
fn a_damaged_tiff_is_an_error() {
    let file = tiff(60, 40, 1, b"p");
    let end = file.len() - 130;
    let error = tiff_preview(&file[..end], 2560).err().unwrap();
    assert_eq!(error.code, ErrorCode::RawCorrupt);
    let error = tiff_preview(b"not a picture", 2560).err().unwrap();
    assert_eq!(error.code, ErrorCode::RawCorrupt);
}
