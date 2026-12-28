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

/// Cameras fill empty fields with spaces.
fn text(value: Option<&String>) -> Option<String> {
    let clean: String = value?.chars().filter(|c| !c.is_control()).collect();
    let clean: String = clean.trim().chars().take(MAX_TEXT).collect();
    (!clean.is_empty()).then_some(clean)
}

fn fraction(value: &Rational) -> Option<Fraction> {
    (value.d != 0).then_some([value.n, value.d])
}

/// Zero is what cameras write when they do not know, for example the aperture
/// of a lens without contacts.
fn known(value: Option<&Rational>) -> Option<Fraction> {
    fraction(value?).filter(|[numerator, _]| *numerator != 0)
}

/// Whether the text has a digit for every 0 of the pattern, and is the same
/// otherwise.
fn looks_like(text: &str, pattern: &str) -> bool {
    text.len() == pattern.len()
        && text.bytes().zip(pattern.bytes()).all(|(c, wanted)| {
            if wanted == b'0' {
                c.is_ascii_digit()
            } else {
                c == wanted
            }
        })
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
        // A camera whose clock was never set writes zeros.
        let is_time =
            |time: &String| looks_like(time, "0000:00:00 00:00:00") && !time.starts_with("0000");
        let Some(time) = text(time.as_ref()).filter(is_time) else {
            continue;
        };
        let is_number = |text: &String| text.bytes().all(|c| c.is_ascii_digit());
        let is_offset = |text: &String| looks_like(text, "+00:00") || looks_like(text, "-00:00");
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
    let usual = exif.iso_speed_ratings.filter(|iso| *iso < u16::MAX);
    usual
        .map(u32::from)
        .or(exif.recommended_exposure_index)
        .or(exif.iso_speed)
        .or(exif.iso_speed_ratings.map(u32::from))
        .filter(|iso| *iso != 0)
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
        assert_eq!(super::text(text("   ").as_ref()), None);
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
        for unset in ["0000:00:00 00:00:00", "    :  :     :  :  ", ""] {
            let expected = (text("2015:01:02 03:04:05"), text("12"), None);
            assert_eq!(read_time(&digitized(unset)), expected);
        }
        let original = "2014:01:02 03:04:05";
        let expected = (text(original), None, text("+01:00"));
        assert_eq!(read_time(&digitized(original)), expected);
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
        assert_eq!(read_iso(&exif(Some(0), None)), None);
    }
}
