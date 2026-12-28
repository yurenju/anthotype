//! Adds a known noise to a clean scene. What comes out has to be closer to the
//! clean scene, which is therefore the expected result.

use anthotype_engine::{Engine, FullSize, Stage, StageImage};
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{GainMap, RawInfo, Rect};
use anthotype_samples::Sample;
use pollster::block_on;

const BLACK: f64 = 500.0;
const WHITE: f64 = 16_000.0;
/// Variance of a sample from 0 to 1, about that of a small sensor at ISO 3200.
const SHOT: f64 = 0.002;
const READ: f64 = 0.000_01;

/// Random numbers that are the same in every run.
struct Random(u64);

impl Random {
    fn uniform(&mut self) -> f64 {
        // SplitMix64.
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        (z ^ (z >> 31)) as f64 / u64::MAX as f64
    }

    /// Normally distributed, with a variance of 1.
    fn normal(&mut self) -> f64 {
        let radius = (-2.0 * self.uniform().max(1e-300).ln()).sqrt();
        radius * (std::f64::consts::TAU * self.uniform()).cos()
    }
}

fn info(width: u32, height: u32) -> RawInfo {
    let sample = Sample::default().to_dng();
    let mut info = anthotype_raw::decode(sample).unwrap().info;
    let whole = Rect {
        x: 0,
        y: 0,
        width,
        height,
    };
    (info.width, info.height) = (width, height);
    (info.active_area, info.crop) = (whole, whole);
    (info.black, info.white) = ([BLACK as f32; 4], [WHITE as f32; 4]);
    info
}

/// The lens passes less light the further to the right and to the bottom, down
/// to a quarter.
fn gain_map() -> GainMap {
    GainMap {
        columns: 2,
        rows: 2,
        origin: [0.0; 2],
        spacing: [1.0; 2],
        gains: vec![[1.0; 4], [2.5; 4], [2.5; 4], [4.0; 4]],
    }
}

/// What the sensor sees of a scene in balanced camera color. `noise` multiplies
/// the standard deviation.
fn samples(info: &RawInfo, noise: f64, scene: impl Fn(u32, u32) -> Vec3) -> Vec<u16> {
    let mut random = Random(1);
    let mut out = Vec::new();
    for y in 0..info.height {
        for x in 0..info.width {
            // RGGB.
            let channel = (x % 2 + y % 2) as usize;
            let mut value = scene(x, y)[channel] * info.as_shot.neutral[channel];
            if info.gain_map.is_some() {
                // The same as `gain_map` between its points.
                let at = |p: u32, size: u32| (f64::from(p) + 0.5) / f64::from(size);
                value /= 1.0 + 1.5 * (at(x, info.width) + at(y, info.height));
            }
            let deviation = noise * (SHOT * value + READ).sqrt();
            let value = value + deviation * random.normal();
            out.push(
                (BLACK + value * (WHITE - BLACK))
                    .round()
                    .clamp(0.0, 65_535.0) as u16,
            );
        }
    }
    out
}

/// The photo with and without its color noise.
struct Result {
    before: StageImage,
    after: StageImage,
    brightness: Vec3,
}

impl Result {
    fn new(info: &RawInfo, samples: &[u16]) -> Self {
        let mut engine = block_on(Engine::headless()).unwrap();
        let images = block_on(engine.dump_stages(info.clone(), samples, None)).unwrap();
        let [mut before, mut after] = [None, None];
        for image in images {
            match image.stage {
                Stage::Demosaic => before = Some(image),
                Stage::ColorNoise => after = Some(image),
                _ => {}
            }
        }
        let as_shot = &info.as_shot;
        let to_rec2020 = info
            .color
            .balanced_to_rec2020(as_shot.white_xy, as_shot.neutral)
            .unwrap();
        let shares = color::rec2020_luminance();
        Self {
            before: before.unwrap(),
            after: after.unwrap(),
            brightness: [0, 1, 2].map(|c| (0..3).map(|i| shares[i] * to_rec2020[i][c]).sum()),
        }
    }

    fn brightness(&self, v: Vec3) -> f64 {
        (0..3).map(|c| self.brightness[c] * v[c]).sum()
    }

    /// What is left of a color without its brightness.
    fn color(&self, v: Vec3) -> Vec3 {
        v.map(|channel| channel - self.brightness(v))
    }
}

fn pixel(image: &StageImage, x: u32, y: u32) -> Vec3 {
    let i = (y * image.width + x) as usize * 3;
    [0, 1, 2].map(|c| f64::from(image.values[i + c]))
}

