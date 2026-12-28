//! TIFF, PNG and WebP. What they share with JPEG, such as how profiles are read,
//! is tested there.

mod common;

use anthotype_engine::Params;
use anthotype_frame::{ErrorCode, ImageInfo, PhotoFrame, PhotoInfo, SampleData};
use anthotype_samples::{
    Alpha, Compression, HEIGHT, Ink, OPACITY, PATCH, PATCHES, Picture, Profile, Sample, Tiff, WIDTH,
};
use common::{assert_columns, assert_patches, engine, pixel};
use pollster::block_on;

type Write = fn(&Picture) -> Vec<u8>;
const FORMATS: [(&str, Write); 3] = [
    ("TIFF", Picture::to_tiff),
    ("PNG", Picture::to_png),
    ("WebP", Picture::to_webp),
];

fn open(file: Vec<u8>) -> PhotoFrame {
    anthotype_photo::open(file).unwrap()
}

fn info(photo: &PhotoFrame) -> &ImageInfo {
    let PhotoInfo::Image(info) = &photo.info else {
        panic!("it is an image");
    };
    info
}

fn render(photo: &PhotoFrame) -> anthotype_engine::Rgba8Image {
    block_on(engine(photo, Params::default()).read_pixels()).unwrap()
}

/// The first sample of each patch in the upper row, and the ones after it.
fn first_row(photo: &PhotoFrame) -> Vec<[u32; 3]> {
    let at = |i: usize| match &photo.samples {
        SampleData::Eight(samples) => samples[i].into(),
        SampleData::Sixteen(samples) => samples[i].into(),
    };
    let start = |column: usize| column * PATCH as usize * 3;
    (0..6)
        .map(|column| [0, 1, 2].map(|channel| at(start(column) + channel)))
        .collect()
}

#[test]
fn an_unchanged_photo_looks_like_the_file() {
    for (format, write) in FORMATS {
        for profile in [
            None,
            Some(Profile::Srgb),
            Some(Profile::DisplayP3),
            Some(Profile::Gamma),
            Some(Profile::Damaged),
        ] {
            for bits in [8, 16] {
                if format == "WebP" && bits == 16 {
                    continue;
                }
                let picture = Picture {
                    profile,
                    bits,
                    ..Default::default()
                };
                let photo = open(write(&picture));
                let is_deep = matches!(photo.samples, SampleData::Sixteen(_));
                assert_eq!(is_deep, bits == 16, "{format}");
                let is_damaged = profile == Some(Profile::Damaged);
                let warnings = &info(&photo).warnings;
                assert_eq!(!warnings.is_empty(), is_damaged, "{format}: {warnings:?}");
                let image = render(&photo);
                assert_eq!((image.width, image.height), (WIDTH, HEIGHT));
                assert_patches(&image, format, |rgb| rgb, |x, y| (x, y));
            }
        }
    }
}

#[test]
fn gray_files() {
    let expected = |rgb| [Picture::gray(rgb); 3];
    // There are 16 grays with 4 bits.
    let coarse = |rgb| [(f64::from(Picture::gray(rgb)) / 17.0).round() as u8 * 17; 3];
    for bits in [4, 8, 16] {
        for (name, ink, write) in [
            ("TIFF", Ink::Gray, Picture::to_tiff as Write),
            ("TIFF, inverted", Ink::InvertedGray, Picture::to_tiff),
            ("PNG", Ink::Gray, Picture::to_png),
        ] {
            let picture = Picture {
                ink,
                bits,
                ..Default::default()
            };
            let image = render(&open(write(&picture)));
            if bits == 4 {
                assert_patches(&image, name, coarse, |x, y| (x, y));
            } else {
                assert_patches(&image, name, expected, |x, y| (x, y));
            }
        }
    }
}

#[test]
fn lists_of_colors() {
    let picture = Picture {
        ink: Ink::Palette,
        ..Default::default()
    };
    let plain = open(Picture::default().to_png());
    assert_eq!(open(picture.to_png()), plain);
    assert_eq!(open(picture.to_tiff()), plain);
    // One of the colors is transparent.
    let clear = picture.to_png_with(|info| info.trns = Some(vec![0].into()));
    let row = first_row(&open(clear));
    assert_eq!(row[0], [255; 3]);
    assert_eq!(row[1], PATCHES[1].map(u32::from));
}

