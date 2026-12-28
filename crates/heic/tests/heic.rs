//! The files were made by libheif with known colors, see crates/samples/src/heic.rs.

#[path = "../../photo/tests/common/mod.rs"]
mod common;

use anthotype_frame::{ErrorCode, PhotoFrame, SampleData};
use anthotype_heic::decode;
use anthotype_samples::heic::{self, CUT, TILES_TIMES};
use anthotype_samples::{HEIGHT, Picture, Profile, Random, WIDTH};
use common::{assert_columns, assert_patches, info, render};

/// The file with another number, which stands this far behind the name of a part.
fn with(file: &[u8], name: &[u8; 4], distance: usize, number: &[u8]) -> Vec<u8> {
    let mut file = file.to_vec();
    let places: Vec<usize> = file
        .windows(4)
        .enumerate()
        .filter(|(_, part)| part == name)
        .map(|(at, _)| at + 4 + distance)
        .collect();
    assert!(!places.is_empty());
    for at in places {
        file[at..at + number.len()].copy_from_slice(number);
    }
    file
}

/// As an iPhone saves it. The orientation is in there twice.
#[test]
fn tiles_in_display_p3_are_turned_once() {
    let photo = decode(heic::TILES).unwrap();
    let file = info(&photo);
    assert_eq!((file.width, file.height, file.orientation), (192, 128, 6));
    assert_eq!(file.color.profile, "Display P3");
    assert!(file.warnings.is_empty());
    assert!(matches!(photo.samples, SampleData::Eight(_)));

    // The colors and the shot are the same as in the JPEG.
    let jpeg = Picture {
        profile: Some(Profile::DisplayP3),
        orientation: 6,
        shot: true,
        ..Default::default()
    };
    let jpeg = anthotype_photo::open(jpeg.to_jpeg()).unwrap();
    assert_eq!(photo.shot, jpeg.shot);
    assert_eq!(file.color, info(&jpeg).color);

    let picture = render(&photo);
    assert_eq!((picture.width, picture.height), (128, 192));
    let place = |x, y| ((HEIGHT - 1 - y) * TILES_TIMES, x * TILES_TIMES);
    assert_patches(&picture, "tiles", |rgb| rgb, place);
}

/// Each number for that is in src/orientation.rs.
#[test]
fn a_mirrored_picture_with_a_color_code() {
    let turned = |x, y| (HEIGHT - 1 - y, WIDTH - 1 - x);
    let photo = decode(heic::MIRRORED).unwrap();
    assert_eq!(info(&photo).orientation, 7);
    assert_eq!(info(&photo).color.profile, "Display P3");
    let picture = render(&photo);
    assert_patches(&picture, "mirrored", |rgb| rgb, turned);
}

#[test]
fn transparent_parts_are_white() {
    for (name, file) in [
        ("straight", heic::TRANSPARENT),
        ("premultiplied", heic::PREMULTIPLIED),
    ] {
        let picture = render(&decode(file).unwrap());
        assert_columns(&picture, name, Picture::on_white, |x, y| (x, y));
    }
}

#[test]
fn a_gray_profile() {
    let photo = decode(heic::GRAY).unwrap();
    assert!(info(&photo).warnings.is_empty());
    let picture = render(&photo);
    assert_patches(
        &picture,
        "gray",
        |rgb| [Picture::gray(rgb); 3],
        |x, y| (x, y),
    );
}

/// As cameras save it, apart from the losses.
#[test]
fn ten_bits_with_fewer_colors_are_cut_and_turned() {
    let photo = decode(heic::CUT_DEEP).unwrap();
    let [left, top, width, height] = CUT;
    let file = info(&photo);
    assert_eq!(
        (file.width, file.height, file.orientation),
        (width, height, 6)
    );
    assert!(matches!(photo.samples, SampleData::Sixteen(_)));
    let place = |x, y| (height - 1 - (y - top), x - left);
    assert_patches(&render(&photo), "cut", |rgb| rgb, place);
}

#[test]
fn ten_bits_stay() {
    let photo = decode(heic::DEEP).unwrap();
    let SampleData::Sixteen(samples) = &photo.samples else {
        panic!("only 8 bits are left");
    };
    let mut pixels = samples.as_chunks::<3>().0.iter();
    for y in 0..HEIGHT {
        for x in 0..WIDTH {
            let expected = heic::deep_color(x, y);
            let found = pixels.next().unwrap();
            for (expected, found) in expected.into_iter().zip(found) {
                // The file has no losses, so only the step from 10 to 16 bits is
                // left, which may be off by its rounding.
                let expected = f64::from(expected) * 65_535.0 / 1023.0;
                let difference = (expected - f64::from(*found)).abs();
                assert!(difference <= 4.0, "{x}, {y}: {expected} and {found}");
            }
        }
    }
}

