//! Compares decoded synthetic files with the values they were made from.

use anthotype_frame::{AsShotSource, ErrorCode, RawFrame, Rect, color};
use anthotype_samples::{HEIGHT, LOCAL_GAIN_WEIGHTS, Sample, WIDTH, WhiteBalanceTag};

fn decode(sample: &Sample) -> RawFrame {
    anthotype_raw::decode(sample.to_dng()).unwrap()
}

fn assert_close(actual: [f64; 3], expected: [f64; 3]) {
    for (a, e) in actual.iter().zip(expected) {
        assert!(
            (a - e).abs() < 1e-5,
            "expected {expected:?}, got {actual:?}"
        );
    }
}

#[test]
fn levels_pattern_and_areas_follow_the_active_area() {
    let info = decode(&Sample {
        cfa: "GRBG",
        border: [3, 5],
        black: [256, 260, 264, 268],
        orientation: 6,
        ..Default::default()
    })
    .info;
    assert_eq!((info.width, info.height), (WIDTH + 3, HEIGHT + 5));
    let shown = Rect {
        x: 3,
        y: 5,
        width: WIDTH,
        height: HEIGHT,
    };
    assert_eq!((info.active_area, info.crop), (shown, shown));
    // The border is odd both ways, so the sensor corner has the diagonal
    // neighbor of what the active area starts with.
    assert_eq!(info.cfa, "GBRG");
    assert_eq!(info.black, [268.0, 264.0, 260.0, 256.0]);
    assert_eq!(info.white, [16_000.0; 4]);
    assert_eq!(info.orientation, 6);
    assert_eq!(info.model, "Synthetic");
    assert_eq!(info.warnings, Vec::<String>::new());
}

#[test]
fn all_bayer_patterns() {
    for cfa in ["RGGB", "BGGR", "GRBG", "GBRG"] {
        let sample = Sample {
            cfa,
            ..Default::default()
        };
        assert_eq!(decode(&sample).info.cfa, cfa);
    }
}

#[test]
fn white_xy_alone_gives_the_right_balance() {
    let sample = Sample {
        white_balance: WhiteBalanceTag::WhiteXy,
        white_xy: [0.4000, 0.3900],
        ..Default::default()
    };
    let as_shot = decode(&sample).info.as_shot;
    assert_eq!(as_shot.source, AsShotSource::WhiteXy);
    assert_close(as_shot.neutral, sample.neutral());
}

#[test]
fn neutral_gives_balance_and_white_point() {
    let sample = Sample {
        white_xy: color::D50,
        ..Default::default()
    };
    let as_shot = decode(&sample).info.as_shot;
    assert_eq!(as_shot.source, AsShotSource::Neutral);
    assert_close(as_shot.neutral, sample.neutral());
    let [x, y] = as_shot.white_xy;
    assert_close([x, y, 0.0], [color::D50[0], color::D50[1], 0.0]);
}

#[test]
fn missing_balance_falls_back_to_daylight_and_says_so() {
    let info = decode(&Sample {
        white_balance: WhiteBalanceTag::Missing,
        ..Default::default()
    })
    .info;
    assert_eq!(info.as_shot.source, AsShotSource::Daylight);
    assert_eq!(info.warnings.len(), 1);
}

#[test]
fn gain_map_matches_its_formula() {
    // An odd border moves every map to another position on the sensor.
    for (border, first) in [([0, 0], 0), ([1, 0], 1), ([0, 1], 2)] {
        let info = decode(&Sample {
            gain_map: true,
            border,
            ..Default::default()
        })
        .info;
        let map = info.gain_map.unwrap();
        assert_eq!((map.columns, map.rows), (5, 4));
        // Second point from the left, last row: x = 1/4, y = 1.
        let actual = map.gains[3 * 5 + 1];
        for (sensor, gain) in actual.into_iter().enumerate() {
            let expected = Sample::gain(sensor ^ first, 0.25, 1.0) as f32;
            assert!((gain - expected).abs() < 1e-6, "{border:?} {actual:?}");
        }
    }
}

