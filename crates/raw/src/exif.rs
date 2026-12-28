//! What files other than RAW keep about the shot, which has the form of a TIFF.

use crate::directory::Directory;
use crate::shot::read_shot;
use anthotype_frame::Shot;
use rawler::exif::Exif;
use rawler::formats::tiff::reader::TiffReader;
use rawler::formats::tiff::{GenericTiffReader, IFD, Value};
use rawler::tags::{TiffCommonTag, TiffTag};
use std::panic::catch_unwind;

/// The first directory.
fn root(tiff: &[u8]) -> Option<IFD> {
    // Damaged data must not end the program. Nothing else gets lost with it.
    let read = || GenericTiffReader::new_with_buffer(tiff, 0, 0, Some(0)).ok();
    let reader = catch_unwind(read).ok()??;
    reader.chains().first().cloned()
}

fn text(root: &IFD, tag: impl TiffTag) -> Option<String> {
    match &root.get_entry(tag)?.value {
        Value::Ascii(text) => text.strings().first().cloned(),
        _ => None,
    }
}

/// Takes out the entries that are too long to be about the shot. The reader asks
/// for the memory before it looks, which ends the program on WebAssembly when the
/// length is wrong. And Photoshop keeps whole layers in here.
fn skip_long_entries(tiff: &mut [u8]) {
    const EXIF: u16 = 0x8769;
    const PLACE: u16 = 0x8825;
    const MAX_BYTES: u64 = 1 << 16;
    /// A type and a count that fit, at a place that does not exist. The reader
    /// skips these.
    const SKIPPED: [u16; 5] = [4, 0, 2, u16::MAX, u16::MAX];

    let mut too_long = Vec::new();
    let Some(first) = Directory::first(tiff) else {
        return;
    };
    let is_little = first.is_little();
    let more = [EXIF, PLACE].map(|tag| first.at(first.number(tag)? as usize));
    for directory in [Some(first)].into_iter().chain(more).flatten() {
        let long = directory
            .entries()
            .filter(|entry| entry.bytes() > MAX_BYTES.min(tiff.len() as u64));
        too_long.extend(long.map(|entry| entry.position));
    }
    let skipped = SKIPPED.map(|v| {
        if is_little {
            v.to_le_bytes()
        } else {
            v.to_be_bytes()
        }
    });
    for entry in too_long {
        tiff[entry + 2..entry + 12].copy_from_slice(skipped.as_flattened());
    }
}

/// The shot and the orientation, from 1 to 8, in the EXIF data of a picture.
/// What cannot be read is left out. The data is not usable for anything else
/// afterwards.
pub fn read_exif(tiff: &mut [u8]) -> (Shot, u8) {
    skip_long_entries(tiff);
    let read = || {
        let root = root(tiff)?;
        let exif = Exif::new(&root).ok()?;
        let make = text(&root, TiffCommonTag::Make);
        let model = text(&root, TiffCommonTag::Model);
        let orientation = exif.orientation.filter(|v| (1..=8).contains(v));
        let shot = read_shot(make.as_ref(), model.as_ref(), &exif);
        Some((shot, orientation.unwrap_or(1) as u8))
    };
    catch_unwind(read)
        .ok()
        .flatten()
        .unwrap_or((Shot::default(), 1))
}
