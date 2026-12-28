//! The part of the photo that the screen shows, from all pixels of the photo,
//! while the preview has too few of them. The edits come afterwards, so changing
//! them repeats nothing here. Computed in pieces, so that drawing goes on.

use crate::crop::Picture;
use crate::develop::Part;
use crate::gpu::{Gpu, Readback};
use crate::noise::Noise;
use crate::prepare::{Prepare, SampleRows, TileTextures, covered, sample_rows, scale};
use anthotype_frame::{PhotoInfo, Rect, Result};
use std::ops::Range;
use wgpu::{Texture, TextureFormat, TextureUsages};

/// A part of the finished picture, and the screen that it fills.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct View {
    /// Left, top, width and height, in pixels of the picture at its full size.
    pub area: [f64; 4],
    /// Pixels of the screen.
    pub size: (u32, u32),
}

impl View {
    /// The pixels of the screen, on the photo. `picture` is the whole one.
    pub(crate) fn on(self, picture: &Picture) -> Picture {
        let [x, y, width, height] = self.area;
        let size = [f64::from(self.size.0), f64::from(self.size.1)];
        picture.section([x, y], [width / size[0], height / size[1]], self.size)
    }
}

/// Side of a piece, in pixels of the photo. Smaller than for a whole photo,
/// because the screen has to wait for each, and the memory comes on top of the
/// photo's.
const PIECE: u32 = 512;
/// How far the closeup goes on around the screen, in its own pixels. Moving by
/// less needs nothing new.
const BORDER: f64 = 64.0;

/// What has been computed. Positions are on the photo with as many pixels as
/// the screen needs, but never more than it has. One of those is a texel here.
pub(crate) struct Closeup {
    pub clean: Texture,
    pub fine: Texture,
    /// Size of the whole photo in these pixels.
    grid: (u32, u32),
    area: Rect,
    done: Vec<Rect>,
    /// The next one is the last.
    waiting: Vec<Rect>,
    /// Only while there is something to compute.
    tiles: Option<TileTextures>,
    /// The end of the last piece on the GPU.
    running: Option<Readback>,
    /// For another size, to draw until this one is complete.
    before: Option<Box<Closeup>>,
}

/// What to do next.
pub(crate) enum Next {
    /// The GPU still works on the last piece.
    Wait,
    /// Computing needs these rows of the samples.
    Rows(Range<u32>),
    Done,
}

/// How many pixels of the whole photo a view asks for, and which it shows.
fn wanted(picture: &Picture, photo: (u32, u32)) -> ((u32, u32), Rect) {
    let step = |i: usize| picture.step_x[i].hypot(picture.step_y[i]);
    // Both are the same, except for rounding.
    let per_pixel = step(0).min(step(1)).max(1.0);
    let side = |length: u32| ((f64::from(length) / per_pixel).round() as u32).max(1);
    let grid = (side(photo.0), side(photo.1));
    let scale = scale(photo, grid);
    let ends = picture.reach();
    let range = |i: usize, length: u32| {
        let last = f64::from(length);
        let from = (ends[i].0 / scale[i] - BORDER)
            .floor()
            .clamp(0.0, last - 1.0);
        let to = (ends[i].1 / scale[i] + BORDER)
            .ceil()
            .clamp(from + 1.0, last);
        (from as u32, (to - from) as u32)
    };
    let (x, width) = range(0, grid.0);
    let (y, height) = range(1, grid.1);
    let area = Rect {
        x,
        y,
        width,
        height,
    };
    (grid, area)
}

impl Closeup {
    /// Keeps what fits of the last one. `picture` is on the photo.
    pub fn new(
        gpu: &Gpu,
        prepare: &mut Prepare,
        picture: &Picture,
        photo: (u32, u32),
        last: Option<Self>,
    ) -> Result<Self> {
        let (grid, area) = wanted(picture, photo);
        let last = match last {
            Some(last) if last.grid == grid && contains(last.area, area) => return Ok(last),
            // One that never got complete is no better than the one before it.
            Some(mut last) if last.grid != grid && !last.waiting.is_empty() => {
                last.before.take().map(|before| *before)
            }
            last => last,
        };
        let usage = TextureUsages::TEXTURE_BINDING
            | TextureUsages::RENDER_ATTACHMENT
            | TextureUsages::COPY_SRC;
        let size = (area.width, area.height);
        let mut new = Self {
            clean: gpu.texture("closeup", size, TextureFormat::Rgba16Float, usage)?,
            fine: gpu.texture("closeup-fine", size, TextureFormat::Rg16Float, usage)?,
            grid,
            area,
            done: Vec::new(),
            waiting: Vec::new(),
            tiles: None,
            running: None,
            before: None,
        };
        match last {
            Some(mut last) if last.grid == grid => {
                new.done = last.done.iter().filter_map(|d| common(*d, area)).collect();
                for part in &new.done {
                    let source = [last.area.x as i32, last.area.y as i32];
                    let corner = [f64::from(area.x), f64::from(area.y)];
                    let region = within(*part, area);
                    for (from, to) in [(&last.clean, &new.clean), (&last.fine, &new.fine)] {
                        prepare.shrink_tile(gpu, from, source, corner, [1.0; 2], to, region);
                    }
                }
                new.before = last.before.take();
            }
            last => new.before = last.map(Box::new),
        }
        new.waiting = pieces(area, &new.done, scale(photo, grid));
        // From the middle, where people look first.
        let middle = |r: &Rect| {
            let from = |start: u32, length: u32, area: u32, side: u32| {
                f64::from(2 * start + length) - f64::from(2 * area + side)
            };
            let x = from(r.x, r.width, area.x, area.width);
            let y = from(r.y, r.height, area.y, area.height);
            x.hypot(y)
        };
        new.waiting.sort_by(|a, b| middle(b).total_cmp(&middle(a)));
        Ok(new)
    }

