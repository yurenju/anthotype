//! Writes what is known about the shot. This is a new block with only these
//! fields. A copy of the one in the original could have things that nobody
//! expects, such as serial numbers, names and the place.

use anthotype_frame::{Fraction, Place, Shot};

const MAKE: u16 = 0x010F;
const MODEL: u16 = 0x0110;
const ORIENTATION: u16 = 0x0112;
const EXIF_DIRECTORY: u16 = 0x8769;
const GPS_DIRECTORY: u16 = 0x8825;

const EXPOSURE_TIME: u16 = 0x829A;
const APERTURE: u16 = 0x829D;
const ISO: u16 = 0x8827;
const SENSITIVITY_TYPE: u16 = 0x8830;
const RECOMMENDED_EXPOSURE_INDEX: u16 = 0x8832;
const EXIF_VERSION: u16 = 0x9000;
const TIME: u16 = 0x9003;
const OFFSET: u16 = 0x9011;
const EXPOSURE_COMPENSATION: u16 = 0x9204;
const FOCAL_LENGTH: u16 = 0x920A;
const SUBSECONDS: u16 = 0x9291;
const LENS_MAKE: u16 = 0xA433;
const LENS_MODEL: u16 = 0xA434;

const GPS_VERSION: u16 = 0;
const LATITUDE_SIDE: u16 = 1;
const LATITUDE: u16 = 2;
const LONGITUDE_SIDE: u16 = 3;
const LONGITUDE: u16 = 4;
const ALTITUDE_SIDE: u16 = 5;
const ALTITUDE: u16 = 6;

/// Type number, how many, and the bytes of a value.
struct Value(u16, usize, Vec<u8>);

fn bytes(values: &[u8]) -> Value {
    Value(1, values.len(), values.to_vec())
}
fn text(value: &str) -> Value {
    Value(2, value.len() + 1, [value.as_bytes(), b"\0"].concat())
}
fn short(value: u16) -> Value {
    Value(3, 1, value.to_le_bytes().to_vec())
}
fn long(value: u32) -> Value {
    Value(4, 1, value.to_le_bytes().to_vec())
}
fn fractions(values: &[Fraction]) -> Value {
    let bytes = values.as_flattened().iter().flat_map(|v| v.to_le_bytes());
    Value(5, values.len(), bytes.collect())
}

/// The tags have to be in order.
type Directory = Vec<(u16, Value)>;

/// The contents of the EXIF block, a TIFF file without a picture.
pub(crate) fn exif(shot: &Shot) -> Vec<u8> {
    let mut main: Directory = Vec::new();
    let mut add = |tag, value: Option<Value>| main.extend(value.map(|value| (tag, value)));
    add(MAKE, shot.make.as_deref().map(text));
    add(MODEL, shot.model.as_deref().map(text));
    // The pixels are already turned.
    add(ORIENTATION, Some(short(1)));
    add(EXIF_DIRECTORY, Some(long(0)));
    add(GPS_DIRECTORY, shot.place.as_ref().map(|_| long(0)));

    let mut directories = vec![main, details(shot)];
    directories.extend(shot.place.as_ref().map(gps));
    write(directories)
}

fn details(shot: &Shot) -> Directory {
    let mut out = Vec::new();
    let mut add = |tag, value: Option<Value>| out.extend(value.map(|value| (tag, value)));
    let fraction = |value: Fraction| fractions(&[value]);
    add(EXPOSURE_TIME, shot.exposure_time.map(fraction));
    add(APERTURE, shot.aperture.map(fraction));
    // Higher ones do not fit, and are in another field as well.
    let high = shot.iso.filter(|iso| *iso >= u32::from(u16::MAX));
    add(
        ISO,
        shot.iso
            .map(|iso| short(iso.try_into().unwrap_or(u16::MAX))),
    );
    const RECOMMENDED: u16 = 2;
    add(SENSITIVITY_TYPE, high.map(|_| short(RECOMMENDED)));
    add(RECOMMENDED_EXPOSURE_INDEX, high.map(long));
    add(EXIF_VERSION, Some(Value(7, 4, b"0232".to_vec())));
    add(TIME, shot.time.as_deref().map(text));
    add(OFFSET, shot.offset.as_deref().map(text));
    add(
        EXPOSURE_COMPENSATION,
        shot.exposure_compensation
            .map(|parts| Value(10, 1, parts.iter().flat_map(|v| v.to_le_bytes()).collect())),
    );
    add(FOCAL_LENGTH, shot.focal_length.map(fraction));
    add(SUBSECONDS, shot.subseconds.as_deref().map(text));
    add(LENS_MAKE, shot.lens_make.as_deref().map(text));
    add(LENS_MODEL, shot.lens_model.as_deref().map(text));
    out
}

fn gps(place: &Place) -> Directory {
    let mut out = vec![
        (GPS_VERSION, bytes(&[2, 3, 0, 0])),
        (LATITUDE_SIDE, text(if place.is_south { "S" } else { "N" })),
        (LATITUDE, fractions(&place.latitude)),
        (LONGITUDE_SIDE, text(if place.is_west { "W" } else { "E" })),
        (LONGITUDE, fractions(&place.longitude)),
    ];
    if let Some(altitude) = place.altitude {
        out.push((ALTITUDE_SIDE, bytes(&[place.is_below_sea.into()])));
        out.push((ALTITUDE, fractions(&[altitude])));
    }
    out
}