fn mean(values: impl Iterator<Item = Vec3>) -> Vec3 {
    let (mut sum, mut count) = ([0.0; 3], 0.0);
    for value in values {
        sum = [0, 1, 2].map(|c| sum[c] + value[c]);
        count += 1.0;
    }
    sum.map(|v| v / count)
}

fn distance(a: Vec3, b: Vec3) -> f64 {
    (0..3).map(|c| (a[c] - b[c]).powi(2)).sum::<f64>().sqrt()
}

const PATCH: u32 = 160;
const COLORS: [Vec3; 6] = [
    // Dark and gray, as in a photo of the night.
    [0.01, 0.01, 0.01],
    [0.05, 0.05, 0.05],
    // As bright as the last one.
    [0.12, 0.03, 0.04],
    [0.03, 0.055, 0.09],
    [0.3, 0.3, 0.3],
    [0.4, 0.28, 0.2],
];

fn patches(x: u32, y: u32) -> Vec3 {
    COLORS[(y / PATCH * 3 + x / PATCH) as usize]
}

#[test]
fn color_noise_goes_and_brightness_stays() {
    check_colors(&info(3 * PATCH, 2 * PATCH));
}

/// Correcting the lens shading makes the noise stronger in the corners.
#[test]
fn color_noise_goes_from_shaded_corners() {
    let mut info = info(3 * PATCH, 2 * PATCH);
    info.gain_map = Some(gain_map());
    check_colors(&info);
}

fn check_colors(info: &RawInfo) {
    let result = Result::new(info, &samples(info, 1.0, patches));
    for (i, clean) in COLORS.into_iter().enumerate() {
        let (left, top) = (i as u32 % 3 * PATCH, i as u32 / 3 * PATCH);
        let error = |image: &StageImage| {
            let mut sum = 0.0;
            for y in top + 4..top + PATCH - 4 {
                for x in left + 4..left + PATCH - 4 {
                    let actual = result.color(pixel(image, x, y));
                    sum += distance(actual, result.color(clean)).powi(2);
                }
            }
            (sum / f64::from((PATCH - 8) * (PATCH - 8))).sqrt()
        };
        let (before, after) = (error(&result.before), error(&result.after));
        // Colored specks of a third are no stronger than the grain of the
        // brightness, which stays and hides them.
        assert!(after < before / 3.0, "{clean:?}: {before} became {after}");
    }
    for y in 0..info.height {
        for x in 0..info.width {
            let [before, after] =
                [&result.before, &result.after].map(|image| result.brightness(pixel(image, x, y)));
            // Half floats have 11 bits.
            assert!(
                (after - before).abs() < 0.002 * before.abs() + 1e-4,
                "at {x}, {y}: {before} became {after}"
            );
        }
    }
}

#[test]
fn colors_do_not_bleed_into_each_other() {
    let info = info(3 * PATCH, 2 * PATCH);
    let result = Result::new(&info, &samples(&info, 1.0, patches));
    // Along both sides of all edges between two patches, `away` pixels from it.
    // `turned` ones run from left to right.
    for (turned, across, along) in [(false, 3, 2), (true, 2, 3)] {
        let at = |a: u32, b: u32| if turned { (b, a) } else { (a, b) };
        for (edge, row) in (1..across).flat_map(|e| (0..along).map(move |r| (e * PATCH, r))) {
            let line = row * PATCH + 8..(row + 1) * PATCH - 8;
            for away in [0, 1, 2, 3, 4, 8, 10] {
                for (a, other) in [(edge + away, edge - 1), (edge - 1 - away, edge)] {
                    let (x, y) = at(a, line.start);
                    let clean = result.color(patches(x, y));
                    let (x, y) = at(other, line.start);
                    let next = result.color(patches(x, y));
                    let error = |image: &StageImage| {
                        let pixels = line.clone().map(|b| at(a, b));
                        let mean = mean(pixels.map(|(x, y)| pixel(image, x, y)));
                        distance(result.color(mean), clean)
                    };
                    let (before, after) = (error(&result.before), error(&result.after));
                    // Demosaicing already mixes both colors at the edge. Within
                    // 5 pixels, up to a quarter more stays below what a JPEG
                    // does, which keeps one color for 2 x 2 pixels and blurs
                    // it. Further away, 5% is less than an 8 bit step here.
                    let share = if away < 5 { 0.25 } else { 0.05 };
                    // What is left of the noise wanders along a line. As in
                    // `check_colors`, that is up to a third.
                    let light = patches(x, y);
                    let variance = [0, 1, 2].map(|c| {
                        let neutral = info.as_shot.neutral[c];
                        (SHOT * light[c] * neutral + READ) / neutral.powi(2)
                    });
                    let grain = (variance.iter().sum::<f64>()).sqrt() / 3.0;
                    let limit = before + share * distance(clean, next) + grain;
                    assert!(
                        after < limit,
                        "{away} from the edge at {edge}, turned: {turned}, row {row}: \
                         {before} became {after}, the limit is {limit}"
                    );
                }
            }
        }
    }
}

