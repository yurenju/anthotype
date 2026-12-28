use crate::pixels::{Alpha, Picture, Sample, check_size, corrupt, read_exif, too_large, zeros};
use crate::profile::image_color;
use anthotype_frame::color::{self, D65, Primaries};
use anthotype_frame::{Error, ImageColor, PhotoFrame, Result, SampleData, Transfer};
use png::{BitDepth, Decoder, DecodingError, Info, InterlaceInfo, Reader, Transformations};
use std::io::Cursor;

type File<'a> = Cursor<&'a [u8]>;

fn map_error(error: DecodingError) -> Error {
    match error {
        DecodingError::LimitsExceeded => too_large(error.to_string()),
        _ => corrupt(error.to_string()),
    }
}

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    let mut decoder = Decoder::new(Cursor::new(file));
    decoder.set_ignore_text_chunk(true);
    // Fewer bits become 8, and lists of colors and transparent colors are looked up.
    decoder.set_transformations(Transformations::EXPAND);
    let info = decoder.read_header_info().map_err(map_error)?;
    let is_deep = info.bit_depth == BitDepth::Sixteen;
    let count = check_size(info.width, info.height, 1 + usize::from(is_deep))?;
    let reader = decoder.read_info().map_err(map_error)?;
    if is_deep {
        read::<u16>(reader, count, file)
    } else {
        read::<u8>(reader, count, file)
    }
}

fn read<S: Sample>(mut reader: Reader<File>, count: usize, file: &[u8]) -> Result<PhotoFrame>
where
    SampleData: From<Vec<S>>,
{
    let (width, height) = reader.info().size();
    let channels = reader.output_color_type().0.samples();
    let is_gray = channels < 3;
    let mut samples = zeros::<S>(count)?;
    let row_length = width as usize * 3;
    let mut rgb = zeros::<S>(row_length)?;
    let mut left = count;
    // Of an animation this is the first picture, or the one for programs that do
    // not know animations.
    while left > 0 {
        let row = reader.next_interlaced_row().map_err(map_error)?;
        let row = row.ok_or_else(|| corrupt("rows are missing"))?;
        let pixels = row.data().chunks_exact(channels * size_of::<S>());
        let used = pixels.len() * 3;
        for (out, pixel) in rgb.as_chunks_mut::<3>().0.iter_mut().zip(pixels) {
            put(out, pixel, is_gray);
        }
        match row.interlace() {
            InterlaceInfo::Null(_) => {
                let start = count - left;
                samples[start..start + row_length].copy_from_slice(&rgb);
            }
            InterlaceInfo::Adam7(place) => png::expand_interlaced_row(
                bytemuck::cast_slice_mut(&mut samples),
                row_length * size_of::<S>(),
                bytemuck::cast_slice(&rgb[..used]),
                place,
                (3 * 8 * size_of::<S>()) as u8,
            ),
        }
        left -= used;
    }

    let mut warnings = Vec::new();
    let color = color_of(reader.info(), is_gray, file, &mut warnings);
    // Data about the shot may also come after the picture. What is wrong there
    // does not matter for the picture.
    let _ = reader.finish();
    let exif = reader.info().exif_metadata.as_deref();
    let exif = exif.map_or_else(Default::default, read_exif);
    Ok(Picture {
        width,
        height,
        samples: samples.into(),
        color,
        exif,
        warnings,
    }
    .into())
}

fn put<S: Sample>(out: &mut [S], pixel: &[u8], is_gray: bool) {
    let mut samples = pixel.chunks_exact(size_of::<S>()).map(S::from_be);
    let mut next = || samples.next();
    let first = next().unwrap_or_default();
    let color = if is_gray {
        [first; 3]
    } else {
        [
            first,
            next().unwrap_or_default(),
            next().unwrap_or_default(),
        ]
    };
    out.copy_from_slice(&match next() {
        Some(opacity) => color.map(|v| Alpha::Straight.on_white(v, opacity)),
        None => color,
    });
}

