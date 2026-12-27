//! Crops, turns and flips of scenes whose contents are known, so that the
//! place of everything follows from a formula.

use anthotype_engine::{
    Crop, Engine, Frame, Framing, Histogram, Params, Rgba8Image, Stage, StageImage, WhiteBalance,
};
use anthotype_frame::color::{self, srgb8_to_lab};
use anthotype_frame::{ErrorCode, RawInfo, Rect};
use anthotype_samples::{HEIGHT, PATCH, PATCHES, Sample, WIDTH};
use pollster::block_on;

/// About the smallest difference people can see.
const MAX_DELTA_E: f64 = 1.0;

fn load(sample: &Sample) -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    let frame = anthotype_raw::decode(sample.to_dng()).unwrap();
    block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
    engine
}

fn cropped(crop: Crop) -> Params {
    Params {
        crop: Some(crop),
        ..Default::default()
    }
}

fn render(engine: &mut Engine, params: Params) -> Rgba8Image {
    engine.set_params(params).unwrap();
    block_on(engine.read_pixels()).unwrap()
}

fn pixel(image: &Rgba8Image, x: u32, y: u32) -> [u8; 3] {
    let i = (y * image.width + x) as usize * 4;
    image.pixels[i..i + 3].try_into().unwrap()
}

const fn frame(x: f64, y: f64, width: f64, height: f64) -> Frame {
    Frame {
        x,
        y,
        width,
        height,
    }
}

type Point = (f64, f64);

/// Where TIFF 6.0 puts a stored place, in a photo of this size, for each value
/// of the tag.
fn orient(orientation: u16, (x, y): Point, (w, h): Point) -> Point {
    match orientation {
        1 => (x, y),
        2 => (w - x, y),
        3 => (w - x, h - y),
        4 => (x, h - y),
        5 => (y, x),
        6 => (h - y, x),
        7 => (h - y, w - x),
        8 => (y, w - x),
        _ => unreachable!(),
    }
}

/// Where a place of the scene is in the picture, and the size of the picture.
fn place(orientation: u16, crop: &Crop, at: Point) -> (Point, Point) {
    let stored = (f64::from(WIDTH), f64::from(HEIGHT));
    let mut size = stored;
    let mut at = orient(orientation, at, stored);
    if orientation >= 5 {
        size = (size.1, size.0);
    }
    if crop.flip {
        at.0 = size.0 - at.0;
    }
    for _ in 0..crop.turns {
        // Clockwise: what was at the top is on the right.
        at = (size.1 - at.1, at.0);
        size = (size.1, size.0);
    }
    let (dx, dy) = (at.0 - crop.frame.x * size.0, at.1 - crop.frame.y * size.1);
    // Clockwise on a screen, where y goes down.
    let (sin, cos) = crop.angle.to_radians().sin_cos();
    let picture = (crop.frame.width * size.0, crop.frame.height * size.1);
    let turned = (dx * cos - dy * sin, dx * sin + dy * cos);
    let place = (turned.0 + picture.0 / 2.0, turned.1 + picture.1 / 2.0);
    (place, picture)
}

#[test]
fn everything_is_where_the_formula_puts_it() {
    for orientation in 1..=8 {
        let sample = Sample {
            orientation,
            ..Default::default()
        };
        let mut engine = load(&sample);
        for i in 0..32 {
            let crop = Crop {
                flip: i & 1 == 1,
                turns: i >> 1 & 3,
                angle: [0.0, 0.0, 12.0, -31.0][usize::from(i >> 3)],
                // Off the middle, to notice a wrong sign.
                frame: match i >> 3 {
                    0 => frame(0.5, 0.5, 1.0, 1.0),
                    1 => frame(0.375, 0.5625, 0.75, 0.625),
                    _ => frame(0.52, 0.47, 0.55, 0.5),
                },
                ..Default::default()
            };
            let image = render(&mut engine, cropped(crop.clone()));
            let mut found = 0;
            for (i, expected) in (0..).zip(PATCHES) {
                let center = |n: u32| f64::from(n * PATCH + PATCH / 2);
                let ((x, y), size) = place(orientation, &crop, (center(i % 6), center(i / 6)));
                let rounded = (size.0.round() as u32, size.1.round() as u32);
                assert_eq!((image.width, image.height), rounded, "{crop:?}");
                if x < 1.0 || y < 1.0 || x > size.0 - 1.0 || y > size.1 - 1.0 {
                    continue;
                }
                found += 1;
                let actual = pixel(&image, x as u32, y as u32);
                let delta = color::delta_e_2000(srgb8_to_lab(actual), srgb8_to_lab(expected));
                assert!(
                    delta < MAX_DELTA_E,
                    "orientation {orientation}, {crop:?}, patch {i} at {x:.1}, {y:.1}: \
                     expected {expected:?}, got {actual:?}"
                );
            }
            assert!(found >= 4, "{crop:?} has only {found} patches");
        }
    }
}

