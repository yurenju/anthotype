//! How noisy the samples of a photo are. Removing noise needs to know
//! which differences are noise and which are part of the picture.
//!
//! The noise of a sensor follows a line: the light itself adds a variance that
//! grows with the brightness, and reading the sensor adds a fixed one. Both are
//! measured in the photo, in the many small squares that show something even.
//!
//! In images the camera has already changed the noise, so the line is only close.

use std::array;

use crate::image::{self, Curves};
use anthotype_frame::{ImageInfo, RawInfo, Samples};

/// Variance of a sample as `shot * sample + read`. Samples go from 0 at black
/// to 1 at white, before lens shading and white balance. For images it is that of
/// the brightness in linear light.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub(crate) struct Noise {
    pub shot: f64,
    pub read: f64,
}

/// Samples of one color on each side of a measured square.
const SQUARE: usize = 8;
/// The photo is measured in about this many squares.
const SQUARES: usize = 40_000;
/// Squares of similar brightness are sorted into this many groups per stop.
const GROUPS_PER_STOP: f64 = 2.0;
/// Darker squares all go in the first group.
const DARKEST: f64 = 1.0 / 4096.0;
/// Brighter ones may be blown out, which hides the noise.
const BRIGHTEST: f64 = 0.8;
/// Samples of a square that may be the darkest or brightest of the photo. More
/// of them mean the sensor or camera cut the values off there, and what is cut
/// off has no noise.
const CUT_OFF: usize = 3;
/// Groups with fewer squares say nothing.
const FEWEST: usize = 24;
/// Of a group, the square at this share of the ranking counts: more even than
/// most, because the uneven ones show a texture.
const EVEN_SHARE: f64 = 0.2;
/// The variance found there is this much of the real one, when all squares of
/// the group are even: the 49 differences of a square are a small sample.
const EVEN_BIAS: f64 = 0.76;
/// Less than the rounding of 16 bits.
const SMALLEST: f64 = 1e-12;
/// Of fitting the line again.
const ROUNDS: usize = 8;

struct Square {
    mean: f64,
    variance: f64,
}

impl Square {
    fn new(samples: &[[f64; SQUARE]; SQUARE]) -> Self {
        // Slopes cancel out in this difference of four neighbors, whose
        // variance is that of four samples.
        let mut squares = 0.0;
        for lines in samples.windows(2) {
            for column in 0..SQUARE - 1 {
                let difference = lines[0][column] + lines[1][column + 1]
                    - lines[0][column + 1]
                    - lines[1][column];
                squares += difference * difference;
            }
        }
        Self {
            mean: samples.iter().flatten().sum::<f64>() / (SQUARE * SQUARE) as f64,
            variance: squares / (4 * (SQUARE - 1) * (SQUARE - 1)) as f64,
        }
    }
}

struct Group {
    mean: f64,
    variance: f64,
    count: f64,
}

impl Noise {
    pub fn measure(info: &RawInfo, samples: &[u16]) -> Self {
        Self::of(squares(info, samples))
    }

    pub fn measure_image(info: &ImageInfo, samples: Samples) -> Self {
        Self::of(image_squares(info, samples))
    }

    fn of(squares: Vec<Square>) -> Self {
        let mut groups: Vec<Vec<Square>> = Vec::new();
        for square in squares {
            let stops = (square.mean.max(DARKEST) / DARKEST).log2();
            let index = (stops * GROUPS_PER_STOP) as usize;
            if groups.len() <= index {
                groups.resize_with(index + 1, Vec::new);
            }
            groups[index].push(square);
        }
        let groups: Vec<Group> = groups
            .into_iter()
            .filter(|group| group.len() >= FEWEST)
            .map(|mut group| {
                group.sort_by(|a, b| a.variance.total_cmp(&b.variance));
                let even = &group[(group.len() as f64 * EVEN_SHARE) as usize];
                Group {
                    mean: group.iter().map(|s| s.mean).sum::<f64>() / group.len() as f64,
                    variance: even.variance / EVEN_BIAS,
                    count: group.len() as f64,
                }
            })
            .collect();
        Self::fit(&groups)
    }

    /// The line through the groups. Those far above it show a texture that is
    /// everywhere at their brightness, so they count less in the next round.
    fn fit(groups: &[Group]) -> Self {
        let mut noise = Self::fit_with(groups, |_| 1.0);
        for _ in 0..ROUNDS {
            let line = noise;
            noise = Self::fit_with(groups, |group| {
                let expected = line.shot * group.mean + line.read;
                let ratio = group.variance / expected.max(SMALLEST);
                if ratio > 1.0 { ratio.powi(-4) } else { 1.0 }
            });
        }
        noise
    }

