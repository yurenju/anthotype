//! Pictures that are put together from parts, computed from all pixels of the
//! photo. They have to be the same as one that is computed at once.

use anthotype_engine::{
    Crop, Engine, Frame, FullSize, Mask, MaskAmounts, MaskOp, MaskShape, Params, Rgba8Image, View,
};
use anthotype_frame::{
    ErrorCode, ImageColor, ImageInfo, PhotoInfo, RawInfo, Rect, SampleData, Samples,
};
use anthotype_samples::Sample;
use pollster::block_on;

/// A scene in linear light, without anything of a camera that changes it. Its
/// stored size is `width` x `height`, with a border on the sensor.
fn scene(
    (width, height): (u32, u32),
    orientation: u8,
    light: impl Fn(f64, f64) -> [f64; 3],
) -> (RawInfo, Vec<u16>) {
    let mut info = anthotype_raw::decode(Sample::default().to_dng())
        .unwrap()
        .info;
    // Odd, so that a wrong corner also gives wrong colors.
    let (left, top) = (5, 3);
    (info.width, info.height) = (width + 12, height + 8);
    info.active_area = Rect {
        x: 1,
        y: 1,
        width: width + 10,
        height: height + 6,
    };
    info.crop = Rect {
        x: left,
        y: top,
        width,
        height,
    };
    info.orientation = orientation;
    info.as_shot.neutral = [1.0; 3];
    (info.black, info.white) = ([0.0; 4], [60_000.0; 4]);
    let samples = (0..info.width * info.height)
        .map(|i| {
            let (x, y) = (i % info.width, i / info.width);
            let at = |n: u32, corner: u32| f64::from(n) - f64::from(corner) + 0.5;
            // RGGB, counted from the corner of the sensor.
            let channel = (x % 2 + y % 2) as usize;
            (light(at(x, left), at(y, top))[channel] * 60_000.0) as u16
        })
        .collect();
    (info, samples)
}

/// Light areas next to dark ones, with fine structure in every direction.
fn landscape(x: f64, y: f64) -> [f64; 3] {
    let stops = 0.4 * (x / 5.0).sin() + 0.8 * (y / 12.0 + x / 40.0).sin() + (x / 90.0).cos() - 3.0;
    let warm = 0.15 * (y / 30.0).sin();
    [stops + warm, stops, stops - warm].map(f64::exp2)
}

/// Everything that looks at what is around a pixel, and curves the colors.
fn wide_edits(crop: Option<Crop>) -> Params {
    Params {
        exposure: 0.3,
        highlights: -100.0,
        shadows: 100.0,
        texture: 60.0,
        clarity: 100.0,
        dehaze: 80.0,
        contrast: 20.0,
        saturation: 10.0,
        // With most of them outside of many parts.
        masks: [
            MaskShape::Linear {
                op: MaskOp::Add,
                invert: false,
                from: [0.3, 0.2],
                to: [0.7, 0.8],
            },
            MaskShape::Radial {
                op: MaskOp::Add,
                invert: true,
                center: [0.4, 0.6],
                radius: [0.3, 0.15],
                angle: 30.0,
                softness: 40.0,
            },
        ]
        .map(|shape| Mask {
            id: "a".to_owned(),
            number: 1,
            enabled: true,
            shapes: vec![shape],
            amounts: MaskAmounts {
                exposure: -0.6,
                temperature: 40.0,
                clarity: -60.0,
                ..Default::default()
            },
        })
        .into(),
        crop,
        ..Default::default()
    }
}

fn cropped(flip: bool, turns: u8, angle: f64, [x, y, width, height]: [f64; 4]) -> Option<Crop> {
    let frame = Frame {
        x,
        y,
        width,
        height,
    };
    Some(Crop {
        flip,
        turns,
        angle,
        frame,
        ..Default::default()
    })
}

fn load(info: &RawInfo, samples: &[u16], long_edge: Option<u32>) -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load(info.clone(), samples, long_edge)).unwrap();
    engine
}