#[test]
fn stages_are_cropped_too() {
    let frame_data = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
    let mut engine = block_on(Engine::headless()).unwrap();
    // Patch 20, which is gray 160.
    let crop = Crop {
        frame: frame(2.5 / 6.0, 3.5 / 4.0, 1.0 / 6.0, 1.0 / 4.0),
        ..Default::default()
    };
    engine.set_params(cropped(crop)).unwrap();
    let images = block_on(engine.dump_stages(frame_data.info, &frame_data.samples, None)).unwrap();
    for image in images {
        // Those before work on the sensor.
        if image.stage.file_stem() < Stage::Rec2020.file_stem() {
            continue;
        }
        let name = image.stage.file_stem();
        assert_eq!((image.width, image.height), (PATCH, PATCH), "{name}");
        let middle = ((PATCH / 2 * PATCH + PATCH / 2) * 3) as usize;
        let expected = if matches!(image.stage, Stage::Display | Stage::Curve) {
            160.0 / 255.0
        } else {
            color::srgb_decode(160.0 / 255.0) as f32
        };
        let actual = image.values[middle];
        assert!((actual - expected).abs() < 0.002, "{name}: {actual}");
    }
}

/// A gray scene, without anything of a camera that changes it.
fn scene(width: u32, height: u32, scene: impl Fn(f64, f64) -> f64) -> (RawInfo, Vec<u16>) {
    let mut info = anthotype_raw::decode(Sample::default().to_dng())
        .unwrap()
        .info;
    let whole = Rect {
        x: 0,
        y: 0,
        width,
        height,
    };
    (info.width, info.height) = (width, height);
    (info.active_area, info.crop) = (whole, whole);
    info.as_shot.neutral = [1.0; 3];
    (info.black, info.white) = ([0.0; 4], [60_000.0; 4]);
    let samples = (0..width * height)
        .map(|i| {
            let center = |n: u32| f64::from(n) + 0.5;
            (scene(center(i % width), center(i / width)) * 60_000.0) as u16
        })
        .collect();
    (info, samples)
}

/// Light areas next to dark ones, with fine structure, about two steps of the
/// eye apart from pixel to pixel.
fn landscape(x: f64, y: f64) -> f64 {
    let stops = 0.4 * (x / 5.0).sin() + 0.8 * (y / 12.0).sin() + x / 150.0 - 4.0;
    stops.exp2()
}

/// Everything that looks at what is around a pixel.
fn wide_edits() -> Params {
    Params {
        highlights: -100.0,
        shadows: 100.0,
        texture: 60.0,
        clarity: 100.0,
        dehaze: 80.0,
        ..Default::default()
    }
}

#[test]
fn a_crop_changes_no_color_in_it() {
    let (info, samples) = scene(480, 320, landscape);
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load_raw(info, &samples, None)).unwrap();
    let whole = render(&mut engine, wide_edits());

    // Without an angle, these are the same pixels.
    let crop = Crop {
        frame: frame(0.625, 0.375, 0.25, 0.5),
        ..Default::default()
    };
    let image = render(
        &mut engine,
        Params {
            crop: Some(crop),
            ..wide_edits()
        },
    );
    assert_eq!((image.width, image.height), (120, 160));
    for y in 0..image.height {
        for x in 0..image.width {
            assert_eq!(pixel(&image, x, y), pixel(&whole, 240 + x, 40 + y));
        }
    }

    // With one, they are between the pixels of the whole picture.
    let crop = Crop {
        angle: 7.0,
        frame: frame(0.55, 0.45, 0.6, 0.6),
        ..Default::default()
    };
    let image = render(
        &mut engine,
        Params {
            crop: Some(crop),
            ..wide_edits()
        },
    );
    let (sin, cos) = 7_f64.to_radians().sin_cos();
    let mut worst: f64 = 0.0;
    for y in 0..image.height {
        for x in 0..image.width {
            let dx = f64::from(x) + 0.5 - f64::from(image.width) / 2.0;
            let dy = f64::from(y) + 0.5 - f64::from(image.height) / 2.0;
            let at = [
                0.55 * 480.0 + dx * cos + dy * sin - 0.5,
                0.45 * 320.0 - dx * sin + dy * cos - 0.5,
            ];
            let [left, top] = at.map(|v| v.floor() as u32);
            let [fx, fy] = at.map(|v| v - v.floor());
            let value = |x, y| f64::from(pixel(&whole, x, y)[1]);
            let row = |y| value(left, y) * (1.0 - fx) + value(left + 1, y) * fx;
            let expected = row(top) * (1.0 - fy) + row(top + 1) * fy;
            worst = worst.max((f64::from(pixel(&image, x, y)[1]) - expected).abs());
        }
    }
    // Of 255. The straight lines of this formula cut the tops of the structure
    // by about 1, and both pictures are rounded.
    assert!(worst < 4.0, "{worst}");
}

