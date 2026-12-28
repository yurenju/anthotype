//! Opens synthetic files and compares the picture with the colors that were put
//! into it.

use anthotype_engine::{Crop, Engine, Frame, FullSize, Params, Rgba8Image, View, WhiteBalance};
use anthotype_frame::{ErrorCode, PhotoFrame, PhotoInfo, color};
use anthotype_samples::{HEIGHT, Ink, PATCH, PATCHES, Picture, Profile, Sample, WIDTH};
use pollster::block_on;

/// About the smallest difference people can see. The JPEG and the picture both
/// round to 8 bits, which stays well below it.
const MAX_DELTA_E: f64 = 1.0;

fn open(picture: &Picture) -> PhotoFrame {
    anthotype_photo::open(picture.to_jpeg()).unwrap()
}

fn engine(photo: &PhotoFrame, params: Params) -> Engine {
    let mut engine = block_on(Engine::headless()).unwrap();
    block_on(engine.load(photo.info.clone(), &photo.samples, None)).unwrap();
    engine.set_params(params).unwrap();
    engine
}

fn render(picture: &Picture, params: Params) -> Rgba8Image {
    block_on(engine(&open(picture), params).read_pixels()).unwrap()
}

fn pixel(image: &Rgba8Image, x: u32, y: u32) -> [u8; 3] {
    let i = (y * image.width + x) as usize * 4;
    image.pixels[i..i + 3].try_into().unwrap()
}

/// Checks the center of every patch. `place` maps a position in the file to one
/// in the picture.
fn assert_patches(
    image: &Rgba8Image,
    name: &str,
    expected: impl Fn([u8; 3]) -> [u8; 3],
    place: impl Fn(u32, u32) -> (u32, u32),
) {
    for (i, patch) in (0..).zip(PATCHES) {
        let center = |n: u32| n * PATCH + PATCH / 2;
        let (x, y) = place(center(i % 6), center(i / 6));
        let (actual, expected) = (pixel(image, x, y), expected(patch));
        let [a, b] = [actual, expected].map(color::srgb8_to_lab);
        let delta = color::delta_e_2000(a, b);
        assert!(
            delta < MAX_DELTA_E,
            "{name}, patch {i}: expected {expected:?}, got {actual:?}, difference {delta:.2}"
        );
    }
}

#[test]
fn an_unchanged_photo_looks_like_the_file() {
    for (name, profile) in [
        ("no profile", None),
        ("sRGB", Some(Profile::Srgb)),
        ("Display P3", Some(Profile::DisplayP3)),
        ("table", Some(Profile::Gamma)),
        ("damaged profile", Some(Profile::Damaged)),
    ] {
        let picture = Picture {
            profile,
            ..Default::default()
        };
        let image = render(&picture, Params::default());
        assert_eq!((image.width, image.height), (WIDTH, HEIGHT));
        assert_patches(&image, name, |rgb| rgb, |x, y| (x, y));
        let PhotoInfo::Image(info) = open(&picture).info else {
            panic!("it is an image");
        };
        let is_damaged = profile == Some(Profile::Damaged);
        assert_eq!(!info.warnings.is_empty(), is_damaged, "{:?}", info.warnings);
    }
}

#[test]
fn a_gray_file() {
    for profile in [None, Some(Profile::Srgb)] {
        let picture = Picture {
            ink: Ink::Gray,
            profile,
            ..Default::default()
        };
        let image = render(&picture, Params::default());
        assert_patches(&image, "gray", |rgb| [Picture::gray(rgb); 3], |x, y| (x, y));
    }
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
        let picture = Picture {
            orientation,
            ..Default::default()
        };
        let mut engine = engine(&open(&picture), Params::default());
        let screen = block_on(engine.read_pixels()).unwrap();
        // What an export is made of.
        let samples = open(&picture).samples;
        let all = block_on(engine.read_whole_full_size(&samples, FullSize::default())).unwrap();
        for image in [screen, all] {
            let name = format!("orientation {orientation}");
            assert_patches(&image, &name, |rgb| rgb, |x, y| place(x, y, right, bottom));
        }
    }
}

#[test]
fn white_balance_starts_from_zero() {
    let [neutral, warm, magenta] = [[0.0, 0.0], [50.0, 0.0], [0.0, 50.0]].map(|[t, tint]| {
        let white_balance = WhiteBalance::Relative {
            temperature: t,
            tint,
        };
        let params = Params {
            white_balance,
            ..Default::default()
        };
        render(&Picture::default(), params)
    });
    assert_patches(&neutral, "zero", |rgb| rgb, |x, y| (x, y));
    // Patch 21 is gray 122.
    let gray = |image| pixel(image, 3 * PATCH + 8, 3 * PATCH + 8);
    let [r, g, b] = gray(&warm);
    assert!(r > g && g > b, "{:?}", gray(&warm));
    let [r, g, b] = gray(&magenta);
    assert!(r > g + 5 && b > g + 5, "{:?}", gray(&magenta));
    // Only the color changes.
    for image in [&warm, &magenta] {
        let [before, after] = [gray(&neutral), gray(image)].map(|v| color::srgb8_to_lab(v)[0]);
        assert!((before - after).abs() < 1.5, "{before} and {after}");
    }
}

