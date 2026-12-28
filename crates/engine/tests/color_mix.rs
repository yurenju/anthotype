//! Edits of single colors against their formula, and what they leave alone.

use anthotype_engine::{ColorEdit, ColorMix, Crop, Engine, Frame, Params, Rgba8Image, Stage};
use anthotype_frame::color::{self, Mat3, Vec3};
use anthotype_samples::{PATCH, PATCHES, Sample, Scene};
use pollster::block_on;

fn engine(sample: &Sample) -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    let frame = anthotype_raw::decode(sample.to_dng()).unwrap();
    block_on(engine.load_raw(frame.info, &frame.samples, None)).unwrap();
    engine
}

fn render(engine: &mut Engine, color_mix: ColorMix) -> Rgba8Image {
    engine
        .set_params(Params {
            color_mix,
            ..Default::default()
        })
        .unwrap();
    block_on(engine.read_pixels()).unwrap()
}

fn pixel(image: &Rgba8Image, x: u32, y: u32) -> [u8; 3] {
    let i = (y * image.width + x) as usize * 4;
    image.pixels[i..i + 3].try_into().unwrap()
}

/// The centers of the patches.
fn patches(image: &Rgba8Image) -> Vec<[u8; 3]> {
    let center = |n: u32| n * PATCH + PATCH / 2;
    (0..PATCHES.len() as u32)
        .map(|i| pixel(image, center(i % 6), center(i / 6)))
        .collect()
}

fn hue(hue: f64) -> ColorEdit {
    ColorEdit {
        hue,
        ..Default::default()
    }
}

fn saturation(saturation: f64) -> ColorEdit {
    ColorEdit {
        saturation,
        ..Default::default()
    }
}

fn luminance(luminance: f64) -> ColorEdit {
    ColorEdit {
        luminance,
        ..Default::default()
    }
}

fn opposite(edit: ColorEdit) -> ColorEdit {
    ColorEdit {
        hue: -edit.hue,
        saturation: -edit.saturation,
        luminance: -edit.luminance,
    }
}

/// The same edit for all colors, or the opposite one for every second.
fn everywhere(edit: ColorEdit, alternates: bool) -> ColorMix {
    let other = if alternates { opposite(edit) } else { edit };
    ColorMix {
        red: edit,
        orange: other,
        yellow: edit,
        green: other,
        aqua: edit,
        blue: other,
        purple: edit,
        magenta: other,
    }
}

fn difference(a: [u8; 3], b: [u8; 3]) -> f64 {
    color::delta_e_2000(color::srgb8_to_lab(a), color::srgb8_to_lab(b))
}

// Published by Björn Ottosson, for linear sRGB.
const TO_CONES: Mat3 = [
    [0.4122214708, 0.5363325363, 0.0514459929],
    [0.2119034982, 0.6806995451, 0.1073969566],
    [0.0883024619, 0.2817188376, 0.6299787005],
];
const TO_LAB: Mat3 = [
    [0.2104542553, 0.7936177850, -0.0040720468],
    [1.9779984951, -2.4285922050, 0.4505937099],
    [0.0259040371, 0.7827717662, -0.8086757660],
];

/// Lightness, chroma and hue in degrees.
fn to_oklch(srgb: [u8; 3]) -> Vec3 {
    let linear = srgb.map(|v| color::srgb_decode(f64::from(v) / 255.0));
    let [l, a, b] = color::apply(&TO_LAB, color::apply(&TO_CONES, linear).map(f64::cbrt));
    [l, a.hypot(b), b.atan2(a).to_degrees().rem_euclid(360.0)]
}

/// Linear sRGB.
fn from_oklch([l, chroma, hue]: Vec3) -> Vec3 {
    let (sin, cos) = hue.to_radians().sin_cos();
    let to_root = color::invert(&TO_LAB).unwrap();
    let cones = color::apply(&to_root, [l, chroma * cos, chroma * sin]).map(|v| v.powi(3));
    color::apply(&color::invert(&TO_CONES).unwrap(), cones)
}