/// 1 and 2 bits, which are too few for the patches.
#[test]
fn a_few_bits_for_each_pixel() {
    for (bits, expected) in [(1, [0, 0, 255]), (2, [0, 85, 170])] {
        // Each byte is the same, so the samples of a row repeat.
        let gray = Picture {
            ink: Ink::Gray,
            ..Default::default()
        };
        let change = vec![(258, vec![bits]), (256, vec![WIDTH as u16])];
        let mut file = gray.to_tiff_with(&Tiff::default(), change);
        let pixels = file.len() - (WIDTH * HEIGHT) as usize;
        let byte = if bits == 1 { 0b0010_0000 } else { 0b0001_1000 };
        file[pixels..].fill(byte);
        let SampleData::Eight(samples) = open(file).samples else {
            panic!("it has 8 bits");
        };
        assert_eq!([samples[0], samples[3], samples[6]], expected);
    }
}

#[test]
fn transparent_parts_are_white() {
    let place = |x, y| (x, y);
    for (name, alpha, write) in [
        ("TIFF", Alpha::Straight, Picture::to_tiff as Write),
        (
            "TIFF, multiplied",
            Alpha::Premultiplied,
            Picture::to_tiff as Write,
        ),
        ("PNG", Alpha::Straight, Picture::to_png),
        ("WebP", Alpha::Straight, Picture::to_webp),
    ] {
        for bits in [8, 16] {
            let is_webp = name == "WebP";
            if is_webp && bits == 16 {
                continue;
            }
            let picture = Picture {
                alpha: Some(alpha),
                bits,
                ..Default::default()
            };
            let image = render(&open(write(&picture)));
            assert_columns(&image, name, Picture::on_white, place);
            assert_eq!(pixel(&image, WIDTH - 1, 0), [255; 3], "{name}");
            if is_webp {
                continue;
            }
            let gray = Picture {
                ink: Ink::Gray,
                ..picture
            };
            let image = render(&open(write(&gray)));
            let expected = |rgb, column| Picture::on_white([Picture::gray(rgb); 3], column);
            assert_columns(&image, name, expected, place);
        }
    }
    assert_eq!(OPACITY[5], 0);
}

/// Neither the program nor the file says that these channels are transparency. In
/// Photoshop they are selections that were saved.
#[test]
fn other_channels_of_a_tiff_do_not_matter() {
    let plain = open(Picture::default().to_tiff());
    let picture = Picture {
        alpha: Some(Alpha::Straight),
        ..Default::default()
    };
    for (predictor, piece) in [
        (false, [WIDTH, HEIGHT]),
        (true, [WIDTH, HEIGHT]),
        (true, [WIDTH, 10]),
    ] {
        let tiff = Tiff {
            compression: Compression::Deflate,
            predictor,
            piece,
            ..Default::default()
        };
        assert_eq!(
            open(picture.to_tiff_with(&tiff, vec![(338, vec![0])])),
            plain
        );
    }
}

/// Everything is compared with the simplest form, whose colors are tested above.
#[test]
fn every_way_to_store_a_tiff() {
    use Compression::*;
    for picture in [
        Picture::default(),
        Picture {
            bits: 16,
            ..Default::default()
        },
        Picture {
            bits: 16,
            alpha: Some(Alpha::Straight),
            ..Default::default()
        },
        Picture {
            alpha: Some(Alpha::Premultiplied),
            ink: Ink::Gray,
            ..Default::default()
        },
        Picture {
            ink: Ink::InvertedGray,
            ..Default::default()
        },
    ] {
        let plain = open(picture.to_tiff());
        for compression in [None, Lzw, Deflate, PackBits] {
            for predictor in [false, true] {
                // One strip, some strips, and tiles that go over the edge.
                for piece in [[WIDTH, HEIGHT], [WIDTH, 10], [64, 48], [16, 16]] {
                    for planar in [false, true] {
                        let tiff = Tiff {
                            compression,
                            predictor,
                            piece,
                            planar,
                        };
                        // Has no meaning for the others.
                        if predictor && !matches!(compression, Lzw | Deflate) {
                            continue;
                        }
                        let photo = anthotype_photo::open(picture.to_tiff_with(&tiff, Vec::new()));
                        let photo = photo.unwrap_or_else(|e| panic!("{tiff:?}: {e}"));
                        assert!(photo == plain, "{tiff:?}, {} bits", picture.bits);
                    }
                }
            }
        }
    }
}

