use anthotype_frame::ErrorCode;
use anthotype_photo::{avif_info, format_name, open, read_avif};
use anthotype_samples::{Picture, Profile};

fn picture() -> Picture {
    Picture {
        profile: Some(Profile::DisplayP3),
        orientation: 6,
        shot: true,
        ..Default::default()
    }
}

#[test]
fn only_the_page_opens_avif() {
    let file = picture().to_avif();
    assert_eq!(format_name(&file), Some("AVIF"));
    let error = open(file).unwrap_err();
    assert_eq!(error.code, ErrorCode::ImageUnsupported);
    assert!(error.message.contains("page"), "{error}");
}

#[test]
fn the_shot_comes_along() {
    let shot = read_avif(&picture().to_avif()).unwrap();
    assert_eq!(shot, open(picture().to_jpeg()).unwrap().shot);
    // The browser turns the picture.
    let info = avif_info(&shot, 64, 96, true);
    assert_eq!((&*info.make, info.orientation), ("anthotype", 1));
    assert_eq!(info.color.profile, "Display P3");
}

#[test]
fn a_huge_picture_is_rejected() {
    let mut file = picture().to_avif();
    let size = file.windows(4).position(|v| v == b"ispe").unwrap() + 8;
    file[size..size + 8].copy_from_slice(&[0, 0, 0xff, 0xff, 0, 0, 0xff, 0xff]);
    let error = read_avif(&file).unwrap_err();
    assert_eq!(error.code, ErrorCode::ImageTooLarge);
}

#[test]
fn a_damaged_file_has_no_shot() {
    let file = picture().to_avif();
    for length in 0..file.len() {
        let shot = read_avif(&file[..length]).unwrap();
        assert!(length > file.len() - 100 || shot.make.is_none(), "{length}");
    }
}

/// Phones may name the general form first, and AVIF only as one of the others.
#[test]
fn the_other_brands_count_too() {
    let mut file = picture().to_avif();
    file[8..12].copy_from_slice(b"mif1");
    assert_eq!(format_name(&file), Some("AVIF"));
    let heic = b"\0\0\0\x18ftypmif1\0\0\0\0mif1heic";
    assert_eq!(format_name(heic), Some("HEIC"));
}
