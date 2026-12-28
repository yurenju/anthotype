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

const EXIF: u16 = 0x8769;
const PLACE: u16 = 0x8825;
/// Other directories, pictures and the notes of the maker.
const NOT_COPIED: [u16; 3] = [330, 34_675, 37_500];
/// Of a value, and of all together. What cameras write is far below.
const MAX_VALUE: usize = 1 << 16;
const MAX_ALL: usize = 1 << 20;

/// A copy with only what can be about the shot. rawler asks for the memory of an
/// entry before it looks at it, and follows every directory, which ends the program
/// on WebAssembly when a length is wrong. And Photoshop keeps whole layers in here.
fn copy_short_entries(tiff: &[u8]) -> Option<Vec<u8>> {
    let first = Directory::first(tiff)?;
    let mut writer = Writer {
        is_little: first.is_little(),
        out: tiff[..4].to_vec(),
    };
    writer.number(8);
    writer.directory(&first, 0);
    Some(writer.out)
}

struct Writer {
    is_little: bool,
    out: Vec<u8>,
}

impl Writer {
    fn number(&mut self, v: u32) {
        self.out.extend(if self.is_little {
            v.to_le_bytes()
        } else {
            v.to_be_bytes()
        });
    }

    fn put_number(&mut self, at: usize, v: u32) {
        let end = self.out.len();
        self.number(v);
        self.out.copy_within(end.., at);
        self.out.truncate(end);
    }

    fn short(&mut self, v: u16) {
        self.out.extend(if self.is_little {
            v.to_le_bytes()
        } else {
            v.to_be_bytes()
        });
    }

    /// Writes it at the end, and then all that belongs to it.
    fn directory(&mut self, directory: &Directory, depth: usize) {
        const LONG: u16 = 4;
        let nested = |tag| {
            let at = directory.number(tag).filter(|_| depth < 2)?;
            directory.at(at as usize)
        };
        let nested = [EXIF, PLACE].map(|tag| (tag, nested(tag)));
        let nested: Vec<_> = nested
            .into_iter()
            .filter_map(|(tag, directory)| Some((tag, directory?)))
            .collect();
        let mut left = MAX_ALL.saturating_sub(self.out.len());
        let entries = directory.entries().filter_map(|entry| {
            let is_other = [EXIF, PLACE].contains(&entry.tag) || NOT_COPIED.contains(&entry.tag);
            let value = entry.value().filter(|_| !is_other)?;
            let value = (value.len() <= MAX_VALUE).then_some(value)?;
            left = left.checked_sub(value.len() + 12)?;
            Some((entry, value))
        });
        let entries: Vec<_> = entries.collect();

        self.short((entries.len() + nested.len()) as u16);
        let start = self.out.len();
        for (entry, _) in &entries {
            self.out.extend(entry.header());
            self.out.extend(entry.inline());
        }
        for (tag, _) in &nested {
            self.short(*tag);
            self.short(LONG);
            self.number(1);
            self.number(0);
        }
        // No other directory follows.
        self.number(0);
        let place = |i: usize| start + 12 * i + 8;
        for (i, (_, value)) in entries.iter().enumerate() {
            if value.len() > 4 {
                self.put_number(place(i), self.out.len() as u32);
                self.out.extend(*value);
            }
        }
        for (i, (_, directory)) in nested.iter().enumerate() {
            self.put_number(place(entries.len() + i), self.out.len() as u32);
            self.directory(directory, depth + 1);
        }
    }
}

/// The shot and the orientation, from 1 to 8, in the EXIF data of a picture.
/// What cannot be read is left out.
pub fn read_exif(tiff: &[u8]) -> (Shot, u8) {
    let read = || {
        let root = root(&copy_short_entries(tiff)?)?;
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
