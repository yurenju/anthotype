//! RAW files to frames. rawler unpacks the samples; this crate adds the DNG
//! fields it leaves out and turns every failure into a fixed error code.

mod directory;
mod exif;
mod look;
mod opcodes;
mod shot;
mod tiff;

use anthotype_frame::color::{self, Mat3, Vec3};
use anthotype_frame::{
    AsShot, AsShotSource, Calibration, ColorProfile, Error, ErrorCode, Look, RawFrame, RawInfo,
    Rect, Result, normalize_neutral, temperature,
};
use image::{DynamicImage, ImageFormat, ImageReader};
use rawler::bits::Endian;
use rawler::decoders::{Decoder, FormatHint, RawDecodeParams, WellKnownIFD};
use rawler::exif::Exif;
use rawler::formats::tiff::{IFD, Value};
use rawler::imgop::xyz::Illuminant;
use rawler::rawimage::{RawImageData, RawPhotometricInterpretation};
use rawler::rawsource::RawSource;
use rawler::tags::{DngTag, TiffCommonTag, TiffTag};
use rawler::{RawImage, RawlerError};
use shot::read_shot;
use std::io::Cursor;
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::sync::Arc;

pub use directory::{Directory, Entry};
pub use exif::read_exif;
pub use tiff::{TiffPreview, tiff_preview};

const STAGE: &str = "decode";
const IDENTITY: Mat3 = [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];

fn corrupt(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::RawCorrupt, STAGE, message)
}

fn unsupported_sensor(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::RawSensorUnsupported, STAGE, message)
}

pub struct RgbPicture {
    pub width: u32,
    pub height: u32,
    /// Tightly packed.
    pub pixels: Vec<u8>,
}

/// Decodes a whole RAW file. On WebAssembly a panic inside rawler cannot be
/// caught here, so the page restarts its worker instead.
pub fn decode(file: Vec<u8>) -> Result<RawFrame> {
    catch_unwind(AssertUnwindSafe(|| decode_file(file)))
        .unwrap_or_else(|_| Err(corrupt("the decoder crashed on this file")))
}

fn decode_file(file: Vec<u8>) -> Result<RawFrame> {
    let source = RawSource::new_from_shared_vec(Arc::new(file));
    let decoder = rawler::get_decoder(&source).map_err(map_error)?;
    check_size(&*decoder)?;
    let params = RawDecodeParams::default();
    let image = decoder
        .raw_image(&source, &params, false)
        .map_err(map_error)?;
    // A photo without readable metadata is still usable.
    let exif = decoder.raw_metadata(&source, &params);
    let exif = exif.map_or_else(|_| Exif::default(), |metadata| metadata.exif);
    let info = read_info(&*decoder, &image, &exif)?;
    let shot = read_shot(Some(&image.make), Some(&image.model), &exif);
    let RawImageData::Integer(samples) = image.data else {
        return Err(unsupported_sensor("floating point samples"));
    };
    if samples.len() != image.width * image.height {
        return Err(corrupt("the sample data has the wrong size"));
    }
    Ok(RawFrame {
        info,
        samples,
        shot,
    })
}

/// rawler reserves memory for the size a DNG claims to have, and running out of
/// memory ends the process. No camera comes close to these limits.
fn check_size(decoder: &dyn Decoder) -> Result<()> {
    const MAX_SIDE: usize = 65_535;
    const MAX_SAMPLES: usize = 500_000_000;
    if decoder.format_hint() != FormatHint::DNG {
        return Ok(());
    }
    let Some(raw) = decoder.ifd(WellKnownIFD::Raw).map_err(map_error)? else {
        return Ok(());
    };
    let size = |tag| raw.get_entry(tag).map_or(1, |entry| entry.force_usize(0));
    use TiffCommonTag::*;
    for (width, height) in [(ImageWidth, ImageLength), (TileWidth, TileLength)] {
        let (width, height) = (size(width), size(height));
        let samples = width
            .saturating_mul(height)
            .saturating_mul(size(SamplesPerPixel));
        if width > MAX_SIDE || height > MAX_SIDE || samples > MAX_SAMPLES {
            return Err(corrupt(format!("impossible size {width} x {height}")));
        }
    }
    Ok(())
}

/// The picture the camera stored next to the RAW data, as RGB. `None` when
/// there is none or it cannot be read.
pub fn embedded_picture(file: Vec<u8>) -> Option<RgbPicture> {
    let read = || {
        let source = RawSource::new_from_shared_vec(Arc::new(file));
        let decoder = rawler::get_decoder(&source).ok()?;
        let params = RawDecodeParams::default();
        // rawler does not know where every maker puts it.
        let known = [
            Decoder::full_image,
            Decoder::preview_image,
            Decoder::thumbnail_image,
        ]
        .iter()
        .find_map(|read| read(&*decoder, &source, &params).ok().flatten());
        let picture = known.or_else(|| find_jpeg(source.buf()))?.into_rgb8();
        Some(RgbPicture {
            width: picture.width(),
            height: picture.height(),
            pixels: picture.into_raw(),
        })
    };
    catch_unwind(AssertUnwindSafe(read)).ok().flatten()
}

