//! Counts the patches of the synthetic photo, whose colors are known.

use anthotype_engine::{Engine, HISTOGRAM_BINS, Histogram};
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

#[test]
fn nothing_is_there_before_it_was_started() {
    assert_eq!(engine().take_histogram().unwrap(), None);
}