/// Puts these parts together.
fn from_parts(
    engine: &mut Engine,
    samples: &[u16],
    options: FullSize,
    parts: impl IntoIterator<Item = Rect>,
) -> Rgba8Image {
    let (width, height) = engine.full_size(options).unwrap();
    let mut pixels = vec![0; (width * height * 4) as usize];
    for area in parts {
        let part = block_on(engine.read_full_size(samples, options, area)).unwrap();
        assert_eq!((part.width, part.height), (area.width, area.height));
        for y in 0..area.height {
            let from = (y * area.width * 4) as usize;
            let to = (((area.y + y) * width + area.x) * 4) as usize;
            let length = (area.width * 4) as usize;
            pixels[to..to + length].copy_from_slice(&part.pixels[from..from + length]);
        }
    }
    Rgba8Image {
        width,
        height,
        pixels,
    }
}

/// Parts of this size, so that a small photo has many seams.
fn grid((width, height): (u32, u32), (across, down): (u32, u32)) -> Vec<Rect> {
    (0..height)
        .step_by(down as usize)
        .flat_map(|y| (0..width).step_by(across as usize).map(move |x| (x, y)))
        .map(|(x, y)| Rect {
            x,
            y,
            width: across.min(width - x),
            height: down.min(height - y),
        })
        .collect()
}

/// The largest difference of any channel, of 255.
fn largest_difference(a: &Rgba8Image, b: &Rgba8Image) -> u8 {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let pairs = a.pixels.iter().zip(&b.pixels);
    pairs.map(|(a, b)| a.abs_diff(*b)).max().unwrap()
}

/// Both sides use the same shader and measurements. Positions are rounded a bit
/// differently, which can move a value over the line between two steps. A seam
/// would be more.
const ROUNDING: u8 = 1;

#[test]
fn parts_are_the_same_as_the_whole_picture() {
    let crops = [
        None,
        // Up to the corner of the photo.
        cropped(false, 0, 0.0, [0.25, 0.25, 0.5, 0.5]),
        cropped(true, 1, 0.0, [0.7, 0.6, 0.6, 0.8]),
        cropped(false, 2, 9.0, [0.52, 0.47, 0.6, 0.6]),
        cropped(true, 3, -31.0, [0.5, 0.5, 0.5, 0.5]),
        // Its corners touch the edges of the photo.
        cropped(false, 0, 45.0, [0.5, 0.5, 0.5656, 0.5656]),
    ];
    for orientation in 1..=8 {
        let (info, samples) = scene((180, 120), orientation, landscape);
        let mut engine = load(&info, &samples, None);
        for crop in &crops {
            engine.set_params(wide_edits(crop.clone())).unwrap();
            let whole = block_on(engine.read_pixels()).unwrap();
            for margin in [0, 7, 64] {
                let options = FullSize {
                    long_edge: None,
                    margin,
                };
                let size = engine.full_size(options).unwrap();
                let parts = grid(size, (61, 47));
                let image = from_parts(&mut engine, &samples, options, parts);
                let difference = largest_difference(&whole, &image);
                assert!(
                    difference <= ROUNDING,
                    "orientation {orientation}, {crop:?}, margin {margin}: {difference}"
                );
            }
        }
    }
}

#[test]
fn a_large_photo_has_no_seams() {
    let (info, samples) = scene((2300, 1200), 1, landscape);
    let mut engine = load(&info, &samples, None);
    for crop in [None, cropped(false, 0, 20.0, [0.5, 0.5, 0.6, 0.6])] {
        engine.set_params(wide_edits(crop)).unwrap();
        let whole = block_on(engine.read_pixels()).unwrap();
        let options = FullSize {
            long_edge: None,
            margin: 64,
        };
        assert!(engine.full_size_tiles(options).unwrap().len() > 1);
        let image = block_on(engine.read_whole_full_size(&samples, options)).unwrap();
        assert!(largest_difference(&whole, &image) <= ROUNDING);
    }
}

/// Every pixel differs from its neighbors, so one that is missing around a part
/// shows.
#[test]
fn turned_parts_read_enough_around_them() {
    let noise = |x: f64, y: f64| [(x * 12.9898 + y * 78.233).sin().abs() * 0.6 + 0.1; 3];
    let (info, samples) = scene((180, 120), 1, noise);
    let mut engine = load(&info, &samples, None);
    for angle in [-31.0, 3.0, 44.0] {
        let crop = cropped(false, 0, angle, [0.5, 0.5, 0.5, 0.5]);
        engine
            .set_params(Params {
                crop,
                ..Default::default()
            })
            .unwrap();
        let whole = block_on(engine.read_pixels()).unwrap();
        let options = FullSize::default();
        let parts = grid(engine.full_size(options).unwrap(), (13, 11));
        let image = from_parts(&mut engine, &samples, options, parts);
        let difference = largest_difference(&whole, &image);
        assert!(difference <= ROUNDING, "{angle}: {difference}");
    }
}

