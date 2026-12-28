//! TIFF with 8 or 16 bits: scans, and files from other editors. The pieces are read
//! here instead of with the crate `tiff`: that one mixes up additional channels, and
//! fails for some tiles with LZW.

use crate::not_yet;
use crate::pixels::{
    Alpha, MAX_BYTES, Picture, Sample, check_size, corrupt, is_cmyk, keep_rgb, too_large, zeros,
};
use crate::profile::image_color;
use anthotype_frame::{PhotoFrame, Result};
use anthotype_raw::Directory;
use flate2::read::ZlibDecoder;
use std::io::Read;
use weezl::{BitOrder, LzwStatus, decode::Decoder as LzwDecoder};

const NEW_SUBFILE_TYPE: u16 = 254;
const WIDTH: u16 = 256;
const HEIGHT: u16 = 257;
const BITS_PER_SAMPLE: u16 = 258;
const COMPRESSION: u16 = 259;
const PHOTOMETRIC: u16 = 262;
const FILL_ORDER: u16 = 266;
const MAKE: u16 = 271;
const STRIP_OFFSETS: u16 = 273;
const SAMPLES_PER_PIXEL: u16 = 277;
const ROWS_PER_STRIP: u16 = 278;
const STRIP_LENGTHS: u16 = 279;
const PLANAR: u16 = 284;
const PREDICTOR: u16 = 317;
const COLOR_MAP: u16 = 320;
const TILE_WIDTH: u16 = 322;
const TILE_HEIGHT: u16 = 323;
const TILE_OFFSETS: u16 = 324;
const TILE_LENGTHS: u16 = 325;
const SUB_DIRECTORIES: u16 = 330;
const EXTRA_SAMPLES: u16 = 338;
const SAMPLE_FORMAT: u16 = 339;
const CFA_PATTERN: u16 = 33_422;
const ICC_PROFILE: u16 = 34_675;
const DNG_VERSION: u16 = 50_706;

/// Kinds of colors in TIFF 6.0 and its supplements.
const WHITE_IS_ZERO: u32 = 0;
const BLACK_IS_ZERO: u32 = 1;
const RGB: u32 = 2;
const PALETTE: u32 = 3;
const CMYK: u32 = 5;
const LAST_PICTURE: u32 = 10;
/// Pixels of a sensor.
const CFA: u32 = 32_803;
const LINEAR_RAW: u32 = 34_892;

/// Whether the main content is a finished picture, not a RAW. The make does not
/// tell: scanners and editors write the ones of cameras.
pub fn is_picture(file: &[u8]) -> bool {
    if is_phase_one(file) {
        return false;
    }
    let Some(first) = Directory::first(file) else {
        return false;
    };
    let is_raw = |directory: &Directory| {
        matches!(directory.number(PHOTOMETRIC), Some(CFA | LINEAR_RAW))
            || directory.entry(CFA_PATTERN).is_some()
            || directory.entry(DNG_VERSION).is_some()
    };
    // One of several pages is a picture as well. A smaller version is not, and
    // neither is a mask.
    const SMALLER_OR_MASK: u32 = 1 | 4;
    // Cameras often start with a small picture and keep the sensor data in here.
    let inner = first.numbers(SUB_DIRECTORIES);
    let mut inner = inner.iter().filter_map(|at| first.at(*at as usize));
    first.number(NEW_SUBFILE_TYPE).unwrap_or(0) & SMALLER_OR_MASK == 0
        && first.number(PHOTOMETRIC).is_some_and(|v| v <= LAST_PICTURE)
        && !is_raw(&first)
        && !inner.any(|directory| is_raw(&directory))
        && !is_camera_thumbnail(&first, file.len())
}

/// The first Canon EOS-1D models only say in their own notes where the sensor data
/// is. What gives them away is a small picture in a file that is much larger.
fn is_camera_thumbnail(first: &Directory, file_length: usize) -> bool {
    const LARGEST: u64 = 1_000_000;
    let size = |tag| u64::from(first.number(tag).unwrap_or(0));
    let pixels = size(WIDTH).saturating_mul(size(HEIGHT));
    // Three samples with 16 bits, and a lot of room for profiles and previews.
    let most = pixels.saturating_mul(6 * 4) + 500_000;
    first.entry(MAKE).is_some() && pixels < LARGEST && file_length as u64 > most
}

