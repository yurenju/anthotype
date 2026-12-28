//! Turns the edited photo into a JPEG with all of its pixels. Neither the
//! picture nor the file is ever in memory as a whole, so that this also works
//! for large photos on a phone.

mod exif;
mod jpeg;

use anthotype_engine::{Engine, FullSize};
use anthotype_frame::{Error, ErrorCode, Rect, Result, SampleData, Shot};
use jpeg::JpegWriter;

/// Hard to tell from 95, which makes files about 60% larger.
const QUALITY: u8 = 90;

/// Bytes that must be free apart from the rows of tiles.
const SPARE: usize = 48 << 20;

/// One export. Call `next` until there is nothing left.
pub struct Export {
    samples: SampleData,
    options: FullSize,
    size: (u32, u32),
    tiles: Vec<Rect>,
    done: usize,
    /// The row of tiles that is being computed, as RGBA.
    rows: Vec<u8>,
    jpeg: JpegWriter,
}

impl Export {
    /// `samples` are those that the photo in the engine was loaded from. The
    /// picture gets the parameters that the engine has. They must not change
    /// until the end. Everything in `shot` gets into the file.
    pub fn new(
        engine: &Engine,
        samples: impl Into<SampleData>,
        long_edge: Option<u32>,
        shot: &Shot,
    ) -> Result<Self> {
        let options = FullSize {
            long_edge,
            margin: 0,
        };
        let size = engine.full_size(options)?;
        let tiles = engine.full_size_tiles(options)?;
        let mut rows = Vec::new();
        let highest = tiles.iter().map(|tile| tile.height).max().unwrap_or(0);
        reserve(&mut rows, size.0 as usize * highest as usize * 4)?;
        // For what the tiles and their compressed data need, where running out
        // could not be reported. What is freed here can be used again.
        reserve(&mut Vec::<u8>::new(), SPARE)?;
        Ok(Self {
            samples: samples.into(),
            options,
            size,
            tiles,
            done: 0,
            rows,
            jpeg: JpegWriter::new(size, QUALITY, exif::exif(shot))?,
        })
    }

    /// Computes the next tile and returns the bytes of the file that are ready,
    /// which can be none. Returns `None` when the file is complete.
    pub async fn next(&mut self, engine: &mut Engine) -> Result<Option<Vec<u8>>> {
        let Some(&area) = self.tiles.get(self.done) else {
            return Ok(None);
        };
        let tile = engine
            .read_full_size(&self.samples, self.options, area)
            .await?;
        let row = self.size.0 as usize * 4;
        self.rows.resize(row * area.height as usize, 0);
        let tile_row = area.width as usize * 4;
        for (line, pixels) in self
            .rows
            .chunks_exact_mut(row)
            .zip(tile.pixels.chunks_exact(tile_row))
        {
            let start = area.x as usize * 4;
            line[start..start + tile_row].copy_from_slice(pixels);
        }
        self.done += 1;
        if area.x + area.width < self.size.0 {
            return Ok(Some(Vec::new()));
        }
        self.jpeg.write(&self.rows).map(Some)
    }

    /// From 0 to 1.
    pub fn progress(&self) -> f64 {
        self.done as f64 / self.tiles.len() as f64
    }
}

/// Makes room, or fails. Otherwise, running out of memory would end the program.
pub fn reserve<T>(list: &mut Vec<T>, more: usize) -> Result<()> {
    list.try_reserve_exact(more).map_err(|e| {
        let message = format!("no room for {more} values: {e}");
        Error::new(ErrorCode::OutOfMemory, "export", message)
    })
}
