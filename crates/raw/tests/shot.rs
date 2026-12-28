//! What a file says about the shot, compared with what was put into it.

use anthotype_frame::{Place, Shot};
use anthotype_samples::{Sample, orf};

/// The denominator of all fractions in the synthetic files.
const D: u32 = 1_000_000;

fn expected() -> Shot {
    Shot {
        make: Some("anthotype".into()),
        model: Some("Synthetic".into()),
        lens_make: Some("Google".into()),
        lens_model: Some("Synthetic back camera 6.9mm f/1.7".into()),
        time: Some("2026:06:18 08:47:35".into()),
        subseconds: Some("240".into()),
        offset: Some("+08:00".into()),
        exposure_time: Some([8_000, D]),
        aperture: Some([1_700_000, D]),
        iso: Some(125),
        exposure_compensation: Some([-700_000, D as i32]),
        focal_length: Some([6_900_000, D]),
        place: Some(Place {
            latitude: [[25 * D, D], [2 * D, D], [12_340_000, D]],
            is_south: false,
            longitude: [[121 * D, D], [33 * D, D], [56_780_000, D]],
            is_west: true,
            altitude: Some([12_300_000, D]),
            is_below_sea: true,
        }),
    }
}

#[test]
fn a_dng_with_everything() {
    let sample = Sample {
        shot: true,
        ..Default::default()
    };
    let frame = anthotype_raw::decode(sample.to_dng()).unwrap();
    assert_eq!(frame.shot, expected());
    // What reports are made from must not have the place.
    let info = format!("{:?}", frame.info);
    assert!(!info.contains("12340000") && !info.contains("25000000"));
    assert!(!format!("{:?}", frame.shot).contains("12340000"));
}

#[test]
fn an_orf_with_everything() {
    let frame = anthotype_raw::decode(orf()).unwrap();
    assert_eq!(frame.info.model, "E-M5 Mark II");
    assert_eq!(frame.info.orientation, 8);
    assert!(frame.samples.iter().all(|v| *v == 1000));
    let shot = Shot {
        // The way the camera writes them, like in its own JPEGs.
        make: Some("OLYMPUS IMAGING CORP.".into()),
        model: Some("E-M5MarkII".into()),
        ..expected()
    };
    assert_eq!(frame.shot, shot);
}

#[test]
fn a_file_without_any() {
    let frame = anthotype_raw::decode(Sample::default().to_dng()).unwrap();
    let shot = Shot {
        make: Some("anthotype".into()),
        model: Some("Synthetic".into()),
        ..Default::default()
    };
    assert_eq!(frame.shot, shot);
}