/// Whether it starts like a TIFF, or a RAW with that form, and ends before the
/// directory. Many programs write that last, so a part of the file has none.
pub fn has_no_directory(file: &[u8]) -> bool {
    let is_tiff = file.starts_with(b"II*\0") || file.starts_with(b"MM\0*");
    is_tiff && !is_phase_one(file) && Directory::first(file).is_none()
}

/// They have a mark of their own in front of the directory.
fn is_phase_one(file: &[u8]) -> bool {
    matches!(file.get(8..12), Some(b"IIII" | b"MMMM"))
}

enum Colors {
    Rgb,
    Gray,
    InvertedGray,
    /// Red, green and blue for each number.
    Palette(Vec<[u8; 3]>),
}

struct Header {
    width: u32,
    height: u32,
    bits: u32,
    /// Samples of a pixel, with those that are not colors.
    channels: usize,
    colors: Colors,
    alpha: Option<(usize, Alpha)>,
    is_planar: bool,
    is_little: bool,
    compression: Compression,
    /// Samples hold the difference to the pixel on the left.
    has_differences: bool,
    pieces: Pieces,
}

#[derive(Clone, Copy)]
enum Compression {
    None,
    Lzw,
    Deflate,
    PackBits,
}

/// Strips, which are as wide as the picture and end with it, or tiles, which are
/// filled up.
struct Pieces {
    is_tiled: bool,
    width: usize,
    height: usize,
    /// Where they are in the file.
    offsets: Vec<u32>,
    /// Empty when the file does not say.
    lengths: Vec<u32>,
}

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    let directory = Directory::first(file).ok_or_else(|| corrupt("no directory"))?;
    let header = read_header(&directory)?;
    let mut warnings = Vec::new();
    let is_gray = matches!(header.colors, Colors::Gray | Colors::InvertedGray);
    let profile = directory.entry(ICC_PROFILE);
    let profile = profile.map(|entry| entry.value().unwrap_or(&[]));
    let color = image_color(profile, is_gray, &mut warnings);

    let samples = if header.bits == 16 {
        read_samples::<u16>(file, &header)?.into()
    } else {
        read_samples::<u8>(file, &header)?.into()
    };
    let exif = anthotype_raw::read_exif(file);
    Ok(Picture {
        width: header.width,
        height: header.height,
        samples,
        color,
        exif,
        warnings,
    }
    .into())
}

fn read_header(directory: &Directory) -> Result<Header> {
    let number = |tag, default| directory.number(tag).unwrap_or(default);
    let missing = |what| corrupt(format!("the {what} is missing"));
    let width = directory.number(WIDTH).ok_or_else(|| missing("width"))?;
    let height = directory.number(HEIGHT).ok_or_else(|| missing("height"))?;
    let bits = number(BITS_PER_SAMPLE, 1);
    let channels = number(SAMPLES_PER_PIXEL, 1) as usize;
    let format = number(SAMPLE_FORMAT, 1);
    if format != 1 {
        let message = format!("TIFF with {bits}-bit samples that are not whole numbers");
        return Err(not_yet(&message));
    }
    if number(FILL_ORDER, 1) != 1 {
        return Err(not_yet("TIFF with the bits of each byte turned around"));
    }
    let compression = match number(COMPRESSION, 1) {
        1 => Compression::None,
        5 => Compression::Lzw,
        8 | 32_946 => Compression::Deflate,
        32_773 => Compression::PackBits,
        7 => return Err(not_yet("TIFF with JPEG compression")),
        other => return Err(not_yet(&format!("TIFF with compression {other}"))),
    };
    let (colors, needed) = match number(PHOTOMETRIC, u32::MAX) {
        WHITE_IS_ZERO => (Colors::InvertedGray, 1),
        BLACK_IS_ZERO => (Colors::Gray, 1),
        RGB => (Colors::Rgb, 3),
        PALETTE => (Colors::Palette(read_palette(directory, bits)?), 1),
        CMYK => return Err(is_cmyk()),
        6 => return Err(not_yet("TIFF in YCbCr")),
        8..=10 => return Err(not_yet("TIFF in Lab")),
        other => return Err(not_yet(&format!("TIFF with colors of kind {other}"))),
    };
    if channels < needed {
        return Err(corrupt(format!("{channels} samples cannot make a color")));
    }
    let is_small = matches!(bits, 1 | 2 | 4) && channels == 1;
    let is_palette = matches!(colors, Colors::Palette(_));
    if !(is_small || bits == 8 || bits == 16 && !is_palette) {
        return Err(not_yet(&format!(
            "TIFF with {channels} samples of {bits} bits"
        )));
    }
    check_size(width, height, bits.div_ceil(8) as usize)?;
    // Others are not about transparency, such as a selection that was saved.
    let alpha = directory.numbers(EXTRA_SAMPLES);
    let alpha = alpha.iter().enumerate().find_map(|(i, kind)| {
        let alpha = match kind {
            1 => Alpha::Premultiplied,
            2 => Alpha::Straight,
            _ => return None,
        };
        (needed + i < channels).then_some((needed + i, alpha))
    });
    Ok(Header {
        width,
        height,
        bits,
        channels,
        colors,
        alpha,
        is_planar: channels > 1 && number(PLANAR, 1) == 2,
        is_little: directory.is_little(),
        compression,
        // Belongs to these two. Other programs ignore it elsewhere.
        has_differences: number(PREDICTOR, 1) == 2
            && matches!(compression, Compression::Lzw | Compression::Deflate),
        pieces: read_pieces(directory, width as usize, height as usize)?,
    })
}

