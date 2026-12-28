//! Exports synthetic photos and opens the files with another decoder.

use anthotype_engine::{Crop, Engine, Frame, Params, Rgba8Image};
use anthotype_export::Export;
use anthotype_frame::{ErrorCode, Shot};
use anthotype_samples::{HEIGHT, PRIVATE, Sample, WIDTH, orf};
use image::ImageDecoder;
use image::codecs::jpeg::JpegDecoder;
use pollster::block_on;
use std::io::Cursor;

fn load(sample: &Sample, params: Params) -> (Engine, Vec<u16>) {
    let frame = anthotype_raw::decode(sample.to_dng()).unwrap();
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
    engine.set_params(params).unwrap();
    (engine, frame.samples)
}

fn export(engine: &mut Engine, samples: Vec<u16>, long_edge: Option<u32>) -> Vec<u8> {
    let export = Export::new(engine, samples, long_edge, &Shot::default());
    finish(engine, export.unwrap())
}

fn finish(engine: &mut Engine, mut export: Export) -> Vec<u8> {
    assert_eq!(export.progress(), 0.0);
    let mut file = Vec::new();
    while let Some(bytes) = block_on(export.next(engine)).unwrap() {
        file.extend(bytes);
    }
    assert_eq!(export.progress(), 1.0);
    file
}

fn decode(file: &[u8]) -> image::RgbImage {
    image::load_from_memory(file).unwrap().to_rgb8()
}

/// The largest mean difference of any 8 x 8 block. JPEG changes single pixels at
/// the edges between two colors, but not the mean of a block.
fn worst_block(file: &image::RgbImage, picture: &Rgba8Image) -> f64 {
    assert_eq!(file.dimensions(), (picture.width, picture.height));
    let mut worst: f64 = 0.0;
    for top in (0..picture.height - 7).step_by(8) {
        for left in (0..picture.width - 7).step_by(8) {
            for c in 0..3 {
                let mut sum = 0;
                for y in top..top + 8 {
                    for x in left..left + 8 {
                        let i = (y * picture.width + x) as usize * 4;
                        let actual = i32::from(file.get_pixel(x, y)[c]);
                        sum += actual - i32::from(picture.pixels[i + c]);
                    }
                }
                worst = worst.max(f64::from(sum.abs()) / 64.0);
            }
        }
    }
    worst
}

#[test]
fn the_file_is_the_picture_that_is_edited() {
    let crop = Crop {
        turns: 1,
        angle: 4.0,
        frame: Frame {
            x: 0.5,
            y: 0.5,
            width: 0.7,
            height: 0.7,
        },
        ..Default::default()
    };
    for (orientation, crop) in [(1, None), (6, None), (3, Some(crop))] {
        let sample = Sample {
            orientation,
            ..Default::default()
        };
        let params = Params {
            exposure: 0.4,
            contrast: 30.0,
            crop,
            ..Default::default()
        };
        let (mut engine, samples) = load(&sample, params);
        let picture = block_on(engine.read_pixels()).unwrap();
        let file = decode(&export(&mut engine, samples, None));
        // Colors are rounded once more, and quality 90 keeps means to about 1.
        let worst = worst_block(&file, &picture);
        assert!(worst < 2.0, "orientation {orientation}: {worst}");
    }
}

#[test]
fn a_smaller_size() {
    let (mut engine, samples) = load(&Sample::default(), Params::default());
    let file = decode(&export(&mut engine, samples.clone(), Some(48)));
    assert_eq!(file.dimensions(), (48, 32));
    // Never larger than the photo.
    let file = decode(&export(&mut engine, samples, Some(2048)));
    assert_eq!(file.dimensions(), (WIDTH, HEIGHT));
}

#[test]
fn it_says_that_the_colors_are_srgb() {
    let (mut engine, samples) = load(&Sample::default(), Params::default());
    let file = export(&mut engine, samples, None);
    let mut decoder = JpegDecoder::new(Cursor::new(file)).unwrap();
    let profile = decoder.icc_profile().unwrap().unwrap();
    assert_eq!(&profile[36..40], b"acsp");
}

#[test]
fn the_place_is_only_there_when_it_was_asked_for() {
    let sample = Sample {
        orientation: 6,
        shot: true,
        ..Default::default()
    };
    for original in [sample.to_dng(), orf()] {
        let frame = anthotype_raw::decode(original).unwrap();
        let mut engine = block_on(Engine::headless()).unwrap();
        block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
        let mut write = |shot: &Shot| {
            let export = Export::new(&engine, frame.samples.clone(), None, shot).unwrap();
            finish(&mut engine, export)
        };
        let without = Shot {
            place: None,
            ..frame.shot.clone()
        };
        let files = [write(&without), write(&frame.shot)];
        for (file, has_place) in files.iter().zip([false, true]) {
            let exif = exif::Reader::new()
                .read_from_container(&mut Cursor::new(file))
                .unwrap();
            let gps = exif
                .fields()
                .filter(|f| f.tag.context() == exif::Context::Gps);
            assert_eq!(gps.count() > 0, has_place);
            let field = |tag| exif.get_field(tag, exif::In::PRIMARY).unwrap();
            let time = field(exif::Tag::DateTimeOriginal)
                .display_value()
                .to_string();
            assert_eq!(time, "2026-06-18 08:47:35");
            assert_eq!(field(exif::Tag::Orientation).value.get_uint(0), Some(1));
            let private = file.windows(PRIVATE.len()).any(|w| w == PRIVATE.as_bytes());
            assert!(!private);
            decode(file);
        }
        // Seconds of the latitude, 12.34, in the byte order of the file.
        let seconds = 12_340_000_u32.to_le_bytes();
        let has_seconds = |file: &[u8]| file.windows(4).any(|w| w == seconds);
        assert_eq!(
            files.each_ref().map(|file| has_seconds(file)),
            [false, true]
        );
    }
}

#[test]
fn a_failure_leaves_the_photo_usable() {
    let (mut engine, samples) = load(&Sample::default(), Params::default());
    let mut broken = Export::new(&engine, samples[1..].to_vec(), None, &Shot::default()).unwrap();
    let error = block_on(broken.next(&mut engine)).unwrap_err();
    assert_eq!(error.code, ErrorCode::RawCorrupt);
    drop(broken);
    assert_eq!(decode(&export(&mut engine, samples, None)).width(), WIDTH);

    let engine = block_on(Engine::headless()).unwrap();
    let error = Export::new(&engine, Vec::new(), None, &Shot::default())
        .err()
        .unwrap();
    assert_eq!(error.code, ErrorCode::NoImage);
}