#[test]
fn a_tiff_in_the_other_byte_order() {
    // Two pixels with 16 bits. The entries that have one value keep it at the
    // start of their field.
    let entry = |tag: u16, kind: u16, count: u32, value: [u8; 4]| {
        [
            &tag.to_be_bytes()[..],
            &kind.to_be_bytes(),
            &count.to_be_bytes(),
            &value,
        ]
        .concat()
    };
    let short = |tag, value: u16| {
        let [a, b] = value.to_be_bytes();
        entry(tag, 3, 1, [a, b, 0, 0])
    };
    let long = |tag, value: u32| entry(tag, 4, 1, value.to_be_bytes());
    let end = 8 + 2 + 11 * 12 + 4_u32;
    let samples: [u16; 6] = [1, 2, 3, 0x1234, 0xfffe, 0x8000];
    for photometric in [short(262, 2), long(262, 2)] {
        let file = [
            &b"MM\0*\0\0\0\x08\0\x0b"[..],
            &short(256, 2),
            &short(257, 1),
            &entry(258, 3, 3, end.to_be_bytes()),
            &short(259, 1),
            &photometric,
            &long(273, end + 6),
            &short(274, 8),
            &short(277, 3),
            &short(278, 1),
            &long(279, 12),
            &short(339, 1),
            &[0; 4],
            &[0, 16, 0, 16, 0, 16],
            &samples.map(u16::to_be_bytes).concat(),
        ]
        .concat();
        let photo = open(file);
        assert_eq!(photo.samples, samples.to_vec().into());
        assert_eq!(photo.info.orientation(), 8);
    }
}

#[test]
fn an_interlaced_png() {
    for picture in [
        Picture::default(),
        Picture {
            bits: 16,
            ..Default::default()
        },
    ] {
        // Its encoder cannot write them, so this one has every row of the seven
        // pictures on its own.
        let plain = open(picture.to_png());
        let bytes = picture.bits as usize / 8;
        let samples: Vec<u8> = match &plain.samples {
            SampleData::Eight(samples) => samples.clone(),
            SampleData::Sixteen(samples) => samples.iter().flat_map(|v| v.to_be_bytes()).collect(),
        };
        let mut rows = Vec::new();
        for (left, top, right, down) in [
            (0, 0, 8, 8),
            (4, 0, 8, 8),
            (0, 4, 4, 8),
            (2, 0, 4, 4),
            (0, 2, 2, 4),
            (1, 0, 2, 2),
            (0, 1, 1, 2),
        ] {
            for y in (top..HEIGHT as usize).step_by(down) {
                rows.push(0);
                for x in (left..WIDTH as usize).step_by(right) {
                    let at = (y * WIDTH as usize + x) * 3 * bytes;
                    rows.extend(&samples[at..at + 3 * bytes]);
                }
            }
        }
        let header = [
            &WIDTH.to_be_bytes()[..],
            &HEIGHT.to_be_bytes(),
            &[picture.bits, 2, 0, 0, 1],
        ]
        .concat();
        let file = anthotype_samples::png_of(&header, &rows);
        assert!(open(file) == plain);
    }
}

