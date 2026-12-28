//! Which photo pixels a part of the picture needs when it is computed from all
//! pixels of the photo, and the textures for it. Only that part is on the GPU,
//! because a whole photo of 50 megapixels would take about 400 MB there.

use crate::crop::Picture;
use crate::gpu::Gpu;
use crate::prepare::{Tiles, scaled_size};
use anthotype_frame::{RawInfo, Rect, Result};
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Side of a tile, in pixels of the photo. Turned by 45 degrees and with a
/// margin of 64, it still fits into a texture of 2048, which every device has.
const TILE: u32 = 1024;
/// What reading between pixels needs around a place.
const BETWEEN: u32 = 2;

/// How to compute the picture from all pixels of the photo.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FullSize {
    /// Longest side of the picture. It is first computed with all pixels and
    /// then made smaller. All pixels when left out, never more.
    pub long_edge: Option<u32>,
    /// Photo pixels around each part that steps before the crop can read, on
    /// top of what demosaicing and the crop need themselves.
    pub margin: u32,
}

impl FullSize {
    /// `full` is the size of the picture with all pixels.
    pub(crate) fn size(self, full: (u32, u32)) -> (u32, u32) {
        scaled_size(full, self.long_edge)
    }

    /// Parts that cover the picture without overlap, row by row. All of a row
    /// have the same height.
    pub(crate) fn tiles(self, full: (u32, u32)) -> Vec<Rect> {
        let size = self.size(full);
        let scale = scale(full, size);
        let side = |i: usize| ((f64::from(TILE) / scale[i]) as u32).max(1);
        let (across, down) = (side(0), side(1));
        let columns = move |y: u32| {
            (0..size.0).step_by(across as usize).map(move |x| Rect {
                x,
                y,
                width: across.min(size.0 - x),
                height: down.min(size.1 - y),
            })
        };
        (0..size.1)
            .step_by(down as usize)
            .flat_map(columns)
            .collect()
    }
}

/// Pixels of the full picture per pixel of the smaller one.
fn scale(full: (u32, u32), size: (u32, u32)) -> [f64; 2] {
    [
        f64::from(full.0) / f64::from(size.0),
        f64::from(full.1) / f64::from(size.1),
    ]
}

/// What to compute for one part of the picture.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Plan {
    /// Of the smaller picture per pixel, from the corner of `developed`.
    pub reduce_origin: [f64; 2],
    pub reduce_scale: [f64; 2],
    /// Size of the part before it is made smaller.
    pub developed: (u32, u32),
    /// The part of the photo that is needed for it.
    pub source: Rect,
    /// `developed`, with positions in `source`.
    pub picture: Picture,
    /// Enough for every part of this size, wherever it is.
    room: Room,
}

/// Sizes of the textures.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Room {
    source: (u32, u32),
    developed: (u32, u32),
    output: (u32, u32),
}

impl Room {
    fn holds(self, other: Self) -> bool {
        [
            (self.source, other.source),
            (self.developed, other.developed),
            (self.output, other.output),
        ]
        .into_iter()
        .all(|(own, other)| own.0 >= other.0 && own.1 >= other.1)
    }
}

impl Plan {
    /// `picture` is the whole one, with positions in a photo of the size
    /// `photo`. `area` is the part of it after making it smaller.
    pub fn new(picture: &Picture, photo: (u32, u32), options: FullSize, area: Rect) -> Self {
        let full = picture.size;
        let scale = scale(full, options.size(full));
        let covered = |i: usize, start: u32, length: u32, max: u32| {
            let from = (f64::from(start) * scale[i]).floor() as u32;
            let to = (f64::from(start + length) * scale[i]).ceil() as u32;
            (from, to.min(max) - from)
        };
        let (x, width) = covered(0, area.x, area.width, full.0);
        let (y, height) = covered(1, area.y, area.height, full.1);
        let part = picture.part(Rect {
            x,
            y,
            width,
            height,
        });

        let border = options.margin + if picture.is_between { BETWEEN } else { 0 };
        let ends = part.reach();
        let range = |i: usize, length: u32| {
            let last = f64::from(length - 1);
            let from = (ends[i].0.floor() - f64::from(border)).clamp(0.0, last);
            let to = (ends[i].1.ceil() + f64::from(border)).clamp(from + 1.0, last + 1.0);
            (from as u32, (to - from) as u32)
        };
        let (source_x, source_width) = range(0, photo.0);
        let (source_y, source_height) = range(1, photo.1);
        let source = Rect {
            x: source_x,
            y: source_y,
            width: source_width,
            height: source_height,
        };

        // A part can start and end inside of a pixel, so one more than its size.
        let most = |i: usize, length: u32| {
            let length = f64::from(length) * scale[i];
            let whole = length.ceil() as u32;
            whole + u32::from(scale[i].fract() != 0.0)
        };
        let developed = (most(0, area.width), most(1, area.height));
        let source_side = |i: usize| {
            let reach = part.step_x[i].abs() * f64::from(developed.0)
                + part.step_y[i].abs() * f64::from(developed.1);
            reach.ceil() as u32 + u32::from(picture.is_between) + 2 * border
        };
        Self {
            reduce_origin: [
                f64::from(area.x) * scale[0] - f64::from(x),
                f64::from(area.y) * scale[1] - f64::from(y),
            ],
            reduce_scale: scale,
            developed: (width, height),
            source,
            picture: part.moved([-f64::from(source.x), -f64::from(source.y)]),
            room: Room {
                source: (source_side(0), source_side(1)),
                developed,
                output: (area.width, area.height),
            },
        }
    }

