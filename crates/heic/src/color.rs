//! What the numbers of a HEIC mean.

use anthotype_frame::{ImageColor, Transfer};
use anthotype_photo::profile;
use heic_rs::Result;
use heic_rs::context::Context;
use heic_rs::decode::pick_nclx;
use heic_rs::hevc;

/// The profile counts first, as on iPhones, then the code in the container, and then
/// the one in the picture itself.
pub fn image_color(
    context: &Context,
    id: u32,
    is_gray: bool,
    warnings: &mut Vec<String>,
) -> Result<ImageColor> {
    if let Some(icc) = context.declared_icc(id)? {
        return Ok(profile::image_color(Some(icc), is_gray, warnings));
    }
    let own = context.declared_nclx(id)?;
    let coded = match own {
        Some(_) => None,
        None => {
            let tile = context
                .grid(id)?
                .and_then(|(_, tiles)| tiles.first().copied());
            let config = context.props(tile.unwrap_or(id))?.hvcc;
            config.map_or(Ok(None), |config| {
                hevc::video_signal(&config.parameter_sets())
            })?
        }
    };
    let code = pick_nclx(own, coded);
    Ok(coded_color(code.primaries, code.transfer, warnings))
}

/// 2 stands for unknown.
fn coded_color(primaries: u16, transfer: u16, warnings: &mut Vec<String>) -> ImageColor {
    let number = |code: u16, unknown: u8| match code {
        2 => unknown,
        code => u8::try_from(code).unwrap_or_default(),
    };
    let (primaries, transfer) = (number(primaries, 1), number(transfer, 13));
    let bright = match transfer {
        PQ => Some(light_of(pq_nits)),
        HLG => Some(light_of(hlg_nits)),
        _ => None,
    };
    let color = match bright {
        Some(curve) => profile::coded_color(primaries, 13).map(|color| {
            warnings.push("HDR: everything above the white of a page is cut off".to_owned());
            ImageColor {
                curves: [curve.clone(), curve.clone(), curve],
                ..color
            }
        }),
        None => profile::coded_color(primaries, transfer),
    };
    color.unwrap_or_else(|| {
        warnings.push(format!("color code {primaries}/{transfer} not used"));
        ImageColor::srgb()
    })
}

const PQ: u8 = 16;
const HLG: u8 = 18;
/// The brightness of white paper in an HDR picture, by ITU-R BT.2408.
const WHITE_NITS: f64 = 203.0;

/// The part of an HDR picture that a normal screen can show, with white paper as
/// white. The rest is brighter than that, and an export as JPEG has no room for it.
fn light_of(nits: fn(f64) -> f64) -> Transfer {
    const STEPS: u32 = 4096;
    let value = |i: u32| {
        let light = nits(f64::from(i) / f64::from(STEPS - 1)) / WHITE_NITS;
        (light.min(1.0) * 65_535.0).round() as u16
    };
    Transfer::Table {
        values: (0..STEPS).map(value).collect(),
    }
}

/// SMPTE ST 2084.
fn pq_nits(signal: f64) -> f64 {
    const M1: f64 = 2610.0 / 16_384.0;
    const M2: f64 = 2523.0 / 32.0;
    const C1: f64 = 3424.0 / 4096.0;
    const C2: f64 = 2413.0 / 128.0;
    const C3: f64 = 2392.0 / 128.0;
    let v = signal.powf(1.0 / M2);
    10_000.0 * ((v - C1).max(0.0) / (C2 - C3 * v)).powf(1.0 / M1)
}

/// ITU-R BT.2100 on a screen with 1000 nits. The last exponent belongs to the
/// brightness of a pixel, and here it is used for each channel.
fn hlg_nits(signal: f64) -> f64 {
    const A: f64 = 0.178_832_77;
    const B: f64 = 0.284_668_92;
    const C: f64 = 0.559_910_73;
    let light = if signal <= 0.5 {
        signal * signal / 3.0
    } else {
        (((signal - C) / A).exp() + B) / 12.0
    };
    1000.0 * light.powf(1.2)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The levels in table 1 of ITU-R BT.2408, which has them in whole percent.
    #[test]
    fn white_paper_in_hdr_is_white() {
        for (transfer, white, gray) in [(PQ, 0.58, 0.38), (HLG, 0.75, 0.38)] {
            let mut warnings = Vec::new();
            let color = coded_color(9, transfer.into(), &mut warnings);
            assert_eq!((&*color.profile, warnings.len()), ("Rec.2020", 1));
            let [curve, ..] = color.curves;
            assert!((curve.at(white) - 1.0).abs() < 0.02, "{transfer}");
            // A gray card is 26 nits.
            assert!((curve.at(gray) - 26.0 / 203.0).abs() < 0.01, "{transfer}");
            assert_eq!((curve.at(0.0), curve.at(1.0)), (0.0, 1.0));
        }
    }

    #[test]
    fn unknown_codes_count_as_srgb() {
        for (primaries, transfer, warned, name) in [
            (2, 2, 0, "sRGB"),
            (12, 2, 0, "Display P3"),
            (300, 13, 1, "sRGB"),
            (1, 99, 1, "sRGB"),
        ] {
            let mut warnings = Vec::new();
            let color = coded_color(primaries, transfer, &mut warnings);
            assert_eq!((&*color.profile, warnings.len()), (name, warned));
        }
    }
}