fn read_pieces(directory: &Directory, width: usize, height: usize) -> Result<Pieces> {
    let size = |tag| directory.number(tag).map(|v| v as usize);
    let is_tiled = directory.entry(TILE_OFFSETS).is_some();
    let pieces = if is_tiled {
        Pieces {
            is_tiled,
            width: size(TILE_WIDTH).unwrap_or(0),
            height: size(TILE_HEIGHT).unwrap_or(0),
            offsets: directory.numbers(TILE_OFFSETS),
            lengths: directory.numbers(TILE_LENGTHS),
        }
    } else {
        Pieces {
            is_tiled,
            width,
            // Often a very large number for all rows.
            height: size(ROWS_PER_STRIP).unwrap_or(height).min(height),
            offsets: directory.numbers(STRIP_OFFSETS),
            lengths: directory.numbers(STRIP_LENGTHS),
        }
    };
    if pieces.width == 0 || pieces.height == 0 {
        return Err(corrupt("the pieces have no size"));
    }
    Ok(pieces)
}

fn read_palette(directory: &Directory, bits: u32) -> Result<Vec<[u8; 3]>> {
    let map = directory.numbers(COLOR_MAP);
    let count = 1_usize << bits.min(16);
    if map.len() < count * 3 {
        return Err(corrupt("the list of colors is not complete"));
    }
    // Some programs only fill the lower half of the numbers.
    let shift = if map.iter().any(|v| *v > 255) { 8 } else { 0 };
    let color = |i| [0, 1, 2].map(|channel| (map[channel * count + i] >> shift) as u8);
    Ok((0..count).map(color).collect())
}