    /// Has to be asked before each piece.
    pub fn next(&mut self, gpu: &Gpu, info: &PhotoInfo) -> Result<Next> {
        if let Some(running) = &mut self.running {
            if gpu.try_finish_read::<u8>(running)?.is_none() {
                return Ok(Next::Wait);
            }
            self.running = None;
        }
        let Some(piece) = self.waiting.last() else {
            self.tiles = None;
            self.before = None;
            return Ok(Next::Done);
        };
        Ok(Next::Rows(sample_rows(
            info,
            self.in_samples(info, *piece),
            PIECE,
        )))
    }

    /// The part of the samples that a piece covers.
    fn in_samples(&self, info: &PhotoInfo, piece: Rect) -> Rect {
        let crop = info.crop();
        let photo = (crop.width, crop.height);
        let covered = covered(piece, scale(photo, self.grid), photo);
        Rect {
            x: crop.x + covered.x,
            y: crop.y + covered.y,
            ..covered
        }
    }

    /// Computes the next piece from these rows.
    pub fn compute(
        &mut self,
        gpu: &Gpu,
        prepare: &mut Prepare,
        info: &PhotoInfo,
        noise: Noise,
        rows: SampleRows,
    ) -> Result<()> {
        let Some(piece) = self.waiting.last().copied() else {
            return Ok(());
        };
        let crop = info.crop();
        let scale = scale((crop.width, crop.height), self.grid);
        let place = self.in_samples(info, piece);
        let tiles = match self.tiles.take() {
            Some(tiles) => tiles,
            None => TileTextures::new(gpu, info, noise, (PIECE, PIECE))?,
        };
        let start = prepare.draw_tile(gpu, info, rows, &tiles, place);
        let corner = [
            f64::from(crop.x) + f64::from(self.area.x) * scale[0],
            f64::from(crop.y) + f64::from(self.area.y) * scale[1],
        ];
        let source = [place.x as i32 - start[0], place.y as i32 - start[1]];
        let region = within(piece, self.area);
        for (from, to) in [(&tiles.clean, &self.clean), (&tiles.fine.fine, &self.fine)] {
            prepare.shrink_tile(gpu, from, source, corner, scale, to, region);
        }
        self.tiles = Some(tiles);
        gpu.check()?;
        self.running = Some(gpu.start_read(&self.clean, (1, 1)));
        self.waiting.pop();
        self.done.push(piece);
        if self.waiting.is_empty() {
            self.done = vec![self.area];
        }
        Ok(())
    }

    /// What to draw, one over the other. The last ones are the best.
    pub fn layers(&self) -> Vec<(&Self, Part)> {
        let mut layers = self.before.as_ref().map_or_else(Vec::new, |b| b.layers());
        layers.extend(self.done.iter().map(|&done| {
            let [x, y, ..] = within(done, self.area);
            let part = Part {
                area: done,
                photo: self.grid,
                start: [x as i32, y as i32],
            };
            (self, part)
        }));
        layers
    }

    /// Whether nothing below can be seen. `picture` is on the photo.
    pub fn covers(&self, picture: &Picture, photo: (u32, u32)) -> bool {
        let scale = scale(photo, self.grid);
        let is_inside = |i: usize, start: u32, length: u32| {
            let (from, to) = picture.reach()[i];
            // Rounding at the edge of the photo is nothing to see.
            from / scale[i] >= f64::from(start) - 1e-3
                && to / scale[i] <= f64::from(start + length) + 1e-3
        };
        self.waiting.is_empty()
            && is_inside(0, self.area.x, self.area.width)
            && is_inside(1, self.area.y, self.area.height)
    }
}

