//! Checks the look of a photo against the DNG formulas, computed here on the
//! CPU from the functions that filled the tables of the synthetic files.

use anthotype_engine::{Engine, Params, Stage};
use anthotype_frame::color::{self, Vec3};
use anthotype_samples::{HEIGHT, LOCAL_GAIN_WEIGHTS, PATCH, PATCHES, Sample, WIDTH};
use pollster::block_on;

/// Half floats keep 11 bits, and a few steps follow each other.
const TOLERANCE: f64 = 0.003;

/// The photo at one step, as linear ProPhoto RGB, by position.
fn render(sample: &Sample, stage: Stage, exposure: f64) -> impl Fn(u32, u32) -> Vec3 {
    let frame = anthotype_raw::decode(sample.to_dng()).unwrap();
    assert_eq!(frame.info.warnings, Vec::<String>::new());
    let mut engine = block_on(Engine::headless()).unwrap();
    let params = Params {
        exposure,
        ..Default::default()
    };
    engine.set_params(params).unwrap();
    let images = block_on(engine.dump_stages(frame.info, &frame.samples, None)).unwrap();
    let image = images.into_iter().find(|i| i.stage == stage).unwrap();
    move |x, y| {
        let i = (y * image.width + x) as usize * 3;
        let rec2020 = [0, 1, 2].map(|c| f64::from(image.values[i + c]));
        color::apply(&color::rec2020_to_prophoto(), rec2020)
    }
}

/// Center of a patch, and its color as linear ProPhoto RGB.
fn patches() -> impl Iterator<Item = (u32, u32, Vec3)> {
    let to_prophoto = color::multiply(&color::rec2020_to_prophoto(), &color::srgb_to_rec2020());
    (0..).zip(PATCHES).map(move |(i, srgb)| {
        let linear = srgb.map(|v| color::srgb_decode(f64::from(v) / 255.0));
        let center = |n: u32| n * PATCH + PATCH / 2;
        let prophoto = color::apply(&to_prophoto, linear);
        (center(i % 6), center(i / 6), prophoto)
    })
}

fn assert_close(actual: Vec3, expected: Vec3, name: &str) {
    let close = actual
        .iter()
        .zip(&expected)
        .all(|(a, e)| (a - e).abs() < TOLERANCE);
    assert!(close, "{name}: expected {expected:?}, got {actual:?}");
}

fn smallest(c: Vec3) -> f64 {
    c.into_iter().fold(f64::INFINITY, f64::min)
}

fn largest(c: Vec3) -> f64 {
    c.into_iter().fold(0.0, f64::max)
}

/// The curve moves the largest and smallest channel, and the third stays at
/// the same share of the way between them.
fn with_tone(c: Vec3, curve: impl Fn(f64) -> f64) -> Vec3 {
    let (low, high) = (smallest(c), largest(c));
    let share = |v: f64| {
        if high > low {
            (v - low) / (high - low)
        } else {
            0.0
        }
    };
    c.map(|v| curve(low) + (curve(high) - curve(low)) * share(v))
}

#[test]
fn tone_curve_of_the_file_keeps_hues() {
    let square = |x: f64| x * x;
    let points = (0..=64).map(|i| f64::from(i) / 64.0);
    let sample = Sample {
        tone_curve: Some(points.map(|x| [x as f32, square(x) as f32]).collect()),
        ..Default::default()
    };
    let at = render(&sample, Stage::ToneCurve, 0.0);
    for (x, y, color) in patches() {
        assert_close(at(x, y), with_tone(color, square), "patch");
    }
}

#[test]
fn files_without_a_curve_get_the_default() {
    let sample = Sample {
        tone_curve: None,
        ..Default::default()
    };
    let curve = |x: f64| x * (0.2 + 28.3 * x) / (1.0 + 3.0 * x + 24.5 * x * x);
    let at = render(&sample, Stage::ToneCurve, 0.0);
    for (x, y, color) in patches() {
        assert_close(at(x, y), with_tone(color, curve), "patch");
    }
}

/// Factor of the local gain map for a color, before any exposure.
fn gain(color: Vec3, x: f64, y: f64, baseline_exposure: f64) -> f64 {
    let [r, g, b] = color;
    let parts = [r, g, b, smallest(color), largest(color)];
    let shares = LOCAL_GAIN_WEIGHTS.map(f64::from);
    let brightness: f64 = parts.iter().zip(shares).map(|(v, share)| v * share).sum();
    // The last factor also covers the step up to white.
    let brightness = (brightness * baseline_exposure.exp2()).min(8.0 / 9.0);
    Sample::local_gain(x, y, brightness)
}

#[test]
fn local_gain_depends_on_place_and_brightness() {
    let baseline_exposure = 0.5;
    let sample = Sample {
        local_gain: true,
        baseline_exposure,
        // An odd border and a turned photo, to find mixed up positions.
        border: [3, 5],
        orientation: 6,
        ..Default::default()
    };
    // The user's exposure does not change the factor.
    for exposure in [0.0, 1.0] {
        let at = render(&sample, Stage::LocalGain, exposure);
        for (x, y, color) in patches() {
            let place = |v: u32, size: u32| (f64::from(v) + 0.5) / f64::from(size);
            let gain = gain(color, place(x, WIDTH), place(y, HEIGHT), baseline_exposure);
            let actual = at(HEIGHT - 1 - y, x);
            assert_close(actual, color.map(|v| v * gain), "patch");
        }
    }
}

fn to_hsv([r, g, b]: Vec3) -> Vec3 {
    let value = largest([r, g, b]);
    let range = value - smallest([r, g, b]);
    let degrees = if range < 1e-9 {
        0.0
    } else if value == r {
        60.0 * (g - b) / range
    } else if value == g {
        120.0 + 60.0 * (b - r) / range
    } else {
        240.0 + 60.0 * (r - g) / range
    };
    [degrees.rem_euclid(360.0), range / value, value]
}

fn from_hsv([hue, saturation, value]: Vec3) -> Vec3 {
    let sector = hue.rem_euclid(360.0) / 60.0;
    let low = value * (1.0 - saturation);
    let high = value;
    let f = sector.fract();
    let rising = low + (high - low) * f;
    let falling = high - (high - low) * f;
    match sector as u32 {
        0 => [high, rising, low],
        1 => [falling, high, low],
        2 => [low, high, rising],
        3 => [low, falling, high],
        4 => [rising, low, high],
        _ => [high, low, falling],
    }
}

fn srgb_encode(v: f64) -> f64 {
    if v <= 0.0031308 {
        v * 12.92
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

#[test]
fn look_table_changes_hue_saturation_and_value() {
    let sample = Sample {
        look_table: true,
        ..Default::default()
    };
    let at = render(&sample, Stage::LookTable, 0.0);
    for (x, y, color) in patches() {
        let [hue, saturation, value] = to_hsv(color);
        let encoded = srgb_encode(value);
        let [turn, less, scale] = Sample::look_change(saturation, encoded);
        let expected = from_hsv([
            hue + turn,
            saturation * less,
            color::srgb_decode(encoded * scale),
        ]);
        assert_close(at(x, y), expected, "patch");
    }
}

#[test]
fn a_matrix_for_the_light_of_the_shot_is_used() {
    let light = [0.4000, 0.3900];
    let sample = Sample {
        white_xy: light,
        white_balance: anthotype_samples::WhiteBalanceTag::WhiteXy,
        own_light: Some(light),
        ..Default::default()
    };
    let at = render(&sample, Stage::Rec2020, 0.0);
    for (x, y, color) in patches() {
        assert_close(at(x, y), color, "patch");
    }
}
