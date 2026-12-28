//! Edits of parts of a photo. What a mask does is the same as an edit of the
//! whole photo, and where it does it follows from a formula.

use anthotype_engine::{
    Crop, Engine, Frame, Mask, MaskAmounts, MaskOp, MaskShape, Params, Rgba8Image, View,
};
use anthotype_frame::color::{self, Vec3};
use anthotype_frame::{RawInfo, Rect, temperature};
use anthotype_samples::Sample;
use pollster::block_on;

/// A scene in linear light, without anything of a camera that changes it.
fn load(
    (width, height): (u32, u32),
    orientation: u8,
    light: impl Fn(f64, f64) -> [f64; 3],
) -> Engine {
    let mut info: RawInfo = anthotype_raw::decode(Sample::default().to_dng())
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
    info.orientation = orientation;
    info.as_shot.neutral = [1.0; 3];
    (info.black, info.white) = ([0.0; 4], [60_000.0; 4]);
    let samples: Vec<u16> = (0..width * height)
        .map(|i| {
            let (x, y) = (i % width, i / width);
            let channel = (x % 2 + y % 2) as usize;
            (light(f64::from(x) + 0.5, f64::from(y) + 0.5)[channel] * 60_000.0) as u16
        })
        .collect();
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load_raw(info, &samples, None)).unwrap();
    engine
}

/// Light areas next to dark ones, with fine structure and some color.
fn landscape(x: f64, y: f64) -> [f64; 3] {
    let stops = 0.6 * (x / 2.0).sin() + 0.8 * (y / 12.0 + x / 40.0).sin() + (x / 60.0).cos() - 3.0;
    let warm = 0.3 * (y / 30.0).sin();
    [stops + warm, stops, stops - warm].map(f64::exp2)
}

const GRAY: f64 = 0.2;

fn gray(_: f64, _: f64) -> [f64; 3] {
    [GRAY; 3]
}

fn linear(from: [f64; 2], to: [f64; 2], amounts: MaskAmounts) -> Mask {
    Mask {
        id: "a".to_owned(),
        number: 1,
        enabled: true,
        shapes: vec![MaskShape::Linear {
            op: MaskOp::Add,
            invert: false,
            from,
            to,
        }],
        amounts,
    }
}

fn radial(center: [f64; 2], radius: [f64; 2], angle: f64, softness: f64) -> Mask {
    let mut mask = linear([0.0; 2], [1.0; 2], exposure(-2.0));
    mask.shapes = vec![MaskShape::Radial {
        op: MaskOp::Add,
        invert: false,
        center,
        radius,
        angle,
        softness,
    }];
    mask
}

fn inverted(mut mask: Mask) -> Mask {
    let (MaskShape::Linear { invert, .. } | MaskShape::Radial { invert, .. }) = &mut mask.shapes[0];
    *invert = !*invert;
    mask
}

/// It only starts to fade to the right of the photo.
fn everywhere(amounts: MaskAmounts) -> Mask {
    linear([5.0, 0.5], [6.0, 0.5], amounts)
}

/// It ends to the left of the photo.
fn nowhere(amounts: MaskAmounts) -> Mask {
    linear([-6.0, 0.5], [-5.0, 0.5], amounts)
}

fn exposure(exposure: f64) -> MaskAmounts {
    MaskAmounts {
        exposure,
        ..Default::default()
    }
}

