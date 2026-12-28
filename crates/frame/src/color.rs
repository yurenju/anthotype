//! Color math on the CPU. Matrices are row-major and computed in f64.

pub type Vec3 = [f64; 3];
pub type Mat3 = [[f64; 3]; 3];

/// White points as CIE 1931 xy.
pub const D65: [f64; 2] = [0.3127, 0.3290];
pub const D50: [f64; 2] = [0.3457, 0.3585];

/// Red, green and blue as CIE 1931 xy.
pub type Primaries = [[f64; 2]; 3];

pub const SRGB_PRIMARIES: Primaries = [[0.64, 0.33], [0.30, 0.60], [0.15, 0.06]];
/// ProPhoto RGB, the space that DNG looks are defined in. White is D50.
const PROPHOTO_PRIMARIES: Primaries = [[0.7347, 0.2653], [0.1596, 0.8404], [0.0366, 0.0001]];
/// With the white of D65.
pub const DISPLAY_P3_PRIMARIES: Primaries = [[0.680, 0.320], [0.265, 0.690], [0.150, 0.060]];
pub const REC2020_PRIMARIES: Primaries = [[0.708, 0.292], [0.170, 0.797], [0.131, 0.046]];

pub fn apply(m: &Mat3, v: Vec3) -> Vec3 {
    m.map(|row| row[0] * v[0] + row[1] * v[1] + row[2] * v[2])
}

pub fn multiply(a: &Mat3, b: &Mat3) -> Mat3 {
    let mut out = [[0.0; 3]; 3];
    for (row, out_row) in out.iter_mut().enumerate() {
        for (col, value) in out_row.iter_mut().enumerate() {
            *value = (0..3).map(|k| a[row][k] * b[k][col]).sum();
        }
    }
    out
}

pub fn diagonal(v: Vec3) -> Mat3 {
    [[v[0], 0.0, 0.0], [0.0, v[1], 0.0], [0.0, 0.0, v[2]]]
}

/// `None` when the matrix is singular, which a damaged file can cause.
pub fn invert(m: &Mat3) -> Option<Mat3> {
    let cofactor = |r: usize, c: usize| {
        let (r1, r2) = ((r + 1) % 3, (r + 2) % 3);
        let (c1, c2) = ((c + 1) % 3, (c + 2) % 3);
        m[r1][c1] * m[r2][c2] - m[r1][c2] * m[r2][c1]
    };
    let det: f64 = (0..3).map(|c| m[0][c] * cofactor(0, c)).sum();
    if !det.is_finite() || det.abs() < 1e-12 {
        return None;
    }
    let mut out = [[0.0; 3]; 3];
    for (row, out_row) in out.iter_mut().enumerate() {
        for (col, value) in out_row.iter_mut().enumerate() {
            *value = cofactor(col, row) / det;
        }
    }
    Some(out)
}

/// XYZ of a white point, with Y = 1.
pub fn xy_to_xyz([x, y]: [f64; 2]) -> Vec3 {
    [x / y, 1.0, (1.0 - x - y) / y]
}

/// `None` for colors without a direction, such as black.
pub fn xyz_to_xy([x, y, z]: Vec3) -> Option<[f64; 2]> {
    let sum = x + y + z;
    let xy = [x / sum, y / sum];
    (sum.is_finite() && x > 0.0 && y > 0.0 && z > 0.0).then_some(xy)
}

/// Bradford adaptation: how XYZ colors seen under one white look under another.
pub fn adapt(from: [f64; 2], to: [f64; 2]) -> Mat3 {
    const BRADFORD: Mat3 = [
        [0.8951, 0.2664, -0.1614],
        [-0.7502, 1.7135, 0.0367],
        [0.0389, -0.0685, 1.0296],
    ];
    let cone = |white| apply(&BRADFORD, xy_to_xyz(white));
    let (from, to) = (cone(from), cone(to));
    let scale = diagonal([to[0] / from[0], to[1] / from[1], to[2] / from[2]]);
    let inverse = invert(&BRADFORD).expect("Bradford is invertible");
    multiply(&inverse, &multiply(&scale, &BRADFORD))
}

/// `None` when the primaries do not span a space, which a damaged file can cause.
fn try_rgb_to_xyz(primaries: &Primaries, white: [f64; 2]) -> Option<Mat3> {
    let columns = primaries.map(xy_to_xyz);
    let mut m = [[0.0; 3]; 3];
    for row in 0..3 {
        for col in 0..3 {
            m[row][col] = columns[col][row];
        }
    }
    let inverse = invert(&m)?;
    Some(multiply(&m, &diagonal(apply(&inverse, xy_to_xyz(white)))))
}