    pub fn is_smaller(&self) -> bool {
        self.reduce_scale != [1.0; 2]
    }
}

/// Textures for one part, used again for the next ones. Belong to one photo.
pub(crate) struct FullSizeTextures {
    pub tiles: Tiles,
    /// The part with all pixels, when it is made smaller afterwards.
    pub developed: Option<Texture>,
    pub output: Texture,
    room: Room,
}

impl FullSizeTextures {
    pub fn new(gpu: &Gpu, info: &RawInfo, plan: &Plan) -> Result<Self> {
        let room = plan.room;
        let target = TextureUsages::RENDER_ATTACHMENT;
        let developed = plan.is_smaller().then(|| {
            let usage = target | TextureUsages::TEXTURE_BINDING;
            let format = TextureFormat::Rgba16Float;
            gpu.texture("developed", room.developed, format, usage)
        });
        Ok(Self {
            tiles: Tiles::new(gpu, info, room.source)?,
            developed: developed.transpose()?,
            output: gpu.texture(
                "output",
                room.output,
                TextureFormat::Rgba8Unorm,
                target | TextureUsages::COPY_SRC,
            )?,
            room,
        })
    }

    pub fn fit(&self, plan: &Plan) -> bool {
        self.room.holds(plan.room) && self.developed.is_some() == plan.is_smaller()
    }
}

/// See `Tiles`.
impl Drop for FullSizeTextures {
    fn drop(&mut self) {
        self.output.destroy();
        if let Some(developed) = &self.developed {
            developed.destroy();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crop::{Crop, Frame, Framing};

    fn picture(photo: (u32, u32), angle: f64) -> Picture {
        let side = if angle == 0.0 { 1.0 } else { 0.5 };
        let crop = Crop {
            angle,
            frame: Frame {
                x: 0.5,
                y: 0.5,
                width: side,
                height: side,
            },
            ..Default::default()
        };
        Picture::new(photo, photo, 1, Some(&crop), Framing::Crop).unwrap()
    }

    #[test]
    fn tiles_cover_every_pixel_once() {
        for (full, long_edge) in [
            ((2500, 1100), None),
            ((2500, 1100), Some(700)),
            ((3, 2), None),
        ] {
            let options = FullSize {
                long_edge,
                margin: 0,
            };
            let (width, height) = options.size(full);
            let mut seen = vec![0; (width * height) as usize];
            for tile in options.tiles(full) {
                for y in tile.y..tile.y + tile.height {
                    for x in tile.x..tile.x + tile.width {
                        seen[(y * width + x) as usize] += 1;
                    }
                }
            }
            assert!(
                seen.iter().all(|times| *times == 1),
                "{full:?} {long_edge:?}"
            );
        }
    }

    #[test]
    fn textures_do_not_grow_with_the_photo() {
        for angle in [0.0, 45.0] {
            for long_edge in [None, Some(2048)] {
                let options = FullSize {
                    long_edge,
                    margin: 64,
                };
                let mut rooms = Vec::new();
                for photo in [(4080, 3072), (8160, 6144), (16320, 12288)] {
                    let picture = picture(photo, angle);
                    let tiles = options.tiles(picture.size);
                    let first = Plan::new(&picture, photo, options, tiles[0]);
                    for tile in tiles {
                        let plan = Plan::new(&picture, photo, options, tile);
                        // One set of textures is enough for all.
                        assert!(first.room.holds(plan.room), "{photo:?} {plan:?}");
                        let (source, developed) = (plan.source, plan.developed);
                        assert!(first.room.source.0 >= source.width, "{plan:?}");
                        assert!(first.room.source.1 >= source.height, "{plan:?}");
                        assert!(first.room.developed.0 >= developed.0, "{plan:?}");
                        assert!(first.room.developed.1 >= developed.1, "{plan:?}");
                    }
                    rooms.push(first.room);
                }
                for room in rooms {
                    // Every device has textures of this size.
                    let largest = room.source.0.max(room.source.1);
                    assert!(largest <= 2048 - 6, "{angle} {long_edge:?}: {room:?}");
                }
            }
        }
    }
}