fn masked(masks: Vec<Mask>) -> Params {
    Params {
        masks,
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

fn largest_difference(a: &Rgba8Image, b: &Rgba8Image) -> u8 {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let pairs = a.pixels.iter().zip(&b.pixels);
    pairs.map(|(a, b)| a.abs_diff(*b)).max().unwrap()
}

fn encode(linear: f64) -> f64 {
    let v = linear.clamp(0.0, 1.0);
    let encoded = if v <= 0.003_130_8 {
        12.92 * v
    } else {
        1.055 * v.powf(1.0 / 2.4) - 0.055
    };
    encoded * 255.0
}

fn assert_near(actual: [u8; 3], expected: Vec3, name: &str) {
    for (actual, expected) in actual.into_iter().zip(expected) {
        // Rounding to a step of 255, and half floats before that.
        let difference = (f64::from(actual) - expected).abs();
        assert!(difference < 1.0, "{name}: {actual} instead of {expected}");
    }
}

/// How much of a gradient is left, `along` from its start to its end.
fn left(along: f64) -> f64 {
    let t = along.clamp(0.0, 1.0);
    1.0 - t * t * (3.0 - 2.0 * t)
}

type Case = (&'static str, fn(&mut MaskAmounts), fn(&mut Params));

#[test]
fn a_mask_over_everything_is_the_same_as_an_edit_of_the_photo() {
    let cases: [Case; 14] = [
        ("exposure", |m| m.exposure = 1.3, |p| p.exposure = 1.3),
        ("darker", |m| m.exposure = -2.0, |p| p.exposure = -2.0),
        ("contrast", |m| m.contrast = 60.0, |p| p.contrast = 60.0),
        (
            "highlights",
            |m| m.highlights = -80.0,
            |p| p.highlights = -80.0,
        ),
        ("shadows", |m| m.shadows = 70.0, |p| p.shadows = 70.0),
        ("whites", |m| m.whites = 50.0, |p| p.whites = 50.0),
        ("blacks", |m| m.blacks = -50.0, |p| p.blacks = -50.0),
        (
            "saturation",
            |m| m.saturation = -60.0,
            |p| p.saturation = -60.0,
        ),
        ("texture", |m| m.texture = 80.0, |p| p.texture = 80.0),
        ("clarity", |m| m.clarity = 70.0, |p| p.clarity = 70.0),
        ("smoother", |m| m.clarity = -70.0, |p| p.clarity = -70.0),
        ("dehaze", |m| m.dehaze = 60.0, |p| p.dehaze = 60.0),
        ("haze", |m| m.dehaze = -60.0, |p| p.dehaze = -60.0),
        (
            "many",
            |m| (m.exposure, m.shadows, m.clarity, m.dehaze) = (-0.5, 60.0, 40.0, 30.0),
            |p| (p.exposure, p.shadows, p.clarity, p.dehaze) = (-0.5, 60.0, 40.0, 30.0),
        ),
    ];
    let mut engine = load((240, 160), 1, landscape);
    let plain = render(&mut engine, Params::default());
    for (name, of_mask, of_photo) in cases {
        let mut amounts = MaskAmounts::default();
        of_mask(&mut amounts);
        let mut params = Params::default();
        of_photo(&mut params);
        let expected = render(&mut engine, params);
        assert!(largest_difference(&plain, &expected) > 5, "{name}");
        let actual = render(&mut engine, masked(vec![everywhere(amounts)]));
        // Both are rounded, after a different order of the same steps.
        assert!(largest_difference(&actual, &expected) <= 1, "{name}");
        let outside = render(&mut engine, masked(vec![nowhere(amounts)]));
        assert!(largest_difference(&outside, &plain) <= 1, "{name}");
    }
}

#[test]
fn a_gradient_fades_between_its_ends() {
    let size = (240, 160);
    let mut engine = load(size, 1, gray);
    for (from, to) in [
        ([0.5, 0.25], [0.5, 0.75]),
        ([0.75, 0.5], [0.25, 0.5]),
        // At right angles to its line on the photo, not to its shares.
        ([0.25, 0.25], [0.75, 0.75]),
        // Out of the photo.
        ([-0.3, 1.2], [0.6, 0.4]),
    ] {
        let image = render(&mut engine, masked(vec![linear(from, to, exposure(-2.0))]));
        let on_photo = |[x, y]: [f64; 2]| [x * f64::from(size.0), y * f64::from(size.1)];
        let (from, to) = (on_photo(from), on_photo(to));
        let line = [to[0] - from[0], to[1] - from[1]];
        for y in (0..size.1).step_by(7) {
            for x in (0..size.0).step_by(7) {
                let at = [f64::from(x) + 0.5 - from[0], f64::from(y) + 0.5 - from[1]];
                let along = (at[0] * line[0] + at[1] * line[1]) / line[0].hypot(line[1]).powi(2);
                let expected = encode(GRAY * (-2.0 * left(along)).exp2());
                let name = format!("{from:?} to {to:?} at {x}, {y}");
                assert_near(pixel(&image, x, y), [expected; 3], &name);
            }
        }
    }
}

#[test]
fn an_ellipse_fades_from_its_edge_to_the_inside() {
    let size = (240, 160);
    let mut engine = load(size, 1, gray);
    for (center, radius, angle, softness) in [
        // A circle, although the photo is wider than high.
        ([0.5, 0.5], [0.25, 0.25], 0.0, 50.0),
        ([0.4, 0.6], [0.3, 0.12], 0.0, 100.0),
        ([0.5, 0.5], [0.3, 0.12], 30.0, 50.0),
        ([0.5, 0.5], [0.3, 0.12], 90.0, 100.0),
        ([0.5, 0.5], [0.3, 0.12], -60.0, 0.0),
        // Partly out of the photo.
        ([-0.1, 1.1], [0.4, 0.5], 10.0, 80.0),
    ] {
        for invert in [false, true] {
            let mask = radial(center, radius, angle, softness);
            let mask = if invert { inverted(mask) } else { mask };
            let image = render(&mut engine, masked(vec![mask]));
            let turn = f64::to_radians(angle);
            for y in (0..size.1).step_by(7) {
                for x in (0..size.0).step_by(7) {
                    let x_away = f64::from(x) + 0.5 - center[0] * 240.0;
                    let y_away = f64::from(y) + 0.5 - center[1] * 160.0;
                    // Turned back, so that the axes are those of the ellipse.
                    let along = x_away * turn.cos() + y_away * turn.sin();
                    let across = y_away * turn.cos() - x_away * turn.sin();
                    let away = (along / (radius[0] * 240.0)).hypot(across / (radius[1] * 240.0));
                    let soft = softness / 100.0;
                    let share = if soft > 0.0 {
                        left((away - (1.0 - soft)) / soft)
                    } else if (away - 1.0).abs() < 0.01 {
                        // The sharp edge itself.
                        continue;
                    } else {
                        f64::from(away < 1.0)
                    };
                    let share = if invert { 1.0 - share } else { share };
                    let expected = encode(GRAY * (-2.0 * share).exp2());
                    let name = format!("{center:?} {radius:?} {angle} {softness} at {x}, {y}");
                    assert_near(pixel(&image, x, y), [expected; 3], &name);
                }
            }
        }
    }
}

#[test]
fn an_inverted_gradient_is_the_same_as_one_the_other_way() {
    let mut engine = load((240, 160), 1, gray);
    let (from, to) = ([0.2, 0.3], [0.6, 0.8]);
    let turned = inverted(linear(from, to, exposure(-2.0)));
    let turned = render(&mut engine, masked(vec![turned]));
    let other = render(&mut engine, masked(vec![linear(to, from, exposure(-2.0))]));
    assert!(largest_difference(&turned, &other) <= 1);
}

fn subtracted(mut shape: MaskShape) -> MaskShape {
    let (MaskShape::Linear { op, .. } | MaskShape::Radial { op, .. }) = &mut shape;
    *op = MaskOp::Subtract;
    shape
}

#[test]
fn shapes_are_added_and_taken_away_in_their_order() {
    let mut engine = load((240, 160), 1, gray);
    // Along x. All of them fade at the same places.
    let line =
        |from: f64, to: f64| linear([from, 0.5], [to, 0.5], exposure(-2.0)).shapes[0].clone();
    let left_side = line(0.3, 0.7);
    let right_side = line(0.9, 0.4);
    let circle = radial([0.5, 0.5], [0.3, 0.3], 0.0, 100.0).shapes[0].clone();
    let inverted_circle = inverted(radial([0.5, 0.5], [0.3, 0.3], 0.0, 100.0)).shapes[0].clone();
    let share_left = |x: f64| left((x - 0.3) / 0.4);
    let share_right = |x: f64| left((x - 0.9) / -0.5);
    let share_circle = |x: f64| left((x - 0.5).abs() / 0.3);
    type Share<'a> = &'a dyn Fn(f64) -> f64;
    let cases: [(&str, Vec<MaskShape>, Share); 6] = [
        ("added", vec![left_side.clone(), right_side.clone()], &|x| {
            1.0 - (1.0 - share_left(x)) * (1.0 - share_right(x))
        }),
        (
            "taken away",
            vec![left_side.clone(), subtracted(circle.clone())],
            &|x| share_left(x) * (1.0 - share_circle(x)),
        ),
        (
            "inverted",
            vec![left_side.clone(), subtracted(inverted_circle)],
            &|x| share_left(x) * share_circle(x),
        ),
        (
            "added after",
            vec![
                left_side.clone(),
                subtracted(circle.clone()),
                right_side.clone(),
            ],
            &|x| {
                let before = share_left(x) * (1.0 - share_circle(x));
                1.0 - (1.0 - before) * (1.0 - share_right(x))
            },
        ),
        (
            "added before",
            vec![left_side.clone(), right_side, subtracted(circle)],
            &|x| {
                let before = 1.0 - (1.0 - share_left(x)) * (1.0 - share_right(x));
                before * (1.0 - share_circle(x))
            },
        ),
        // 32 are as many as there may be.
        ("the same again", vec![line(-2.0, -1.0); 31], &|x| {
            share_left(x)
        }),
    ];
    for (name, mut shapes, share) in cases {
        if name == "the same again" {
            shapes.push(left_side.clone());
        }
        let mut mask = linear([0.0; 2], [1.0; 2], exposure(-2.0));
        mask.shapes = shapes;
        // Another one before it and one behind, which have shapes of their own.
        let mut masks = vec![mask];
        if name != "the same again" {
            masks.insert(0, nowhere(exposure(1.0)));
            masks.push(nowhere(exposure(1.0)));
        }
        let image = render(&mut engine, masked(masks));
        for x in (0..240).step_by(5) {
            let share = share((f64::from(x) + 0.5) / 240.0);
            let expected = encode(GRAY * (-2.0 * share).exp2());
            // In the middle of the height, half a pixel away from the center.
            assert_near(
                pixel(&image, x, 80),
                [expected; 3],
                &format!("{name} at {x}"),
            );
        }
    }
}

/// Where TIFF 6.0 puts a stored place, in a photo of this size, for each value
/// of the tag.
fn orient(orientation: u8, (x, y): (f64, f64), (w, h): (f64, f64)) -> (f64, f64) {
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

/// The scene has a dark half, and the mask makes the other one just as dark. So
/// everything has the same color, unless the mask is somewhere else.
#[test]
fn a_mask_stays_on_the_same_things() {
    let (width, height) = (240.0, 160.0);
    for orientation in 1..=8 {
        let light = |x: f64, _: f64| if x < 120.0 { [0.4; 3] } else { [0.1; 3] };
        let mut engine = load((240, 160), orientation, light);
        let place = |at| {
            let (x, y) = orient(orientation, at, (width, height));
            let upright = if orientation >= 5 {
                (height, width)
            } else {
                (width, height)
            };
            [x / upright.0, y / upright.1]
        };
        // As good as sharp, at the edge between both.
        let mask = linear(place((119.9, 80.0)), place((120.1, 80.0)), exposure(-2.0));
        for (flip, turns, angle) in [
            (false, 0, 0.0),
            (true, 0, 0.0),
            (false, 1, 0.0),
            (true, 3, 12.0),
            (false, 2, -31.0),
        ] {
            let crop = Crop {
                flip,
                turns,
                angle,
                frame: Frame {
                    x: 0.52,
                    y: 0.47,
                    width: 0.55,
                    height: 0.5,
                },
                ..Default::default()
            };
            let mut params = masked(vec![mask.clone()]);
            params.crop = Some(crop);
            let image = render(&mut engine, params);
            let expected = encode(0.1);
            let pixels = image.pixels.as_chunks::<4>().0;
            let off = |v: u8| (f64::from(v) - expected).abs() > 1.5;
            let wrong = pixels.iter().filter(|pixel| off(pixel[1])).count();
            // Demosaicing and turning mix the pixels at the edge, up to 3 at
            // each side of a line that is as long as the diagonal.
            let diagonal = f64::from(image.width).hypot(f64::from(image.height));
            assert!(
                (wrong as f64) < diagonal * 6.0,
                "orientation {orientation}, {flip} {turns} {angle}: {wrong}"
            );
        }
    }
}

/// The same for an ellipse, with a scene that has a bright one.
#[test]
fn an_ellipse_stays_on_the_same_things() {
    let (width, height) = (240.0, 160.0);
    // 60 x 30 pixels, turned by 30 degrees in the stored photo.
    let (center, turn) = ((130.0, 70.0), 30.0_f64);
    let light = |x: f64, y: f64| {
        let (x, y) = (x - center.0, y - center.1);
        let (sin, cos) = turn.to_radians().sin_cos();
        let away = ((x * cos + y * sin) / 60.0).hypot((y * cos - x * sin) / 30.0);
        if away < 1.0 { [0.4; 3] } else { [0.1; 3] }
    };
    for orientation in 1..=8 {
        let mut engine = load((240, 160), orientation, light);
        let (x, y) = orient(orientation, center, (width, height));
        let (sin, cos) = turn.to_radians().sin_cos();
        let end = (center.0 + cos * 60.0, center.1 + sin * 60.0);
        let end = orient(orientation, end, (width, height));
        let angle = (end.1 - y).atan2(end.0 - x).to_degrees();
        let upright = if orientation >= 5 {
            (height, width)
        } else {
            (width, height)
        };
        let place = [x / upright.0, y / upright.1];
        let mask = radial(place, [60.0 / width, 30.0 / width], angle, 0.0);
        for (flip, turns, angle) in [(false, 0, 0.0), (true, 1, 12.0)] {
            let mut params = masked(vec![mask.clone()]);
            params.crop = Some(Crop {
                flip,
                turns,
                angle,
                frame: Frame {
                    x: 0.5,
                    y: 0.5,
                    width: 0.7,
                    height: 0.7,
                },
                ..Default::default()
            });
            let image = render(&mut engine, params);
            let expected = encode(0.1);
            let pixels = image.pixels.as_chunks::<4>().0;
            let off = |v: u8| (f64::from(v) - expected).abs() > 1.5;
            let wrong = pixels.iter().filter(|pixel| off(pixel[1])).count();
            // Up to 3 pixels at each side of the edge, which is shorter than
            // that of a rectangle around it.
            assert!(
                wrong < 360 * 6,
                "orientation {orientation}, {flip} {turns} {angle}: {wrong}"
            );
        }
    }
}

/// Factors for linear Rec.2020 when the light is said to be another one. Gray
/// keeps its brightness.
fn balance(temperature: f64, tint: f64) -> Vec3 {
    let white = |temperature, tint| {
        let xyz = color::xy_to_xyz(temperature::to_xy(temperature, tint));
        color::apply(&color::xyz_to_rec2020(), xyz)
    };
    let (from, to) = (white(5500.0, 0.0), white(temperature, tint));
    let factors = [0, 1, 2].map(|i| from[i] / to[i]);
    let luminance = color::rec2020_luminance();
    let brightness: f64 = (0..3).map(|i| factors[i] * luminance[i]).sum();
    factors.map(|v| v / brightness)
}

#[test]
fn temperature_and_tint_match_their_formula() {
    let mut engine = load((24, 16), 1, gray);
    let mired = 1e6 / 5500.0;
    let warmer = balance(1e6 / (mired - 120.0), 0.0);
    let magenta = balance(5500.0, 60.0);
    assert!(warmer[0] > warmer[2] && magenta[0] > magenta[1]);
    for (temperature, tint, expected) in [(100.0, 0.0, warmer), (0.0, 100.0, magenta)] {
        let amounts = MaskAmounts {
            temperature,
            tint,
            ..Default::default()
        };
        let image = render(&mut engine, masked(vec![everywhere(amounts)]));
        let rgb = color::apply(&color::rec2020_to_srgb(), expected.map(|v| v * GRAY));
        let name = format!("{temperature}, {tint}");
        assert_near(pixel(&image, 12, 8), rgb.map(encode), &name);
    }
    // The other way is the opposite: together they change nothing.
    let amounts = |temperature| MaskAmounts {
        temperature,
        ..Default::default()
    };
    let masks = vec![everywhere(amounts(-70.0)), everywhere(amounts(70.0))];
    let image = render(&mut engine, masked(masks));
    assert_near(pixel(&image, 12, 8), [encode(GRAY); 3], "both");
}

#[test]
fn masks_add_up_to_the_end_of_the_slider() {
    let mut engine = load((24, 16), 1, gray);
    let mut brightness = |photo: f64, masks: &[f64]| {
        let masks = masks.iter().map(|stops| everywhere(exposure(*stops)));
        let mut params = masked(masks.collect());
        params.exposure = photo;
        pixel(&render(&mut engine, params), 12, 8)
    };
    let expected = |stops: f64| [encode(GRAY * stops.exp2()); 3];
    assert_near(brightness(0.0, &[-0.5, -1.0]), expected(-1.5), "two masks");
    assert_near(brightness(0.5, &[-1.0]), expected(-0.5), "on the photo");
    assert_near(brightness(-3.0, &[-3.0]), expected(-5.0), "the end");
    assert_near(brightness(-3.0, &[-3.0, 1.0]), expected(-5.0), "their sum");
    // 16 is as many as there may be.
    assert_near(brightness(0.0, &[-0.1; 16]), expected(-1.6), "all");
}

#[test]
fn a_mask_that_is_off_or_changes_nothing_changes_no_bit() {
    let mut engine = load((240, 160), 1, landscape);
    let plain = render(&mut engine, Params::default());
    let mut off = everywhere(exposure(-2.0));
    off.enabled = false;
    let image = render(&mut engine, masked(vec![off.clone()]));
    assert_eq!(image.pixels, plain.pixels);
    let nothing = everywhere(MaskAmounts::default());
    let image = render(&mut engine, masked(vec![off, nothing]));
    assert_eq!(image.pixels, plain.pixels);
}

#[test]
fn only_the_screen_shows_where_a_mask_is() {
    let mut engine = load((240, 160), 1, gray);
    let nothing = MaskAmounts::default();
    // It is seen, but still changes nothing.
    let mut off = linear([0.5, 0.4], [0.5, 0.6], exposure(-2.0));
    off.enabled = false;
    let mut other = everywhere(exposure(-2.0));
    other
        .shapes
        .push(everywhere(exposure(0.0)).shapes[0].clone());
    other.enabled = false;
    let top = linear([0.5, 0.4], [0.5, 0.6], nothing);
    let bottom = linear([0.5, 0.6], [0.5, 0.4], nothing);
    engine
        .set_params(masked(vec![other, top, off, bottom]))
        .unwrap();
    let view = View {
        area: [0.0, 0.0, 240.0, 160.0],
        size: (240, 160),
    };
    let mut shown = |index| {
        engine.show_mask(index);
        let shown = block_on(engine.read_view(view)).unwrap();
        // What is saved never has it.
        let saved = block_on(engine.read_pixels()).unwrap();
        let expected = encode(GRAY);
        assert_near(pixel(&saved, 120, 10), [expected; 3], "saved");
        assert_near(pixel(&saved, 120, 150), [expected; 3], "saved");
        [10, 150].map(|y| {
            let [red, green, _] = pixel(&shown, 120, y);
            red > green + 40
        })
    };
    assert_eq!(shown(None), [false, false]);
    assert_eq!(shown(Some(0)), [true, true]);
    assert_eq!(shown(Some(1)), [true, false]);
    assert_eq!(shown(Some(2)), [true, false]);
    assert_eq!(shown(Some(3)), [false, true]);
    assert_eq!(shown(Some(4)), [false, false]);
}