fn rgb_to_xyz(primaries: &Primaries, white: [f64; 2]) -> Mat3 {
    try_rgb_to_xyz(primaries, white).expect("primaries are independent")
}

/// From linear light with any primaries and white. White stays white. `None` like
/// in `invert`.
pub fn to_rec2020(primaries: &Primaries, white: [f64; 2]) -> Option<Mat3> {
    let to_xyz = try_rgb_to_xyz(primaries, white)?;
    let matrix = multiply(&xyz_to_rec2020(), &multiply(&adapt(white, D65), &to_xyz));
    invert(&matrix)?;
    Some(matrix)
}

pub fn srgb_to_xyz() -> Mat3 {
    rgb_to_xyz(&SRGB_PRIMARIES, D65)
}

pub fn xyz_to_rec2020() -> Mat3 {
    invert(&rgb_to_xyz(&REC2020_PRIMARIES, D65)).expect("Rec.2020 is invertible")
}

pub fn srgb_to_rec2020() -> Mat3 {
    multiply(&xyz_to_rec2020(), &srgb_to_xyz())
}

pub fn rec2020_to_srgb() -> Mat3 {
    invert(&srgb_to_rec2020()).expect("sRGB is invertible")
}

/// Shares of linear red, green and blue in the brightness of a color.
pub fn rec2020_luminance() -> Vec3 {
    invert(&xyz_to_rec2020()).expect("Rec.2020 is invertible")[1]
}

pub fn rec2020_to_prophoto() -> Mat3 {
    invert(&prophoto_to_rec2020()).expect("Rec.2020 is invertible")
}

pub fn prophoto_to_rec2020() -> Mat3 {
    let to_xyz = rgb_to_xyz(&PROPHOTO_PRIMARIES, D50);
    multiply(&xyz_to_rec2020(), &multiply(&adapt(D50, D65), &to_xyz))
}

/// To the light that each kind of cone in the eye sees, the first step to Oklab
/// (Björn Ottosson, 2020).
pub fn rec2020_to_cones() -> Mat3 {
    const SRGB_TO_CONES: Mat3 = [
        [0.412_221_470_8, 0.536_332_536_3, 0.051_445_992_9],
        [0.211_903_498_2, 0.680_699_545_1, 0.107_396_956_6],
        [0.088_302_461_9, 0.281_718_837_6, 0.629_978_700_5],
    ];
    multiply(&SRGB_TO_CONES, &rec2020_to_srgb())
}

pub fn cones_to_rec2020() -> Mat3 {
    invert(&rec2020_to_cones()).expect("the cones are independent")
}

pub fn srgb_decode(v: f64) -> f64 {
    if v <= 0.04045 {
        v / 12.92
    } else {
        ((v + 0.055) / 1.055).powf(2.4)
    }
}

/// CIE Lab (D65) of an 8-bit sRGB color.
pub fn srgb8_to_lab(rgb: [u8; 3]) -> Vec3 {
    let linear = rgb.map(|v| srgb_decode(f64::from(v) / 255.0));
    let xyz = apply(&srgb_to_xyz(), linear);
    let white = xy_to_xyz(D65);
    let f = |t: f64| {
        if t > (6.0_f64 / 29.0).powi(3) {
            t.cbrt()
        } else {
            t / (3.0 * (6.0_f64 / 29.0).powi(2)) + 4.0 / 29.0
        }
    };
    let [x, y, z] = [0, 1, 2].map(|i| f(xyz[i] / white[i]));
    [116.0 * y - 16.0, 500.0 * (x - y), 200.0 * (y - z)]
}