fn power(gamma: f64) -> Transfer {
    Transfer::Formula {
        gamma,
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 0.0,
        e: 0.0,
        f: 0.0,
    }
}

/// There are four ways to say what the numbers mean. The order is the one of the
/// PNG specification, third edition.
fn color_of(info: &Info, is_gray: bool, file: &[u8], warnings: &mut Vec<String>) -> ImageColor {
    if let Some(code) = &info.coding_independent_code_points {
        let color = coded_color(code.color_primaries, code.transfer_function);
        match color.filter(|_| code.is_video_full_range_image) {
            Some(color) => return color,
            None => warnings.push("color code not used, such as those for HDR".to_owned()),
        }
    }
    if let Some(profile) = &info.icc_profile {
        return image_color(Some(profile), is_gray, warnings);
    }
    if has_chunk_before_picture(file, b"iCCP") {
        warnings.push("color profile not used: it is damaged".to_owned());
    }
    if info.srgb.is_some() {
        return ImageColor::srgb();
    }
    // As in Chrome, the primaries alone do not count.
    let Some(gamma) = info.gama_chunk.map(|v| f64::from(v.into_scaled()) / 1e5) else {
        return ImageColor::srgb();
    };
    if !(0.1..=10.0).contains(&gamma) {
        return ImageColor::srgb();
    }
    let (primaries, white) = match &info.chrm_chunk {
        Some(chunk) => {
            let point = |(x, y): (png::ScaledFloat, png::ScaledFloat)| {
                [x, y].map(|v| f64::from(v.into_scaled()) / 1e5)
            };
            let primaries = [chunk.red, chunk.green, chunk.blue].map(point);
            (primaries, point(chunk.white))
        }
        None => (color::SRGB_PRIMARIES, D65),
    };
    named_color("from gAMA and cHRM", power(1.0 / gamma), &primaries, white).unwrap_or_else(|| {
        warnings.push("color description not used: it is damaged".to_owned());
        ImageColor::srgb()
    })
}

fn named_color(
    name: &str,
    curve: Transfer,
    primaries: &Primaries,
    white: [f64; 2],
) -> Option<ImageColor> {
    Some(ImageColor {
        profile: name.to_owned(),
        curves: [curve.clone(), curve.clone(), curve],
        to_rec2020: color::to_rec2020(primaries, white)?,
    })
}

/// The numbers of ITU-T H.273, without those for HDR, which would need another
/// way to show them.
fn coded_color(primaries: u8, transfer: u8) -> Option<ImageColor> {
    let (name, primaries) = match primaries {
        1 => ("sRGB", color::SRGB_PRIMARIES),
        9 => ("Rec.2020", color::REC2020_PRIMARIES),
        12 => ("Display P3", color::DISPLAY_P3_PRIMARIES),
        _ => return None,
    };
    let curve = match transfer {
        1 | 6 | 14 | 15 => Transfer::Formula {
            gamma: 1.0 / 0.45,
            a: 1.0 / 1.099,
            b: 0.099 / 1.099,
            c: 1.0 / 4.5,
            d: 0.081,
            e: 0.0,
            f: 0.0,
        },
        4 => power(2.2),
        5 => power(2.8),
        8 => power(1.0),
        13 => Transfer::SRGB,
        _ => return None,
    };
    named_color(name, curve, &primaries, D65)
}

/// The decoder does not tell a broken profile from none.
fn has_chunk_before_picture(file: &[u8], name: &[u8; 4]) -> bool {
    let mut rest = file.get(8..).unwrap_or_default();
    while let (Some(length), Some(chunk)) = (rest.first_chunk::<4>(), rest.get(4..8)) {
        if chunk == name {
            return true;
        }
        let whole = (u32::from_be_bytes(*length) as usize).saturating_add(12);
        if chunk == b"IDAT" || rest.len() < whole {
            return false;
        }
        rest = &rest[whole..];
    }
    false
}