/// Red, green and blue of the whole picture.
fn read_samples<S: Sample>(file: &[u8], header: &Header) -> Result<Vec<S>> {
    let [width, height] = [header.width, header.height].map(|v| v as usize);
    let pieces = &header.pieces;
    let across = width.div_ceil(pieces.width);
    let per_plane = across * height.div_ceil(pieces.height);
    let (planes, channels) = if header.is_planar {
        (header.channels, 1)
    } else {
        (1, header.channels)
    };
    let needed = planes.checked_mul(per_plane);
    if needed.is_none_or(|needed| pieces.offsets.len() < needed) {
        return Err(corrupt("some pieces are missing"));
    }
    let row_length = |columns: usize| {
        let bits = (columns as u64)
            .saturating_mul(channels as u64)
            .saturating_mul(header.bits.into());
        bits.div_ceil(8)
    };
    let length = row_length(pieces.width).saturating_mul(pieces.height as u64);
    // More than the picture, because of other channels.
    if length > MAX_BYTES as u64 * 2 {
        return Err(too_large(format!("one piece has {length} bytes")));
    }
    let row_length = row_length(pieces.width) as usize;

    // A lot of programs write all rows as one piece. That is as large as the
    // picture, so it becomes the result.
    let is_whole = per_plane == 1 && pieces.width == width && pieces.height == height;
    if is_whole && matches!(header.colors, Colors::Rgb) && !header.is_planar {
        let mut samples = zeros::<S>(width * height * channels)?;
        let bytes = bytemuck::cast_slice_mut(&mut samples);
        read_piece::<S>(file, header, 0, bytes, row_length)?;
        return Ok(keep_rgb(samples, channels, header.alpha));
    }

    let mut out = zeros::<S>(width * height * 3)?;
    let mut piece = zeros::<u8>(length as usize)?;
    for plane in 0..planes {
        for i in 0..per_plane {
            let (left, top) = (i % across * pieces.width, i / across * pieces.height);
            let columns = pieces.width.min(width - left);
            let rows = pieces.height.min(height - top);
            let stored = if pieces.is_tiled { pieces.height } else { rows };
            let piece = &mut piece[..stored * row_length];
            read_piece::<S>(file, header, plane * per_plane + i, piece, row_length)?;
            for (y, row) in piece.chunks_exact(row_length).take(rows).enumerate() {
                let start = ((top + y) * width + left) * 3;
                let out = &mut out[start..start + columns * 3];
                if header.is_planar {
                    put_plane(out, row, header, plane);
                } else {
                    put_row(out, row, header);
                }
            }
        }
    }
    Ok(out)
}

/// Fills `out` with samples in the byte order of this computer.
fn read_piece<S: Sample>(
    file: &[u8],
    header: &Header,
    index: usize,
    out: &mut [u8],
    row_length: usize,
) -> Result<()> {
    let start = header.pieces.offsets[index] as usize;
    let rest = file.get(start..).unwrap_or_default();
    let length = header.pieces.lengths.get(index).map(|v| *v as usize);
    let stored = &rest[..length.unwrap_or(rest.len()).min(rest.len())];
    let is_complete = match header.compression {
        // The length is often wrong, and not needed.
        Compression::None => rest.get(..out.len()).is_some_and(|bytes| {
            out.copy_from_slice(bytes);
            true
        }),
        Compression::Lzw => unpack_lzw(stored, out),
        Compression::Deflate => ZlibDecoder::new(stored).read_exact(out).is_ok(),
        Compression::PackBits => unpack_bits(stored, out).is_some(),
    };
    if !is_complete {
        return Err(corrupt(format!("piece {index} is damaged")));
    }
    if header.bits == 16 && header.is_little != cfg!(target_endian = "little") {
        out.as_chunks_mut::<2>()
            .0
            .iter_mut()
            .for_each(|v| v.reverse());
    }
    if header.has_differences && header.bits >= 8 {
        let channels = if header.is_planar { 1 } else { header.channels };
        for row in out.chunks_exact_mut(row_length) {
            let samples = row.len() / size_of::<S>();
            for i in channels..samples {
                let sum = sample::<S>(row, i)
                    .number()
                    .wrapping_add(sample::<S>(row, i - channels).number());
                let size = size_of::<S>();
                let sum = S::from_number(sum);
                row[i * size..(i + 1) * size].copy_from_slice(bytemuck::bytes_of(&sum));
            }
        }
    }
    Ok(())
}

/// Whether there was enough for all of `out`.
fn unpack_lzw(mut stored: &[u8], out: &mut [u8]) -> bool {
    let mut decoder = LzwDecoder::with_tiff_size_switch(BitOrder::Msb, 8);
    let mut filled = 0;
    while filled < out.len() {
        let result = decoder.decode_bytes(stored, &mut out[filled..]);
        stored = &stored[result.consumed_in..];
        filled += result.consumed_out;
        let is_over = !matches!(result.status, Ok(LzwStatus::Ok));
        let has_moved = result.consumed_in > 0 || result.consumed_out > 0;
        if (is_over || !has_moved) && filled < out.len() {
            return false;
        }
    }
    true
}

