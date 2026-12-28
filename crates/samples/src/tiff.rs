//! TIFF files in the forms that scanners and other programs write.

use crate::dng::{self, Value};
use crate::picture::{Alpha, Ink, Picture};
use crate::{HEIGHT, PATCHES, WIDTH};
use std::io::Write;

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Compression {
    None,
    Lzw,
    Deflate,
    PackBits,
}

/// The way the samples are stored.
#[derive(Clone, Debug)]
pub struct Tiff {
    pub compression: Compression,
    /// Stores the difference to the pixel on the left.
    pub predictor: bool,
    /// Width and height of the pieces. Those as wide as the picture are strips.
    pub piece: [u32; 2],
    /// Each channel on its own.
    pub planar: bool,
}

impl Default for Tiff {
    fn default() -> Self {
        Self {
            compression: Compression::None,
            predictor: false,
            piece: [WIDTH, HEIGHT],
            planar: false,
        }
    }
}

/// Runs of 1 to 128 bytes that are not repeated.
fn pack_bits(bytes: &[u8]) -> Vec<u8> {
    let runs = bytes.chunks(128);
    runs.flat_map(|run| [&[run.len() as u8 - 1], run].concat())
        .collect()
}

impl Tiff {
    fn compress(&self, bytes: &[u8]) -> (u16, Vec<u8>) {
        match self.compression {
            Compression::None => (1, bytes.to_vec()),
            Compression::Lzw => {
                let order = weezl::BitOrder::Msb;
                let mut encoder = weezl::encode::Encoder::with_tiff_size_switch(order, 8);
                (5, encoder.encode(bytes).expect("all bytes are allowed"))
            }
            Compression::Deflate => {
                let mut encoder = flate2::write::ZlibEncoder::new(Vec::new(), Default::default());
                encoder.write_all(bytes).expect("memory has no errors");
                (8, encoder.finish().expect("memory has no errors"))
            }
            Compression::PackBits => (32_773, pack_bits(bytes)),
        }
    }

    /// One piece with these channels, filled up with zeros.
    fn piece(
        &self,
        picture: &Picture,
        samples: &[u16],
        [left, top]: [u32; 2],
        channels: std::ops::Range<usize>,
    ) -> Vec<u8> {
        let count = samples.len() / (WIDTH * HEIGHT) as usize;
        let [width, height] = self.piece;
        let is_strip = width == WIDTH;
        let mut bytes = Vec::new();
        for y in top..top + height {
            if is_strip && y >= HEIGHT {
                break;
            }
            let mut before = vec![0; channels.len()];
            let mut row = Vec::new();
            for x in left..left + width {
                for (channel, before) in channels.clone().zip(&mut before) {
                    let at = (y * WIDTH + x) as usize * count + channel;
                    let is_inside = x < WIDTH && y < HEIGHT;
                    let sample = if is_inside { samples[at] } else { 0 };
                    let base = if self.predictor { *before } else { 0 };
                    row.push(sample.wrapping_sub(base));
                    *before = sample;
                }
            }
            match picture.bits {
                16 => bytes.extend(row.iter().flat_map(|v| v.to_le_bytes())),
                8 => bytes.extend(row.iter().map(|v| *v as u8)),
                _ => bytes.extend(row.chunks(2).map(|v| (v[0] << 4 | v[1]) as u8)),
            }
        }
        bytes
    }
}

impl Picture {
    /// `more` replaces tags that have the same number.
    pub fn to_tiff_with(&self, tiff: &Tiff, more: Vec<(u16, Vec<u16>)>) -> Vec<u8> {
        let samples = self.samples();
        let channels = samples.len() / (WIDTH * HEIGHT) as usize;
        let [width, height] = tiff.piece;
        let groups: Vec<_> = if tiff.planar {
            (0..channels).map(|i| i..i + 1).collect()
        } else {
            [0..channels].into()
        };
        let mut compression = 1;
        let mut pieces = Vec::new();
        for group in groups {
            for top in (0..HEIGHT).step_by(height as usize) {
                for left in (0..WIDTH).step_by(width as usize) {
                    let piece = tiff.piece(self, &samples, [left, top], group.clone());
                    let (kind, bytes) = tiff.compress(&piece);
                    compression = kind;
                    pieces.push(bytes);
                }
            }
        }
        let photometric = match self.ink {
            Ink::InvertedGray => 0,
            Ink::Gray => 1,
            Ink::Rgb => 2,
            Ink::Palette => 3,
            Ink::Cmyk => 5,
        };
        let is_tiled = width != WIDTH;
        let [offsets, sizes] = if is_tiled { [324, 325] } else { [273, 279] };
        let mut tags = self.exif_tags();
        tags.extend([
            (256, Value::Long(vec![WIDTH])),
            (257, Value::Long(vec![HEIGHT])),
            (258, Value::Short(vec![self.bits.into(); channels])),
            (259, Value::Short(vec![compression])),
            (262, Value::Short(vec![photometric])),
            (277, Value::Short(vec![channels as u16])),
            (284, Value::Short(vec![1 + u16::from(tiff.planar)])),
            (317, Value::Short(vec![1 + u16::from(tiff.predictor)])),
        ]);
        if is_tiled {
            tags.push((322, Value::Long(vec![width])));
            tags.push((323, Value::Long(vec![height])));
        } else {
            tags.push((278, Value::Long(vec![height])));
        }
        if self.ink == Ink::Palette {
            // All reds, then all greens and all blues.
            let color = |channel: usize, i: usize| {
                let patch = PATCHES.get(i).copied().unwrap_or_default();
                u16::from(patch[channel]) * 257
            };
            let map = (0..3).flat_map(|channel| (0..256).map(move |i| color(channel, i)));
            tags.push((320, Value::Short(map.collect())));
        }
        if let Some(alpha) = self.alpha {
            let kind = 1 + u16::from(alpha == Alpha::Straight);
            tags.push((338, Value::Short(vec![kind])));
        }
        if let Some(profile) = self.icc_profile() {
            tags.push((34675, Value::Undefined(profile)));
        }
        for (tag, value) in more {
            tags.retain(|(other, _)| *other != tag);
            tags.push((tag, Value::Short(value)));
        }

        const HEADER: usize = 8;
        let lengths: Vec<u32> = pieces.iter().map(|piece| piece.len() as u32).collect();
        tags.push((sizes, Value::Long(lengths.clone())));
        tags.push((offsets, Value::Long(vec![0; pieces.len()])));
        tags.sort_by_key(|(tag, _)| *tag);
        // Its size does not depend on where the pieces are.
        let mut at = (HEADER + dng::directory(&tags, HEADER).len()) as u32;
        let starts = lengths.iter().map(|length| {
            let start = at;
            at += length;
            start
        });
        let starts = Value::Long(starts.collect());
        for (tag, value) in &mut tags {
            if *tag == offsets {
                *value = starts;
                break;
            }
        }
        let header = [&b"II"[..], &dng::MAGIC, &(HEADER as u32).to_le_bytes()].concat();
        [header, dng::directory(&tags, HEADER), pieces.concat()].concat()
    }

    pub fn to_tiff(&self) -> Vec<u8> {
        self.to_tiff_with(&Tiff::default(), Vec::new())
    }
}
