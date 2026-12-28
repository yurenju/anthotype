//! Color profiles inside of files.

use anthotype_frame::color::{self, D65, Mat3, Primaries};
use anthotype_frame::{ImageColor, Transfer};
use moxcms::{ColorProfile, DataColorSpace, ProfileText, ToneReprCurve};

/// What the numbers in the file mean. Without a profile, or with one that is
/// broken or not supported, they count as sRGB, like in browsers.
pub fn image_color(
    profile: Option<&[u8]>,
    is_gray: bool,
    warnings: &mut Vec<String>,
) -> ImageColor {
    let Some(profile) = profile else {
        return ImageColor::srgb();
    };
    read(profile, is_gray).unwrap_or_else(|problem| {
        warnings.push(format!("color profile not used: {problem}"));
        ImageColor::srgb()
    })
}

/// Whether all parts are inside of the profile. The crate that reads them adds up
/// their positions without a check, which ends the program on WebAssembly.
fn is_complete(profile: &[u8]) -> bool {
    const HEADER: usize = 128;
    let number = |at: usize| {
        let bytes = profile.get(at..at + 4)?;
        Some(u32::from_be_bytes(bytes.try_into().ok()?) as usize)
    };
    number(HEADER).is_some_and(|count| {
        (0..count).all(|i| {
            let end = || {
                let tag = i.checked_mul(12)?.checked_add(HEADER + 4)?;
                number(tag + 4)?.checked_add(number(tag + 8)?)
            };
            end().is_some_and(|end| end <= profile.len())
        })
    })
}

fn read(profile: &[u8], is_gray: bool) -> Result<ImageColor, String> {
    if !is_complete(profile) {
        return Err("it is damaged".to_owned());
    }
    let profile = ColorProfile::new_from_slice(profile).map_err(|e| e.to_string())?;
    let name = profile.description.as_ref().and_then(text);
    let name = name.unwrap_or_else(|| "unnamed".to_owned());
    let color = |curves, to_rec2020| ImageColor {
        profile: name.clone(),
        curves,
        to_rec2020,
    };
    match profile.color_space {
        DataColorSpace::Gray if is_gray => {
            let curve = profile.gray_trc.as_ref().and_then(transfer);
            let curve = curve.ok_or_else(|| format!("{name} has no gray curve"))?;
            let curves = [curve.clone(), curve.clone(), curve];
            // All three are the same, so any colors do that make gray.
            Ok(color(curves, color::diagonal([1.0; 3])))
        }
        DataColorSpace::Rgb => {
            let curve = |curve: &Option<ToneReprCurve>| curve.as_ref().and_then(transfer);
            let curves = [&profile.red_trc, &profile.green_trc, &profile.blue_trc].map(curve);
            let ([Some(r), Some(g), Some(b)], Some(matrix)) = (curves, to_rec2020(&profile)) else {
                return Err(format!("{name} is not made of a matrix and curves"));
            };
            Ok(color([r, g, b], matrix))
        }
        other => Err(format!("{name} is for {other:?}")),
    }
}

fn text(text: &ProfileText) -> Option<String> {
    let text = match text {
        ProfileText::PlainString(text) => text.clone(),
        ProfileText::Localizable(texts) => texts.first()?.value.clone(),
        ProfileText::Description(text) => text.ascii_string.clone(),
    };
    let text: String = text.chars().filter(|c| !c.is_control()).take(100).collect();
    (!text.trim().is_empty()).then(|| text.trim().to_owned())
}

/// The colors of a profile are relative to D50.
fn to_rec2020(profile: &ColorProfile) -> Option<Mat3> {
    let (r, g, b) = (
        profile.red_colorant,
        profile.green_colorant,
        profile.blue_colorant,
    );
    let to_xyz = [[r.x, g.x, b.x], [r.y, g.y, b.y], [r.z, g.z, b.z]];
    let from_d50 = color::multiply(
        &color::xyz_to_rec2020(),
        &color::adapt(color::D50, color::D65),
    );
    let matrix = color::multiply(&from_d50, &to_xyz);
    color::invert(&matrix)?;
    // Profiles are rounded. White has to be exactly white.
    let whites = matrix.map(|row| row.iter().sum::<f64>());
    let is_usable = whites.iter().all(|white| (0.5..2.0).contains(white));
    is_usable.then(|| [0, 1, 2].map(|i| matrix[i].map(|v| v / whites[i])))
}

