//! Renders synthetic RAW files and compares with the scene they were made
//! from. The generator is in crates/samples.

use anthotype_engine::{Engine, Params, Rgba8Image, Stage, StageImage, WhiteBalance};
use anthotype_frame::{RawFrame, Rect, color, temperature};
use anthotype_samples::{HEIGHT, PATCH, PATCHES, Sample, Scene, WIDTH, WhiteBalanceTag};
use pollster::block_on;

/// About the smallest difference people can see. The samples have 14 bits and
/// the output 8, so rounding alone stays well below it.
const MAX_DELTA_E: f64 = 1.0;

fn engine() -> Engine {
    block_on(Engine::headless()).unwrap()
}

fn params(exposure: f64) -> Params {
    Params {
        exposure,
        ..Default::default()
    }
}

fn decode(sample: &Sample) -> RawFrame {
    anthotype_raw::decode(sample.to_dng()).unwrap()
}

fn render(sample: &Sample, params: Params, long_edge: Option<u32>) -> Rgba8Image {
    let mut engine = engine();
    let frame = decode(sample);
    block_on(engine.load_raw(frame.info, &frame.samples, long_edge)).unwrap();
    engine.set_params(params).unwrap();
    block_on(engine.read_pixels()).unwrap()
}

fn pixel(image: &Rgba8Image, x: u32, y: u32) -> [u8; 3] {
    let i = (y * image.width + x) as usize * 4;
    image.pixels[i..i + 3].try_into().unwrap()
}

/// Checks the center of every patch. `place` maps a position in the scene to
/// one in the picture.
fn assert_patches(image: &Rgba8Image, name: &str, place: impl Fn(u32, u32) -> (u32, u32)) {
    for (i, expected) in PATCHES.iter().enumerate() {
        let i = i as u32;
        let center = |n: u32| n * PATCH + PATCH / 2;
        let (x, y) = place(center(i % 6), center(i / 6));
        let actual = pixel(image, x, y);
        let delta =
            color::delta_e_2000(color::srgb8_to_lab(actual), color::srgb8_to_lab(*expected));
        assert!(
            delta < MAX_DELTA_E,
            "{name}, patch {i}: expected {expected:?}, got {actual:?}, difference {delta:.2}"
        );
    }
}

#[test]
fn colors_are_right_for_every_bayer_pattern() {
    for cfa in ["RGGB", "BGGR", "GRBG", "GBRG"] {
        for border in [[0, 0], [3, 5]] {
            let sample = Sample {
                cfa,
                border,
                black: [256, 260, 264, 268],
                ..Default::default()
            };
            let image = render(&sample, params(0.0), None);
            assert_eq!((image.width, image.height), (WIDTH, HEIGHT));
            assert_patches(&image, &format!("{cfa} {border:?}"), |x, y| (x, y));
        }
    }
}

#[test]
fn colors_are_right_in_every_light() {
    for white_balance in [WhiteBalanceTag::WhiteXy, WhiteBalanceTag::Neutral] {
        for white_xy in [[0.4476, 0.4075], [0.4000, 0.3900], color::D50, [0.29, 0.30]] {
            let sample = Sample {
                white_balance,
                white_xy,
                ..Default::default()
            };
            let image = render(&sample, params(0.0), None);
            assert_patches(&image, &format!("light {white_xy:?}"), |x, y| (x, y));
        }
    }
}

#[test]
fn custom_white_balance_corrects_a_wrong_one() {
    let light = [0.4000, 0.3900];
    let sample = Sample {
        white_balance: WhiteBalanceTag::Missing,
        white_xy: light,
        ..Default::default()
    };
    let (temperature, tint) = temperature::from_xy(light);
    let custom = Params {
        white_balance: WhiteBalance::Custom { temperature, tint },
        ..Default::default()
    };
    let image = render(&sample, custom, None);
    assert_patches(&image, "custom", |x, y| (x, y));

    // Without it, gray looks warm.
    let [r, _, b] = pixel(&render(&sample, params(0.0), None), 72, 56);
    assert!(r > b + 20, "red {r}, blue {b}");
}