    /// Errors count relative to the variance, which spans many stops.
    fn fit_with(groups: &[Group], trust: impl Fn(&Group) -> f64) -> Self {
        let weights: Vec<f64> = groups
            .iter()
            .map(|g| trust(g) * g.count.sqrt() / g.variance.max(SMALLEST).powi(2))
            .collect();
        let sum = |value: &dyn Fn(&Group) -> f64| -> f64 {
            groups.iter().zip(&weights).map(|(g, w)| w * value(g)).sum()
        };
        let (total, x, y) = (sum(&|_| 1.0), sum(&|g| g.mean), sum(&|g| g.variance));
        let (xx, xy) = (sum(&|g| g.mean * g.mean), sum(&|g| g.mean * g.variance));
        if total <= 0.0 {
            return Self::default();
        }
        let spread = total * xx - x * x;
        // Groups of one brightness say nothing about the slope.
        let shot = if spread > 1e-9 * total * xx {
            (total * xy - x * y) / spread
        } else {
            0.0
        };
        let read = (y - shot * x) / total;
        if shot < 0.0 {
            let read = y / total;
            Self { shot: 0.0, read }
        } else if read < 0.0 {
            let shot = xy / xx;
            Self { shot, read: 0.0 }
        } else {
            Self { shot, read }
        }
    }
}

/// Mean and noise of small squares all over the photo, one color each.
fn squares(info: &RawInfo, samples: &[u16]) -> Vec<Square> {
    let active = info.active_area;
    // Samples of one color are two apart, so a square covers twice its side.
    let side = 2 * SQUARE;
    let (columns, rows) = (active.width as usize / side, active.height as usize / side);
    // Every n-th one, which is no multiple of the row in most photos.
    let step = (columns * rows / SQUARES).max(1);
    let row = info.width as usize;
    let places = (0..columns * rows).step_by(step).map(|index| {
        // All four positions of the pattern take turns.
        let position = (index / step) % 4;
        let x = active.x as usize + index % columns * side + position % 2;
        let y = active.y as usize + index / columns * side + position / 2;
        (x, y, (y % 2 * 2) + x % 2)
    });
    let read = |x: usize, y: usize| -> [[u16; SQUARE]; SQUARE] {
        array::from_fn(|line| {
            array::from_fn(|column| samples[(y + 2 * line) * row + x + 2 * column])
        })
    };
    let mut darkest = [u16::MAX; 4];
    let mut brightest = [0; 4];
    for (x, y, color) in places.clone() {
        for sample in read(x, y).into_iter().flatten() {
            darkest[color] = darkest[color].min(sample);
            brightest[color] = brightest[color].max(sample);
        }
    }
    let mut out = Vec::new();
    for (x, y, color) in places {
        let square = read(x, y);
        let all = || square.iter().flatten();
        let is_at_end = |sample: &&u16| **sample == darkest[color] || **sample == brightest[color];
        if all().filter(is_at_end).count() > CUT_OFF {
            continue;
        }
        let (black, white) = (f64::from(info.black[color]), f64::from(info.white[color]));
        let scaled = |sample: u16| (f64::from(sample) - black) / (white - black);
        if all().any(|sample| scaled(*sample) > BRIGHTEST) {
            continue;
        }
        out.push(Square::new(&square.map(|line| line.map(scaled))));
    }
    out
}

