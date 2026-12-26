use anthotype_frame::color;
use serde::Serialize;

/// Color difference between two images of the same size, in CIEDE2000.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub mean_delta_e: f64,
    pub max_delta_e: f64,
    /// Pixel with the largest difference.
    pub max_at: [u32; 2],
    /// Red where the images differ: full red at a difference of 10.
    #[serde(skip)]
    pub diff_rgba8: Vec<u8>,
}

/// Both images are tightly packed RGBA. Alpha is ignored.
pub fn compare_rgba8(a: &[u8], b: &[u8], width: u32) -> Comparison {
    assert_eq!(a.len(), b.len(), "images have the same size");
    let mut result = Comparison {
        mean_delta_e: 0.0,
        max_delta_e: 0.0,
        max_at: [0, 0],
        diff_rgba8: Vec::with_capacity(a.len()),
    };
    let mut sum = 0.0;
    for (i, (a, b)) in a
        .as_chunks::<4>()
        .0
        .iter()
        .zip(b.as_chunks::<4>().0)
        .enumerate()
    {
        let (a, b) = ([a[0], a[1], a[2]], [b[0], b[1], b[2]]);
        let delta = if a == b {
            0.0
        } else {
            color::delta_e_2000(color::srgb8_to_lab(a), color::srgb8_to_lab(b))
        };
        sum += delta;
        if delta > result.max_delta_e {
            result.max_delta_e = delta;
            result.max_at = [i as u32 % width, i as u32 / width];
        }
        let red = (delta * 25.5).min(255.0) as u8;
        result.diff_rgba8.extend([red, 0, 0, 255]);
    }
    result.mean_delta_e = sum / (a.len() / 4).max(1) as f64;
    result
}

/// Overall tint of one picture against another of the same scene, as the
/// difference of the mean Lab a (green to red) and b (blue to yellow). Sizes
/// may differ. Very dark and very bright pixels hold no reliable color and are
/// left out. `None` when nothing is left.
pub fn color_cast(
    actual: impl Iterator<Item = [u8; 3]>,
    reference: impl Iterator<Item = [u8; 3]>,
) -> Option<[f64; 2]> {
    fn mean(pixels: impl Iterator<Item = [u8; 3]>) -> Option<[f64; 2]> {
        let (mut sum, mut count) = ([0.0; 2], 0.0);
        for [l, a, b] in pixels.map(color::srgb8_to_lab) {
            if (10.0..90.0).contains(&l) {
                sum = [sum[0] + a, sum[1] + b];
                count += 1.0;
            }
        }
        (count > 0.0).then(|| sum.map(|v| v / count))
    }
    let (actual, reference) = (mean(actual)?, mean(reference)?);
    Some([actual[0] - reference[0], actual[1] - reference[1]])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn color_cast_has_the_direction_of_the_tint() {
        let gray = || [[128; 3], [0; 3], [255; 3]].into_iter();
        // Black and white pixels do not count, whatever is around them.
        let tinted = [[140, 128, 128], [0, 0, 30]].into_iter();
        let [a, b] = color_cast(tinted, gray()).unwrap();
        assert!(a > 3.0 && b > 0.0, "{a} {b}");
        assert_eq!(color_cast(gray(), gray()), Some([0.0, 0.0]));
        assert_eq!(color_cast([[0; 3]].into_iter(), gray()), None);
    }

    #[test]
    fn finds_the_one_different_pixel() {
        let a = [10, 20, 30, 255].repeat(6);
        let mut b = a.clone();
        b[4 * 4] = 200;
        let result = compare_rgba8(&a, &b, 3);
        assert_eq!(result.max_at, [1, 1]);
        assert!(result.max_delta_e > 10.0);
        assert!((result.mean_delta_e - result.max_delta_e / 6.0).abs() < 1e-9);
        assert_eq!(result.diff_rgba8[4 * 4], 255);
        assert_eq!(result.diff_rgba8[0], 0);
    }
}