#[test]
fn small_lights_keep_their_color() {
    let info = info(200, 120);
    let light = [0.03, 0.06, 0.5];
    let is_light = |x: u32, y: u32| (x % 50).abs_diff(25) <= 2 && (y % 40).abs_diff(20) <= 2;
    let scene = |x, y| if is_light(x, y) { light } else { [0.02; 3] };
    let result = Result::new(&info, &samples(&info, 1.0, scene));
    for top in [20, 60, 100] {
        for left in [25, 75, 125, 175] {
            // The core, which demosaicing leaves alone.
            let core = (top - 1..=top + 1).flat_map(|y| (left - 1..=left + 1).map(move |x| (x, y)));
            let of = |image: &StageImage| {
                result.color(mean(core.clone().map(|(x, y)| pixel(image, x, y))))
            };
            let (before, after) = (of(&result.before), of(&result.after));
            let change = distance(before, after) / distance(before, [0.0; 3]);
            // A tenth less saturation is hard to see in a light of 5 pixels.
            assert!(
                change < 0.1,
                "at {left}, {top}: {before:?} became {after:?}"
            );
        }
    }
}

/// Has fine details, and even places that show there is no noise.
#[test]
fn a_clean_photo_hardly_changes() {
    let info = info(3 * PATCH, 2 * PATCH);
    let striped = |x: u32, y: u32| {
        let is_dark = y % PATCH < PATCH / 2 && (x / 3 + y / 5).is_multiple_of(2);
        let light = if is_dark { 0.7 } else { 1.0 };
        patches(x, y).map(|v| v * light)
    };
    let result = Result::new(&info, &samples(&info, 0.0, striped));
    for (before, after) in result.before.values.iter().zip(&result.after.values) {
        // A step of an 8 bit picture is 1% of the light in bright places and
        // more in dark ones. Half floats have 11 bits.
        let limit = 0.01 * before.abs() + 1e-4;
        assert!((before - after).abs() < limit, "{before} became {after}");
    }
}

/// Another crop puts the edges of the tiles somewhere else.
#[test]
fn removing_color_noise_leaves_no_seams() {
    let (width, height) = (1500, 1100);
    let mut info = info(width, height);
    info.gain_map = Some(gain_map());
    let scene = |x: u32, y: u32| COLORS[((x / 37 + y / 53) % 6) as usize];
    let samples = samples(&info, 1.0, scene);
    let whole = Result::new(&info, &samples).after;
    info.crop = Rect {
        x: 301,
        y: 45,
        width: width - 301,
        height: height - 45,
    };
    let part = Result::new(&info, &samples).after;
    for y in 0..part.height {
        for x in 0..part.width {
            let expected = pixel(&whole, x + info.crop.x, y + info.crop.y);
            let actual = pixel(&part, x, y);
            assert_eq!(actual, expected, "at {x}, {y}");
        }
    }
}

/// Removing the noise looks further than the photo is wide.
#[test]
fn a_tiny_photo_works() {
    let info = info(24, 16);
    let result = Result::new(&info, &samples(&info, 1.0, |_, _| COLORS[4]));
    let of = |image: &StageImage| {
        let pixels = (0..16).flat_map(|y| (0..24).map(move |x| (x, y)));
        mean(pixels.map(|(x, y)| pixel(image, x, y)))
    };
    let (before, after) = (of(&result.before), of(&result.after));
    // The average of so many pixels has a hundredth of noise.
    assert!(
        distance(before, after) < 0.01 * before[1],
        "{before:?} became {after:?}"
    );
}

/// An export is computed in parts, from all pixels of the photo. Its noise has
/// to be the same as when the whole photo is computed at once.
#[test]
fn an_export_has_as_little_noise() {
    let mut info = info(1500, 700);
    info.gain_map = Some(gain_map());
    let samples = samples(&info, 1.0, |x, y| COLORS[((x / 37 + y / 53) % 6) as usize]);
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load_raw(info, &samples, None)).unwrap();
    let whole = block_on(engine.read_pixels()).unwrap();
    let parts = block_on(engine.read_whole_full_size(&samples, FullSize::default())).unwrap();
    assert_eq!((parts.width, parts.height), (whole.width, whole.height));
    assert!(parts.pixels == whole.pixels);
}