#[test]
fn baseline_exposure_adds_to_the_exposure() {
    let sample = Sample {
        baseline_exposure: 1.0,
        ..Default::default()
    };
    // Patch 20 is gray 160. One stop doubles its linear light, which is 218.
    for (exposure, expected) in [(0.0, 218_i32), (-1.0, 160)] {
        for value in pixel(&render(&sample, params(exposure), None), 40, 56) {
            assert!((i32::from(value) - expected).abs() <= 1, "{value}");
        }
    }
}

#[test]
fn lens_shading_is_removed() {
    for border in [[0, 0], [1, 1]] {
        let sample = Sample {
            gain_map: true,
            border,
            ..Default::default()
        };
        let image = render(&sample, params(0.0), None);
        assert_patches(&image, "gain map", |x, y| (x, y));
    }
}

#[test]
fn previews_keep_colors_and_shape() {
    let image = render(&Sample::default(), params(0.0), Some(60));
    assert_eq!((image.width, image.height), (60, 40));
    assert_patches(&image, "preview", |x, y| (x * 60 / WIDTH, y * 60 / WIDTH));
}

#[test]
fn every_orientation() {
    let (right, bottom) = (WIDTH - 1, HEIGHT - 1);
    // Where TIFF 6.0 puts a stored pixel for each value of the tag.
    type Place = fn(u32, u32, u32, u32) -> (u32, u32);
    let places: [Place; 8] = [
        |x, y, _, _| (x, y),
        |x, y, right, _| (right - x, y),
        |x, y, right, bottom| (right - x, bottom - y),
        |x, y, _, bottom| (x, bottom - y),
        |x, y, _, _| (y, x),
        |x, y, _, bottom| (bottom - y, x),
        |x, y, right, bottom| (bottom - y, right - x),
        |x, y, right, _| (y, right - x),
    ];
    for (orientation, place) in (1..).zip(places) {
        let sample = Sample {
            orientation,
            ..Default::default()
        };
        let image = render(&sample, params(0.0), None);
        let expected = if orientation < 5 {
            (WIDTH, HEIGHT)
        } else {
            (HEIGHT, WIDTH)
        };
        assert_eq!((image.width, image.height), expected);
        assert_patches(&image, &format!("orientation {orientation}"), |x, y| {
            place(x, y, right, bottom)
        });
    }
}

#[test]
fn blown_highlights_are_neutral() {
    for cfa in ["RGGB", "GBRG"] {
        for (white_xy, custom) in [
            (color::D65, None),
            ([0.4476, 0.4075], None),
            // The blown part stays neutral under any setting.
            (color::D65, Some(3500.0)),
        ] {
            let sample = Sample {
                scene: Scene::Overexposed,
                cfa,
                white_xy,
                ..Default::default()
            };
            // Darkened, so that the display does not clip and hide a tint.
            let mut settings = params(-2.0);
            if let Some(temperature) = custom {
                let tint = 0.0;
                settings.white_balance = WhiteBalance::Custom { temperature, tint };
            }
            let image = render(&sample, settings, None);
            // The scene reaches white a quarter of the way.
            for x in WIDTH / 4 + 2..WIDTH {
                let rgb = pixel(&image, x, HEIGHT / 2);
                let spread = rgb.iter().max().unwrap() - rgb.iter().min().unwrap();
                // One step per channel can be rounding.
                assert!(spread <= 2, "{cfa} {white_xy:?} column {x}: {rgb:?}");
                assert!(rgb[1] >= 134, "{cfa} column {x} got darker: {rgb:?}");
            }
        }
    }
    let sample = Sample {
        scene: Scene::Overexposed,
        ..Default::default()
    };
    let image = render(&sample, params(0.0), None);
    assert_eq!(pixel(&image, WIDTH - 4, 30), [255; 3]);
}

fn stage(images: &[StageImage], stage: Stage) -> &StageImage {
    images.iter().find(|image| image.stage == stage).unwrap()
}

#[test]
fn one_stop_doubles_linear_values() {
    let mut engine = engine();
    let frame = decode(&Sample::default());
    let mut exposed = |exposure| {
        engine.set_params(params(exposure)).unwrap();
        let images =
            block_on(engine.dump_stages(frame.info.clone(), &frame.samples, None)).unwrap();
        stage(&images, Stage::Exposure).values.clone()
    };
    let (normal, brighter) = (exposed(0.0), exposed(1.0));
    for (a, b) in normal.iter().zip(&brighter) {
        // Half floats have 11 bits.
        assert!(
            (b - 2.0 * a).abs() <= 0.002 * a.abs() + 1e-4,
            "{a} became {b}"
        );
    }
}