#[test]
fn the_picture_is_the_one_of_libheif() {
    let eight = |photo: PhotoFrame| match photo.samples {
        SampleData::Eight(samples) => samples,
        SampleData::Sixteen(_) => panic!("the file has 8 bits"),
    };
    let ours = eight(decode(heic::TEXTURED).unwrap());
    let reference = heic::TEXTURED_BY_LIBHEIF.to_vec();
    let theirs = eight(anthotype_photo::open(reference).unwrap());
    let mut cast = [0.0; 3];
    for (ours, theirs) in ours
        .as_chunks::<3>()
        .0
        .iter()
        .zip(theirs.as_chunks::<3>().0)
    {
        let difference = [0, 1, 2].map(|c| f64::from(ours[c]) - f64::from(theirs[c]));
        // The brightness is what the file has for each pixel. Rounding to 8 bits
        // changes each channel by up to 0.5 on both sides, so it can be off by 1.
        let brightness = 0.299 * difference[0] + 0.587 * difference[1] + 0.114 * difference[2];
        assert!(brightness.abs() <= 1.0, "{ours:?} and {theirs:?}");
        for (sum, difference) in cast.iter_mut().zip(difference) {
            *sum += difference;
        }
    }
    // Four pixels share a color. libheif repeats it, and this decoder blends it with
    // the next one, so single pixels differ. On average there is less than half a
    // step, which is what rounding can do.
    let pixels = f64::from(WIDTH * HEIGHT);
    assert!(cast.iter().all(|sum| sum.abs() / pixels < 0.5), "{cast:?}");
}

#[test]
fn hdr_is_shown_up_to_white() {
    // Rec.2020 with the curve for HDR, and the matrix stays.
    let file = with(heic::DEEP, b"nclx", 0, &[0, 9, 0, 16]);
    let photo = decode(&file).unwrap();
    let info = info(&photo);
    assert_eq!(info.color.profile, "Rec.2020");
    assert!(info.warnings[0].contains("HDR"), "{:?}", info.warnings);
}

#[test]
fn what_cannot_be_opened_says_why() {
    let huge = [0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff];
    let mut video = b"\0\0\0\x14ftyphevc\0\0\0\0hevc".to_vec();
    video.extend(b"\0\0\0\x08moov");
    for (name, file, code) in [
        (
            "huge",
            with(heic::DEEP, b"ispe", 4, &huge),
            ErrorCode::ImageTooLarge,
        ),
        (
            "huge inside",
            heic::HUGE_INSIDE.to_vec(),
            ErrorCode::ImageTooLarge,
        ),
        (
            "huge transparency",
            heic::HUGE_ALPHA.to_vec(),
            ErrorCode::ImageTooLarge,
        ),
        // The two last properties the other way around, and half a turn, after which
        // the cut would still fit.
        (
            "turned before it is cut",
            with(
                &with(heic::CUT_DEEP, b"irot", 0, &[2]),
                b"ipma",
                15,
                &[0x86, 0x85],
            ),
            ErrorCode::ImageUnsupported,
        ),
        ("video", video, ErrorCode::ImageUnsupported),
        (
            "codec",
            with(heic::DEEP, b"infe", 8, b"jpeg"),
            ErrorCode::ImageUnsupported,
        ),
        // The last property of the first tile becomes the turn of the picture.
        (
            "turned tile",
            with(heic::TILES, b"ipma", 21, &[6]),
            ErrorCode::ImageUnsupported,
        ),
        (
            "nothing",
            b"\0\0\0\x14ftypheic\0\0\0\0heic".to_vec(),
            ErrorCode::ImageCorrupt,
        ),
        ("half", heic::DEEP[..2500].to_vec(), ErrorCode::ImageCorrupt),
    ] {
        let error = decode(&file).unwrap_err();
        assert_eq!(
            (error.code, &*error.stage),
            (code, "decode"),
            "{name}: {error}"
        );
    }
}

/// On WebAssembly nothing can be caught, so none of these may panic.
#[test]
fn damaged_files_never_crash() {
    for file in [heic::TILES, heic::MIRRORED, heic::TRANSPARENT, heic::DEEP] {
        for length in 0..file.len() {
            let _ = decode(&file[..length]);
        }
        let mut random = Random::new(1);
        for _ in 0..2000 {
            let mut file = file.to_vec();
            for _ in 0..3 {
                let at = (random.uniform() * file.len() as f64) as usize;
                file[at] = (random.uniform() * 256.0) as u8;
            }
            let _ = decode(&file);
        }
    }
}
