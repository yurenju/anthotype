//! Every adjustment against its formula, and what it does to places next to
//! each other.

use anthotype_engine::{Curves, Engine, Params, Rgba8Image, Stage};
use anthotype_frame::Rect;
use anthotype_frame::color::{self, Vec3};
use anthotype_samples::{PATCH, PATCHES, Sample};
use pollster::block_on;

/// About the smallest difference people can see.
const MAX_DELTA_E: f64 = 1.0;

fn sample_engine() -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    let frame = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
    block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
    engine
}

fn render(engine: &mut Engine, params: Params) -> Rgba8Image {
    engine.set_params(params).unwrap();
    block_on(engine.read_pixels()).unwrap()
}

/// The centers of the patches.
fn patches(engine: &mut Engine, params: Params) -> Vec<[u8; 3]> {
    let image = render(engine, params);
    (0..PATCHES.len() as u32)
        .map(|i| {
            let center = |n: u32| n * PATCH + PATCH / 2;
            let i = (center(i / 6) * image.width + center(i % 6)) as usize * 4;
            image.pixels[i..i + 3].try_into().unwrap()
        })
        .collect()
}

fn encode(linear: f64) -> f64 {
    let v = linear.clamp(0.0, 1.0);
    if v <= 0.003_130_8 {
        12.92 * v
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    }
}

/// Compares every patch with a formula from linear Rec.2020 to the same.
fn assert_formula(engine: &mut Engine, name: &str, params: Params, formula: impl Fn(Vec3) -> Vec3) {
    for (actual, patch) in patches(engine, params).iter().zip(PATCHES) {
        let linear = patch.map(|v| color::srgb_decode(f64::from(v) / 255.0));
        let edited = formula(color::apply(&color::srgb_to_rec2020(), linear));
        let expected = color::apply(&color::rec2020_to_srgb(), edited)
            .map(|v| (encode(v) * 255.0).round() as u8);
        let delta =
            color::delta_e_2000(color::srgb8_to_lab(*actual), color::srgb8_to_lab(expected));
        assert!(
            delta < MAX_DELTA_E,
            "{name}, patch {patch:?}: expected {expected:?}, got {actual:?}, difference {delta:.2}"
        );
    }
}

fn luminance([r, g, b]: Vec3) -> f64 {
    // ITU-R BT.2020.
    0.2627 * r + 0.6780 * g + 0.0593 * b
}

