use anthotype_frame::{Fraction, Place, Shot};
use rawler::RawImage;
use rawler::exif::{Exif, ExifGPS};
use rawler::formats::tiff::Rational;

/// Longer than any name, so that a damaged file cannot fill the exported one.
const MAX_TEXT: usize = 200;

pub fn read_shot(image: &RawImage, exif: &Exif) -> Shot {
    let (time, subseconds, offset) = read_time(exif);
    Shot {
        make: text(Some(&image.make)),
        model: text(Some(&image.model)),
        lens_make: text(exif.lens_make.as_ref()),
        lens_model: text(exif.lens_model.as_ref()),
        time,
        subseconds,
        offset,
        exposure_time: known(exif.exposure_time.as_ref()),
        aperture: known(exif.fnumber.as_ref()),
        iso: read_iso(exif),
        exposure_compensation: exif
            .exposure_bias
            .as_ref()
            .filter(|bias| bias.d != 0)
            .map(|bias| [bias.n, bias.d]),
        focal_length: known(exif.focal_length.as_ref()),
        place: exif.gps.as_ref().and_then(read_place),
    }
}

/// What rawler returns for a text it cannot read.
const UNREADABLE: &str = "!!!INVALID UTF8!!!";

/// Cameras fill empty fields with spaces or dashes.
fn text(value: Option<&String>) -> Option<String> {
    let clean: String = value?.chars().filter(|c| !c.is_control()).collect();
    let clean: String = clean.trim().chars().take(MAX_TEXT).collect();
    let says_something = clean.contains(char::is_alphanumeric) && clean != UNREADABLE;
    says_something.then_some(clean)
}

fn fraction(value: &Rational) -> Option<Fraction> {
    (value.d != 0).then_some([value.n, value.d])
}

/// Zero is what cameras write when they do not know, for example the aperture
/// of a lens without contacts.
fn known(value: Option<&Rational>) -> Option<Fraction> {
    fraction(value?).filter(|[numerator, _]| *numerator != 0)
}

/// The time in the form of EXIF. Some cameras separate its parts differently.
/// `None` for the zeros and spaces of a clock that was never set.
fn normal_time(time: &str) -> Option<String> {
    let bytes: &[u8; 19] = time.as_bytes().try_into().ok()?;
    let mut normal = String::new();
    for (i, &c) in bytes.iter().enumerate() {
        let (expected, separator) = match i {
            4 | 7 => (":-", ':'),
            10 => (" T", ' '),
            13 | 16 => (":", ':'),
            _ if c.is_ascii_digit() => {
                normal.push(c.into());
                continue;
            }
            _ => return None,
        };
        if !expected.contains(char::from(c)) {
            return None;
        }
        normal.push(separator);
    }
    let number = |from: usize, len: usize| normal[from..from + len].parse::<u32>().ok();
    let is_time = number(0, 4)? > 0
        && (1..=12).contains(&number(5, 2)?)
        && (1..=31).contains(&number(8, 2)?)
        && number(11, 2)? < 24
        && number(14, 2)? < 60
        // 60 is a leap second.
        && number(17, 2)? <= 60;
    is_time.then_some(normal)
}

/// Such as "+08:00".
fn is_offset(text: &String) -> bool {
    let [sign, h1, h2, b':', m1, m2] = text.as_bytes() else {
        return false;
    };
    matches!(sign, b'+' | b'-') && [h1, h2, m1, m2].iter().all(|c| c.is_ascii_digit())
}

type Time = (Option<String>, Option<String>, Option<String>);

/// The time that the library sorts by: of the shot, or else when it was
/// digitized. Subseconds and offset belong to it.
fn read_time(exif: &Exif) -> Time {
    let times = [
        (
            &exif.date_time_original,
            &exif.sub_sec_time_original,
            &exif.offset_time_original,
        ),
        (
            &exif.create_date,
            &exif.sub_sec_time_digitized,
            &exif.offset_time_digitized,
        ),
    ];
    for (time, subseconds, offset) in times {
        let Some(time) = text(time.as_ref()).and_then(|time| normal_time(&time)) else {
            continue;
        };
        let is_number = |text: &String| text.bytes().all(|c| c.is_ascii_digit());
        return (
            Some(time),
            text(subseconds.as_ref()).filter(is_number),
            text(offset.as_ref()).filter(is_offset),
        );
    }
    (None, None, None)
}

