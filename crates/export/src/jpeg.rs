//! Writes a JPEG from rows of pixels that come one after the other.
//!
//! The encoder needs all pixels at once. So each strip of rows becomes a JPEG of
//! its own, and only its compressed data goes into the file. This works because
//! every row of blocks starts anew after a restart marker, and all strips use
//! the same tables.

use crate::reserve;
use anthotype_frame::{Error, ErrorCode, Result, Transfer, icc};
use jpeg_encoder::{ColorType, Encoder, EncodingError, SamplingFactor};

/// Side of a block.
const BLOCK: usize = 8;
/// Rows of a strip. Restart markers count from 0 to 7, so with eight rows of
/// blocks they start again at 0 in every strip.
const STRIP: usize = 8 * BLOCK;
const _: () = assert!(STRIP == anthotype_engine::TILE_ROWS as usize);

const START_OF_FRAME: u8 = 0xC0;
const START_OF_SCAN: u8 = 0xDA;
const LAST_RESTART: [u8; 2] = [0xFF, 0xD7];
const END_OF_IMAGE: [u8; 2] = [0xFF, 0xD9];

pub(crate) struct JpegWriter {
    width: u16,
    height: u16,
    quality: u8,
    exif: Vec<u8>,
    /// Rows that do not fill a strip yet.
    waiting: Vec<u8>,
    /// Rows that are in the file.
    written: usize,
}

impl JpegWriter {
    pub fn new((width, height): (u32, u32), quality: u8, exif: Vec<u8>) -> Result<Self> {
        let side = |length: u32| {
            u16::try_from(length).map_err(|_| {
                let message = format!("{width} x {height} is too large for a JPEG");
                Error::new(ErrorCode::ImageTooLarge, "export", message)
            })
        };
        Ok(Self {
            width: side(width)?,
            height: side(height)?,
            quality,
            exif,
            waiting: Vec::new(),
            written: 0,
        })
    }

    /// Adds whole rows of RGBA pixels and returns the next bytes of the file.
    /// The last rows also end it.
    pub fn write(&mut self, mut rows: &[u8]) -> Result<Vec<u8>> {
        let strip = STRIP * usize::from(self.width) * 4;
        let mut out = Vec::new();
        if !self.waiting.is_empty() {
            let missing = (strip - self.waiting.len()).min(rows.len());
            self.waiting.extend_from_slice(&rows[..missing]);
            rows = &rows[missing..];
            if self.waiting.len() == strip || self.is_last(self.waiting.len()) {
                let waiting = std::mem::take(&mut self.waiting);
                self.add_strip(&waiting, &mut out)?;
            }
        }
        while rows.len() >= strip || (!rows.is_empty() && self.is_last(rows.len())) {
            let (first, rest) = rows.split_at(strip.min(rows.len()));
            self.add_strip(first, &mut out)?;
            rows = rest;
        }
        reserve(&mut self.waiting, rows.len())?;
        self.waiting.extend_from_slice(rows);
        Ok(out)
    }

    /// Whether these bytes are all that is missing.
    fn is_last(&self, bytes: usize) -> bool {
        self.written + bytes / (usize::from(self.width) * 4) == usize::from(self.height)
    }

    fn add_strip(&mut self, rows: &[u8], out: &mut Vec<u8>) -> Result<()> {
        let height = rows.len() / (usize::from(self.width) * 4);
        let is_first = self.written == 0;
        let mut file = Vec::new();
        self.encode(rows, height as u16, is_first, &mut file)
            .map_err(|e| Error::new(ErrorCode::ExportFailed, "export", e.to_string()))?;
        let data = scan_start(&file);
        if is_first {
            set_height(&mut file, self.height);
            out.extend_from_slice(&file[..data]);
        } else {
            out.extend_from_slice(&LAST_RESTART);
        }
        out.extend_from_slice(&file[data..file.len() - END_OF_IMAGE.len()]);
        self.written += height;
        if self.written == usize::from(self.height) {
            out.extend_from_slice(&END_OF_IMAGE);
        }
        Ok(())
    }