/// Dark enough that 8 bits have only a few steps for it.
#[test]
fn a_dark_gradient_stays_smooth() {
    const STEPS: u16 = 256;
    // Up to 6% of white, where 8 bits have 16 steps.
    let row: Vec<u16> = (0..STEPS).flat_map(|x| [x * 16; 3]).collect();
    let samples = row.repeat(8);
    let size = [STEPS.into(), 8];
    // How many colors follow each other, and the largest difference between two.
    let steps = |photo: &PhotoFrame| {
        let params = Params {
            exposure: 5.0,
            shadows: 100.0,
            ..Default::default()
        };
        let image = block_on(engine(photo, params).read_pixels()).unwrap();
        let line: Vec<u8> = (0..STEPS.into()).map(|x| pixel(&image, x, 4)[1]).collect();
        let steps = line.windows(2).map(|v| v[0].abs_diff(v[1]));
        let count = steps.clone().filter(|step| *step > 0).count();
        (count, steps.max().unwrap())
    };
    for (name, file) in [
        ("TIFF", anthotype_samples::deep_tiff(size, &samples)),
        ("PNG", anthotype_samples::deep_png(size, &samples)),
    ] {
        let mut photo = open(file);
        // Nothing is rounded on the way to the engine.
        assert!(photo.samples == samples.clone().into(), "{name}");
        let (count, largest) = steps(&photo);
        assert!(count > 64 && largest < 10, "{name}: {count}, {largest}");
        // The same with 8 bits breaks into bands, so this test would notice.
        let coarse: Vec<u8> = samples.iter().map(|v| (v / 257) as u8).collect();
        photo.samples = coarse.into();
        let (_, largest) = steps(&photo);
        assert!(largest > 20, "{name}: {largest}");
    }
}

#[test]
fn orientation_and_shot_are_read_once() {
    let picture = Picture {
        shot: true,
        orientation: 6,
        ..Default::default()
    };
    let jpeg = open(picture.to_jpeg());
    for (format, write) in FORMATS {
        let photo = open(write(&picture));
        assert_eq!(photo.shot, jpeg.shot, "{format}");
        assert_eq!(photo.info.orientation(), 6, "{format}");
        assert_eq!(info(&photo).make, "anthotype", "{format}");
        let place = |x, y| (HEIGHT - 1 - y, x);
        assert_patches(&render(&photo), format, |rgb| rgb, place);
        assert_eq!(open(write(&Picture::default())).shot, Default::default());
    }
}

/// Some programs write the name from JPEG files in front.
#[test]
fn exif_data_with_a_name_in_front() {
    let picture = Picture {
        orientation: 3,
        ..Default::default()
    };
    let file = picture.to_png_with(|info| {
        let exif = info.exif_metadata.take().unwrap();
        info.exif_metadata = Some([b"Exif\0\0", &exif[..]].concat().into());
    });
    assert_eq!(open(file).info.orientation(), 3);
}

#[test]
fn a_png_has_other_ways_to_describe_colors() {
    use png::{ScaledFloat, SourceChromaticities};
    let p3 = SourceChromaticities::new(
        (0.3127, 0.3290),
        (0.680, 0.320),
        (0.265, 0.690),
        (0.150, 0.060),
    );
    let gamma = |v: f32| Some(ScaledFloat::new(1.0 / v));
    let without_profile = |profile, change: &dyn Fn(&mut png::Info)| {
        let picture = Picture {
            profile: Some(profile),
            ..Default::default()
        };
        picture.to_png_with(|info| {
            info.icc_profile = None;
            change(info);
        })
    };
    // The encoder leaves this part out. It comes right after the header.
    let with_code = |profile, primaries, transfer| {
        let file = without_profile(profile, &|_| {});
        let code = anthotype_samples::png_chunk(*b"cICP", &[primaries, transfer, 0, 1]);
        [&file[..33], &code, &file[33..]].concat()
    };
    for (name, file) in [
        (
            "gAMA and cHRM",
            without_profile(Profile::Gamma, &|info| {
                info.source_gamma = gamma(1.8);
                info.source_chromaticities = Some(p3);
            }),
        ),
        ("cICP", with_code(Profile::DisplayP3, 12, 13)),
        (
            "HDR, which counts as nothing",
            with_code(Profile::Srgb, 9, 16),
        ),
        (
            "sRGB before gAMA",
            without_profile(Profile::Srgb, &|info| {
                info.srgb = Some(png::SrgbRenderingIntent::Perceptual);
                info.source_gamma = gamma(1.0);
            }),
        ),
        (
            "primaries on a line",
            without_profile(Profile::Srgb, &|info| {
                let point = (0.3, 0.3);
                info.source_gamma = gamma(1.0);
                let line = SourceChromaticities::new(point, point, point, point);
                info.source_chromaticities = Some(line);
            }),
        ),
    ] {
        let photo = open(file);
        assert_patches(&render(&photo), name, |rgb| rgb, |x, y| (x, y));
        let is_ignored = name.contains("nothing") || name.contains("line");
        assert_eq!(!info(&photo).warnings.is_empty(), is_ignored, "{name}");
    }
}