/// The largest JPEG anywhere in the file.
fn find_jpeg(file: &[u8]) -> Option<DynamicImage> {
    let starts = file.windows(3).enumerate();
    let jpegs = starts.filter(|(_, bytes)| *bytes == [0xff, 0xd8, 0xff]);
    let sized = jpegs.filter_map(|(start, _)| {
        let jpeg = &file[start..];
        let reader = ImageReader::with_format(Cursor::new(jpeg), ImageFormat::Jpeg);
        let (width, height) = reader.into_dimensions().ok()?;
        Some((u64::from(width) * u64::from(height), jpeg))
    });
    let mut sized: Vec<_> = sized.collect();
    sized.sort_by_key(|(size, _)| std::cmp::Reverse(*size));
    sized
        .iter()
        .find_map(|(_, jpeg)| image::load_from_memory_with_format(jpeg, ImageFormat::Jpeg).ok())
}

fn map_error(error: RawlerError) -> Error {
    let code = match error {
        RawlerError::Unsupported { .. } => ErrorCode::RawUnsupported,
        RawlerError::DecoderFailed(_) => ErrorCode::RawCorrupt,
    };
    Error::new(code, STAGE, error.to_string())
}

fn read_info(decoder: &dyn Decoder, image: &RawImage, exif: &Exif) -> Result<RawInfo> {
    let cfa = bayer_pattern(image)?;
    let mut warnings = Vec::new();
    let is_dng = decoder.format_hint() == FormatHint::DNG;

    let sensor = Rect {
        x: 0,
        y: 0,
        width: image.width as u32,
        height: image.height as u32,
    };
    let inside = |area: Option<rawler::imgop::Rect>, outer: Rect| {
        let area = area.map(|r| Rect {
            x: r.p.x as u32,
            y: r.p.y as u32,
            width: r.d.w as u32,
            height: r.d.h as u32,
        });
        area.filter(|r| {
            let fits = |start: u32, len: u32, outer: u32, outer_len: u32| {
                len > 0
                    && start >= outer
                    && u64::from(start) + u64::from(len) <= u64::from(outer) + u64::from(outer_len)
            };
            fits(r.x, r.width, outer.x, outer.width) && fits(r.y, r.height, outer.y, outer.height)
        })
        .unwrap_or(outer)
    };
    let active_area = inside(image.active_area, sensor);
    let crop = inside(image.crop_area, active_area);

    // DNG counts black levels from the active area, other formats from the
    // corner of the sensor.
    let offset = if is_dng {
        [active_area.x as usize, active_area.y as usize]
    } else {
        [0, 0]
    };
    let black = image.blacklevel.shift(offset[0] % 2, offset[1] % 2);
    let black = per_position(&black.as_vec(), black.width, black.height)
        .ok_or_else(|| corrupt("the black level pattern has an unknown size"))?;
    let white = image.whitelevel.as_bayer_array();
    if black
        .iter()
        .zip(&white)
        .any(|(black, white)| black >= white)
    {
        return Err(corrupt("the black level is above the white level"));
    }

    let ifd = |kind| decoder.ifd(kind).map_err(map_error);
    let root = ifd(WellKnownIFD::Root)?.unwrap_or_default();
    let raw = if is_dng {
        ifd(WellKnownIFD::Raw)?.unwrap_or_default()
    } else {
        Default::default()
    };
    let color = if is_dng {
        dng_profile(&root, &mut warnings)
    } else {
        camera_profile(image)
    }?;
    let as_shot = read_as_shot(is_dng.then_some(&*root), image, &color, &mut warnings)?;

    let gain_map = raw
        .get_entry(DngTag::OpcodeList2)
        .and_then(|entry| bytes(&entry.value))
        .and_then(|data| {
            let origin = [active_area.x, active_area.y];
            let size = [active_area.width, active_area.height];
            opcodes::read_gain_map(data, origin, size, &mut warnings)
        });
    for tag in [DngTag::BlackLevelDeltaH, DngTag::BlackLevelDeltaV] {
        if raw.has_entry(tag) {
            warnings.push(format!("{tag:?} not applied"));
        }
    }

    let look = if is_dng {
        look::read_look(&root, &raw, &mut warnings)
    } else {
        Look::default()
    };
    let baseline_exposure = if is_dng {
        numbers(&root, DngTag::BaselineExposure).map_or(0.0, |v: [f64; 1]| v[0])
    } else {
        camera_exposure(&image.clean_make, &image.clean_model)
    };

    let orientation = if is_dng {
        image.orientation.to_u16()
    } else {
        exif.orientation.unwrap_or(1)
    };
    Ok(RawInfo {
        make: image.clean_make.trim().to_string(),
        model: image.clean_model.trim().to_string(),
        width: sensor.width,
        height: sensor.height,
        active_area,
        crop,
        orientation: orientation.clamp(1, 8) as u8,
        cfa,
        black,
        white,
        as_shot,
        color,
        gain_map,
        baseline_exposure,
        look,
        warnings,
    })
}