#[test]
fn a_part_from_the_middle_needs_no_other() {
    let (info, samples) = scene((180, 120), 6, landscape);
    let mut engine = load(&info, &samples, None);
    engine.set_params(wide_edits(None)).unwrap();
    let whole = block_on(engine.read_pixels()).unwrap();
    let area = Rect {
        x: 50,
        y: 70,
        width: 20,
        height: 30,
    };
    let part = block_on(engine.read_full_size(&samples, FullSize::default(), area)).unwrap();
    for y in 0..area.height {
        for x in 0..area.width {
            let i = ((y * area.width + x) * 4) as usize;
            let j = (((area.y + y) * whole.width + area.x + x) * 4) as usize;
            for c in 0..4 {
                assert!(part.pixels[i + c].abs_diff(whole.pixels[j + c]) <= ROUNDING);
            }
        }
    }
}

/// The preview is what the user edits, so the result has to look like it.
#[test]
fn it_looks_like_the_preview() {
    // Smooth from pixel to pixel, because the preview is made smaller before the
    // edits and not after them.
    let smooth = |x: f64, y: f64| landscape(x / 12.0, y / 12.0);
    let (info, samples) = scene((1440, 960), 1, smooth);
    let mut engine = load(&info, &samples, Some(480));
    for crop in [None, cropped(false, 1, 7.0, [0.5, 0.5, 0.6, 0.6])] {
        engine.set_params(wide_edits(crop)).unwrap();
        let preview = block_on(engine.read_pixels()).unwrap();
        let options = FullSize {
            long_edge: Some(preview.width.max(preview.height)),
            margin: 0,
        };
        let image = block_on(engine.read_whole_full_size(&samples, options)).unwrap();
        assert_eq!((image.width, image.height), (preview.width, preview.height));
        // One more than rounding, because the order of edits and averages differs.
        let difference = largest_difference(&preview, &image);
        assert!(difference <= ROUNDING + 1, "{difference}");
    }
}

#[test]
fn smaller_pictures_keep_the_light() {
    // Columns of white and black, 16 pixels wide. Each pixel of the smaller
    // picture has as much of both.
    let stripes = |x: f64, _: f64| [if x.rem_euclid(32.0) < 16.0 { 0.8 } else { 0.0 }; 3];
    let (info, samples) = scene((1600, 800), 1, stripes);
    let mut engine = load(&info, &samples, Some(400));
    let options = FullSize {
        long_edge: Some(50),
        margin: 0,
    };
    assert_eq!(engine.full_size(options).unwrap(), (50, 25));
    let parts = grid((50, 25), (17, 11));
    let image = from_parts(&mut engine, &samples, options, parts);
    // Demosaicing makes the edges a bit brighter or darker, as much as
    // the display can show. A mean of display values would be 115, not 170.
    let expected = (1.055 * 0.4_f64.powf(1.0 / 2.4) - 0.055) * 255.0;
    for (i, pixel) in image.pixels.as_chunks::<4>().0.iter().enumerate() {
        // The sensor goes on after the edge of the photo, but not the picture.
        for value in &pixel[..3] {
            let difference = (f64::from(*value) - expected).abs();
            assert!(difference < 3.0, "pixel {i}: {value}, not {expected}");
        }
    }
}

#[test]
fn sizes_that_do_not_divide_evenly_have_no_seams() {
    let (info, samples) = scene((370, 250), 1, landscape);
    let mut engine = load(&info, &samples, None);
    engine
        .set_params(wide_edits(cropped(false, 0, 5.0, [0.5, 0.5, 0.8, 0.8])))
        .unwrap();
    let options = FullSize {
        long_edge: Some(101),
        margin: 3,
    };
    let (width, height) = engine.full_size(options).unwrap();
    assert_eq!(width, 101);
    let whole = grid((width, height), (width, height));
    let at_once = from_parts(&mut engine, &samples, options, whole);
    let image = from_parts(
        &mut engine,
        &samples,
        options,
        grid((width, height), (17, 13)),
    );
    assert!(largest_difference(&at_once, &image) <= ROUNDING);
}

