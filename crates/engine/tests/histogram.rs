//! Counts the patches of the synthetic photo, whose colors are known.

use anthotype_engine::{Curves, Engine, HISTOGRAM_BINS, Histogram, Params, Tones};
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

#[test]
fn nothing_is_there_before_it_was_started() {
    assert_eq!(engine().take_histogram().unwrap(), None);
}
