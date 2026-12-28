//! An AVIF around the picture in `patches.av1`. Nothing in Rust encodes AV1 without
//! taking minutes to build, so that part was made once, by libavif in Pillow 13:
//! `PATCHES` as the numbers of Display P3, saved with `quality=100`,
//! `subsampling="4:4:4"` and `range="full"`, and then the content of the `mdat` box.

use crate::picture::{Picture, Profile};
use crate::{HEIGHT, WIDTH};

const PICTURE: &[u8] = include_bytes!("patches.av1");

fn part(name: &[u8; 4], content: &[&[u8]]) -> Vec<u8> {
    let content = content.concat();
    [
        &(content.len() as u32 + 8).to_be_bytes(),
        &name[..],
        &content,
    ]
    .concat()
}

/// A part that starts with its version and flags.
fn versioned(name: &[u8; 4], version: u8, content: &[&[u8]]) -> Vec<u8> {
    part(name, &[&[version, 0, 0, 0], &content.concat()])
}

impl Picture {
    /// Only for Display P3 with 8 bits. The orientation is written twice, once for
    /// AVIF and once in the data about the shot, where it does not count.
    pub fn to_avif(&self) -> Vec<u8> {
        assert!(self.profile == Some(Profile::DisplayP3) && self.bits == 8);
        // Quarter turns to the left.
        let turns = match self.orientation {
            1 => 0,
            6 => 3,
            3 => 2,
            8 => 1,
            other => panic!("orientation {other} is not a turn"),
        };
        // It starts with how far away the data is.
        let exif = [vec![0; 4], self.exif().unwrap_or_default()].concat();
        let start = part(b"ftyp", &[b"avif\0\0\0\0avifmif1miaf"]);
        // The place of the content depends on the length of everything before it.
        let meta = |at: u32| {
            let place = |item: u16, at: u32, length: usize| {
                [
                    &item.to_be_bytes()[..],
                    &[0, 0, 0, 1],
                    &at.to_be_bytes(),
                    &(length as u32).to_be_bytes(),
                ]
                .concat()
            };
            let info =
                |item: u8, kind: &[u8; 4]| versioned(b"infe", 2, &[&[0, item, 0, 0], kind, b"\0"]);
            let properties = [
                versioned(b"ispe", 0, &[&WIDTH.to_be_bytes(), &HEIGHT.to_be_bytes()]),
                versioned(b"pixi", 0, &[&[3, 8, 8, 8]]),
                // Profile 1, which has all colors for each pixel, at level 2.0.
                part(b"av1C", &[&[0x81, 0x20, 0, 0]]),
                // Display P3 with the curve of sRGB, as full range YCbCr.
                part(b"colr", &[b"nclx", &[0, 12, 0, 13, 0, 6, 0x80]]),
                part(b"irot", &[&[turns]]),
            ]
            .concat();
            // The ones that a reader has to know have the highest bit.
            let used = [0, 1, 5, 1, 2, 0x83, 4, 0x85];
            let handler = [&[0; 4][..], b"pict", &[0; 13]].concat();
            versioned(
                b"meta",
                0,
                &[
                    &versioned(b"hdlr", 0, &[&handler]),
                    &versioned(b"pitm", 0, &[&[0, 1]]),
                    &versioned(
                        b"iloc",
                        0,
                        &[
                            &[0x44, 0, 0, 2],
                            &place(1, at, PICTURE.len()),
                            &place(2, at + PICTURE.len() as u32, exif.len()),
                        ],
                    ),
                    &versioned(b"iinf", 0, &[&[0, 2], &info(1, b"av01"), &info(2, b"Exif")]),
                    &versioned(b"iref", 0, &[&part(b"cdsc", &[&[0, 2, 0, 1, 0, 1]])]),
                    &part(
                        b"iprp",
                        &[
                            &part(b"ipco", &[&properties]),
                            &versioned(b"ipma", 0, &[&[0, 0, 0, 1], &used]),
                        ],
                    ),
                ],
            )
        };
        let content = (start.len() + meta(0).len() + 8) as u32;
        [start, meta(content), part(b"mdat", &[PICTURE, &exif])].concat()
    }
}