#[test]
fn a_picture_never_gets_larger() {
    let (info, samples) = scene((180, 120), 6, landscape);
    let engine = load(&info, &samples, Some(60));
    let size = |long_edge| {
        let margin = 0;
        engine.full_size(FullSize { long_edge, margin }).unwrap()
    };
    assert_eq!(size(None), (120, 180));
    assert_eq!(size(Some(90)), (60, 90));
    assert_eq!(size(Some(2048)), (120, 180));
}

/// Such as after a cancelled export.
#[test]
fn the_photo_can_be_edited_afterwards() {
    let (info, samples) = scene((180, 120), 1, landscape);
    let mut engine = load(&info, &samples, Some(90));
    let before = block_on(engine.read_pixels()).unwrap();
    let options = FullSize::default();
    let first = engine.full_size_tiles(options).unwrap()[0];
    block_on(engine.read_full_size(&samples, options, first)).unwrap();
    engine.free_full_size();
    let after = block_on(engine.read_pixels()).unwrap();
    assert!(before.pixels == after.pixels);
}

#[test]
fn wrong_requests_are_errors() {
    let area = |x, width| Rect {
        x,
        y: 0,
        width,
        height: 10,
    };
    let options = FullSize::default();
    let mut engine = block_on(Engine::headless()).unwrap();
    let error = block_on(engine.read_full_size([0_u16; 0].as_slice(), options, area(0, 10)));
    assert_eq!(error.err().unwrap().code, ErrorCode::NoImage);
    engine.load_chart().unwrap();
    assert_eq!(
        engine.full_size(options).unwrap_err().code,
        ErrorCode::NoImage
    );

    let (info, samples) = scene((180, 120), 1, landscape);
    let mut engine = load(&info, &samples, None);
    for wrong in [area(171, 10), area(0, 0), area(u32::MAX, 2)] {
        let error = block_on(engine.read_full_size(&samples, options, wrong));
        assert_eq!(error.err().unwrap().code, ErrorCode::ParamsInvalid);
    }
    let error = block_on(engine.read_full_size(&samples[1..], options, area(0, 10)));
    assert_eq!(error.err().unwrap().code, ErrorCode::RawCorrupt);
    // And then it still works.
    block_on(engine.read_full_size(&samples, options, area(170, 10))).unwrap();
}

/// Computes what a view shows, and stops after some pieces.
fn compute_closeup(engine: &mut Engine, info: &RawInfo, samples: &[u16], view: View, most: usize) {
    engine.start_closeup(view).unwrap();
    let mut computed = 0;
    while let Some(rows) = engine.next_closeup().unwrap() {
        if computed == most {
            return;
        }
        if rows.is_empty() {
            continue;
        }
        let row = |y: u32| (y * info.width) as usize;
        let part = &samples[row(rows.start)..row(rows.end)];
        engine.compute_closeup(part).unwrap();
        computed += 1;
    }
}

fn pixel_view([x, y, width, height]: [u32; 4]) -> View {
    View {
        area: [x, y, width, height].map(f64::from),
        size: (width, height),
    }
}

/// The same place of the finished picture, as an export has it.
fn exported(engine: &mut Engine, samples: &[u16], [x, y, width, height]: [u32; 4]) -> Rgba8Image {
    let area = Rect {
        x,
        y,
        width,
        height,
    };
    let part = engine.read_full_size(samples, FullSize::default(), area);
    let part = block_on(part).unwrap();
    engine.free_full_size();
    part
}

/// The mean difference of all channels, of 255.
fn mean_difference(a: &Rgba8Image, b: &Rgba8Image) -> f64 {
    assert_eq!((a.width, a.height), (b.width, b.height));
    let pairs = a.pixels.iter().zip(&b.pixels);
    let sum: u32 = pairs.map(|(a, b)| u32::from(a.abs_diff(*b))).sum();
    f64::from(sum) / a.pixels.len() as f64
}

