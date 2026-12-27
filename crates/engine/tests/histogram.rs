//! Counts the patches of the synthetic photo, whose colors are known.

use anthotype_engine::{Curves, Engine, HISTOGRAM_BINS, Histogram, Params, Tones};
use anthotype_frame::Rect;
use anthotype_samples::{PATCHES, Sample};
use pollster::block_on;

fn engine() -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    let frame = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
    block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
    engine
}

fn histogram(engine: &mut Engine) -> Histogram {
    engine.start_histogram().unwrap();
    loop {
        if let Some(histogram) = engine.take_histogram().unwrap() {
            return histogram;
        }
    }
}

/// Share of the patches in each bin, for one value per patch.
fn expected(values: impl Iterator<Item = f64>) -> [f64; HISTOGRAM_BINS] {
    let mut bins = [0.0; HISTOGRAM_BINS];
    for value in values {
        bins[(value * HISTOGRAM_BINS as f64 / 256.0) as usize] += 1.0 / PATCHES.len() as f64;
    }
    bins
}

/// Demosaicing blurs the edges of the patches, and a value next to the border
/// of a bin may round into the other one. So this compares how much is at or
/// below each bin, and allows the neighbor.
fn assert_similar(actual: &[u32], expected: &[f64], name: &str) {
    let total: u32 = actual.iter().sum();
    let up_to = |bin: usize| f64::from(actual[..=bin].iter().sum::<u32>()) / f64::from(total);
    let target = |bin: usize| expected[..=bin].iter().sum::<f64>();
    for bin in 1..HISTOGRAM_BINS - 1 {
        let (low, high) = (target(bin - 1) - 0.1, target(bin + 1) + 0.1);
        let actual = up_to(bin);
        assert!(
            (low..=high).contains(&actual),
            "{name}, bin {bin}: expected {low} to {high}, got {actual}"
        );
    }
}

#[test]
fn counts_the_colors_of_the_picture() {
    let mut engine = engine();
    let histogram = histogram(&mut engine);
    for channel in 0..3 {
        let values = PATCHES.iter().map(|patch| f64::from(patch[channel]));
        assert_similar(&histogram.display[channel], &expected(values), "display");
    }
}

/// Brightness of display values, from Rec.709.
fn luma([r, g, b]: [u8; 3]) -> f64 {
    0.2126 * f64::from(r) + 0.7152 * f64::from(g) + 0.0722 * f64::from(b)
}

fn with_curves(change: impl Fn(&mut Curves)) -> Params {
    let mut params = Params::default();
    change(&mut params.curve);
    params
}

const INVERTED: [[f64; 2]; 2] = [[0.0, 1.0], [1.0, 0.0]];

#[test]
fn both_sides_of_the_curves_are_counted() {
    let mut engine = engine();
    let params = with_curves(|curve| {
        curve.all = INVERTED.into();
        curve.red = INVERTED.into();
    });
    engine.set_params(params).unwrap();
    let Histogram {
        display,
        curve_input,
    } = histogram(&mut engine);
    assert_similar(
        &curve_input.all,
        &expected(PATCHES.into_iter().map(luma)),
        "all",
    );
    for channel in 0..3 {
        let value = |patch: [u8; 3]| f64::from(patch[channel]);
        let inverted = expected(PATCHES.into_iter().map(|patch| 255.0 - value(patch)));
        // After the curve for all, and before the one for the channel.
        assert_similar(&curve_input.channels[channel], &inverted, "input");
        if channel == 0 {
            let twice = expected(PATCHES.into_iter().map(value));
            assert_similar(&display[channel], &twice, "red");
        } else {
            assert_similar(&display[channel], &inverted, "display");
        }
    }
}