#[test]
fn stages_match_the_generator() {
    let sample = Sample {
        gain_map: true,
        ..Default::default()
    };
    let frame = decode(&sample);
    let mut engine = engine();
    let images = block_on(engine.dump_stages(frame.info, &frame.samples, None)).unwrap();
    let names: Vec<_> = images.iter().map(|image| image.stage.file_stem()).collect();
    let mut sorted = names.clone();
    sorted.sort();
    assert_eq!((names.len(), &names), (22, &sorted));

    // Neutral gray (160) at a green photosite. Green is the strongest channel
    // in daylight, so its balance is 1.
    let (x, y) = (41, 56);
    let gray = color::srgb_decode(160.0 / 255.0) as f32;
    let gain = Sample::gain(1, 41.5 / f64::from(WIDTH), 56.5 / f64::from(HEIGHT)) as f32;
    for (name, expected) in [
        (Stage::Normalize, gray / gain),
        (Stage::LensShading, gray),
        (Stage::WhiteBalance, gray),
        (Stage::Highlights, gray),
        (Stage::Demosaic, gray),
        (Stage::ColorNoise, gray),
        (Stage::Resize, gray),
        (Stage::Rec2020, gray),
        (Stage::LocalGain, gray),
        (Stage::Exposure, gray),
        (Stage::HighlightsShadows, gray),
        (Stage::LookTable, gray),
        (Stage::ToneCurve, gray),
        (Stage::Contrast, gray),
        (Stage::Saturation, gray),
        (Stage::ColorMix, gray),
        (Stage::Display, 160.0 / 255.0),
        (Stage::Curve, 160.0 / 255.0),
    ] {
        let image = stage(&images, name);
        let i = (y * image.width + x) as usize * image.channels as usize;
        for value in &image.values[i..i + image.channels as usize] {
            assert!(
                (value - expected).abs() < 0.002,
                "{name:?}: expected {expected}, got {value}"
            );
        }
    }
}

/// Goes from 0 to 1 and back every 200 pixels.
fn zigzag(v: f64) -> f64 {
    1.0 - (v.rem_euclid(200.0) / 100.0 - 1.0).abs()
}

/// Larger than one tile both ways. The slopes are straight, which every filter
/// keeps exact, and steep enough that a shift by one pixel shows.
#[test]
fn tiles_leave_no_seams() {
    let (width, height) = (2300_u32, 1200_u32);
    let mut info = decode(&Sample::default()).info;
    let whole = Rect {
        x: 0,
        y: 0,
        width,
        height,
    };
    (info.width, info.height) = (width, height);
    (info.active_area, info.crop) = (whole, whole);
    info.as_shot.neutral = [1.0; 3];
    (info.black, info.white) = ([0.0; 4], [50_000.0; 4]);
    // One pixel is a step of 0.004.
    let scene = |x: f64, y: f64| 0.1 + 0.4 * zigzag(x) + 0.4 * zigzag(y);
    let samples: Vec<u16> = (0..height)
        .flat_map(|y| (0..width).map(move |x| (scene(x.into(), y.into()) * 50_000.0) as u16))
        .collect();

    let mut engine = engine();
    for long_edge in [None, Some(920)] {
        let images = block_on(engine.dump_stages(info.clone(), &samples, long_edge)).unwrap();
        let image = stage(&images, Stage::Resize);
        let scale = f64::from(width) / f64::from(image.width);
        let center = |v: u32| (f64::from(v) + 0.5) * scale - 0.5;
        // Filters round off the corners of the zigzag and mirror at the edge.
        let straight = |v: f64| (8.0..92.0).contains(&v.rem_euclid(100.0));
        for y in (0..image.height).filter(|y| straight(center(*y))) {
            for x in (0..image.width).filter(|x| straight(center(*x))) {
                let expected = scene(center(x), center(y)) as f32;
                let i = (y * image.width + x) as usize * 3;
                for value in &image.values[i..i + 3] {
                    // Three textures of half floats can lose 0.0005 each.
                    assert!(
                        (value - expected).abs() < 0.0015,
                        "{long_edge:?} at {x}, {y}: expected {expected}, got {value}"
                    );
                }
            }
        }
    }
}