#[test]
fn a_view_at_100_percent_has_the_pixels_of_the_export() {
    for (orientation, crop) in [
        (1, None),
        (6, cropped(true, 0, 0.0, [0.5, 0.5, 0.9, 0.8])),
        (3, cropped(false, 1, 0.0, [0.45, 0.5, 0.8, 0.9])),
        // Between the pixels of the photo, but at the same places as the export.
        (1, cropped(false, 0, 7.0, [0.5, 0.5, 0.7, 0.7])),
    ] {
        let (info, samples) = scene((900, 700), orientation, landscape);
        let mut engine = load(&info, &samples, Some(300));
        let edits = Params {
            denoise: 50.0,
            sharpen: 100.0,
            ..wide_edits(crop.clone())
        };
        engine.set_params(edits).unwrap();
        // Then moves, so that a part of it is used again.
        for place in [[100, 60, 300, 250], [130, 170, 300, 250]] {
            let view = pixel_view(place);
            compute_closeup(&mut engine, &info, &samples, view, usize::MAX);
            let shown = block_on(engine.read_view(view)).unwrap();
            let expected = exported(&mut engine, &samples, place);
            let most = largest_difference(&shown, &expected);
            // Turned, both read between pixels, and round positions differently.
            let allowed = u8::from(crop.as_ref().is_some_and(|crop| crop.angle != 0.0));
            assert!(most <= allowed, "{most} of 255 at {place:?} with {crop:?}");
        }
    }
}

#[test]
fn full_pixels_are_where_the_preview_was() {
    // Smooth, so that the preview can show it as well.
    let (info, samples) = scene((1200, 900), 6, |x, y| {
        [(x / 60.0).sin(), (y / 45.0).sin(), 0.0].map(|v| 0.2 + 0.1 * v)
    });
    for angle in [0.0, 5.0] {
        let mut engine = load(&info, &samples, Some(600));
        let crop = cropped(true, 1, angle, [0.5, 0.5, 0.8, 0.8]);
        engine.set_params(wide_edits(crop)).unwrap();
        for zoom in [0.6, 1.0, 1.7] {
            let size = (400, 300);
            let area = [120.5, 90.25, 400.0 / zoom, 300.0 / zoom];
            let view = View { area, size };
            engine.free_closeup();
            let before = block_on(engine.read_view(view)).unwrap();
            compute_closeup(&mut engine, &info, &samples, view, 1);
            let between = block_on(engine.read_view(view)).unwrap();
            compute_closeup(&mut engine, &info, &samples, view, usize::MAX);
            let after = block_on(engine.read_view(view)).unwrap();
            for (name, one) in [("partly", &between), ("before", &before)] {
                let mean = mean_difference(one, &after);
                // Moved by half a pixel of the preview, it would be 0.27.
                assert!(mean < 0.1, "{name} {mean} of 255 at {zoom}, turned {angle}");
            }
        }
    }
}

#[test]
fn a_closeup_that_was_left_early_shows_the_preview_elsewhere() {
    let (info, samples) = scene((1500, 1100), 1, landscape);
    let mut engine = load(&info, &samples, Some(400));
    let view = pixel_view([200, 100, 900, 700]);
    let preview = block_on(engine.read_view(view)).unwrap();
    let expected = exported(&mut engine, &samples, [200, 100, 900, 700]);
    compute_closeup(&mut engine, &info, &samples, view, 1);
    let started = block_on(engine.read_view(view)).unwrap();
    let blurred = mean_difference(&preview, &expected);
    let left = mean_difference(&started, &expected);
    assert!(left > 0.0 && left < 0.9 * blurred, "{left} of {blurred}");

    // Other edits apply at once, without computing anything.
    let brighter = Params {
        exposure: 1.0,
        ..Default::default()
    };
    engine.set_params(brighter).unwrap();
    let brighter = block_on(engine.read_view(view)).unwrap();
    let expected = exported(&mut engine, &samples, [200, 100, 900, 700]);
    engine.free_closeup();
    let preview = block_on(engine.read_view(view)).unwrap();
    let left = mean_difference(&brighter, &expected);
    assert!(left < 0.9 * mean_difference(&preview, &expected));

    // Another size keeps the last complete one until it is complete itself.
    compute_closeup(&mut engine, &info, &samples, view, usize::MAX);
    assert_eq!(
        largest_difference(&block_on(engine.read_view(view)).unwrap(), &expected),
        0
    );
    let smaller = View {
        area: view.area,
        size: (600, 467),
    };
    engine.start_closeup(smaller).unwrap();
    assert_eq!(
        largest_difference(&block_on(engine.read_view(view)).unwrap(), &expected),
        0
    );
}

