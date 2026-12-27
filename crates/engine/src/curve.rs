//! Curves that users draw. They work on the values of the finished picture,
//! sRGB encoded and from 0 to 1.

use anthotype_frame::{Error, ErrorCode, Result};
use serde::{Deserialize, Serialize};

/// Input and output.
pub type CurvePoint = [f64; 2];

/// `all` applies to every channel first, and then each channel has its own. A
/// missing one changes nothing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct Curves {
    pub all: Vec<CurvePoint>,
    pub red: Vec<CurvePoint>,
    pub green: Vec<CurvePoint>,
    pub blue: Vec<CurvePoint>,
}

impl Default for Curves {
    fn default() -> Self {
        let straight = vec![[0.0, 0.0], [1.0, 1.0]];
        Self {
            all: straight.clone(),
            red: straight.clone(),
            green: straight.clone(),
            blue: straight,
        }
    }
}

impl Curves {
    pub(crate) fn check(&self) -> Result<()> {
        for (name, points) in [
            ("all", &self.all),
            ("red", &self.red),
            ("green", &self.green),
            ("blue", &self.blue),
        ] {
            check(points).map_err(|problem| {
                let message = format!("curve.{name}: {problem}");
                Error::new(ErrorCode::ParamsInvalid, "params", message)
            })?;
        }
        Ok(())
    }

    /// Whether nothing changes at all, not even by rounding.
    pub(crate) fn is_straight(&self) -> bool {
        [&self.all, &self.red, &self.green, &self.blue]
            .into_iter()
            .all(|points| is_diagonal(points))
    }
}

/// A shorter diagonal is not enough: outside of its ends, a curve is flat.
fn is_diagonal(points: &[CurvePoint]) -> bool {
    let ends = [points.first(), points.last()];
    ends == [Some(&[0.0, 0.0]), Some(&[1.0, 1.0])] && points.iter().all(|[x, y]| x == y)
}

fn check(points: &[CurvePoint]) -> std::result::Result<(), String> {
    if points.len() < 2 {
        return Err("needs at least two points".into());
    }
    for (i, point) in points.iter().enumerate() {
        if !point.iter().all(|v| (0.0..=1.0).contains(v)) {
            return Err(format!("point {i} is outside 0 to 1"));
        }
    }
    let is_rising = points.array_windows().all(|[a, b]| a[0] < b[0]);
    is_rising
        .then_some(())
        .ok_or_else(|| "the inputs must rise from point to point".into())
}

/// A smooth curve through all points that never leaves the range between two
/// neighbors, so it cannot swing. Made of cubics with the slopes of Fritsch and
/// Butland (1984), known as PCHIP. Flat before the first and after the last
/// point.
pub struct Curve<'a> {
    points: &'a [CurvePoint],
    slopes: Vec<f64>,
}

impl<'a> Curve<'a> {
    /// Fails for points that `Params` would refuse too.
    pub fn new(points: &'a [CurvePoint]) -> Result<Self> {
        check(points).map_err(|problem| Error::new(ErrorCode::ParamsInvalid, "curve", problem))?;
        let steps: Vec<_> = points
            .array_windows()
            .map(|[a, b]| Step {
                width: b[0] - a[0],
                slope: (b[1] - a[1]) / (b[0] - a[0]),
            })
            .collect();
        let end = |near: usize, next: Option<&Step>| match next {
            None => steps[near].slope,
            Some(next) => end_slope(&steps[near], next),
        };
        let last = steps.len() - 1;
        let mut slopes = vec![end(0, steps.get(1))];
        slopes.extend(steps.array_windows().map(|[a, b]| middle_slope(a, b)));
        slopes.push(end(last, last.checked_sub(1).map(|i| &steps[i])));
        Ok(Self { points, slopes })
    }

    pub fn at(&self, input: f64) -> f64 {
        let next = self.points.partition_point(|point| point[0] <= input);
        let Some(i) = next.checked_sub(1) else {
            return self.points[0][1];
        };
        let ([x0, y0], Some([x1, y1])) = (self.points[i], self.points.get(next)) else {
            return self.points[i][1];
        };
        let width = x1 - x0;
        let t = (input - x0) / width;
        let (from, to) = (self.slopes[i] * width, self.slopes[next] * width);
        let rise = y1 - y0;
        // Hermite form: values and slopes at both ends.
        let value =
            y0 + t * (from + t * (3.0 * rise - 2.0 * from - to + t * (from + to - 2.0 * rise)));
        // The formula stays inside, except for rounding.
        value.clamp(y0.min(*y1), y0.max(*y1))
    }
}

/// From one point to the next.
struct Step {
    width: f64,
    slope: f64,
}

/// Flat at a peak, and otherwise a mean that is close to the flatter side.
fn middle_slope(a: &Step, b: &Step) -> f64 {
    if a.slope * b.slope <= 0.0 {
        return 0.0;
    }
    let near_a = 2.0 * b.width + a.width;
    let near_b = b.width + 2.0 * a.width;
    (near_a + near_b) / (near_a / a.slope + near_b / b.slope)
}

/// Goes on with the bend of the first two steps, without turning around.
fn end_slope(near: &Step, next: &Step) -> f64 {
    let slope = ((2.0 * near.width + next.width) * near.slope - near.width * next.slope)
        / (near.width + next.width);
    if slope * near.slope <= 0.0 {
        0.0
    } else if near.slope * next.slope <= 0.0 && slope.abs() > 3.0 * near.slope.abs() {
        3.0 * near.slope
    } else {
        slope
    }
}