#[test]
fn a_place_has_the_tones_that_the_curves_get() {
    let mut engine = engine();
    let mut pick = |params: Params, column: usize, row: usize| {
        engine.set_params(params).unwrap();
        let center = |i: usize, count: f64| (i as f64 + 0.5) / count;
        engine
            .start_pick(center(column, 6.0), center(row, 4.0))
            .unwrap();
        loop {
            if let Some(tones) = engine.take_pick().unwrap() {
                return tones;
            }
        }
    };
    for (column, row) in [(0, 0), (5, 0), (2, 1), (3, 2), (4, 3)] {
        let patch = PATCHES[row * 6 + column];
        for is_inverted in [false, true] {
            let params = with_curves(|curve| {
                if is_inverted {
                    curve.all = INVERTED.into();
                }
                // Comes later, so it makes no difference.
                curve.green = INVERTED.into();
            });
            let Tones { all, channels } = pick(params, column, row);
            let after = |v: f64| if is_inverted { 1.0 - v } else { v };
            let expected = patch.map(|v| after(f64::from(v) / 255.0));
            for (actual, expected) in channels.into_iter().zip(expected) {
                // One step of the display.
                assert!(
                    (f64::from(actual) - expected).abs() < 0.004,
                    "{patch:?}: {actual}"
                );
            }
            assert!(
                (f64::from(all) - luma(patch) / 255.0).abs() < 0.004,
                "{patch:?}: {all}"
            );
        }
    }
}

/// The histogram and a pick draw less than the whole picture. What is around a
/// pixel must still be the same.
#[test]
fn edits_that_look_around_are_the_same_as_in_the_picture() {
    // Four times the synthetic photo, so that the histogram leaves pixels out.
    let mut info = anthotype_raw::decode(Sample::default().to_dng())
        .unwrap()
        .info;
    let (width, height) = (768, 512);
    let whole = Rect {
        x: 0,
        y: 0,
        width,
        height,
    };
    (info.width, info.height) = (width, height);
    (info.active_area, info.crop) = (whole, whole);
    (info.black, info.white) = ([0.0; 4], [60_000.0; 4]);
    info.as_shot.neutral = [1.0; 3];
    let samples: Vec<u16> = (0..width * height)
        .map(|i| {
            let (x, y) = (f64::from(i % width), f64::from(i / width));
            let stops = 0.4 * (x / 5.0).sin() + 0.8 * (y / 12.0).sin() + x / 400.0 - 4.0;
            (60_000.0 * stops.exp2()) as u16
        })
        .collect();
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load_raw(info, &samples, None)).unwrap();
    let render = |engine: &mut Engine| block_on(engine.read_pixels()).unwrap().pixels;
    let before = render(&mut engine);
    let params = Params {
        texture: 100.0,
        clarity: 100.0,
        dehaze: 100.0,
        ..Default::default()
    };
    engine.set_params(params).unwrap();
    let pixels = render(&mut engine);

    let mut bins = [0.0; HISTOGRAM_BINS];
    for pixel in pixels.as_chunks::<4>().0 {
        bins[usize::from(pixel[0]) * HISTOGRAM_BINS / 256] += 4.0 / pixels.len() as f64;
    }
    assert_similar(&histogram(&mut engine).display[0], &bins, "red");

    let mut largest_change: f64 = 0.0;
    for (x, y) in [(100, 40), (333, 217), (508, 300), (700, 471)] {
        // Mean of the 8 x 8 pixels that a pick looks at.
        let mean = |pixels: &[u8]| {
            let square = (y - 4..y + 4).flat_map(|y| (x - 4..x + 4).map(move |x| (y, x)));
            let sum: f64 = square
                .map(|(y, x)| f64::from(pixels[(y * width as usize + x) * 4 + 1]))
                .sum();
            sum / 64.0 / 255.0
        };
        engine
            .start_pick(x as f64 / f64::from(width), y as f64 / f64::from(height))
            .unwrap();
        let picked = loop {
            if let Some(tones) = engine.take_pick().unwrap() {
                break f64::from(tones.channels[1]);
            }
        };
        let expected = mean(&pixels);
        // One step of the display.
        assert!(
            (picked - expected).abs() < 0.004,
            "{x}, {y}: {picked} and {expected}"
        );
        largest_change = largest_change.max((mean(&before) - expected).abs());
    }
    // Otherwise this would also pass without the edits.
    assert!(largest_change > 0.02, "{largest_change}");
}

#[test]
fn nothing_is_there_before_it_was_started() {
    assert_eq!(engine().take_histogram().unwrap(), None);
}