#[test]
fn gain_maps_for_a_part_of_the_photo_are_left_out() {
    let info = decode(&Sample {
        gain_map: true,
        gain_area: [HEIGHT / 2, WIDTH],
        ..Default::default()
    })
    .info;
    assert_eq!(info.gain_map, None);
    assert_eq!(info.warnings.len(), 4, "{:?}", info.warnings);
}

#[test]
fn look_matches_what_was_written() {
    let info = decode(&Sample {
        look_table: true,
        local_gain: true,
        ..Default::default()
    })
    .info;
    assert_eq!(info.warnings, Vec::<String>::new());
    let look = info.look;
    assert_eq!(look.tone_curve, Some(vec![[0.0, 0.0], [1.0, 1.0]]));

    let map = look.local_gain.unwrap();
    assert_eq!((map.columns, map.rows, map.steps), (4, 3, 9));
    assert_eq!(map.input_weights, LOCAL_GAIN_WEIGHTS);
    // Last column of the second row, fourth factor: x = 1, y = 1/2.
    let gain = map.gains[(4 + 3) * 9 + 3].to_f64();
    let expected = Sample::local_gain(1.0, 0.5, 3.0 / 9.0);
    assert!((gain - expected).abs() < 1e-3, "{gain}, not {expected}");

    let table = look.table.unwrap();
    assert_eq!((table.hues, table.saturations, table.values), (6, 3, 5));
    assert!(table.srgb_value);
    // Fifth value, any hue, second saturation.
    let entry = table.entries[(4 * 6 + 2) * 3 + 1].map(f64::from);
    for (actual, expected) in entry.into_iter().zip(Sample::look_change(0.5, 1.0)) {
        assert!((actual - expected).abs() < 1e-2, "{entry:?}");
    }
}

#[test]
fn unusable_tone_curves_are_left_out() {
    for points in [
        vec![[0.0, 0.0]],
        vec![[0.0, 0.0], [0.0, 0.5], [1.0, 1.0]],
        vec![[0.0, 0.0], [1.0, f32::NAN]],
    ] {
        let info = decode(&Sample {
            tone_curve: Some(points),
            ..Default::default()
        })
        .info;
        assert_eq!(info.look.tone_curve, None);
        assert_eq!(info.warnings, ["ProfileToneCurve not applied"]);
    }
}

#[test]
fn bad_files_have_fixed_codes() {
    let mut damaged = Sample::default().to_dng();
    damaged.truncate(damaged.len() / 2);
    for (name, file, code) in [
        ("damaged", damaged, ErrorCode::RawCorrupt),
        ("empty", vec![], ErrorCode::RawUnsupported),
        ("text", b"not a photo".repeat(50), ErrorCode::RawUnsupported),
        (
            "x-trans",
            anthotype_samples::x_trans_dng(),
            ErrorCode::RawSensorUnsupported,
        ),
    ] {
        let error = anthotype_raw::decode(file).unwrap_err();
        assert_eq!(error.code, code, "{name}: {error}");
    }
}

#[test]
fn damaged_headers_never_crash() {
    let file = Sample {
        gain_map: true,
        local_gain: true,
        own_light: Some(color::D50),
        ..Default::default()
    }
    .to_dng();
    let directory = 10..10 + usize::from(file[8]) * 12;
    // Flips every byte of the header in turn. Any result is fine: this fails
    // only when the process ends or hangs.
    for i in 0..file.len().min(1200) {
        // rawler reserves memory for the value count of an entry without
        // checking it. That ends the process here; in the page it only ends
        // the worker, which editor.spec.ts covers.
        if directory.contains(&i) && matches!((i - directory.start) % 12, 4..8) {
            continue;
        }
        let mut damaged = file.clone();
        damaged[i] ^= 0xff;
        let _ = anthotype_raw::decode(damaged);
    }
}