/// `RawInfo::baseline_exposure` for formats that do not store it. Cameras
/// differ in how much room they leave for highlights, so each value is
/// measured: the exposure at which our picture is as bright as Lightroom's.
fn camera_exposure(make: &str, model: &str) -> f64 {
    match (make, model) {
        ("Olympus", "E-M5 Mark II") => 0.45,
        _ => 0.0,
    }
}

/// Colors of the 2 x 2 block at the sensor corner, or why it is not Bayer.
fn bayer_pattern(image: &RawImage) -> Result<String> {
    let RawPhotometricInterpretation::Cfa(config) = &image.photometric else {
        return Err(unsupported_sensor("not a mosaic of color filters"));
    };
    let cfa = &config.cfa;
    if (cfa.width, cfa.height) == (6, 6) {
        return Err(unsupported_sensor("X-Trans color filters"));
    }
    let pattern: String = [(0, 0), (0, 1), (1, 0), (1, 1)]
        .iter()
        .map(|&(row, column)| match cfa.color_at(row, column) {
            0 => 'R',
            1 => 'G',
            2 => 'B',
            _ => '?',
        })
        .collect();
    let bayer = matches!(pattern.as_str(), "RGGB" | "BGGR" | "GRBG" | "GBRG");
    if image.cpp != 1 || (cfa.width, cfa.height) != (2, 2) || !bayer {
        let size = format!("{} x {}", cfa.width, cfa.height);
        return Err(unsupported_sensor(format!(
            "color filters {pattern} ({size})"
        )));
    }
    Ok(pattern)
}

/// Spreads a repeating pattern over the 2 x 2 block.
fn per_position(values: &[f32], width: usize, height: usize) -> Option<[f32; 4]> {
    if !matches!((width, height), (1 | 2, 1 | 2)) || values.len() != width * height {
        return None;
    }
    Some([(0, 0), (1, 0), (0, 1), (1, 1)].map(|(x, y)| values[y % height * width + x % width]))
}

fn bytes(value: &Value) -> Option<&[u8]> {
    match value {
        Value::Byte(data) | Value::Undefined(data) => Some(data),
        _ => None,
    }
}

/// Exactly `N` numbers of a tag.
fn numbers<const N: usize>(ifd: &IFD, tag: impl TiffTag) -> Option<[f64; N]> {
    let entry = ifd.get_entry(tag)?;
    if entry.count() as usize != N {
        return None;
    }
    let mut out = [0.0; N];
    for (i, value) in out.iter_mut().enumerate() {
        *value = f64::from(entry.force_f32(i));
    }
    out.iter().all(|v| v.is_finite()).then_some(out)
}

fn matrix(ifd: &IFD, tag: DngTag) -> Option<Mat3> {
    numbers::<9>(ifd, tag).map(rows)
}

fn rows(v: [f64; 9]) -> Mat3 {
    [[v[0], v[1], v[2]], [v[3], v[4], v[5]], [v[6], v[7], v[8]]]
}

fn profile(mut calibrations: Vec<Calibration>) -> Result<ColorProfile> {
    if calibrations.is_empty() {
        let message = "no 3 x 3 color matrix for this camera";
        return Err(Error::new(ErrorCode::RawUnsupported, STAGE, message));
    }
    calibrations.sort_by(|a, b| a.temperature.total_cmp(&b.temperature));
    Ok(ColorProfile { calibrations })
}