    fn encode(
        &self,
        rows: &[u8],
        height: u16,
        is_first: bool,
        file: &mut Vec<u8>,
    ) -> std::result::Result<(), EncodingError> {
        let mut encoder = Encoder::new(file, self.quality);
        // All of the color, also for the smallest details.
        encoder.set_sampling_factor(SamplingFactor::F_1_1);
        encoder.set_restart_interval(self.width.div_ceil(BLOCK as u16));
        if is_first {
            encoder.add_exif_metadata(&self.exif)?;
            // Without one, some programs guess, and show other colors on
            // screens with more of them.
            encoder.add_icc_profile(&icc::profile("sRGB", &icc::SRGB, &Transfer::SRGB))?;
        }
        encoder.encode(rows, self.width, height, ColorType::Rgba)
    }
}

/// Position after the header of the segment with this marker, from the first
/// byte of the file. Segments start with FF, the marker and their length.
fn segment(file: &[u8], marker: u8) -> std::ops::Range<usize> {
    let mut at = 2;
    loop {
        let length = usize::from(u16::from_be_bytes([file[at + 2], file[at + 3]]));
        if file[at + 1] == marker {
            return at + 4..at + 2 + length;
        }
        at += 2 + length;
    }
}

/// Where the compressed data starts.
fn scan_start(file: &[u8]) -> usize {
    segment(file, START_OF_SCAN).end
}

fn set_height(file: &mut [u8], height: u16) {
    // After the number of bits.
    let at = segment(file, START_OF_FRAME).start + 1;
    file[at..at + 2].copy_from_slice(&height.to_be_bytes());
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(width: u32, height: u32) -> Vec<u8> {
        (0..width * height)
            .flat_map(|i| {
                let (x, y) = (i % width, i / width);
                [(x * 3) as u8, (y * 2) as u8, ((x ^ y) * 5) as u8, 255]
            })
            .collect()
    }

    fn decode(file: &[u8]) -> image::RgbImage {
        let format = image::ImageFormat::Jpeg;
        image::load_from_memory_with_format(file, format)
            .unwrap()
            .to_rgb8()
    }

    #[test]
    fn strips_give_the_same_picture_as_one_file() {
        // Sizes with whole blocks and strips, and without.
        for (width, height) in [(100, 200), (96, 128), (1, 65), (9, 3), (50, 600)] {
            let pixels = picture(width, height);
            let mut expected = Vec::new();
            let encoder = Encoder::new(&mut expected, 90);
            encoder
                .encode(&pixels, width as u16, height as u16, ColorType::Rgba)
                .unwrap();
            // How many rows come at a time.
            for rows in [1, 40, 64, 100, 128, 1000] {
                let mut writer = JpegWriter::new((width, height), 90, Vec::new()).unwrap();
                let mut file = Vec::new();
                for rows in pixels.chunks(rows * width as usize * 4) {
                    file.extend(writer.write(rows).unwrap());
                }
                let (actual, expected) = (decode(&file), decode(&expected));
                assert_eq!(actual.dimensions(), (width, height));
                assert!(actual == expected, "{width} x {height}, {rows} rows");
            }
        }
    }

    #[test]
    fn restart_markers_count_across_strips() {
        // Decoders may skip to the marker they expect, so a wrong one matters.
        let mut writer = JpegWriter::new((20, 150), 90, Vec::new()).unwrap();
        let file = writer.write(&picture(20, 150)).unwrap();
        // In compressed data, FF is followed by 0 unless it starts a marker.
        let markers: Vec<u8> = file[scan_start(&file)..]
            .windows(2)
            .filter(|pair| pair[0] == 0xFF && pair[1] != 0)
            .map(|pair| pair[1])
            .collect();
        // Between 19 rows of blocks, and the end of the file.
        let mut expected: Vec<u8> = (0..18).map(|i| 0xD0 + i % 8).collect();
        expected.push(0xD9);
        assert_eq!(markers, expected);
    }

    #[test]
    fn too_large_for_the_format() {
        let error = JpegWriter::new((65_536, 10), 90, Vec::new()).err().unwrap();
        assert_eq!(error.code, ErrorCode::ImageTooLarge);
    }
}