/// More than one tile in both directions, where every pixel differs from its
/// neighbors.
fn large_image(orientation: u8) -> (PhotoInfo, Vec<u8>) {
    let (width, height) = (2300, 1200);
    let info = ImageInfo {
        make: String::new(),
        model: String::new(),
        width,
        height,
        orientation,
        color: ImageColor::srgb(),
        warnings: Vec::new(),
    };
    let samples = (0..width * height)
        .flat_map(|i| {
            let light = landscape(f64::from(i % width), f64::from(i / width));
            light.map(|v| (v.min(1.0).powf(0.45) * 200.0) as u8 + (i % 7) as u8)
        })
        .collect();
    (info.into(), samples)
}

fn close_up(engine: &mut Engine, info: &PhotoInfo, samples: Samples, area: Rect) -> Rgba8Image {
    let view = View {
        area: [area.x, area.y, area.width, area.height].map(f64::from),
        size: (area.width, area.height),
    };
    engine.start_closeup(view).unwrap();
    while let Some(rows) = engine.next_closeup().unwrap() {
        // The GPU is still busy with the last piece.
        if rows.is_empty() {
            continue;
        }
        let [from, to] = [rows.start, rows.end].map(|y| y as usize * info.row());
        engine.compute_closeup(samples.part(from..to)).unwrap();
    }
    block_on(engine.read_view(view)).unwrap()
}

fn part_of(image: &Rgba8Image, area: Rect) -> Rgba8Image {
    let row = |y: u32| {
        let from = ((y * image.width + area.x) * 4) as usize;
        &image.pixels[from..from + area.width as usize * 4]
    };
    Rgba8Image {
        width: area.width,
        height: area.height,
        pixels: (area.y..area.y + area.height)
            .flat_map(row)
            .copied()
            .collect(),
    }
}

#[test]
fn a_large_image_has_no_seams() {
    let (info, bytes) = large_image(6);
    let twice = bytes
        .iter()
        .map(|v| u16::from(*v) * 257)
        .collect::<Vec<_>>();
    let mut params = wide_edits(cropped(false, 0, 20.0, [0.5, 0.5, 0.6, 0.6]));
    (params.sharpen, params.denoise) = (60.0, 50.0);
    for samples in [SampleData::from(bytes), SampleData::from(twice)] {
        let mut engine = block_on(Engine::headless()).unwrap();
        block_on(engine.load(info.clone(), &samples, None)).unwrap();
        engine.set_params(params.clone()).unwrap();
        let whole = block_on(engine.read_pixels()).unwrap();
        let options = FullSize {
            long_edge: None,
            margin: 64,
        };
        assert!(engine.full_size_tiles(options).unwrap().len() > 1);
        let all = block_on(engine.read_whole_full_size(&samples, options)).unwrap();
        assert!(largest_difference(&whole, &all) <= ROUNDING);
        // Across the borders of tiles, away from the first row.
        let area = Rect {
            x: 100,
            y: 300,
            width: 500,
            height: 700,
        };
        let close = close_up(&mut engine, &info, (&samples).into(), area);
        assert!(largest_difference(&part_of(&whole, area), &close) <= ROUNDING);
    }
}

/// Every pixel at its place, and with its value.
#[test]
fn a_large_image_comes_out_as_it_went_in() {
    let (info, samples) = large_image(1);
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load(info, &samples[..], None)).unwrap();
    let out = block_on(engine.read_whole_full_size(&samples[..], FullSize::default())).unwrap();
    let pixels = samples
        .as_chunks::<3>()
        .0
        .iter()
        .flat_map(|v| [v[0], v[1], v[2], 255]);
    let expected = Rgba8Image {
        width: out.width,
        height: out.height,
        pixels: pixels.collect(),
    };
    assert!(largest_difference(&expected, &out) <= ROUNDING);
}
