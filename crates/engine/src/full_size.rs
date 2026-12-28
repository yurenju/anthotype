//! Which photo pixels a part of the picture needs when it is computed from all
//! pixels of the photo, and the textures for it. Only that part is on the GPU,
//! because a whole photo of 50 megapixels would take about 400 MB there.

use crate::crop::Picture;
use crate::gpu::Gpu;
use crate::noise::Noise;
use crate::prepare::{TileTextures, covered, scale, scaled_size};
use anthotype_frame::{PhotoInfo, Rect, Result};
use wgpu::{Texture, TextureFormat, TextureUsages};

/// Side of a tile, in pixels of the photo. Turned by 45 degrees and with a
/// margin of 64, it still fits into a texture of 2048, which every device has.
const TILE: u32 = 1024;
/// Tiles have a multiple of this many rows, except for the last ones and very
/// low ones. An export encodes as many at once.
pub const TILE_ROWS: u32 = 64;
/// What reading between pixels needs around a place.
const BETWEEN: u32 = 2;

/// How to compute the picture from all pixels of the photo.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct FullSize {
    /// Longest side of the picture. It is first computed with all pixels and
    /// then made smaller. All pixels when left out, never more.
    pub long_edge: Option<u32>,
    /// Photo pixels around each part that steps before the crop can read, on
    /// top of what demosaicing, removing the noise and the crop need themselves.
    /// Up to 190 fits on every device.
    pub margin: u32,
}

impl FullSize {
    /// `full` is the size of the picture with all pixels.
    pub(crate) fn size(self, full: (u32, u32)) -> (u32, u32) {
        scaled_size(full, self.long_edge)
    }

    /// Tiles that cover the picture without overlap, row by row. All of a row
    /// have the same height.
    pub(crate) fn tiles(self, full: (u32, u32)) -> Vec<Rect> {
        let size = self.size(full);
        let scale = scale(full, size);
        let side = |i: usize| {
            let side = ((f64::from(TILE) / scale[i]) as u32).max(1);
            // So that no rows of an export have to wait for the next tile.
            if side > TILE_ROWS {
                side - side % TILE_ROWS
            } else {
                side
            }
        };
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

/// What to compute for one part of the picture.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Plan {
    /// Where the first pixel of the smaller part starts in `developed`.
    pub reduce_origin: [f64; 2],
    /// Pixels of `developed` per pixel of the smaller part.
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
        let covered = covered(area, scale, full);
        let part = picture.part(covered);

        // More than the photo has is never needed.
        let margin = options.margin.min(photo.0.max(photo.1));
        let border = margin + if picture.is_between { BETWEEN } else { 0 };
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
        let source_side = |i: usize, photo: u32| {
            let reach = part.step_x[i].abs() * f64::from(developed.0)
                + part.step_y[i].abs() * f64::from(developed.1);
            let side = reach.ceil() as u32 + u32::from(picture.is_between) + 2 * border;
            side.min(photo)
        };
        Self {
            reduce_origin: [
                f64::from(area.x) * scale[0] - f64::from(covered.x),
                f64::from(area.y) * scale[1] - f64::from(covered.y),
            ],
            reduce_scale: scale,
            developed: part.size,
            source,
            picture: part.moved([-f64::from(source.x), -f64::from(source.y)]),
            room: Room {
                source: (source_side(0, photo.0), source_side(1, photo.1)),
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
    pub tiles: TileTextures,
    /// The part with all pixels, when it is made smaller afterwards.
    pub developed: Option<Texture>,
    pub output: Texture,
    room: Room,
}

impl FullSizeTextures {
    pub fn new(gpu: &Gpu, info: &PhotoInfo, noise: Noise, plan: &Plan) -> Result<Self> {
        let room = plan.room;
        let target = TextureUsages::RENDER_ATTACHMENT;
        let developed = plan.is_smaller().then(|| {
            let usage = target | TextureUsages::TEXTURE_BINDING;
            let format = TextureFormat::Rgba16Float;
            gpu.texture("developed", room.developed, format, usage)
        });
        Ok(Self {
            tiles: TileTextures::new(gpu, info, noise, room.source)?,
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

/// See `TileTextures`.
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
    use crate::prepare::side_with_border;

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
                    // Every device has textures of 2048, and 6 are for demosaicing.
                    let source = (
                        side_with_border(room.source.0),
                        side_with_border(room.source.1),
                    );
                    let sides = [source, room.developed, room.output];
                    let largest = sides.iter().map(|s| s.0.max(s.1)).max();
                    assert!(largest <= Some(2048 - 6), "{angle} {long_edge:?}: {room:?}");
                }
            }
        }
    }
}