fn smoothstep(from: f64, to: f64, v: f64) -> f64 {
    let t = ((v - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

/// Applies a curve for sRGB encoded values to the largest and the smallest
/// channel in ProPhoto RGB. The third stays where it is between them.
fn keep_hue(rec2020: Vec3, curve: impl Fn(f64) -> f64) -> Vec3 {
    let v = color::apply(&color::rec2020_to_prophoto(), rec2020);
    let low = v.into_iter().fold(f64::MAX, f64::min);
    let high = v.into_iter().fold(f64::MIN, f64::max);
    let [new_low, new_high] = [low, high].map(|v| color::srgb_decode(curve(encode(v))));
    let place = |v: f64| {
        if high > low {
            (v - low) / (high - low)
        } else {
            0.0
        }
    };
    let edited = v.map(|v| new_low + (new_high - new_low) * place(v));
    color::apply(&color::prophoto_to_rec2020(), edited)
}

#[test]
fn contrast_whites_and_blacks_match_their_formulas() {
    let mut engine = sample_engine();
    for amount in [-1.0, -0.4, 0.4, 1.0] {
        let percent = amount * 100.0;
        let contrast = Params {
            contrast: percent,
            ..Default::default()
        };
        assert_formula(&mut engine, &format!("contrast {percent}"), contrast, |v| {
            keep_hue(v, |v| v + amount * 1.6 * v * (1.0 - v) * (v - 0.5))
        });
        let whites = Params {
            whites: percent,
            ..Default::default()
        };
        assert_formula(&mut engine, &format!("whites {percent}"), whites, |v| {
            keep_hue(v, |v| (v + amount * 0.15 * v.powi(3)).min(1.0))
        });
        let blacks = Params {
            blacks: percent,
            ..Default::default()
        };
        assert_formula(&mut engine, &format!("blacks {percent}"), blacks, |v| {
            keep_hue(v, |v| (v + amount * 0.1 * (1.0 - v).powi(3)).max(0.0))
        });
        let all = Params {
            contrast: percent,
            whites: -percent,
            blacks: percent,
            ..Default::default()
        };
        assert_formula(&mut engine, &format!("all {percent}"), all, |v| {
            keep_hue(v, |v| {
                let v = v + amount * 0.1 * (1.0 - v).powi(3);
                let v = (v - amount * 0.15 * v.powi(3)).clamp(0.0, 1.0);
                v + amount * 1.6 * v * (1.0 - v) * (v - 0.5)
            })
        });
    }
}

/// Straight lines, whose values are easy to tell.
#[test]
fn curves_apply_to_all_channels_and_then_to_each() {
    let params = Params {
        curve: Curves {
            all: vec![[0.0, 0.1], [1.0, 0.7]],
            red: vec![[0.0, 1.0], [1.0, 0.0]],
            green: vec![[0.2, 0.0], [0.6, 1.0]],
            ..Default::default()
        },
        ..Default::default()
    };
    for (actual, patch) in patches(&mut sample_engine(), params).iter().zip(PATCHES) {
        let [r, g, b] = patch.map(|v| 0.1 + 0.6 * f64::from(v) / 255.0);
        let expected = [1.0 - r, ((g - 0.2) / 0.4).clamp(0.0, 1.0), b];
        for (actual, expected) in actual.iter().zip(expected) {
            // The green one is steep: a step of its input is 1.5 of the output.
            let difference = f64::from(*actual) - expected * 255.0;
            assert!(difference.abs() < 2.0, "{patch:?}: {actual}, {expected}");
        }
    }
}

/// Points on the diagonal are straight too, so they change no pixel.
#[test]
fn straight_curves_change_nothing() {
    let mut engine = sample_engine();
    let before = render(&mut engine, Params::default());
    let curve = Curves {
        all: vec![[0.0, 0.0], [0.31, 0.31], [1.0, 1.0]],
        ..Default::default()
    };
    let params = Params {
        curve,
        ..Default::default()
    };
    assert!(render(&mut engine, params).pixels == before.pixels);
}

#[test]
fn vibrance_and_saturation_match_their_formulas() {
    let mut engine = sample_engine();
    // Weaker than the ends of the sliders, which leave the range of the screen.
    for (vibrance, saturation) in [
        (-1.0, 0.0),
        (0.5, 0.0),
        (0.0, -0.5),
        (0.0, 0.3),
        (0.4, -0.2),
    ] {
        let params = Params {
            vibrance: vibrance * 100.0,
            saturation: saturation * 100.0,
            ..Default::default()
        };
        let name = format!("vibrance {vibrance}, saturation {saturation}");
        assert_formula(&mut engine, &name, params, |v| {
            let high = v.into_iter().fold(f64::MIN, f64::max);
            let low = v.into_iter().fold(f64::MAX, f64::min);
            let strength = (high - low) / high;
            let factor = (1.0 + saturation) * (1.0 + vibrance * (1.0 - strength));
            let gray = luminance(v);
            v.map(|v| gray + (v - gray) * factor)
        });
    }
}

#[test]
fn no_saturation_is_black_and_white() {
    let params = Params {
        saturation: -100.0,
        vibrance: 100.0,
        ..Default::default()
    };
    for [r, g, b] in patches(&mut sample_engine(), params) {
        // Rounding to 8 bits.
        assert!(r.abs_diff(g) <= 1 && g.abs_diff(b) <= 1, "{r}, {g}, {b}");
    }
}

/// Inside a patch, it is as bright all around as the patch itself.
#[test]
fn highlights_and_shadows_match_their_formulas() {
    let mut engine = sample_engine();
    for (highlights, shadows, exposure) in [
        (-1.0, 0.0, 0.0),
        (0.5, 0.0, -1.0),
        (0.0, 1.0, -2.0),
        (0.0, -1.0, 0.0),
        (-0.6, 0.7, 0.0),
    ] {
        let params = Params {
            highlights: highlights * 100.0,
            shadows: shadows * 100.0,
            exposure,
            ..Default::default()
        };
        let name = format!("highlights {highlights}, shadows {shadows}, exposure {exposure}");
        assert_formula(&mut engine, &name, params, |v| {
            let exposed = v.map(|v| v * exposure.exp2());
            let around = luminance(exposed).log2();
            let stops = highlights * 1.5 * smoothstep(-4.0, 0.5, around)
                + shadows * 2.0 * (1.0 - smoothstep(-7.0, -2.0, around));
            exposed.map(|v| v * stops.exp2())
        });
    }
}

const WIDTH: u32 = 1280;
const HEIGHT: u32 = 160;

/// Loads a gray scene that only changes from left to right.
fn gray_scene(scene: impl Fn(u32) -> f64) -> Engine {
    let mut info = anthotype_raw::decode(Sample::default().to_dng())
        .unwrap()
        .info;
    let whole = Rect {
        x: 0,
        y: 0,
        width: WIDTH,
        height: HEIGHT,
    };
    (info.width, info.height) = (WIDTH, HEIGHT);
    (info.active_area, info.crop) = (whole, whole);
    info.as_shot.neutral = [1.0; 3];
    (info.black, info.white) = ([0.0; 4], [60_000.0; 4]);
    let row: Vec<u16> = (0..WIDTH).map(|x| (scene(x) * 60_000.0) as u16).collect();
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load_raw(info, &row.repeat(HEIGHT as usize), None)).unwrap();
    engine
}

/// Lightness (L*) along a row in the middle.
fn lightness(engine: &mut Engine, params: Params) -> Vec<f64> {
    let image = render(engine, params);
    let start = (HEIGHT / 2 * WIDTH) as usize * 4;
    image.pixels[start..start + WIDTH as usize * 4]
        .as_chunks::<4>()
        .0
        .iter()
        .map(|[r, g, b, _]| color::srgb8_to_lab([*r, *g, *b])[0])
        .collect()
}

fn extremes() -> [Params; 4] {
    [
        (-100.0, 100.0),
        (100.0, -100.0),
        (-100.0, 0.0),
        (0.0, 100.0),
    ]
    .map(|(highlights, shadows)| Params {
        highlights,
        shadows,
        ..Default::default()
    })
}

/// Such as a roof, or a mountain, against the sky. A halo is a side that gets
/// brighter or darker towards the edge.
#[test]
fn strong_highlights_and_shadows_leave_no_halo() {
    for (dark, bright) in [(0.01, 0.7), (0.03, 0.4), (0.1, 0.3), (0.15, 0.25)] {
        let edge = WIDTH / 2;
        let mut engine = gray_scene(|x| if x < edge { dark } else { bright });
        for params in extremes() {
            let row = lightness(&mut engine, params.clone());
            // Demosaicing itself changes a few pixels at an edge.
            let near = 4;
            let (left, right) = row.split_at(edge as usize);
            let sides = [&left[..left.len() - near], &right[near..]];
            let far = [left[0], right[right.len() - 1]];
            for (side, far) in sides.into_iter().zip(far) {
                let worst = side.iter().map(|v| (v - far).abs()).fold(0.0, f64::max);
                // Spread over a wide area, this is hard to see. The same edit
                // with a plain average changes it by more than 10.
                assert!(
                    worst < 2.5,
                    "{dark} to {bright}, {params:?}: {worst:.2} off from {far:.1}"
                );
            }
        }
    }
}

/// If they looked at single pixels, fine structure would get flat.
#[test]
fn highlights_and_shadows_keep_texture() {
    // Stripes of half a stop.
    let mut engine = gray_scene(|x| {
        if x / 8 % 2 == 0 {
            0.1
        } else {
            0.1 * 0.5_f64.sqrt()
        }
    });
    // At the middle of a stripe.
    let difference = |row: &[f64]| (row[644] - row[652]).abs();
    let before = difference(&lightness(&mut engine, Params::default()));
    for params in extremes() {
        let row = lightness(&mut engine, params.clone());
        // Lightness of the same ratio of light grows with the brightness.
        let expected = before * (row[644] + 16.0) / (lightness_of(0.1) + 16.0);
        let after = difference(&row);
        // With single pixels, only a third of it would be left at the ends of
        // both sliders.
        assert!(
            (0.8..1.2).contains(&(after / expected)),
            "{params:?}: a difference of {expected:.1} became {after:.1}"
        );
    }
}

fn lightness_of(linear: f64) -> f64 {
    116.0 * linear.cbrt() - 16.0
}

#[test]
fn brighter_places_stay_brighter() {
    let mut engine = gray_scene(|x| 2_f64.powf(-9.0 + 9.0 * f64::from(x) / f64::from(WIDTH)));
    let all = |sign: f64| Params {
        highlights: -100.0 * sign,
        shadows: 100.0 * sign,
        contrast: -100.0 * sign,
        whites: -100.0 * sign,
        blacks: 100.0 * sign,
        ..Default::default()
    };
    for params in extremes().into_iter().chain([all(1.0), all(-1.0)]) {
        let row = lightness(&mut engine, params.clone());
        for x in 8..row.len() - 8 {
            // Half a step of 8 bits, for rounding.
            assert!(row[x] >= row[x - 8] - 0.2, "{params:?} at {x}");
        }
    }
}

/// Dumps are for finding the step where a picture goes wrong.
#[test]
fn every_edit_shows_in_its_own_stage_first() {
    let mut engine = block_on(Engine::headless()).unwrap();
    let mut dump = |params: Params| {
        let frame = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
        engine.set_params(params).unwrap();
        block_on(engine.dump_stages(frame.info, &frame.samples, None)).unwrap()
    };
    let before = dump(Params::default());
    let set = |change: fn(&mut Params)| {
        let mut params = Params::default();
        change(&mut params);
        params
    };
    for (params, stage) in [
        (set(|p| p.exposure = 0.5), Stage::Exposure),
        (set(|p| p.highlights = 50.0), Stage::HighlightsShadows),
        (set(|p| p.shadows = 50.0), Stage::HighlightsShadows),
        (set(|p| p.contrast = 50.0), Stage::Contrast),
        (set(|p| p.whites = 50.0), Stage::Contrast),
        (set(|p| p.blacks = 50.0), Stage::Contrast),
        (set(|p| p.vibrance = 50.0), Stage::Saturation),
        (set(|p| p.saturation = 50.0), Stage::Saturation),
        (set(|p| p.curve.all[0][1] = 0.2), Stage::Curve),
    ] {
        let after = dump(params);
        let first = before
            .iter()
            .zip(&after)
            .find(|(a, b)| a.values != b.values);
        assert_eq!(first.map(|(a, _)| a.stage), Some(stage));
    }
}