#[test]
fn the_white_balance_has_to_fit_the_kind_of_photo() {
    let image = open(&Picture::default());
    let raw = anthotype_photo::open(Sample::default().to_dng()).unwrap();
    let relative = WhiteBalance::Relative {
        temperature: 0.0,
        tint: 0.0,
    };
    let kelvin = WhiteBalance::Custom {
        temperature: 5000.0,
        tint: 0.0,
    };
    for (photo, white_balance) in [(&image, kelvin), (&raw, relative)] {
        let mut engine = engine(photo, Params::default());
        let error = engine
            .set_params(Params {
                white_balance,
                ..Default::default()
            })
            .and_then(|()| block_on(engine.read_pixels()).map(|_| ()))
            .unwrap_err();
        assert_eq!(error.code, ErrorCode::ParamsInvalid);
        assert!(error.message.contains("whiteBalance"), "{error}");
    }
}

/// The whole view, a part with all pixels, and the export.
#[test]
fn all_ways_to_compute_the_picture_agree() {
    let photo = open(&Picture {
        profile: Some(Profile::DisplayP3),
        orientation: 6,
        ..Default::default()
    });
    let params = Params {
        exposure: 0.3,
        contrast: 20.0,
        saturation: 20.0,
        denoise: 40.0,
        sharpen: 50.0,
        white_balance: WhiteBalance::Relative {
            temperature: 30.0,
            tint: -20.0,
        },
        crop: Some(Crop {
            frame: Frame {
                x: 0.5,
                y: 0.5,
                width: 0.75,
                height: 0.75,
            },
            ..Default::default()
        }),
        ..Default::default()
    };
    let mut engine = engine(&photo, params);
    let whole = block_on(engine.read_pixels()).unwrap();
    let size = (whole.width, whole.height);
    let all = block_on(engine.read_whole_full_size(&photo.samples, FullSize::default())).unwrap();
    let view = View {
        area: [0.0, 0.0, f64::from(size.0), f64::from(size.1)],
        size,
    };
    engine.start_closeup(view).unwrap();
    let row = photo.info.row();
    while let Some(rows) = engine.next_closeup().unwrap() {
        // The GPU is still busy with the last piece.
        if rows.is_empty() {
            continue;
        }
        let samples = anthotype_frame::Samples::from(&photo.samples);
        let part = samples.part(rows.start as usize * row..rows.end as usize * row);
        engine.compute_closeup(part).unwrap();
    }
    let closeup = block_on(engine.read_view(view)).unwrap();
    for (name, other) in [("export", &all), ("part", &closeup)] {
        assert_eq!((other.width, other.height), size, "{name}");
        let pairs = whole.pixels.iter().zip(&other.pixels);
        let worst = pairs.map(|(a, b)| a.abs_diff(*b)).max();
        // Rounding in the last step.
        assert!(worst <= Some(1), "{name}: {worst:?}");
    }
}

#[test]
fn what_the_file_says_about_the_shot() {
    let photo = open(&Picture {
        shot: true,
        orientation: 6,
        ..Default::default()
    });
    let sample = Sample {
        shot: true,
        ..Default::default()
    };
    let raw = anthotype_photo::open(sample.to_dng()).unwrap();
    assert_eq!(photo.shot, raw.shot);
    assert!(photo.shot.place.is_some());
    assert_eq!(photo.info.orientation(), 6);
    let PhotoInfo::Image(info) = photo.info else {
        panic!("it is an image");
    };
    assert_eq!((&*info.make, &*info.model), ("anthotype", "Synthetic"));
    assert_eq!(open(&Picture::default()).shot, Default::default());
}