/// All curves of a photo in one table: the results for red, green and blue, and
/// of the curve for all channels alone.
pub(crate) struct CurveTable(Vec<[f32; 4]>);

/// Column of the curve for all channels.
pub(crate) const ALL: usize = 3;

/// Four for each step of an 8-bit display.
pub(crate) const CURVE_SAMPLES: usize = 1024;

impl CurveTable {
    pub fn new(curves: &Curves) -> Result<Self> {
        let all = Curve::new(&curves.all)?;
        let channels = [&curves.red, &curves.green, &curves.blue];
        let [red, green, blue] = channels.map(|points| Curve::new(points));
        let channels = [red?, green?, blue?];
        let sample = |i: usize| {
            let v = all.at(i as f64 / (CURVE_SAMPLES - 1) as f64);
            let [r, g, b] = [0, 1, 2].map(|channel: usize| channels[channel].at(v) as f32);
            [r, g, b, v as f32]
        };
        Ok(Self((0..CURVE_SAMPLES).map(sample).collect()))
    }

    pub fn samples(&self) -> &[[f32; 4]] {
        &self.0
    }

    /// The same as the shader does. `column` is one of the four.
    pub fn at(&self, column: usize, input: f32) -> f32 {
        let place = input.clamp(0.0, 1.0) * (CURVE_SAMPLES - 1) as f32;
        let low = place as usize;
        let high = (low + 1).min(CURVE_SAMPLES - 1);
        let [a, b] = [low, high].map(|i| self.0[i][column]);
        a + (b - a) * (place - low as f32)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn at(points: &[CurvePoint], input: f64) -> f64 {
        Curve::new(points).unwrap().at(input)
    }

    #[test]
    fn two_points_are_a_line_and_flat_outside() {
        let points = [[0.2, 0.1], [0.6, 0.9]];
        for (input, expected) in [(0.0, 0.1), (0.2, 0.1), (0.3, 0.3), (0.6, 0.9), (1.0, 0.9)] {
            assert!((at(&points, input) - expected).abs() < 1e-12, "{input}");
        }
    }

    /// Worked out by hand. The steps rise by 0.5 and 1.5, each 0.5 wide, so the
    /// slope in the middle is their harmonic mean of 0.75. At the start it is
    /// (3 * 0.5 - 1.5) / 2 = 0, and at the end (3 * 1.5 - 0.5) / 2 = 2.
    #[test]
    fn three_points_match_the_pchip_formula() {
        let points = [[0.0, 0.0], [0.5, 0.25], [1.0, 1.0]];
        // Halfway, a cubic is at the mean of its ends, plus an eighth of the
        // width times the difference of the slopes.
        assert!((at(&points, 0.25) - (0.125 - 0.5 * 0.75 / 8.0)).abs() < 1e-12);
        assert!((at(&points, 0.75) - (0.625 + 0.5 * (0.75 - 2.0) / 8.0)).abs() < 1e-12);
        assert_eq!(at(&points, 0.5), 0.25);
    }

    #[test]
    fn curves_never_swing() {
        for points in [
            vec![
                [0.0, 0.0],
                [0.1, 0.8],
                [0.12, 0.81],
                [0.9, 0.82],
                [1.0, 1.0],
            ],
            vec![[0.0, 1.0], [0.5, 0.02], [0.52, 0.0], [1.0, 0.0]],
            vec![[0.0, 0.3], [0.3, 0.9], [0.32, 0.1], [0.7, 0.1], [1.0, 0.6]],
        ] {
            let curve = Curve::new(&points).unwrap();
            for [[x0, y0], [x1, y1]] in points.array_windows() {
                let mut last = *y0;
                for i in 0..=100 {
                    let y = curve.at(x0 + (x1 - x0) * f64::from(i) / 100.0);
                    // Goes only towards the next point.
                    assert!((y - last) * (y1 - y0).signum() >= -1e-12, "{points:?}");
                    assert!((y0.min(*y1)..=y0.max(*y1)).contains(&y), "{points:?}");
                    last = y;
                }
            }
        }
    }

    #[test]
    fn bad_points_are_named() {
        for (points, problem) in [
            (vec![[0.0, 0.0]], "two points"),
            (vec![[0.0, 0.0], [0.5, 1.1]], "outside"),
            (vec![[-0.1, 0.0], [0.5, 1.0]], "outside"),
            (vec![[0.0, 0.0], [0.5, 0.5], [0.5, 0.6]], "rise"),
            (vec![[1.0, 0.0], [0.0, 0.6]], "rise"),
        ] {
            let curves = Curves {
                green: points,
                ..Default::default()
            };
            let error = curves.check().unwrap_err();
            assert_eq!(error.code, ErrorCode::ParamsInvalid);
            assert!(error.message.contains("curve.green"), "{}", error.message);
            assert!(error.message.contains(problem), "{}", error.message);
        }
    }

    #[test]
    fn only_a_full_diagonal_is_straight() {
        let with = |all: Vec<CurvePoint>| Curves {
            all,
            ..Default::default()
        };
        assert!(Curves::default().is_straight());
        assert!(with(vec![[0.0, 0.0], [0.3, 0.3], [1.0, 1.0]]).is_straight());
        assert!(!with(vec![[0.1, 0.1], [1.0, 1.0]]).is_straight());
        assert!(!with(vec![[0.0, 0.0], [0.3, 0.31], [1.0, 1.0]]).is_straight());
    }
}