/// The same for the brightness of an image. The pixels are two apart here as
/// well, because the camera mixed each with the ones next to it.
fn image_squares(info: &ImageInfo, samples: Samples) -> Vec<Square> {
    let side = 2 * SQUARE;
    let (width, height) = (info.width as usize, info.height as usize);
    let (columns, rows) = (width / side, height / side);
    let step = (columns * rows / SQUARES).max(1);
    let curves = Curves::new(&info.color);
    let shares = image::luminance(&info.color);
    let mut out = Vec::new();
    for index in (0..columns * rows).step_by(step) {
        let (x, y) = (index % columns * side, index / columns * side);
        let mut cut_off = 0;
        let square: [[f64; SQUARE]; SQUARE] = array::from_fn(|line| {
            array::from_fn(|column| {
                let at = ((y + 2 * line) * width + x + 2 * column) * 3;
                let light = curves.light(samples, at).map(|v| v.to_f64());
                cut_off += usize::from(light.iter().any(|v| *v <= 0.0 || *v >= 1.0));
                (0..3).map(|c| shares[c] * light[c]).sum()
            })
        });
        let is_bright = square.iter().flatten().any(|v| *v > BRIGHTEST);
        if cut_off <= CUT_OFF && !is_bright {
            out.push(Square::new(&square));
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn group(mean: f64, variance: f64) -> Group {
        Group {
            mean,
            variance,
            count: 100.0,
        }
    }

    const SIDE: u32 = 640;
    const RANGE: f64 = 4000.0;

    /// Measures a photo with a known noise. `scene` gives the light at a place
    /// from 0 to 1, and `cut` holds the lowest and highest one the camera keeps.
    fn measure(real: Noise, scene: impl Fn(u32, u32) -> f64, cut: [f64; 2]) -> Noise {
        let sample = anthotype_samples::Sample::default().to_dng();
        let mut info = anthotype_raw::decode(sample).unwrap().info;
        (info.width, info.height) = (SIDE, SIDE);
        info.active_area = anthotype_frame::Rect {
            x: 0,
            y: 0,
            width: SIDE,
            height: SIDE,
        };
        (info.black, info.white) = ([100.0; 4], [100.0 + RANGE as f32; 4]);
        let mut random = anthotype_samples::Random::new(1);
        let mut samples = Vec::new();
        for y in 0..SIDE {
            for x in 0..SIDE {
                let light = scene(x, y);
                let value = light + random.normal() * (real.shot * light + real.read).sqrt();
                samples.push((100.0 + value.clamp(cut[0], cut[1]) * RANGE).round() as u16);
            }
        }
        Noise::measure(&info, &samples)
    }

    /// Steps of brightness from 0.002 to 0.5.
    fn steps(x: u32, _: u32) -> f64 {
        0.002 * 2.0_f64.powi((x / 64) as i32 % 9)
    }

    const REAL: Noise = Noise {
        shot: 0.002,
        read: 0.00001,
    };

    /// What counts as noise follows the square root, so a third off changes that
    /// by a fifth. The limits in the shaders are several times the noise.
    fn assert_close(found: Noise) {
        for light in [0.002, 0.02, 0.2] {
            let of = |noise: Noise| noise.shot * light + noise.read;
            let ratio = of(found) / of(REAL);
            assert!(
                (0.67..1.5).contains(&ratio),
                "{ratio} at {light}: {found:?}"
            );
        }
    }

    #[test]
    fn finds_the_noise_of_a_photo() {
        assert_close(measure(REAL, steps, [-1.0, 1.0]));
    }

    /// Images keep the brightness in a curve, so the noise there is not the one that
    /// was added until the curve is undone.
    #[test]
    fn finds_the_noise_of_an_image() {
        let info = ImageInfo {
            make: String::new(),
            model: String::new(),
            width: SIDE,
            height: SIDE,
            orientation: 1,
            color: anthotype_frame::ImageColor::srgb(),
            warnings: Vec::new(),
        };
        let encode = |v: f64| {
            if v <= 0.003_130_8 {
                12.92 * v
            } else {
                1.055 * v.powf(1.0 / 2.4) - 0.055
            }
        };
        let mut random = anthotype_samples::Random::new(1);
        let mut samples = Vec::new();
        for y in 0..SIDE {
            for x in 0..SIDE {
                let light = 0.01 + steps(x, y);
                // The same for all colors, so it is that of the brightness.
                let value = light + random.normal() * (REAL.shot * light + REAL.read).sqrt();
                let sample = encode(value.clamp(0.0, 1.0)) * 65_535.0;
                samples.extend([sample.round() as u16; 3]);
            }
        }
        assert_close(Noise::measure_image(&info, Samples::Sixteen(&samples)));
        let bytes: Vec<u8> = samples.iter().map(|v| (v / 257) as u8).collect();
        assert_close(Noise::measure_image(&info, Samples::Eight(&bytes)));
    }

    /// Sensors may be full below the white level, and some cameras cut off
    /// everything below black. Neither place shows any noise.
    #[test]
    fn cut_off_places_do_not_hide_the_noise() {
        let half_is = |other: f64| move |x, y| if y < SIDE / 2 { other } else { steps(x, y) };
        assert_close(measure(REAL, half_is(1.0), [-1.0, 0.7]));
        assert_close(measure(REAL, half_is(0.0), [0.0, 1.0]));
    }

    #[test]
    fn the_line_goes_through_the_groups() {
        let of = |noise: Noise| {
            let groups =
                [0.001, 0.02, 0.1, 0.6].map(|mean| group(mean, noise.shot * mean + noise.read));
            Noise::fit(&groups)
        };
        let noise = Noise {
            shot: 0.002,
            read: 0.00001,
        };
        let found = of(noise);
        assert!((found.shot / noise.shot - 1.0).abs() < 1e-6, "{found:?}");
        assert!((found.read / noise.read - 1.0).abs() < 1e-6, "{found:?}");
        assert_eq!(of(Noise::default()), Noise::default());
    }

    #[test]
    fn textures_do_not_count_as_noise() {
        let mut groups = [0.001, 0.02, 0.1, 0.3, 0.6].map(|mean| group(mean, 0.002 * mean + 1e-5));
        groups[2].variance *= 5.0;
        groups[3].variance *= 20.0;
        let found = Noise::fit(&groups);
        assert!((found.shot / 0.002 - 1.0).abs() < 0.02, "{found:?}");
        assert!((found.read / 1e-5 - 1.0).abs() < 0.02, "{found:?}");
    }

    /// Less noise in brighter places or below nothing in black makes no sense.
    #[test]
    fn noise_is_never_negative() {
        let falling = Noise::fit(&[group(0.1, 0.002), group(0.5, 0.001)]);
        assert!(falling.shot == 0.0 && falling.read > 0.0, "{falling:?}");
        let steep = Noise::fit(&[group(0.1, 0.0001), group(0.5, 0.002)]);
        assert!(steep.shot > 0.0 && steep.read == 0.0, "{steep:?}");
        assert_eq!(Noise::fit(&[]), Noise::default());
    }
}
