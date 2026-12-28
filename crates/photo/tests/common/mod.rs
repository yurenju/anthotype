//! Compares what the engine makes of a file with the colors that were put into it.
// Each test file uses a part.
#![allow(dead_code)]

use anthotype_engine::{Engine, Params, Rgba8Image};
use anthotype_frame::{ImageInfo, PhotoFrame, PhotoInfo, color};
use anthotype_samples::{PATCH, PATCHES};
use pollster::block_on;

/// About the smallest difference people can see. The file and the picture both
/// round to 8 bits, which stays well below it.
const MAX_DELTA_E: f64 = 1.0;

pub fn engine(photo: &PhotoFrame, params: Params) -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load(photo.info.clone(), &photo.samples, None)).unwrap();
    engine.set_params(params).unwrap();
    engine
}

pub fn render(photo: &PhotoFrame) -> anthotype_engine::Rgba8Image {
    block_on(engine(photo, Params::default()).read_pixels()).unwrap()
}

pub fn info(photo: &PhotoFrame) -> &ImageInfo {
    let PhotoInfo::Image(info) = &photo.info else {
        panic!("it is an image");
    };
    info
}

pub fn pixel(image: &Rgba8Image, x: u32, y: u32) -> [u8; 3] {
    let i = (y * image.width + x) as usize * 4;
    image.pixels[i..i + 3].try_into().unwrap()
}

/// Checks the center of every patch. `place` maps a position in the file to one
/// in the picture.
pub fn assert_patches(
    image: &Rgba8Image,
    name: &str,
    expected: impl Fn([u8; 3]) -> [u8; 3],
    place: impl Fn(u32, u32) -> (u32, u32),
) {
    assert_columns(image, name, |rgb, _| expected(rgb), place);
}

/// The same for colors that also depend on the column of the patch.
pub fn assert_columns(
    image: &Rgba8Image,
    name: &str,
    expected: impl Fn([u8; 3], usize) -> [u8; 3],
    place: impl Fn(u32, u32) -> (u32, u32),
) {
    for (i, patch) in (0..).zip(PATCHES) {
        let center = |n: u32| n * PATCH + PATCH / 2;
        let (x, y) = place(center(i % 6), center(i / 6));
        let (actual, expected) = (pixel(image, x, y), expected(patch, i as usize % 6));
        let [a, b] = [actual, expected].map(color::srgb8_to_lab);
        let delta = color::delta_e_2000(a, b);
        assert!(
            delta < MAX_DELTA_E,
            "{name}, patch {i}: expected {expected:?}, got {actual:?}, difference {delta:.2}"
        );
    }
}
