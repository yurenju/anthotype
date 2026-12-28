//! Opens HEIC. The container and the HEVC picture are decoded by heic-rs, and this
//! crate decides on sizes, colors, transparency and the orientation.
//!
//! Only the picture that the file wants to be shown counts. Small versions, depth
//! and the brighter parts for HDR screens are not read.

mod color;
mod orientation;
mod sequence;

use anthotype_frame::{Error, ErrorCode, PhotoFrame, Result, SampleData};
use anthotype_photo::container::{exif, part};
use anthotype_photo::pixels::{
    Alpha, MAX_BYTES, Picture, check_size, corrupt, keep_rgb, read_exif, reserve, too_large, zeros,
};
use heic_rs::context::Context;
use heic_rs::hevc::{self, ChromaFormat};
use heic_rs::props::Transform;
use heic_rs::{DecodeOptions, Image, PixelLayout, transform};

fn unsupported(message: impl Into<String>) -> Error {
    Error::new(ErrorCode::ImageUnsupported, "decode", message)
}

fn map_error(error: heic_rs::Error) -> Error {
    match error {
        heic_rs::Error::Unsupported(_) => unsupported(error.to_string()),
        heic_rs::Error::PixelLimit { .. } => too_large(error.to_string()),
        _ => corrupt(error.to_string()),
    }
}

pub fn decode(file: &[u8]) -> Result<PhotoFrame> {
    if part(file, b"meta").is_none() && part(file, b"moov").is_some() {
        return Err(unsupported("there are only moving pictures inside"));
    }
    let context = Context::open(file).map_err(map_error)?;
    let id = context.meta.primary;
    let kind = context.meta.primary_item().map_err(map_error)?.item_type;
    if !matches!(&kind, b"hvc1" | b"hev1" | b"grid" | b"iovl") {
        let kind = String::from_utf8_lossy(&kind).into_owned();
        return Err(unsupported(format!("the picture is stored as {kind}")));
    }
    let properties = context.props(id).map_err(map_error)?;
    let (width, height) = context.coded_size(id, &properties).map_err(map_error)?;
    let alpha = alpha_of(&context, id, (width, height)).map_err(map_error)?;
    let coded = Coded::of(&context, id).map_err(map_error)?;
    let is_deep = coded.bits > 8;
    let bytes = 1 + usize::from(is_deep);
    check_size(width, height, bytes)?;
    let channels = 3 + usize::from(alpha.is_some());
    let mut parts = vec![&coded];
    parts.extend(alpha.as_ref().map(|(_, coded)| coded));
    for part in &parts {
        part.check_size(MAX_BYTES / bytes / 3)?;
    }
    check_memory(&parts, width as usize * height as usize * channels * bytes)?;

    let options = DecodeOptions {
        layout: match (is_deep, alpha.is_some()) {
            (false, false) => PixelLayout::Rgb8,
            (false, true) => PixelLayout::Rgba8,
            (true, false) => PixelLayout::Rgb16,
            (true, true) => PixelLayout::Rgba16,
        },
        max_pixels: Some(coded.pixels.max(u64::from(width) * u64::from(height))),
        // The engine turns the picture without a second copy.
        apply_transforms: false,
        ..Default::default()
    };
    let image = heic_rs::decode(file, &options).map_err(map_error)?;
    let (image, orientation) = arrange(image, &properties.transforms)?;
    let (width, height) = (image.width, image.height);
    let place = alpha.map(|(alpha, _)| (3, alpha));
    let samples: SampleData = if is_deep {
        let mut samples = zeros::<u16>(image.data.len() / 2)?;
        bytemuck::cast_slice_mut(&mut samples).copy_from_slice(&image.data);
        drop(image);
        keep_rgb(samples, channels, place).into()
    } else {
        keep_rgb(image.data, channels, place).into()
    };

    let mut warnings = Vec::new();
    let color =
        color::image_color(&context, id, coded.is_gray(), &mut warnings).map_err(map_error)?;
    // The orientation in there is for programs that do not know the one of the file.
    let shot = exif(file).map(|exif| read_exif(exif).0);
    Ok(Picture {
        width,
        height,
        samples,
        color,
        exif: (shot.unwrap_or_default(), orientation),
        warnings,
    }
    .into())
}

