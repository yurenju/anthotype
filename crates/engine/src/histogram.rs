use crate::curve::{ALL, CurveTable};
use half::f16;

/// How many pixels have which brightness, for the display in the panel.
#[derive(Clone, Debug, PartialEq)]
pub struct Histogram {
    /// Red, green and blue of the finished picture.
    pub display: [[u32; HISTOGRAM_BINS]; 3],
    /// What goes into each curve, to show behind it.
    pub curve_input: Tones<[u32; HISTOGRAM_BINS]>,
}

pub const HISTOGRAM_BINS: usize = 64;

/// One value for each curve.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Tones<T> {
    /// How bright a pixel is. The curve for all channels applies to each of
    /// them, so this stands for all three.
    pub all: T,
    /// The channels between the curve for all and their own one.
    pub channels: [T; 3],
}

/// Shares of red, green and blue in the brightness of display values (Rec.709).
const LUMA: [f32; 3] = [0.2126, 0.7152, 0.0722];

impl Tones<f32> {
    /// `display` is a pixel before the curves, which are `None` when straight.
    pub(crate) fn new(display: [f32; 3], curves: Option<&CurveTable>) -> Self {
        Self {
            all: (0..3).map(|i| LUMA[i] * display[i]).sum(),
            channels: display.map(|v| curves.map_or(v, |curves| curves.at(ALL, v))),
        }
    }
}

/// Counts pixels from before the curves, so that both sides of them are known.
pub(crate) fn count(pixels: &[[f16; 4]], curves: Option<&CurveTable>) -> Histogram {
    let mut out = Histogram {
        display: [[0; HISTOGRAM_BINS]; 3],
        curve_input: Tones {
            all: [0; HISTOGRAM_BINS],
            channels: [[0; HISTOGRAM_BINS]; 3],
        },
    };
    for [r, g, b, _] in pixels {
        let before = [r, g, b].map(|v| v.to_f32());
        let tones = Tones::new(before, curves);
        out.curve_input.all[bin(tones.all)] += 1;
        for channel in 0..3 {
            let v = before[channel];
            let after = curves.map_or(v, |curves| curves.at(channel, v));
            out.display[channel][bin(after)] += 1;
            out.curve_input.channels[channel][bin(tones.channels[channel])] += 1;
        }
    }
    out
}

/// Rounds to what the display shows first.
fn bin(value: f32) -> usize {
    let shown = (value.clamp(0.0, 1.0) * 255.0).round() as usize;
    shown * HISTOGRAM_BINS / 256
}
