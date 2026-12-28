//! HEIC files. Nothing in Rust writes them apart from the crate that reads them, so
//! they were made once, by libheif 1.23.7 with x265 4.3, in pillow-heif 1.9.0.

/// `PATCHES` like an iPhone saves a photo: tiles, here 3 x 2 of 80 x 80 pixels that
/// reach beyond the picture, with half as many colors in each direction. The picture
/// has `TILES_TIMES` the normal width and height, for more than one row. The numbers
/// are for Display P3, and each tile has the profile. The file says to turn it to the
/// right, and so does its EXIF data, where it does not count. Both are the ones of
/// `samples/photo.jpg`.
///
/// Made with the functions `heif_context_add_grid_image`, with the orientation 6, and
/// `heif_context_add_image_tile`, at quality 100.
pub const TILES: &[u8] = include_bytes!("heic/tiles.heic");
pub const TILES_TIMES: u32 = 2;

/// `PATCHES` in numbers for Display P3, which only a code says, with half as many
/// colors from left to right, and the orientation 7: mirrored, and turned. Saved with
/// `quality=100`, `chroma=422`, `color_primaries=12`, `transfer_characteristics=13`,
/// `matrix_coefficients=6` and `full_range_flag=1`.
pub const MIRRORED: &[u8] = include_bytes!("heic/mirrored.heic");

/// `PATCHES` with `OPACITY`, saved without losses, with `quality=-1`, `chroma=444` and
/// `matrix_coefficients=0`.
pub const TRANSPARENT: &[u8] = include_bytes!("heic/transparent.heic");

/// 10 bits, with the colors of `deep_color`. Saved like the one before.
pub const DEEP: &[u8] = include_bytes!("heic/deep.heic");

/// Of 1023. Neighbors differ by less than what 8 bits can tell apart.
pub fn deep_color(x: u32, y: u32) -> [u32; 3] {
    [200 + 5 * x, 300 + 7 * y, 400 + x + y]
}

/// `PATCHES` in 10 bits, with half as many colors in each direction and the narrow
/// range of numbers that cameras use. Only `CUT` is left of it, and that is turned to
/// the right. Saved with `quality=100`, `chroma=420`, `color_primaries=1`,
/// `transfer_characteristics=13`, `matrix_coefficients=9` and `full_range_flag=0`. The
/// parts `clap` and `irot` were added afterwards.
pub const CUT_DEEP: &[u8] = include_bytes!("heic/cut.heic");
/// Left, top, width and height.
pub const CUT: [u32; 4] = [4, 2, 90, 58];

/// The mean of each color of `PATCHES`, without the planes for colors, and with a gray
/// profile that has a plain gamma of 1.8.
pub const GRAY: &[u8] = include_bytes!("heic/gray.heic");

/// Like `TRANSPARENT`, but the colors are already multiplied with the opacity, which
/// an added reference `prem` says.
pub const PREMULTIPLIED: &[u8] = include_bytes!("heic/premultiplied.heic");

/// `DEEP`, whose picture says that it has 32,000 x 32,000 pixels, of which only the
/// usual part is shown.
pub const HUGE_INSIDE: &[u8] = include_bytes!("heic/huge-inside.heic");
/// `TRANSPARENT`, whose opacity says that it has 32,000 x 32,000 pixels.
pub const HUGE_ALPHA: &[u8] = include_bytes!("heic/huge-alpha.heic");

/// Waves, edges and noise, saved with `quality=60`: more than flat patches ask of a
/// decoder. And what libheif 1.23.7 decodes from it, as a PNG.
pub const TEXTURED: &[u8] = include_bytes!("heic/textured.heic");
pub const TEXTURED_BY_LIBHEIF: &[u8] = include_bytes!("heic/textured.png");