/// `None` when there was not enough for all of `out`.
fn unpack_bits(stored: &[u8], out: &mut [u8]) -> Option<()> {
    let (mut stored, mut filled) = (stored, 0);
    while filled < out.len() {
        let (head, rest) = stored.split_first()?;
        let end = |length: usize, out: &[u8]| (filled + length).min(out.len());
        stored = match *head as i8 {
            // Does nothing.
            i8::MIN => rest,
            head @ 0.. => {
                let length = head as usize + 1;
                let end = end(length, out);
                let bytes = rest.get(..length)?;
                out[filled..end].copy_from_slice(&bytes[..end - filled]);
                filled = end;
                &rest[length..]
            }
            head => {
                let end = end(1 + head.unsigned_abs() as usize, out);
                let (byte, rest) = rest.split_first()?;
                out[filled..end].fill(*byte);
                filled = end;
                rest
            }
        };
    }
    Some(())
}

fn sample<S: Sample>(row: &[u8], i: usize) -> S {
    let size = size_of::<S>();
    bytemuck::pod_read_unaligned(&row[i * size..(i + 1) * size])
}

fn put_row<S: Sample>(out: &mut [S], row: &[u8], header: &Header) {
    let channels = header.channels;
    for (x, out) in out.as_chunks_mut::<3>().0.iter_mut().enumerate() {
        let at = |channel| -> S {
            if header.bits < 8 {
                S::from_number(small_sample(row, x, header))
            } else {
                sample(row, x * channels + channel)
            }
        };
        let color: [S; 3] = match &header.colors {
            Colors::Rgb => [at(0), at(1), at(2)],
            Colors::Gray => [at(0); 3],
            Colors::InvertedGray => [S::from_number(S::WHITE - at(0).number()); 3],
            // With 8 bits at most, so there is a color for each number.
            Colors::Palette(colors) => {
                colors[at(0).number() as usize].map(|v| S::from_number(v.into()))
            }
        };
        let opacity = header.alpha.map(|(channel, alpha)| (at(channel), alpha));
        out.copy_from_slice(&match opacity {
            Some((opacity, alpha)) => color.map(|v| alpha.on_white(v, opacity)),
            None => color,
        });
    }
}

/// One of several in a byte. For gray, white is 255.
fn small_sample(row: &[u8], x: usize, header: &Header) -> u32 {
    let bits = header.bits as usize;
    let largest = (1 << bits) - 1;
    let shift = 8 - bits - x * bits % 8;
    let value = u32::from(row[x * bits / 8] >> shift) & largest;
    match header.colors {
        Colors::Palette(_) => value,
        _ => value * 255 / largest,
    }
}

/// The opacity comes after all colors.
fn put_plane<S: Sample>(out: &mut [S], row: &[u8], header: &Header, plane: usize) {
    for (x, out) in out.as_chunks_mut::<3>().0.iter_mut().enumerate() {
        let value: S = sample(row, x);
        match &header.colors {
            Colors::Rgb if plane < 3 => out[plane] = value,
            Colors::Gray if plane == 0 => out.fill(value),
            Colors::InvertedGray if plane == 0 => {
                out.fill(S::from_number(S::WHITE - value.number()));
            }
            Colors::Palette(colors) if plane == 0 => {
                let color = colors[value.number() as usize];
                out.copy_from_slice(&color.map(|v| S::from_number(v.into())));
            }
            _ => {
                if let Some((channel, alpha)) = header.alpha
                    && channel == plane
                {
                    for color in out {
                        *color = alpha.on_white(*color, value);
                    }
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn repeated_bytes() {
        // The example in Apple's Technical Note TN1023.
        let stored = [
            0xfe, 0xaa, 0x02, 0x80, 0x00, 0x2a, 0xfd, 0xaa, 0x03, 0x80, 0x00, 0x2a, 0x22, 0xf7,
            0xaa,
        ];
        let expected = [
            0xaa, 0xaa, 0xaa, 0x80, 0x00, 0x2a, 0xaa, 0xaa, 0xaa, 0xaa, 0x80, 0x00, 0x2a, 0x22,
            0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa, 0xaa,
        ];
        let mut out = [0; 24];
        assert!(unpack_bits(&stored, &mut out).is_some());
        assert_eq!(out, expected);
        // A run that goes on over the end is cut.
        assert!(unpack_bits(&stored, &mut out[..20]).is_some());
        assert!(unpack_bits(&stored[..13], &mut out).is_none());
        assert!(unpack_bits(&[5, 1, 2], &mut out).is_none());
    }
}
