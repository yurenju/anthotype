//! Color temperature and tint to white points and back, with Robertson's
//! isotherms (Wyszecki and Stiles, "Color Science", table 1(3.11)). Tint is
//! the distance from the black-body curve on the scale photo editors use.

/// Reciprocal megakelvin, CIE 1960 u and v, slope of the isotherm.
const ISOTHERMS: [[f64; 4]; 31] = [
    [0.0, 0.18006, 0.26352, -0.24341],
    [10.0, 0.18066, 0.26589, -0.25479],
    [20.0, 0.18133, 0.26846, -0.26876],
    [30.0, 0.18208, 0.27119, -0.28539],
    [40.0, 0.18293, 0.27407, -0.30470],
    [50.0, 0.18388, 0.27709, -0.32675],
    [60.0, 0.18494, 0.28021, -0.35156],
    [70.0, 0.18611, 0.28342, -0.37915],
    [80.0, 0.18740, 0.28668, -0.40955],
    [90.0, 0.18880, 0.28997, -0.44278],
    [100.0, 0.19032, 0.29326, -0.47888],
    [125.0, 0.19462, 0.30141, -0.58204],
    [150.0, 0.19962, 0.30921, -0.70471],
    [175.0, 0.20525, 0.31647, -0.84901],
    [200.0, 0.21142, 0.32312, -1.0182],
    [225.0, 0.21807, 0.32909, -1.2168],
    [250.0, 0.22511, 0.33439, -1.4512],
    [275.0, 0.23247, 0.33904, -1.7298],
    [300.0, 0.24010, 0.34308, -2.0637],
    [325.0, 0.24792, 0.34655, -2.4681],
    [350.0, 0.25591, 0.34951, -2.9641],
    [375.0, 0.26400, 0.35200, -3.5814],
    [400.0, 0.27218, 0.35407, -4.3633],
    [425.0, 0.28039, 0.35577, -5.3762],
    [450.0, 0.28863, 0.35714, -6.7262],
    [475.0, 0.29685, 0.35823, -8.5955],
    [500.0, 0.30505, 0.35907, -11.324],
    [525.0, 0.31320, 0.35968, -15.628],
    [550.0, 0.32129, 0.36011, -23.325],
    [575.0, 0.32931, 0.36038, -40.770],
    [600.0, 0.33724, 0.36051, -116.45],
];

const TINT_SCALE: f64 = -3000.0;

/// Unit vector along an isotherm.
fn direction(slope: f64) -> [f64; 2] {
    let length = slope.hypot(1.0);
    [1.0 / length, slope / length]
}

fn mix(a: f64, b: f64, t: f64) -> f64 {
    a + (b - a) * t
}

/// The point on the black-body curve and the isotherm direction there.
fn curve(mired: f64) -> ([f64; 2], [f64; 2]) {
    let next = ISOTHERMS[1..ISOTHERMS.len() - 1].partition_point(|row| row[0] < mired) + 1;
    let (a, b) = (ISOTHERMS[next - 1], ISOTHERMS[next]);
    let t = (mired - a[0]) / (b[0] - a[0]);
    let (da, db) = (direction(a[3]), direction(b[3]));
    let d = [mix(da[0], db[0], t), mix(da[1], db[1], t)];
    let length = d[0].hypot(d[1]);
    (
        [mix(a[1], b[1], t), mix(a[2], b[2], t)],
        d.map(|v| v / length),
    )
}

/// White point in xy. Positive tint is a greener light, so the corrected photo
/// becomes more magenta.
pub fn to_xy(temperature: f64, tint: f64) -> [f64; 2] {
    let (point, direction) = curve(1e6 / temperature);
    let offset = tint / TINT_SCALE;
    let u = point[0] + direction[0] * offset;
    let v = point[1] + direction[1] * offset;
    let scale = u - 4.0 * v + 2.0;
    [1.5 * u / scale, v / scale]
}

/// Temperature in kelvin and tint.
pub fn from_xy([x, y]: [f64; 2]) -> (f64, f64) {
    let scale = 1.5 - x + 6.0 * y;
    let (u, v) = (2.0 * x / scale, 3.0 * y / scale);
    // Signed distance of the point from the isotherm at `mired`; it falls to
    // zero at the temperature of the point.
    let distance = |mired: f64| {
        let (point, d) = curve(mired);
        (v - point[1]) * d[0] - (u - point[0]) * d[1]
    };
    let (mut low, mut high) = (1.0, 600.0);
    for _ in 0..50 {
        let middle = (low + high) / 2.0;
        if distance(middle) > 0.0 {
            low = middle;
        } else {
            high = middle;
        }
    }
    let (point, d) = curve(low);
    let offset = (u - point[0]) * d[0] + (v - point[1]) * d[1];
    (1e6 / low, offset * TINT_SCALE)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn known_illuminants_have_their_published_temperature() {
        // CIE standard illuminants and their correlated color temperatures.
        for (name, xy, kelvin) in [
            ("A", [0.44757, 0.40745], 2856.0),
            ("D50", [0.34567, 0.35850], 5003.0),
            ("D65", [0.31271, 0.32902], 6504.0),
            ("D75", [0.29902, 0.31485], 7504.0),
        ] {
            let (temperature, _) = from_xy(xy);
            let error = (temperature - kelvin).abs() / kelvin;
            assert!(error < 0.003, "{name}: {temperature} K, expected {kelvin}");
        }
        // Illuminant A is a black body, so it has no tint.
        assert!(from_xy([0.44757, 0.40745]).1.abs() < 1.0);
    }

    #[test]
    fn round_trips() {
        for temperature in [2000.0, 2857.0, 4000.0, 5000.0, 6500.0, 10_000.0, 40_000.0] {
            for tint in [-100.0, 0.0, 30.0, 150.0] {
                let (t, n) = from_xy(to_xy(temperature, tint));
                assert!(
                    (t / temperature - 1.0).abs() < 1e-3,
                    "{temperature} {tint}: {t}"
                );
                assert!((n - tint).abs() < 0.1, "{temperature} {tint}: {n}");
            }
        }
    }

    #[test]
    fn positive_tint_is_a_greener_light() {
        assert!(to_xy(5000.0, 50.0)[1] > to_xy(5000.0, 0.0)[1]);
    }
}
