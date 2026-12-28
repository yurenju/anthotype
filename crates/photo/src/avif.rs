//! What an AVIF says besides its picture, which only browsers decode.

use crate::pixels::{check_size, read_exif};
use anthotype_frame::{ImageColor, ImageInfo, Result, Shot};

/// The parts that this content starts with, by name.
fn parts(mut content: &[u8]) -> impl Iterator<Item = (&[u8], &[u8])> {
    std::iter::from_fn(move || {
        let mut start = Numbers(content);
        let length = start.next(4)?;
        let name = start.bytes(4)?;
        let length = match length {
            // It goes on until the end.
            0 => content.len(),
            1 => usize::try_from(start.next(8)?).ok()?,
            length => length as usize,
        };
        let header = content.len() - start.0.len();
        let part = content.get(header..length)?;
        content = &content[length..];
        Some((name, part))
    })
}

fn part<'a>(content: &'a [u8], name: &[u8]) -> Option<&'a [u8]> {
    let mut parts = parts(content);
    parts
        .find(|(other, _)| *other == name)
        .map(|(_, part)| part)
}

struct Numbers<'a>(&'a [u8]);

impl<'a> Numbers<'a> {
    fn bytes(&mut self, count: usize) -> Option<&'a [u8]> {
        let (bytes, rest) = self.0.split_at_checked(count)?;
        self.0 = rest;
        Some(bytes)
    }

    /// Of 0 to 8 bytes.
    fn next(&mut self, size: usize) -> Option<u64> {
        let bytes = self.bytes(size)?;
        Some(bytes.iter().fold(0, |sum, v| sum << 8 | u64::from(*v)))
    }
}

/// The largest of the sizes. Others belong to the tiles of the picture or to a
/// small version of it.
fn size(meta: &[u8]) -> Option<(u32, u32)> {
    let properties = part(part(meta, b"iprp")?, b"ipco")?;
    let sizes = parts(properties).filter(|(name, _)| *name == b"ispe");
    let sizes = sizes.filter_map(|(_, part)| {
        let mut numbers = Numbers(part.get(4..)?);
        Some((numbers.next(4)? as u32, numbers.next(4)? as u32))
    });
    sizes.max_by_key(|(width, height)| u64::from(*width) * u64::from(*height))
}

/// The data about the shot.
fn exif<'a>(file: &'a [u8], meta: &'a [u8]) -> Option<&'a [u8]> {
    let list = part(meta, b"iinf")?;
    let items = list.get(if *list.first()? == 0 { 6 } else { 8 }..)?;
    let wanted = parts(items).find_map(|(_, item)| {
        let mut numbers = Numbers(item);
        let version = numbers.next(4)? >> 24;
        let id = numbers.next(if version > 2 { 4 } else { 2 })?;
        numbers.next(2)?;
        (version >= 2 && numbers.bytes(4)? == b"Exif").then_some(id)
    })?;

    let mut places = Numbers(part(meta, b"iloc")?);
    let version = places.next(4)? >> 24;
    let sizes = places.next(2)? as usize;
    let [offset_size, length_size, base_size, index_size] =
        [12, 8, 4, 0].map(|shift| sizes >> shift & 15);
    let id_size = if version < 2 { 2 } else { 4 };
    for _ in 0..places.next(id_size)? {
        let id = places.next(id_size)?;
        let is_inside = version > 0 && places.next(2)? & 15 == 1;
        places.next(2)?;
        let base = places.next(base_size)?;
        let count = places.next(2)?;
        for _ in 0..count {
            if version > 0 {
                places.next(index_size)?;
            }
            let start = base.checked_add(places.next(offset_size)?)?;
            let length = places.next(length_size)?;
            // Nobody splits something this short.
            if id == wanted && count == 1 {
                let source = if is_inside {
                    part(meta, b"idat")?
                } else {
                    file
                };
                let start = usize::try_from(start).ok()?;
                let end = start.checked_add(usize::try_from(length).ok()?)?;
                let mut content = Numbers(source.get(start..end)?);
                let distance = usize::try_from(content.next(4)?).ok()?;
                return content.0.get(distance..);
            }
        }
    }
    None
}

/// The shot of a photo that the browser decodes. Has to come before that, because
/// it rejects what is too large.
pub fn read_avif(file: &[u8]) -> Result<Shot> {
    let meta = part(file, b"meta").and_then(|meta| meta.get(4..));
    if let Some((width, height)) = meta.and_then(size) {
        check_size(width, height, 1)?;
    }
    let exif = meta.and_then(|meta| exif(file, meta));
    Ok(exif.map(|exif| read_exif(exif).0).unwrap_or_default())
}

/// For the picture as the browser returns it: already turned, with 8 bits, and in
/// one of these two kinds of colors.
pub fn avif_info(shot: &Shot, width: u32, height: u32, is_p3: bool) -> ImageInfo {
    ImageInfo {
        make: shot.make.clone().unwrap_or_default(),
        model: shot.model.clone().unwrap_or_default(),
        width,
        height,
        orientation: 1,
        color: if is_p3 {
            ImageColor::display_p3()
        } else {
            ImageColor::srgb()
        },
        warnings: Vec::new(),
    }
}