#[test]
fn files_that_cannot_be_edited() {
    let cmyk = Picture {
        ink: Ink::Cmyk,
        ..Default::default()
    };
    let jpeg = Picture::default().to_jpeg();
    let mut huge = jpeg.clone();
    // Height and width come after the length and the number of bits.
    let frame = jpeg.windows(2).position(|v| v == [0xff, 0xc0]).unwrap();
    huge[frame + 5..frame + 9].copy_from_slice(&[0x4e, 0x20, 0x4e, 0x20]);
    let mut damaged = jpeg.clone();
    let middle = jpeg.len() * 3 / 4;
    damaged[middle..middle + 40].fill(0xaa);
    let tiff = [
        &b"II*\0\x08\0\0\0\x01\0"[..],
        // PhotometricInterpretation: RGB.
        &[6, 1, 3, 0, 1, 0, 0, 0, 2, 0, 0, 0],
        &[0; 4],
    ];
    use ErrorCode::*;
    for (name, file, code) in [
        ("CMYK", cmyk.to_jpeg(), ImageColorsUnsupported),
        ("half", jpeg[..jpeg.len() / 2].to_vec(), ImageCorrupt),
        (
            "nearly all",
            jpeg[..jpeg.len() - 200].to_vec(),
            ImageCorrupt,
        ),
        ("a few wrong bytes", damaged, ImageCorrupt),
        ("start only", jpeg[..20].to_vec(), ImageCorrupt),
        ("huge", huge, ImageTooLarge),
        ("PNG", b"\x89PNG\r\n\x1a\n".to_vec(), ImageUnsupported),
        ("HEIC", b"\0\0\0\x18ftypheic".to_vec(), ImageUnsupported),
        ("TIFF", tiff.concat(), ImageUnsupported),
        ("text", b"hello".to_vec(), RawUnsupported),
    ] {
        let error = anthotype_photo::open(file).unwrap_err();
        assert_eq!(error.code, code, "{name}: {error}");
    }
}

/// Some programs leave out the last two bytes. The picture is complete.
#[test]
fn a_missing_end_mark_does_not_matter() {
    let mut file = Picture::default().to_jpeg();
    let whole = anthotype_photo::open(file.clone()).unwrap();
    file.truncate(file.len() - 2);
    assert_eq!(anthotype_photo::open(file).unwrap(), whole);
}

/// Bytes that belong to nothing, between two parts before the picture.
#[test]
fn small_mistakes_before_the_picture_do_not_matter() {
    let file = Picture::default().to_jpeg();
    let whole = anthotype_photo::open(file.clone()).unwrap();
    let tables = file.windows(2).position(|v| v == [0xff, 0xdb]).unwrap();
    let odd = [&file[..tables], &[0; 9], &file[tables..]].concat();
    assert_eq!(anthotype_photo::open(odd.clone()).unwrap(), whole);
    // They do not hide that the rest is missing.
    let half = odd[..odd.len() / 2].to_vec();
    let error = anthotype_photo::open(half).unwrap_err();
    assert_eq!(error.code, ErrorCode::ImageCorrupt);
}

/// The file with a change at the start of its EXIF data, counted from there.
fn with_exif(change: impl Fn(&mut [u8])) -> PhotoFrame {
    let mut file = Picture {
        shot: true,
        orientation: 6,
        ..Default::default()
    }
    .to_jpeg();
    let name = b"Exif\0\0";
    let start = file.windows(name.len()).position(|v| v == name).unwrap() + name.len();
    change(&mut file[start..]);
    anthotype_photo::open(file).unwrap()
}

#[test]
fn damaged_exif_data_only_loses_what_is_damaged() {
    // The first directory starts at 8.
    let entries = |exif: &[u8]| usize::from(u16::from_le_bytes([exif[8], exif[9]]));
    // The next directory, for the thumbnail, is nowhere.
    let dangling = with_exif(|exif| {
        let next = 10 + 12 * entries(exif);
        exif[next..next + 4].copy_from_slice(&0x00ff_ffff_u32.to_le_bytes());
    });
    assert_eq!(dangling, with_exif(|_| {}));
    // The maker, which comes first, claims to be very long.
    let long = with_exif(|exif| exif[14..18].copy_from_slice(&0x9000_0000_u32.to_le_bytes()));
    assert_eq!(long.shot.make, None);
    assert_eq!(long.shot.model.as_deref(), Some("Synthetic"));
    assert_eq!(long.info.orientation(), 6);
}

#[test]
fn an_incomplete_profile_is_not_used() {
    let picture = Picture {
        profile: Some(Profile::DisplayP3),
        ..Default::default()
    };
    let name = b"ICC_PROFILE\0";
    let file = picture.to_jpeg();
    let start = file.windows(name.len()).position(|v| v == name).unwrap() + name.len();
    // The number of parts comes second. The profile follows, with the size of its
    // first tag.
    let mut parts = file.clone();
    parts[start + 1] = 2;
    let mut tag = file;
    tag[start + 2 + 128 + 12..][..4].copy_from_slice(&[0xff; 4]);
    for file in [parts, tag] {
        let PhotoInfo::Image(info) = anthotype_photo::open(file).unwrap().info else {
            panic!("it is an image");
        };
        assert_eq!(info.color.profile, "sRGB");
        assert_eq!(info.warnings.len(), 1, "{:?}", info.warnings);
    }
}