fn to_srgb8(linear: Vec3) -> [u8; 3] {
    linear.map(|v| {
        let v = v.clamp(0.0, 1.0);
        let encoded = if v <= 0.003_130_8 {
            12.92 * v
        } else {
            1.055 * v.powf(1.0 / 2.4) - 0.055
        };
        (encoded * 255.0).round() as u8
    })
}

fn smoothstep(from: f64, to: f64, v: f64) -> f64 {
    let t = ((v - from) / (to - from)).clamp(0.0, 1.0);
    t * t * (3.0 - 2.0 * t)
}

// The hues of the colors, and red once more.
const HUES: [f64; 9] = [27.0, 55.0, 95.0, 130.0, 195.0, 262.0, 300.0, 342.0, 387.0];

/// The color before a hue, how much of the edit comes from the next one, and how
/// much of both applies.
fn place([_, chroma, hue]: Vec3) -> (usize, f64, f64) {
    let hue = if hue < HUES[0] { hue + 360.0 } else { hue };
    let low = HUES.iter().rposition(|start| *start <= hue).unwrap();
    let share = smoothstep(HUES[low], HUES[low + 1], hue);
    (low, share, smoothstep(0.004, 0.03, chroma))
}

/// Weak enough that every patch stays inside of the colors of a screen.
#[test]
fn every_edit_matches_its_formula() {
    let edit = |hue, saturation, luminance| ColorEdit {
        hue,
        saturation,
        luminance,
    };
    let edits = [
        edit(20.0, -60.0, 0.0),
        edit(-30.0, 0.0, -40.0),
        edit(0.0, -100.0, 20.0),
        edit(-50.0, -20.0, 0.0),
        edit(10.0, -10.0, -100.0),
        edit(-15.0, 5.0, -30.0),
        edit(30.0, -40.0, 10.0),
        edit(-10.0, 0.0, -20.0),
    ];
    let [red, orange, yellow, green, aqua, blue, purple, magenta] = edits;
    let mix = ColorMix {
        red,
        orange,
        yellow,
        green,
        aqua,
        blue,
        purple,
        magenta,
    };
    let image = render(&mut engine(&Sample::default()), mix);
    for (actual, patch) in patches(&image).into_iter().zip(PATCHES) {
        let [l, chroma, hue] = to_oklch(patch);
        let (low, share, strength) = place([l, chroma, hue]);
        let degrees = |i: usize| {
            let i = i % 8;
            let reach = if edits[i].hue < 0.0 {
                // Red has magenta before it.
                (HUES[i] - HUES[(i + 7) % 8]).rem_euclid(360.0)
            } else {
                HUES[i + 1] - HUES[i]
            };
            edits[i].hue / 100.0 * reach
        };
        let factor = |i: usize| {
            let amount = edits[i % 8].saturation / 100.0;
            if amount > 0.0 { 0.9 * amount } else { amount }
        };
        let stops = |i: usize| edits[i % 8].luminance / 100.0 * 0.75;
        let between =
            |v: &dyn Fn(usize) -> f64| strength * (v(low) + share * (v(low + 1) - v(low)));
        let edited = from_oklch([
            l,
            chroma * (1.0 + between(&factor)),
            hue + between(&degrees),
        ]);
        let expected = to_srgb8(edited.map(|v| v * between(&stops).exp2()));
        let delta = difference(actual, expected);
        // About the smallest difference people can see.
        assert!(
            delta < 1.0,
            "{patch:?}: expected {expected:?}, got {actual:?}, difference {delta:.2}"
        );
    }
}

