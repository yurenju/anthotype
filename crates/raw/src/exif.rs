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
    let read = || GenericTiffReader::new_with_buffer(tiff, 0, 0, Some(1)).ok();
    let reader = catch_unwind(read).ok()??;
    reader.chains().first().cloned()
}

fn text(root: &IFD, tag: impl TiffTag) -> Option<String> {
    match &root.get_entry(tag)?.value {
        Value::Ascii(text) => text.strings().first().cloned(),
        _ => None,
    }
}

/// The shot and the orientation, from 1 to 8, in the EXIF data of a picture.
/// What cannot be read is left out.
pub fn read_exif(tiff: &[u8]) -> (Shot, u8) {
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