fn dng_profile(root: &IFD, warnings: &mut Vec<String>) -> Result<ColorProfile> {
    let analog = color::diagonal(numbers(root, DngTag::AnalogBalance).unwrap_or([1.0; 3]));
    let tags = [
        (
            DngTag::CalibrationIlluminant1,
            DngTag::ColorMatrix1,
            DngTag::ForwardMatrix1,
            DngTag::CameraCalibration1,
            DngTag::IlluminantData1,
        ),
        (
            DngTag::CalibrationIlluminant2,
            DngTag::ColorMatrix2,
            DngTag::ForwardMatrix2,
            DngTag::CameraCalibration2,
            DngTag::IlluminantData2,
        ),
        (
            DngTag::CalibrationIlluminant3,
            DngTag::ColorMatrix3,
            DngTag::ForwardMatrix3,
            DngTag::CameraCalibration3,
            DngTag::IlluminantData3,
        ),
    ];
    let calibrations = tags
        .into_iter()
        .filter_map(|(light, color, forward, own, data)| {
            let own = matrix(root, own).unwrap_or(IDENTITY);
            let reference_to_camera = color::multiply(&analog, &own);
            let kind = root.get_entry(light).map_or(0, |entry| entry.force_u16(0));
            let data = root.get_entry(data).filter(|_| kind == OTHER_LIGHT);
            let xy = data.and_then(|entry| white_point(bytes(&entry.value)?, root.endian));
            if data.is_some() && xy.is_none() {
                warnings.push(format!("{light:?} is not a white point, daylight assumed"));
            }
            let (temperature, tint) = xy.map_or((kelvin(kind), 0.0), temperature::from_xy);
            Some(Calibration {
                temperature,
                tint,
                xyz_to_camera: color::multiply(&reference_to_camera, &matrix(root, color)?),
                forward: matrix(root, forward),
                reference_to_camera,
            })
        });
    profile(calibrations.collect())
}

/// EXIF light source "other": the DNG describes the light itself.
const OTHER_LIGHT: u16 = 255;

/// xy from DNG `IlluminantData`. `None` for its other form, a spectrum.
fn white_point(data: &[u8], endian: Endian) -> Option<[f64; 2]> {
    let (kind, rest) = data.split_first_chunk::<2>()?;
    let (parts, _) = rest.as_chunks::<4>();
    let [x, x_scale, y, y_scale] = parts else {
        return None;
    };
    let number = |bytes: &[u8; 4]| {
        f64::from(match endian {
            Endian::Big => u32::from_be_bytes(*bytes),
            Endian::Little => u32::from_le_bytes(*bytes),
        })
    };
    let xy = [number(x) / number(x_scale), number(y) / number(y_scale)];
    let is_color = xy.iter().all(|v| *v > 0.0 && *v < 1.0);
    (*kind == [0, 0] && is_color).then_some(xy)
}

/// Matrices from rawler's camera list.
fn camera_profile(image: &RawImage) -> Result<ColorProfile> {
    let calibrations = image.color_matrix.iter().filter_map(|(light, values)| {
        let values: [f32; 9] = values.as_slice().try_into().ok()?;
        Some(Calibration {
            temperature: kelvin(u16::from(*light)),
            tint: 0.0,
            xyz_to_camera: rows(values.map(f64::from)),
            forward: None,
            reference_to_camera: IDENTITY,
        })
    });
    profile(calibrations.collect())
}

/// Temperature of an EXIF light source. Unknown ones count as daylight.
fn kelvin(light: u16) -> f64 {
    match Illuminant::try_from(light).unwrap_or(Illuminant::D65) {
        Illuminant::A | Illuminant::Tungsten => 2856.0,
        Illuminant::IsoStudioTungsten => 3200.0,
        Illuminant::WhiteFluorescent => 3450.0,
        Illuminant::Fluorescent | Illuminant::CoolWhiteFluorescent => 4150.0,
        Illuminant::B => 4874.0,
        Illuminant::D50 | Illuminant::DaylightWhiteFluorescent => 5003.0,
        Illuminant::D55 | Illuminant::Daylight | Illuminant::Flash | Illuminant::FineWeather => {
            5503.0
        }
        Illuminant::C => 6774.0,
        Illuminant::D75 | Illuminant::Shade => 7504.0,
        _ => 6504.0,
    }
}

fn read_as_shot(
    dng: Option<&IFD>,
    image: &RawImage,
    profile: &ColorProfile,
    warnings: &mut Vec<String>,
) -> Result<AsShot> {
    let from_neutral = |source, neutral: Vec3| {
        let neutral = normalize_neutral(neutral)?;
        let white_xy = profile.white_xy(neutral)?;
        Some(AsShot {
            source,
            neutral,
            white_xy,
        })
    };
    let from_white = |source, white_xy| {
        let neutral = profile.neutral(white_xy)?;
        Some(AsShot {
            source,
            neutral,
            white_xy,
        })
    };
    let found = match dng {
        Some(root) => numbers(root, DngTag::AsShotNeutral)
            .and_then(|neutral| from_neutral(AsShotSource::Neutral, neutral))
            .or_else(|| {
                let xy = numbers(root, DngTag::AsShotWhiteXY)?;
                from_white(AsShotSource::WhiteXy, xy)
            }),
        None => {
            let [r, g, b, _] = image.wb_coeffs.map(|v| 1.0 / f64::from(v));
            from_neutral(AsShotSource::Camera, [r, g, b])
        }
    };
    if let Some(as_shot) = found {
        return Ok(as_shot);
    }
    warnings.push("no usable white balance in the file, daylight assumed".into());
    from_white(AsShotSource::Daylight, color::D65)
        .ok_or_else(|| corrupt("the color matrix does not work for daylight"))
}