#[test]
fn only_the_first_picture_of_an_animation() {
    let plain = open(Picture::default().to_png());
    let other = Picture {
        ink: Ink::Gray,
        ..Default::default()
    };
    assert_eq!(open(anthotype_samples::animated_png()), plain);
    assert_eq!(open(anthotype_samples::animated_webp()), plain);
    let pages = Picture::default().to_tiff();
    assert_eq!(open(two_pages(pages, other.to_tiff())), plain);
    // Marked as one of several pages.
    let page = Picture::default().to_tiff_with(&Tiff::default(), vec![(254, vec![2])]);
    assert_eq!(open(two_pages(page, other.to_tiff())), plain);
}

#[test]
fn a_webp_with_losses() {
    let plain = open(anthotype_samples::lossy_webp(None));
    assert_patches(&render(&plain), "lossy", |rgb| rgb, |x, y| (x, y));
    // Says that it has a profile, opacity, EXIF and XMP, and has none of them.
    assert_eq!(open(anthotype_samples::lossy_webp(Some(0x3c))), plain);
}

/// Puts the second file behind the first, and its directory after the other one.
fn two_pages(first: Vec<u8>, second: Vec<u8>) -> Vec<u8> {
    let entries = usize::from(u16::from_le_bytes([first[8], first[9]]));
    let next = 10 + entries * 12;
    let mut file = first;
    let at = file.len() as u32 + 8;
    file[next..next + 4].copy_from_slice(&at.to_le_bytes());
    // What it points to is wrong then, and nobody should look.
    file.extend(second);
    file
}

/// Scanners and editors write the names of cameras too.
#[test]
fn a_finished_tiff_is_not_taken_for_a_raw() {
    let picture = Picture {
        shot: true,
        ..Default::default()
    };
    let mut file = picture.to_tiff();
    // With the names of the same length as the ones they replace.
    for (from, to) in [
        (&b"anthotype"[..], &b"NIKON    "[..]),
        (b"Synthetic", b"NIKON D70"),
    ] {
        let at = file.windows(from.len()).position(|v| v == from).unwrap();
        file[at..at + to.len()].copy_from_slice(to);
    }
    assert!(matches!(open(file).info, PhotoInfo::Image(_)));
}

#[test]
fn raw_files_with_the_form_of_a_tiff_stay_raw() {
    for file in [Sample::default().to_dng(), anthotype_samples::orf()] {
        assert!(matches!(open(file).info, PhotoInfo::Raw(_)));
    }
    // A small picture first, and the sensor behind it, like in a NEF. It is not
    // complete, so the decoder for RAW rejects it.
    for file in [
        anthotype_samples::tiff_with_sensor(1, 32_803),
        anthotype_samples::tiff_with_sensor(0, 32_803),
        anthotype_samples::tiff_with_sensor(0, 34_892),
    ] {
        let error = anthotype_photo::open(file).unwrap_err();
        assert!(format!("{:?}", error.code).starts_with("Raw"), "{error}");
    }
}

/// The first EOS-1D: an ordinary small picture, and a lot of data that only the
/// notes of the camera explain.
#[test]
fn a_small_picture_in_a_large_file_of_a_camera_is_not_the_photo() {
    let with_rest = |shot| {
        let picture = Picture {
            shot,
            ..Default::default()
        };
        [picture.to_tiff(), vec![0; 1_000_000]].concat()
    };
    let error = anthotype_photo::open(with_rest(true)).unwrap_err();
    assert!(format!("{:?}", error.code).starts_with("Raw"), "{error}");
    // Without the name of a camera, it is something of an editor.
    assert!(matches!(open(with_rest(false)).info, PhotoInfo::Image(_)));
}

fn error(file: Vec<u8>) -> ErrorCode {
    anthotype_photo::open(file).unwrap_err().code
}