/// How the transparent parts are stored, if there are any.
fn alpha_of(
    context: &Context,
    id: u32,
    size: (u32, u32),
) -> heic_rs::Result<Option<(Alpha, Coded)>> {
    let Some(alpha) = context.alpha_item(id)? else {
        return Ok(None);
    };
    // The decoder does not make it fit.
    if context.coded_size(alpha, &context.props(alpha)?)? != size {
        return Err(heic_rs::Error::Unsupported(
            "the transparency has another size than the picture",
        ));
    }
    let is_multiplied = context.meta.refs.iter().any(|reference| {
        reference.from == id && reference.kind == heic_rs::meta::iref::RefKind::Other(*b"prem")
    });
    let kind = if is_multiplied {
        Alpha::Premultiplied
    } else {
        Alpha::Straight
    };
    Ok(Some((kind, Coded::of(context, alpha)?)))
}

/// What the coded pictures say about themselves, which is one or many tiles.
#[derive(Debug)]
struct Coded {
    bits: u8,
    /// Of all tiles, and of the largest one. With the parts that are not shown.
    pixels: u64,
    largest: u64,
    /// Bytes per pixel, at most. The decoder has 16 bits for each sample.
    bytes: usize,
}

impl Coded {
    fn of(context: &Context, id: u32) -> heic_rs::Result<Self> {
        let grid = context.grid(id)?;
        let is_grid = grid.is_some();
        let tiles = grid.map_or_else(|| vec![id], |(_, tiles)| tiles);
        let mut all = Self {
            bits: 8,
            pixels: 0,
            largest: 0,
            bytes: 2,
        };
        for tile in tiles {
            let properties = context.props(tile)?;
            // The decoder would put them together as if they were whole.
            if is_grid && !properties.transforms.is_empty() {
                let message = "tiles that are cut or turned on their own";
                return Err(heic_rs::Error::Unsupported(message));
            }
            let config = properties.hvcc;
            let config = config.ok_or(heic_rs::Error::MissingBox("hvcC"))?;
            let mut pixels = 0;
            // The picture decides which of them it uses.
            for set in config.parameter_sets().into_iter().filter(is_sequence) {
                let info = hevc::probe(&[set])?;
                let (width, height) = sequence::full_size(set)
                    .ok_or(heic_rs::Error::Malformed("a sequence without a size"))?;
                pixels = pixels.max(u64::from(width) * u64::from(height));
                all.bits = all.bits.max(info.bit_depth);
                all.bytes = all.bytes.max(match info.chroma {
                    ChromaFormat::Monochrome => 2,
                    ChromaFormat::Yuv420 => 3,
                    ChromaFormat::Yuv422 => 4,
                    ChromaFormat::Yuv444 => 6,
                });
            }
            all.pixels = all.pixels.saturating_add(pixels);
            all.largest = all.largest.max(pixels);
        }
        Ok(all)
    }

    fn is_gray(&self) -> bool {
        self.bytes == 2
    }

    /// Tiles can reach beyond the picture, and each says itself how large it is.
    fn check_size(&self, limit: usize) -> Result<()> {
        if self.pixels <= limit as u64 {
            return Ok(());
        }
        Err(too_large(format!(
            "the coded pictures have {} pixels",
            self.pixels
        )))
    }
}

/// The decoder cannot say that it has run out of memory. It keeps all tiles until the
/// colors are there, and some room between them is lost. A filter needs a copy of the
/// tile that it is at, and there are tables next to it with less than two bytes per
/// pixel.
fn check_memory(parts: &[&Coded], output: usize) -> Result<()> {
    let kept: usize = parts
        .iter()
        .map(|part| part.pixels as usize * (part.bytes + 1))
        .sum();
    let work = parts
        .iter()
        .map(|part| part.largest as usize * (part.bytes + 2));
    reserve::<u8>(kept + work.fold(output, usize::max)).map(drop)
}

/// Whether this describes a sequence of pictures: the size and the kind of samples.
fn is_sequence(set: &&[u8]) -> bool {
    set.first().is_some_and(|first| first >> 1 & 63 == 33)
}

/// Cuts the picture as the file says, and tells how to turn it.
fn arrange(image: Image, transforms: &[Transform]) -> Result<(Image, u8)> {
    let (crop, turns) = match transforms {
        [Transform::Crop(crop), turns @ ..] => (Some(crop), turns),
        turns => (None, turns),
    };
    // The specification wants it to be the first.
    let orientation = orientation::from_transforms(turns)
        .ok_or_else(|| unsupported("the picture is turned before it is cut"))?;
    let image = match crop {
        Some(crop) => transform::crop(image, *crop).map_err(map_error)?,
        None => image,
    };
    Ok((image, orientation))
}