/// One directory after the other, each followed by the values that do not fit
/// into its entries. The first one points to the others.
fn write(directories: Vec<Directory>) -> Vec<u8> {
    let mut file = b"II\x2a\0\x08\0\0\0".to_vec();
    let size = |directory: &Directory| {
        let outside = directory.iter().map(|(_, Value(_, _, bytes))| {
            let len = if bytes.len() > 4 { bytes.len() } else { 0 };
            len.next_multiple_of(2)
        });
        2 + directory.len() * 12 + 4 + outside.sum::<usize>()
    };
    let exif_start = file.len() + size(&directories[0]);
    let gps_start = exif_start + size(&directories[1]);
    for directory in directories {
        let mut next_value = file.len() + 2 + directory.len() * 12 + 4;
        let mut values = Vec::new();
        file.extend((directory.len() as u16).to_le_bytes());
        for (tag, Value(kind, count, bytes)) in directory {
            file.extend(tag.to_le_bytes());
            file.extend(kind.to_le_bytes());
            file.extend((count as u32).to_le_bytes());
            let mut field = match tag {
                EXIF_DIRECTORY => (exif_start as u32).to_le_bytes().to_vec(),
                GPS_DIRECTORY => (gps_start as u32).to_le_bytes().to_vec(),
                _ if bytes.len() > 4 => {
                    let at = (next_value as u32).to_le_bytes().to_vec();
                    let len = bytes.len().next_multiple_of(2);
                    next_value += len;
                    values.extend(bytes);
                    values.resize(values.len().next_multiple_of(2), 0);
                    at
                }
                _ => bytes,
            };
            field.resize(4, 0);
            file.extend(field);
        }
        // No directory follows this one.
        file.extend([0; 4]);
        file.extend(values);
    }
    file
}

#[cfg(test)]
mod tests {
    use super::*;
    use exif::{Context, In, Reader, Tag};

    fn shot() -> Shot {
        Shot {
            make: Some("OLYMPUS IMAGING CORP.".into()),
            model: Some("E-M5MarkII".into()),
            lens_make: Some("Olympus".into()),
            lens_model: Some("M.Zuiko 12-40mm".into()),
            time: Some("2026:06:18 08:47:35".into()),
            subseconds: Some("240".into()),
            offset: Some("+08:00".into()),
            exposure_time: Some([1, 250]),
            aperture: Some([28, 10]),
            iso: Some(400),
            exposure_compensation: Some([-7, 10]),
            focal_length: Some([25, 1]),
            place: Some(Place {
                latitude: [[25, 1], [2, 1], [1234, 100]],
                is_south: true,
                longitude: [[121, 1], [33, 1], [5678, 100]],
                is_west: true,
                altitude: Some([123, 10]),
                is_below_sea: true,
            }),
        }
    }

    /// Every field that another program finds, as text.
    fn read(shot: &Shot) -> Vec<(Tag, String)> {
        let found = Reader::new().read_raw(exif(shot)).unwrap();
        assert!(found.fields().all(|field| field.ifd_num == In::PRIMARY));
        let shown = |f: &exif::Field| (f.tag, f.display_value().to_string().replace('"', ""));
        found.fields().map(shown).collect()
    }

    fn expect(expected: &[(Tag, &str)]) -> Vec<(Tag, String)> {
        expected.iter().map(|(t, v)| (*t, v.to_string())).collect()
    }

    #[test]
    fn other_programs_read_every_field_and_nothing_else() {
        let mut found = read(&shot());
        let mut expected = expect(&[
            (Tag::Make, "OLYMPUS IMAGING CORP."),
            (Tag::Model, "E-M5MarkII"),
            (Tag::Orientation, "row 0 at top and column 0 at left"),
            (Tag::ExposureTime, "1/250"),
            (Tag::FNumber, "2.8"),
            (Tag::PhotographicSensitivity, "400"),
            (Tag::ExifVersion, "2.32"),
            (Tag::DateTimeOriginal, "2026-06-18 08:47:35"),
            (Tag::OffsetTimeOriginal, "+08:00"),
            (Tag::ExposureBiasValue, "-0.7"),
            (Tag::FocalLength, "25"),
            (Tag::SubSecTimeOriginal, "240"),
            (Tag::LensMake, "Olympus"),
            (Tag::LensModel, "M.Zuiko 12-40mm"),
            (Tag::GPSVersionID, "2.3.0.0"),
            (Tag::GPSLatitudeRef, "S"),
            (Tag::GPSLatitude, "25 deg 2 min 12.34 sec"),
            (Tag::GPSLongitudeRef, "W"),
            (Tag::GPSLongitude, "121 deg 33 min 56.78 sec"),
            (Tag::GPSAltitudeRef, "below sea level"),
            (Tag::GPSAltitude, "12.3"),
        ]);
        let order = |(tag, _): &(Tag, String)| (tag.context() == Context::Gps, tag.number());
        found.sort_by_key(order);
        expected.sort_by_key(order);
        assert_eq!(found, expected);
    }

    #[test]
    fn unknown_fields_are_left_out() {
        let expected = [
            (Tag::Orientation, "row 0 at top and column 0 at left"),
            (Tag::ExifVersion, "2.32"),
        ];
        assert_eq!(read(&Shot::default()), expect(&expected));
    }

    #[test]
    fn a_very_high_iso_has_its_own_field() {
        let shot = Shot {
            iso: Some(102_400),
            ..Default::default()
        };
        let found = read(&shot);
        let value = |tag| found.iter().find(|f| f.0 == tag).map(|f| f.1.as_str());
        assert_eq!(value(Tag::PhotographicSensitivity), Some("65535"));
        assert_eq!(value(Tag::RecommendedExposureIndex), Some("102400"));
    }
}