#[test]
fn darker_blue_changes_the_sky_and_nothing_else() {
    let mut engine = engine(&Sample::default());
    let before = patches(&render(&mut engine, ColorMix::default()));
    let mix = ColorMix {
        blue: luminance(-60.0),
        ..Default::default()
    };
    let after = patches(&render(&mut engine, mix));
    // A blue sky, and a strong blue.
    for i in [2, 12] {
        let [[old, _, old_hue], [new, _, new_hue]] = [before[i], after[i]].map(to_oklch);
        // 0.45 stops are a tenth of the lightness, for a hue right at blue.
        assert!(new < 0.95 * old, "{old} became {new}");
        // Rounding to 8 bits moves it by about a degree.
        assert!((new_hue - old_hue).abs() < 2.0, "{old_hue}, {new_hue}");
    }
    // Skin, leaves, orange, red, yellow and all grays: not one bit.
    for i in [0, 1, 3, 6, 8, 10, 11, 13, 14, 15, 18, 19, 20, 21, 22, 23] {
        assert_eq!(after[i], before[i], "patch {:?}", PATCHES[i]);
    }
}

#[test]
fn gray_stays_gray() {
    let mut engine = engine(&Sample::default());
    let before = patches(&render(&mut engine, ColorMix::default()));
    let all = ColorEdit {
        hue: 100.0,
        saturation: 100.0,
        luminance: 100.0,
    };
    for alternates in [false, true] {
        let after = patches(&render(&mut engine, everywhere(all, alternates)));
        assert_eq!(after[18..], before[18..]);
    }
}

/// The end of the hue slider is the next color, about as bright as before.
#[test]
fn a_hue_goes_to_the_color_next_to_it() {
    let mut engine = engine(&Sample::default());
    // The yellow patch is within a few degrees of yellow, green is at 130 and
    // orange at 55.
    for (edit, expected) in [(100.0, 125.0..135.0), (-100.0, 50.0..60.0)] {
        let mix = ColorMix {
            yellow: hue(edit),
            ..Default::default()
        };
        let before = patches(&render(&mut engine, ColorMix::default()))[15];
        let after = patches(&render(&mut engine, mix))[15];
        let hue = to_oklch(after)[2];
        assert!(
            expected.contains(&hue),
            "{edit}: {before:?} became {after:?}, {hue}"
        );
        let [before, after] = [before, after].map(|c| color::srgb8_to_lab(c)[0]);
        assert!((before - after).abs() < 5.0, "{edit}: {before}, {after}");
    }
}

#[test]
fn no_saturation_is_gray() {
    let sample = Sample {
        scene: Scene::Wheel,
        times: 2,
        ..Default::default()
    };
    let image = render(&mut engine(&sample), everywhere(saturation(-100.0), false));
    // Further up are the faint colors, which keep a part of what they have.
    for y in image.height / 3..image.height {
        for x in 0..image.width {
            let [r, g, b] = pixel(&image, x, y);
            // Rounding to 8 bits.
            assert!(
                r.abs_diff(g) <= 1 && g.abs_diff(b) <= 1,
                "{x}, {y}: {r}, {g}, {b}"
            );
        }
    }
}

/// Also where magenta meets red, and between gray and the colors.
#[test]
fn a_smooth_change_of_color_stays_smooth() {
    let sample = Sample {
        scene: Scene::Wheel,
        times: 6,
        ..Default::default()
    };
    let mut engine = engine(&sample);
    let all = ColorEdit {
        hue: 100.0,
        saturation: 100.0,
        luminance: 100.0,
    };
    let edits = [hue(100.0), saturation(100.0), luminance(100.0), all];
    for edit in edits.into_iter().chain(edits.map(opposite)) {
        // Neighbors that go in opposite directions are the hardest.
        for mix in [everywhere(edit, true), everywhere(edit, false)] {
            let image = render(&mut engine, mix);
            let mut worst = (0.0, 0, 0);
            // Not at the border, where demosaicing has only one side.
            for y in 4..image.height - 4 {
                for x in 4..image.width - 4 {
                    let here = pixel(&image, x, y);
                    for next in [pixel(&image, x + 1, y), pixel(&image, x, y + 1)] {
                        let delta = difference(here, next);
                        if delta > worst.0 {
                            worst = (delta, x, y);
                        }
                    }
                }
            }
            // The whole wheel is 576 pixels wide, so even the steepest change
            // takes many of them. A jump between two colors that go in
            // opposite directions would be more than 20.
            assert!(worst.0 < 6.0, "{edit:?}: {worst:?}");
        }
    }
}