/// Browsers would keep the memory until the next garbage collection.
impl Drop for Closeup {
    fn drop(&mut self) {
        self.clean.destroy();
        self.fine.destroy();
    }
}

fn contains(outer: Rect, inner: Rect) -> bool {
    common(outer, inner) == Some(inner)
}

/// What both have.
fn common(a: Rect, b: Rect) -> Option<Rect> {
    let range = |a: u32, a_length: u32, b: u32, b_length: u32| {
        let from = a.max(b);
        let to = (a + a_length).min(b + b_length);
        (from < to).then(|| (from, to - from))
    };
    let (x, width) = range(a.x, a.width, b.x, b.width)?;
    let (y, height) = range(a.y, a.height, b.y, b.height)?;
    Some(Rect {
        x,
        y,
        width,
        height,
    })
}

/// As x, y, width and height, counted from the corner of `area`.
fn within(part: Rect, area: Rect) -> [u32; 4] {
    [part.x - area.x, part.y - area.y, part.width, part.height]
}

/// What is left of `from` without `without`, as up to four parts.
fn rest(from: Rect, without: Rect) -> Vec<Rect> {
    let Some(hole) = common(from, without) else {
        return vec![from];
    };
    let (right, bottom) = (from.x + from.width, from.y + from.height);
    let (hole_right, hole_bottom) = (hole.x + hole.width, hole.y + hole.height);
    let part = |x: u32, y: u32, right: u32, bottom: u32| Rect {
        x,
        y,
        width: right - x,
        height: bottom - y,
    };
    [
        part(from.x, from.y, right, hole.y),
        part(from.x, hole_bottom, right, bottom),
        part(from.x, hole.y, hole.x, hole_bottom),
        part(hole_right, hole.y, right, hole_bottom),
    ]
    .into_iter()
    .filter(|part| part.width > 0 && part.height > 0)
    .collect()
}

/// Everything of `area` that is not `done`, in pieces that fit into the
/// textures of one.
fn pieces(area: Rect, done: &[Rect], scale: [f64; 2]) -> Vec<Rect> {
    // A piece can start and end inside of a pixel of the photo.
    let side = scale.map(|s| (f64::from(PIECE - 2) / s).floor().max(1.0) as u32);
    let missing = done.iter().fold(vec![area], |parts, done| {
        parts.iter().flat_map(|part| rest(*part, *done)).collect()
    });
    missing
        .iter()
        .flat_map(|part| {
            let columns = move |y: u32| {
                (part.x..part.x + part.width)
                    .step_by(side[0] as usize)
                    .map(move |x| Rect {
                        x,
                        y,
                        width: side[0].min(part.x + part.width - x),
                        height: side[1].min(part.y + part.height - y),
                    })
            };
            (part.y..part.y + part.height)
                .step_by(side[1] as usize)
                .flat_map(columns)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    const fn rect(x: u32, y: u32, width: u32, height: u32) -> Rect {
        Rect {
            x,
            y,
            width,
            height,
        }
    }

    #[test]
    fn pieces_and_what_is_done_cover_every_pixel_once() {
        let area = rect(100, 40, 1300, 700);
        for done in [
            vec![],
            vec![area],
            vec![rect(100, 40, 1200, 600)],
            // In the middle, and one that is only next to it.
            vec![rect(400, 200, 300, 300), rect(700, 200, 10, 300)],
        ] {
            for scale in [1.0, 2.3] {
                let mut seen = vec![0; (area.width * area.height) as usize];
                let pieces = pieces(area, &done, [scale; 2]);
                for part in pieces.iter().chain(&done) {
                    for y in part.y..part.y + part.height {
                        for x in part.x..part.x + part.width {
                            seen[((y - area.y) * area.width + x - area.x) as usize] += 1;
                        }
                    }
                }
                assert!(seen.iter().all(|times| *times == 1), "{done:?} {scale}");
                let largest = pieces.iter().map(|p| p.width.max(p.height)).max();
                let largest = f64::from(largest.unwrap_or(0));
                assert!(largest * scale + 2.0 <= f64::from(PIECE));
            }
        }
    }

    /// The memory has to depend on the screen only.
    #[test]
    fn a_closeup_does_not_grow_with_the_photo() {
        let screen = (1080, 1500);
        for photo in [(4080, 3072), (8160, 6144), (16320, 12288)] {
            for zoom in [0.4, 1.0, 3.0] {
                let area = [
                    1000.0,
                    800.0,
                    f64::from(screen.0) / zoom,
                    f64::from(screen.1) / zoom,
                ];
                let view = View { area, size: screen };
                let (_, area) = wanted(&view.on(&Picture::stored(photo)), photo);
                let most = |side: u32| side + 2 * BORDER as u32 + 2;
                assert!(area.width <= most(screen.0) && area.height <= most(screen.1));
            }
        }
    }
}