fn transfer(curve: &ToneReprCurve) -> Option<Transfer> {
    match curve {
        ToneReprCurve::Lut(values) => Some(match values.as_slice() {
            [] => Transfer::power(1.0),
            [gamma] => Transfer::power(f64::from(*gamma) / 256.0),
            values => Transfer::Table {
                values: values.to_vec(),
            },
        }),
        ToneReprCurve::Parametric(numbers) => {
            let numbers: Vec<f64> = numbers.iter().map(|v| f64::from(*v)).collect();
            // The five types of the ICC specification.
            let (gamma, a, b, c, d, e, f) = match numbers[..] {
                [gamma] => return Some(Transfer::power(gamma)),
                [gamma, a, b] => (gamma, a, b, 0.0, -b / a, 0.0, 0.0),
                [gamma, a, b, c] => (gamma, a, b, 0.0, -b / a, c, c),
                [gamma, a, b, c, d] => (gamma, a, b, c, d, 0.0, 0.0),
                [gamma, a, b, c, d, e, f] => (gamma, a, b, c, d, e, f),
                _ => return None,
            };
            Some(Transfer::Formula {
                gamma,
                a,
                b,
                c,
                d,
                e,
                f,
            })
        }
    }
}

/// `None` when the primaries do not span a space.
pub fn named_color(
    name: &str,
    curve: Transfer,
    primaries: &Primaries,
    white: [f64; 2],
) -> Option<ImageColor> {
    Some(ImageColor {
        profile: name.to_owned(),
        curves: [curve.clone(), curve.clone(), curve],
        to_rec2020: color::to_rec2020(primaries, white)?,
    })
}

/// The numbers of ITU-T H.273, without those for HDR, which would need another
/// way to show them.
pub fn coded_color(primaries: u8, transfer: u8) -> Option<ImageColor> {
    let (name, primaries) = match primaries {
        1 => ("sRGB", color::SRGB_PRIMARIES),
        9 => ("Rec.2020", color::REC2020_PRIMARIES),
        12 => ("Display P3", color::DISPLAY_P3_PRIMARIES),
        _ => return None,
    };
    let curve = match transfer {
        1 | 6 | 14 | 15 => Transfer::Formula {
            gamma: 1.0 / 0.45,
            a: 1.0 / 1.099,
            b: 0.099 / 1.099,
            c: 1.0 / 4.5,
            d: 0.081,
            e: 0.0,
            f: 0.0,
        },
        4 => Transfer::power(2.2),
        5 => Transfer::power(2.8),
        8 => Transfer::power(1.0),
        13 => Transfer::SRGB,
        _ => return None,
    };
    named_color(name, curve, &primaries, D65)
}

#[cfg(test)]
mod tests {
    use super::*;
    use anthotype_frame::icc;

    fn assert_close(a: &Mat3, b: &Mat3) {
        for (a, b) in a.iter().flatten().zip(b.iter().flatten()) {
            // Profiles have five digits.
            assert!((a - b).abs() < 2e-4, "{a} and {b}");
        }
    }

    #[test]
    fn an_srgb_profile_is_the_same_as_none() {
        let mut warnings = Vec::new();
        let profile = icc::profile("Test", &icc::SRGB, &Transfer::SRGB);
        let color = image_color(Some(&profile), false, &mut warnings);
        assert_eq!(color.profile, "Test");
        assert_close(&color.to_rec2020, &ImageColor::srgb().to_rec2020);
        for step in 0..=10 {
            let at = f64::from(step) / 10.0;
            let difference = color.curves[1].at(at) - Transfer::SRGB.at(at);
            assert!(difference.abs() < 1e-4, "{at}");
        }
        assert!(warnings.is_empty());
    }

    #[test]
    fn the_simple_curves() {
        let at = |curve| transfer(&curve).unwrap().at(0.5);
        assert_eq!(at(ToneReprCurve::Lut(vec![])), 0.5);
        assert_eq!(at(ToneReprCurve::Lut(vec![512])), 0.25);
        assert_eq!(at(ToneReprCurve::Lut(vec![0, 0, 65_535])), 0.0);
        assert_eq!(at(ToneReprCurve::Parametric(vec![2.0])), 0.25);
        assert_eq!(at(ToneReprCurve::Parametric(vec![2.0, 2.0, -1.5])), 0.0);
        let lifted = ToneReprCurve::Parametric(vec![2.0, 1.0, 0.0, 0.125]);
        assert_eq!(at(lifted), 0.375);
    }

    #[test]
    fn what_is_not_usable_counts_as_srgb() {
        let gray = icc::profile("Flat", &[[0.3, 0.3, 0.3]; 3], &Transfer::SRGB);
        for profile in [&b"nothing"[..], &gray] {
            let mut warnings = Vec::new();
            let color = image_color(Some(profile), false, &mut warnings);
            assert_eq!(color, ImageColor::srgb());
            assert_eq!(warnings.len(), 1);
        }
    }
}
