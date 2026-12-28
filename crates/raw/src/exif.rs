//! What files other than RAW keep in the form of a TIFF: the shot, and for a TIFF
//! what kind it is.

use crate::shot::read_shot;
use anthotype_frame::Shot;
use rawler::exif::Exif;
use rawler::formats::tiff::reader::TiffReader;
use rawler::formats::tiff::{GenericTiffReader, IFD, Value};
use rawler::tags::{DngTag, TiffCommonTag, TiffTag};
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

/// The same data without the entries that claim to be longer than all of it. The
/// reader asks for that much memory before it looks, which ends the program on
/// WebAssembly.
fn without_impossible_entries(tiff: &[u8]) -> Vec<u8> {
    const EXIF: u16 = 0x8769;
    const PLACE: u16 = 0x8825;
    /// Bytes of one value for each type, from TIFF 6.0. Others count as bytes.
    const SIZES: [u64; 13] = [1, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];
    /// A type and a count that fit, at a place that does not exist. The reader
    /// skips these.
    const SKIPPED: [u16; 5] = [4, 0, 2, u16::MAX, u16::MAX];

    let mut out = tiff.to_vec();
    let is_little = tiff.starts_with(b"II");
    let short = |at: usize| -> Option<u16> {
        let bytes = tiff.get(at..at.checked_add(2)?)?.try_into().ok()?;
        Some(if is_little {
            u16::from_le_bytes(bytes)
        } else {
            u16::from_be_bytes(bytes)
        })
    };
    let long = |at: usize| -> Option<u32> {
        let bytes = tiff.get(at..at.checked_add(4)?)?.try_into().ok()?;
        Some(if is_little {
            u32::from_le_bytes(bytes)
        } else {
            u32::from_be_bytes(bytes)
        })
    };
    let mut directories: Vec<(usize, bool)> = Vec::new();
    directories.extend(long(4).map(|at| (at as usize, true)));
    while let Some((directory, is_first)) = directories.pop() {
        for i in 0..usize::from(short(directory).unwrap_or(0)) {
            let Some(entry) = directory.checked_add(2 + 12 * i) else {
                break;
            };
            let (Some(tag), Some(kind), Some(count), Some(value)) = (
                short(entry),
                short(entry + 2),
                long(entry + 4),
                long(entry + 8),
            ) else {
                break;
            };
            let size = SIZES.get(usize::from(kind)).unwrap_or(&1);
            if u64::from(count) * size > tiff.len() as u64 {
                let skipped = SKIPPED.map(|v| {
                    if is_little {
                        v.to_le_bytes()
                    } else {
                        v.to_be_bytes()
                    }
                });
                out[entry + 2..entry + 12].copy_from_slice(skipped.as_flattened());
            } else if is_first && matches!(tag, EXIF | PLACE) {
                directories.push((value as usize, false));
            }
        }
    }
    out
}

/// The shot and the orientation, from 1 to 8, in the EXIF data of a picture.
/// What cannot be read is left out.
pub fn read_exif(tiff: &[u8]) -> (Shot, u8) {
    let read = || {
        let root = root(&without_impossible_entries(tiff))?;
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

/// Whether the main content of a TIFF is a picture. RAW files with that form
/// start with a small one instead, or say that they are a DNG.
pub fn is_picture_tiff(file: &[u8]) -> bool {
    const LAST_PICTURE: u32 = 8;
    let is_tiff = file.starts_with(b"II*\0") || file.starts_with(b"MM\0*");
    let Some(root) = is_tiff.then(|| root(file)).flatten() else {
        return false;
    };
    let number = |tag| root.get_entry(tag).map(|entry| entry.force_u32(0));
    let is_whole = number(TiffCommonTag::NewSubFileType).unwrap_or(0) == 0;
    let has_colors = number(TiffCommonTag::PhotometricInt).is_some_and(|v| v <= LAST_PICTURE);
    is_whole && has_colors && !root.has_entry(DngTag::DNGVersion)
}