#[test]
fn tiff_files_that_cannot_be_edited() {
    use ErrorCode::*;
    let with =
        |tag, value| Picture::default().to_tiff_with(&Tiff::default(), vec![(tag, vec![value])]);
    let cmyk = Picture {
        ink: Ink::Cmyk,
        ..Default::default()
    };
    let floats = Picture::default().to_tiff_with(
        &Tiff::default(),
        vec![(258, vec![32; 3]), (339, vec![3; 3])],
    );
    for (name, file, code) in [
        ("CMYK", cmyk.to_tiff(), ImageColorsUnsupported),
        ("32 bits", floats, ImageUnsupported),
        ("Lab", with(262, 8), ImageUnsupported),
        ("JPEG inside", with(259, 7), ImageUnsupported),
        ("fax", with(259, 4), ImageUnsupported),
        ("bits turned around", with(266, 2), ImageUnsupported),
        ("BigTIFF", b"II+\0\x08\0\0\0".to_vec(), ImageUnsupported),
        ("too few channels", with(277, 1), ImageCorrupt),
        ("no width", with(256, 0), ImageCorrupt),
    ] {
        assert_eq!(error(file), code, "{name}");
    }
}

#[test]
fn damaged_files_are_not_shown_in_part() {
    for (format, write) in FORMATS {
        let file = write(&Picture::default());
        for length in [file.len() / 2, file.len() - 60] {
            let code = error(file[..length].to_vec());
            assert_eq!(code, ErrorCode::ImageCorrupt, "{format}, {length} bytes");
        }
    }
    // The directory comes last in many files.
    let cut = [&b"II*\0"[..], &100_000_u32.to_le_bytes(), &[7; 1000]].concat();
    assert_eq!(error(cut), ErrorCode::ImageCorrupt);
    for compression in [Compression::Lzw, Compression::Deflate] {
        let tiff = Tiff {
            compression,
            ..Default::default()
        };
        let mut file = Picture::default().to_tiff_with(&tiff, Vec::new());
        let middle = file.len() - 200;
        file.truncate(middle);
        assert_eq!(error(file), ErrorCode::ImageCorrupt, "{compression:?}");
    }
}

/// They say that they are huge, and have nothing else. Trying to read them would
/// be a different error.
#[test]
fn the_size_is_checked_first() {
    // 65535 x 2000 pixels fit with 8 bits, and not with 16.
    let tiff = |bits, height| {
        let picture = Picture {
            bits,
            ..Default::default()
        };
        let size = vec![(256, vec![65_535]), (257, vec![height])];
        error(picture.to_tiff_with(&Tiff::default(), size))
    };
    assert_eq!(tiff(16, 2000), ErrorCode::ImageTooLarge);
    assert_eq!(tiff(8, 65_535), ErrorCode::ImageTooLarge);
    assert_eq!(tiff(8, 2000), ErrorCode::ImageCorrupt);

    let mut png = Picture::default().to_png();
    png[16..24].copy_from_slice(&[0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff]);
    let crc = anthotype_samples::crc(&png[12..29]);
    png[29..33].copy_from_slice(&crc.to_be_bytes());
    assert_eq!(error(png), ErrorCode::ImageTooLarge);

    let mut webp = Picture::default().to_webp();
    // The size of the canvas is after the signature, and is one less.
    let start = webp.windows(4).position(|v| v == b"VP8L").unwrap() + 9;
    webp[start..start + 4].copy_from_slice(&(16_383_u32 | 16_383 << 14).to_le_bytes());
    assert_eq!(error(webp), ErrorCode::ImageTooLarge);
}

/// Photoshop keeps the layers of a photo in a TIFF, and there is no end to the
/// lengths in damaged files.
#[test]
fn lengths_in_a_tiff_are_not_trusted() {
    let mut file = Picture {
        shot: true,
        ..Default::default()
    }
    .to_tiff();
    let whole = open(file.clone());
    let entries = usize::from(u16::from_le_bytes([file[8], file[9]]));
    let at = |i: usize| 10 + 12 * i;
    let model = (0..entries)
        .find(|i| file[at(*i)..at(*i) + 2] == 272_u16.to_le_bytes())
        .unwrap();
    file[at(model) + 4..at(model) + 8].fill(0xff);
    let photo = open(file);
    assert_eq!(photo.samples, whole.samples);
    assert_eq!(photo.shot.model, None);
    assert_eq!(photo.shot.make, whole.shot.make);
    assert_eq!(photo.shot.place, whole.shot.place);
}
