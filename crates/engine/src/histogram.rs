/// How many pixels have which brightness, for the display in the panel.
#[derive(Clone, Debug, PartialEq)]
pub struct Histogram {
    /// Red, green and blue of the finished picture.
    pub display: [[u32; HISTOGRAM_BINS]; 3],
}

pub const HISTOGRAM_BINS: usize = 64;

/// Counts one channel of tightly packed RGBA pixels.
pub(crate) fn count(rgba8: &[u8], channel: usize) -> [u32; HISTOGRAM_BINS] {
    let mut bins = [0; HISTOGRAM_BINS];
    for pixel in rgba8.as_chunks::<4>().0 {
        bins[usize::from(pixel[channel]) * HISTOGRAM_BINS / 256] += 1;
    }
    bins
}