/// Old parameters have no mix. One without a change must not cost a bit.
#[test]
fn a_mix_of_zeros_is_no_edit() {
    let mut engine = block_on(Engine::headless()).unwrap();
    let json = r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"saturation":30,
        "colorMix":{"red":{"hue":0},"blue":{"hue":0,"saturation":0,"luminance":0}}}"#;
    engine.set_params(Params::from_json(json).unwrap()).unwrap();
    let frame = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
    let stages = block_on(engine.dump_stages(frame.info, &frame.samples, None)).unwrap();
    let values = |stage| {
        let image = stages.iter().find(|image| image.stage == stage);
        &image.unwrap().values
    };
    assert!(values(Stage::ColorMix) == values(Stage::Saturation));
}

fn pick(engine: &mut Engine, [x, y]: [f64; 2], width: f64) -> [f64; 8] {
    engine.start_color_pick(x, y, width).unwrap();
    loop {
        if let Some(shares) = engine.take_color_pick().unwrap() {
            return shares;
        }
    }
}

fn assert_shares(actual: [f64; 8], expected: [f64; 8], name: &str) {
    for (a, b) in actual.into_iter().zip(expected) {
        // The patches come from 8 bits, and a finger is less exact than this.
        assert!((a - b).abs() < 0.03, "{name}: {actual:?}, not {expected:?}");
    }
}

/// The shares of a patch.
fn expected_shares(patch: [u8; 3]) -> [f64; 8] {
    let (low, share, strength) = place(to_oklch(patch));
    let mut shares = [0.0; 8];
    shares[low] = strength * (1.0 - share);
    shares[(low + 1) % 8] = strength * share;
    shares
}

#[test]
fn a_place_has_the_colors_from_before_the_mix() {
    let mut engine = engine(&Sample::default());
    let turned = everywhere(
        ColorEdit {
            hue: 100.0,
            saturation: -50.0,
            luminance: 50.0,
        },
        false,
    );
    for color_mix in [ColorMix::default(), turned] {
        engine
            .set_params(Params {
                color_mix,
                ..Default::default()
            })
            .unwrap();
        for (i, patch) in PATCHES.into_iter().enumerate() {
            let center = [(i % 6) as f64 + 0.5, (i / 6) as f64 + 0.5];
            let shares = pick(&mut engine, [center[0] / 6.0, center[1] / 4.0], 0.05);
            assert_shares(shares, expected_shares(patch), &format!("{patch:?}"));
        }
    }
}

#[test]
fn a_place_is_on_the_crop_and_has_all_colors_around_it() {
    let sample = Sample {
        times: 4,
        ..Default::default()
    };
    let mut engine = engine(&sample);
    // Mirrored and turned to the right, the last row is the left column, and the
    // last column the top row. This leaves two columns and rows in the middle.
    let crop = Crop {
        flip: true,
        turns: 1,
        // Too little to bring other patches to the places below.
        angle: 3.0,
        frame: Frame {
            x: 0.5,
            y: 0.5,
            width: 2.0 / 4.0,
            height: 2.0 / 6.0,
        },
        ..Default::default()
    };
    engine
        .set_params(Params {
            crop: Some(crop),
            ..Default::default()
        })
        .unwrap();
    let [yellow, purple, red] = [15, 9, 8].map(|i| expected_shares(PATCHES[i]));
    let shares = pick(&mut engine, [0.25, 0.25], 0.1);
    assert_shares(shares, yellow, "yellow");
    let shares = pick(&mut engine, [0.75, 0.75], 0.1);
    assert_shares(shares, red, "red");
    // On the border between two patches. Reading a RAW mixes their colors in the
    // few pixels next to it.
    let shares = pick(&mut engine, [0.5, 0.25], 0.5);
    for (i, share) in shares.into_iter().enumerate() {
        let half = (yellow[i] + purple[i]) / 2.0;
        assert!((share - half).abs() < 0.1, "{shares:?}");
    }
}