fn read_iso(exif: &Exif) -> Option<u32> {
    // The usual field ends here. Higher ones are in the others.
    let end = u32::from(u16::MAX);
    let usual = exif.iso_speed_ratings.map(u32::from);
    [
        usual.filter(|iso| *iso < end),
        exif.recommended_exposure_index,
        exif.iso_speed,
        usual,
    ]
    .into_iter()
    .flatten()
    .find(|iso| *iso != 0)
}

fn read_place(gps: &ExifGPS) -> Option<Place> {
    let angle = |parts: &Option<[Rational; 3]>| -> Option<[Fraction; 3]> {
        let [degrees, minutes, seconds] = parts.as_ref()?;
        Some([fraction(degrees)?, fraction(minutes)?, fraction(seconds)?])
    };
    let is_negative = |side: &Option<String>, positive: &str, negative: &str| {
        let side = side.as_ref()?.trim_matches(['\0', ' ']);
        (side == positive || side == negative).then_some(side == negative)
    };
    Some(Place {
        latitude: angle(&gps.gps_latitude)?,
        is_south: is_negative(&gps.gps_latitude_ref, "N", "S")?,
        longitude: angle(&gps.gps_longitude)?,
        is_west: is_negative(&gps.gps_longitude_ref, "E", "W")?,
        altitude: gps.gps_altitude.as_ref().and_then(fraction),
        is_below_sea: gps.gps_altitude_ref == Some(1),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fields_that_cameras_left_empty() {
        let zero = || Some(Rational::new(0, 10));
        let broken = || Some(Rational::new(1, 0));
        let text = |text: &str| Some(text.to_string());
        assert_eq!(known(zero().as_ref()), None);
        assert_eq!(known(broken().as_ref()), None);
        for empty in ["", "   ", "----", UNREADABLE] {
            assert_eq!(super::text(text(empty).as_ref()), None);
        }
        assert_eq!(super::text(text("a\0b ").as_ref()), text("ab"));

        let place = |side: &str, seconds| ExifGPS {
            gps_latitude: Some([Rational::new(1, 1), Rational::new(2, 1), seconds]),
            gps_latitude_ref: text(side),
            gps_longitude: Some([
                Rational::new(3, 1),
                Rational::new(4, 1),
                Rational::new(5, 1),
            ]),
            gps_longitude_ref: text("E"),
            ..Default::default()
        };
        assert!(read_place(&place("N", Rational::new(0, 1))).is_some());
        assert!(read_place(&place("", Rational::new(0, 1))).is_none());
        assert!(read_place(&place("N", Rational::new(0, 0))).is_none());
        assert!(read_place(&ExifGPS::default()).is_none());
    }

    #[test]
    fn the_time_is_the_one_the_library_sorts_by() {
        let text = |text: &str| Some(text.to_string());
        let digitized = |original: &str| Exif {
            date_time_original: text(original),
            offset_time_original: text("+01:00"),
            create_date: text("2015:01:02 03:04:05"),
            sub_sec_time_digitized: text("12"),
            offset_time_digitized: text("   :  "),
            ..Default::default()
        };
        for unset in [
            "0000:00:00 00:00:00",
            "2026:00:00 00:00:00",
            "    :  :     :  :  ",
            "",
        ] {
            let expected = (text("2015:01:02 03:04:05"), text("12"), None);
            assert_eq!(read_time(&digitized(unset)), expected);
        }
        let original = "2014:01:02 03:04:05";
        let expected = (text(original), None, text("+01:00"));
        // Hasselblad and Phase One write it differently.
        for original in [original, "2014-01-02T03:04:05", "2014-01-02 03:04:05"] {
            assert_eq!(read_time(&digitized(original)), expected);
        }
        assert_eq!(read_time(&Exif::default()), (None, None, None));
    }

    #[test]
    fn a_high_iso_is_in_another_field() {
        let exif = |usual, recommended| Exif {
            iso_speed_ratings: usual,
            recommended_exposure_index: recommended,
            ..Default::default()
        };
        assert_eq!(read_iso(&exif(Some(200), Some(100))), Some(200));
        assert_eq!(read_iso(&exif(Some(65_535), Some(102_400))), Some(102_400));
        assert_eq!(read_iso(&exif(Some(65_535), None)), Some(65_535));
        assert_eq!(read_iso(&exif(Some(65_535), Some(0))), Some(65_535));
        assert_eq!(read_iso(&exif(Some(0), Some(800))), Some(800));
        assert_eq!(read_iso(&exif(Some(0), None)), None);
    }
}