#[test]
fn the_edge_of_a_blown_area_is_between_its_sides() {
    // The white balance leaves out what is blown, so it differs at both sides.
    let (info, samples) = scene(48, 32, |x, _| if x < 24.0 { 1.0 } else { 0.2 });
    let mut engine = block_on(Engine::headless()).unwrap();
    let mut row = |crop: Option<Crop>| -> Vec<[f64; 3]> {
        engine
            .set_params(Params {
                white_balance: WhiteBalance::Custom {
                    temperature: 3000.0,
                    tint: 0.0,
                },
                crop,
                ..Default::default()
            })
            .unwrap();
        let stages = block_on(engine.dump_stages(info.clone(), &samples, None)).unwrap();
        let image = stages.iter().find(|image| image.stage == Stage::Rec2020);
        let image = image.unwrap();
        let start = (image.height / 2 * image.width) as usize;
        (start..start + image.width as usize)
            .map(|i| [0, 1, 2].map(|c| f64::from(image.values[i * 3 + c])))
            .collect()
    };
    let whole = row(None);
    // Half a pixel to the right, at an angle that moves nothing.
    let between = row(Some(Crop {
        angle: 1e-6,
        frame: frame(24.5 / 48.0, 0.5, 0.5, 0.5),
        ..Default::default()
    }));
    let step = |i: usize| (whole[i][1] - whole[i + 1][1]).abs();
    let edge = (13..34)
        .max_by(|&a, &b| step(a).total_cmp(&step(b)))
        .unwrap();
    assert!(step(edge) > 0.2, "{whole:?}");
    for c in 0..3 {
        // Catmull-Rom, half-way between the second and the third.
        let expected =
            (9.0 * (whole[edge][c] + whole[edge + 1][c]) - whole[edge - 1][c] - whole[edge + 2][c])
                / 16.0;
        let actual = between[edge - 12][c];
        // Half floats, and positions in the shader with about 7 digits.
        assert!(
            (actual - expected).abs() < 0.003,
            "channel {c}: {actual} instead of {expected}"
        );
    }
}

/// The nearest pixel would be up to half a pixel off, which looks like stairs
/// on a slanted line. The mean of the neighbors would take away contrast.
#[test]
fn turned_lines_are_smooth_and_sharp() {
    // Stripes that are 6 pixels apart, at an angle to the pixels.
    let wave = |x: f64, y: f64| {
        let along = x * 20_f64.to_radians().cos() + y * 20_f64.to_radians().sin();
        (along * std::f64::consts::TAU / 6.0).sin()
    };
    // Three times as large, so that demosaicing does not change them.
    let (info, samples) = scene(1440, 960, |x, y| 0.4 + 0.2 * wave(x / 3.0, y / 3.0));
    let mut engine = block_on(Engine::headless()).unwrap();
    // The first linear stage, to compare without the curve of the display.
    let mut stage = |crop: Option<Crop>| {
        engine
            .set_params(Params {
                crop,
                ..Default::default()
            })
            .unwrap();
        let images = block_on(engine.dump_stages(info.clone(), &samples, Some(480))).unwrap();
        images
            .into_iter()
            .find(|image| image.stage == Stage::Rec2020)
            .unwrap()
    };
    // Contrast that is left of the stripes, and the error of what is left, as
    // a share of them.
    let measure = |image: &StageImage, expected: &dyn Fn(f64, f64) -> f64| {
        let border = 8;
        let pairs = (border..image.height - border).flat_map(|y| {
            (border..image.width - border).map(move |x| {
                let value = image.values[(y * image.width + x) as usize * 3 + 1];
                let from_middle = |n: u32, size: u32| f64::from(n) + 0.5 - f64::from(size) / 2.0;
                let (dx, dy) = (from_middle(x, image.width), from_middle(y, image.height));
                ((f64::from(value) - 0.4) / 0.2, expected(dx, dy))
            })
        });
        let (mut products, mut squares, mut own) = (0.0, 0.0, 0.0);
        for (value, expected) in pairs {
            products += value * expected;
            squares += expected * expected;
            own += value * value;
        }
        let kept: f64 = products / squares;
        (kept, (own / squares - kept * kept).max(0.0).sqrt())
    };
    // Making the photo smaller already changes them a bit.
    let (before, error_before) = measure(&stage(None), &|dx, dy| wave(240.0 + dx, 160.0 + dy));
    assert!(
        before > 0.9 && error_before < 0.02,
        "{before}, {error_before}"
    );

    for angle in [3.0, -20.0, 44.0] {
        let crop = Crop {
            angle,
            frame: frame(0.5, 0.5, 0.45, 0.45),
            ..Default::default()
        };
        let (sin, cos) = angle.to_radians().sin_cos();
        let (kept, error) = measure(&stage(Some(crop)), &|dx, dy| {
            wave(240.0 + dx * cos + dy * sin, 160.0 - dx * sin + dy * cos)
        });
        // Taking the nearest pixel gives an error of 0.28, and a mean of the four
        // neighbors keeps 0.91 of the contrast.
        assert!(error < error_before + 0.03, "{angle}: error {error}");
        let share = kept / before;
        assert!((0.97..1.03).contains(&share), "{angle}: contrast {share}");
    }
}