/// CIEDE2000 color difference. About 1 is the smallest visible difference.
pub fn delta_e_2000(lab1: Vec3, lab2: Vec3) -> f64 {
    let ([l1, a1, b1], [l2, a2, b2]) = (lab1, lab2);
    let c_mean = (a1.hypot(b1) + a2.hypot(b2)) / 2.0;
    let chroma_weight = |c: f64| (c.powi(7) / (c.powi(7) + 25.0_f64.powi(7))).sqrt();
    let g = 0.5 * (1.0 - chroma_weight(c_mean));
    let (a1, a2) = (a1 * (1.0 + g), a2 * (1.0 + g));
    let (c1, c2) = (a1.hypot(b1), a2.hypot(b2));
    let hue = |a: f64, b: f64| b.atan2(a).to_degrees().rem_euclid(360.0);
    let (h1, h2) = (hue(a1, b1), hue(a2, b2));
    let gray = c1 * c2 == 0.0;

    let dh = if gray {
        0.0
    } else {
        (h2 - h1 + 180.0).rem_euclid(360.0) - 180.0
    };
    let h_mean = if gray {
        h1 + h2
    } else if (h1 - h2).abs() <= 180.0 {
        (h1 + h2) / 2.0
    } else {
        ((h1 + h2 + 360.0) / 2.0).rem_euclid(360.0)
    };
    let (dl, dc) = (l2 - l1, c2 - c1);
    let dh = 2.0 * (c1 * c2).sqrt() * (dh / 2.0).to_radians().sin();

    let (l_mean, c_mean) = ((l1 + l2) / 2.0, (c1 + c2) / 2.0);
    let cos = |degrees: f64| degrees.to_radians().cos();
    let t =
        1.0 - 0.17 * cos(h_mean - 30.0) + 0.24 * cos(2.0 * h_mean) + 0.32 * cos(3.0 * h_mean + 6.0)
            - 0.20 * cos(4.0 * h_mean - 63.0);
    let l_offset = (l_mean - 50.0).powi(2);
    let sl = 1.0 + 0.015 * l_offset / (20.0 + l_offset).sqrt();
    let sc = 1.0 + 0.045 * c_mean;
    let sh = 1.0 + 0.015 * c_mean * t;
    let rotation = 60.0 * (-((h_mean - 275.0) / 25.0).powi(2)).exp();
    let rt = -2.0 * chroma_weight(c_mean) * rotation.to_radians().sin();
    ((dl / sl).powi(2) + (dc / sc).powi(2) + (dh / sh).powi(2) + rt * (dc / sc) * (dh / sh)).sqrt()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn assert_close(actual: f64, expected: f64, tolerance: f64) {
        assert!(
            (actual - expected).abs() <= tolerance,
            "expected {expected} ± {tolerance}, got {actual}"
        );
    }

    #[test]
    fn srgb_to_rec2020_matches_itu_bt2087() {
        // ITU-R BT.2087-0, equation for BT.709 to BT.2020 (4 decimals).
        let expected = [
            [0.6274, 0.3293, 0.0433],
            [0.0691, 0.9195, 0.0114],
            [0.0164, 0.0880, 0.8956],
        ];
        let actual = srgb_to_rec2020();
        for row in 0..3 {
            for col in 0..3 {
                assert_close(actual[row][col], expected[row][col], 1e-4);
            }
        }
    }

    #[test]
    fn rec2020_luminance_matches_itu_bt2020() {
        for (actual, expected) in rec2020_luminance()
            .into_iter()
            .zip([0.2627, 0.6780, 0.0593])
        {
            assert_close(actual, expected, 1e-4);
        }
    }

    #[test]
    fn bradford_matches_published_d65_to_d50() {
        // Bruce Lindbloom, "Chromatic Adaptation".
        let expected = [
            [1.0478, 0.0229, -0.0501],
            [0.0295, 0.9905, -0.0171],
            [-0.0092, 0.0150, 0.7521],
        ];
        let actual = adapt(D65, D50);
        for row in 0..3 {
            for col in 0..3 {
                assert_close(actual[row][col], expected[row][col], 5e-4);
            }
        }
    }

    #[test]
    fn singular_matrix_has_no_inverse() {
        assert_eq!(
            invert(&[[1.0, 2.0, 3.0], [2.0, 4.0, 6.0], [0.0, 0.0, 1.0]]),
            None
        );
    }

    #[test]
    fn delta_e_matches_published_pairs() {
        // Sharma, Wu, Dalal (2005), "The CIEDE2000 Color-Difference Formula",
        // table 1, pairs 1, 7, 16, 17, 25 and 34.
        for (lab1, lab2, expected) in [
            ([50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485], 2.0425),
            ([50.0, 0.0, 0.0], [50.0, -1.0, 2.0], 2.3669),
            ([50.0, 2.5, 0.0], [50.0, 0.0, -2.5], 4.3065),
            ([50.0, 2.5, 0.0], [73.0, 25.0, -18.0], 27.1492),
            (
                [60.2574, -34.0099, 36.2677],
                [60.4626, -34.1751, 39.4387],
                1.2644,
            ),
            (
                [2.0776, 0.0795, -1.1350],
                [0.9033, -0.0636, -0.5514],
                0.9082,
            ),
        ] {
            assert_close(delta_e_2000(lab1, lab2), expected, 1e-4);
            assert_close(delta_e_2000(lab2, lab1), expected, 1e-4);
        }
    }

    #[test]
    fn lab_of_srgb_red() {
        // Published value for sRGB red under D65.
        let [l, a, b] = srgb8_to_lab([255, 0, 0]);
        assert_close(l, 53.24, 0.02);
        assert_close(a, 80.09, 0.05);
        assert_close(b, 67.20, 0.05);
    }
}