fn histogram(engine: &mut Engine) -> Histogram {
    engine.start_histogram().unwrap();
    loop {
        if let Some(histogram) = engine.take_histogram().unwrap() {
            return histogram;
        }
    }
}

#[test]
fn the_histogram_and_picks_see_only_the_crop() {
    let mut engine = load(&Sample::default());
    // Inside of patch 21, which is gray 122, and turned within it.
    let crop = Crop {
        angle: 20.0,
        frame: frame(3.5 / 6.0, 3.5 / 4.0, 0.6 / 6.0, 0.6 / 4.0),
        ..Default::default()
    };
    engine.set_params(cropped(crop)).unwrap();
    let all = histogram(&mut engine).curve_input.all;
    let total: u32 = all.iter().sum();
    // 122 of 256 is in bin 30 of 64.
    assert_eq!(all[30], total);

    // The two patches on the left of the second row. Picks count from there.
    let crop = Crop {
        frame: frame(1.0 / 6.0, 1.5 / 4.0, 2.0 / 6.0, 1.0 / 4.0),
        ..Default::default()
    };
    engine.set_params(cropped(crop)).unwrap();
    for (x, patch) in [(0.25, PATCHES[6]), (0.75, PATCHES[7])] {
        engine.start_pick(x, 0.5).unwrap();
        let tones = loop {
            if let Some(tones) = engine.take_pick().unwrap() {
                break tones;
            }
        };
        for (actual, expected) in tones.channels.into_iter().zip(patch) {
            // One step of the display.
            let difference = f64::from(actual) - f64::from(expected) / 255.0;
            assert!(difference.abs() < 0.004, "{patch:?}: {actual}");
        }
    }
}

#[test]
fn a_whole_crop_changes_nothing() {
    let mut engine = load(&Sample::default());
    let before = render(&mut engine, Params::default());
    let after = render(&mut engine, cropped(Crop::default()));
    assert_eq!((before.width, before.height), (after.width, after.height));
    assert!(before.pixels == after.pixels);
}

#[test]
fn sizes_with_and_without_the_frame() {
    let mut engine = load(&Sample::default());
    let crop = Crop {
        turns: 1,
        angle: 5.0,
        frame: frame(0.5, 0.5, 0.5, 0.25),
        ..Default::default()
    };
    engine.set_params(cropped(crop)).unwrap();
    assert_eq!(engine.output_size(Framing::Crop).unwrap(), (32, 24));
    assert_eq!(engine.output_size(Framing::Whole).unwrap(), (HEIGHT, WIDTH));
}

#[test]
fn a_frame_has_to_be_inside_of_the_photo() {
    let mut engine = load(&Sample::default());
    let crop = |angle, x, width| Crop {
        angle,
        frame: frame(x, 0.5, width, width),
        ..Default::default()
    };
    // Turned by 10 degrees, a frame like the photo fits up to this size.
    let (sin, cos) = 10_f64.to_radians().sin_cos();
    let largest = 1.0 / (cos + 1.5 * sin);
    for (crop, fits) in [
        (crop(0.0, 0.5, 1.0), true),
        // Such as from adding shares.
        (crop(0.0, 0.5, 1.000_01), true),
        (crop(0.0, 0.5, 1.01), false),
        (crop(0.0, 0.76, 0.5), false),
        (crop(10.0, 0.5, largest), true),
        (crop(10.0, 0.5, largest + 0.01), false),
        (crop(-10.0, 0.55, largest), true),
        (crop(-10.0, 0.57, largest), false),
    ] {
        let result = engine.set_params(cropped(crop.clone()));
        assert_eq!(result.is_ok(), fits, "{crop:?}");
        if let Err(error) = result {
            assert_eq!(error.code, ErrorCode::ParamsInvalid);
            assert!(error.message.contains("crop.frame"), "{}", error.message);
        }
    }
    // Parameters can come before the photo.
    let mut engine = block_on(Engine::headless()).unwrap();
    engine.set_params(cropped(crop(10.0, 0.5, 1.0))).unwrap();
    let frame = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
    block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
    let error = block_on(engine.read_pixels()).err().unwrap();
    assert!(error.message.contains("crop.frame"), "{}", error.message);
}
