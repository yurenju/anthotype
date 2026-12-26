//! Reads the look of a DNG: tone curve, look table and local gain map.

use crate::{bytes, numbers};
use anthotype_frame::{LocalGainMap, Look, LookTable};
use half::f16;
use rawler::bits::Endian;
use rawler::formats::tiff::{IFD, Value};
use rawler::tags::DngTag;

/// `ProfileGainTableMap2` of DNG 1.7, which rawler does not know.
const LOCAL_GAIN_2: u16 = 52544;

/// Parts that are damaged or not supported are described in `warnings`.
pub fn read_look(root: &IFD, raw: &IFD, warnings: &mut Vec<String>) -> Look {
    let look = Look {
        local_gain: local_gain(raw),
        table: look_table(root),
        tone_curve: tone_curve(root),
    };
    for (ifd, tag, found) in [
        (raw, DngTag::ProfileGainTableMap, look.local_gain.is_some()),
        (root, DngTag::ProfileLookTableData, look.table.is_some()),
        (root, DngTag::ProfileToneCurve, look.tone_curve.is_some()),
        (root, DngTag::ProfileHueSatMapData1, false),
    ] {
        if ifd.has_entry(tag) && !found {
            warnings.push(format!("{tag:?} not applied"));
        }
    }
    if root.entries.contains_key(&LOCAL_GAIN_2) {
        warnings.push("ProfileGainTableMap2 not applied".into());
    }
    look
}

/// The values of a tag, if all of them are finite.
fn floats(ifd: &IFD, tag: DngTag) -> Option<&[f32]> {
    match &ifd.get_entry(tag)?.value {
        Value::Float(values) if values.iter().all(|v| v.is_finite()) => Some(values),
        _ => None,
    }
}

fn tone_curve(root: &IFD) -> Option<Vec<[f64; 2]>> {
    let (points, rest) = floats(root, DngTag::ProfileToneCurve)?.as_chunks();
    let points: Vec<_> = points.iter().map(|p: &[f32; 2]| p.map(f64::from)).collect();
    let rises = points.is_sorted_by(|a, b| a[0] < b[0]);
    (rest.is_empty() && points.len() >= 2 && rises).then_some(points)
}

fn look_table(root: &IFD) -> Option<LookTable> {
    let size = numbers::<3>(root, DngTag::ProfileLookTableDims)?.map(|v| v as u32);
    let (entries, rest) = floats(root, DngTag::ProfileLookTableData)?.as_chunks::<3>();
    let [hues, saturations, values] = size;
    let count = hues.checked_mul(saturations)?.checked_mul(values)?;
    // Without a second saturation there is nothing to interpolate, and the
    // specification does not allow it.
    if hues == 0
        || saturations < 2
        || values == 0
        || !rest.is_empty()
        || entries.len() != count as usize
    {
        return None;
    }
    let encoding = root.get_entry(DngTag::ProfileLookTableEncoding);
    Some(LookTable {
        hues,
        saturations,
        values,
        srgb_value: encoding.is_some_and(|entry| entry.force_u32(0) == 1),
        entries: entries
            .iter()
            .map(|&[hue, saturation, value]| [hue, saturation, value, 0.0].map(f16::from_f32))
            .collect(),
    })
}

fn local_gain(raw: &IFD) -> Option<LocalGainMap> {
    let data = bytes(&raw.get_entry(DngTag::ProfileGainTableMap)?.value)?;
    // Unlike opcodes, this has the byte order of the file.
    let is_big = matches!(raw.endian, Endian::Big);
    let mut rest = data;
    let mut take = |len: usize| {
        let (head, tail) = rest.split_at_checked(len)?;
        rest = tail;
        // To little-endian, at the front of 8 bytes.
        let mut out = [0; 8];
        out[..len].copy_from_slice(head);
        if is_big {
            out[..len].reverse();
        }
        Some(out)
    };
    let mut u32 = || take(4).map(|v| u64::from_le_bytes(v) as u32);
    let [rows, columns] = [u32()?, u32()?];
    let mut f64 = || take(8).map(f64::from_le_bytes);
    let [spacing_y, spacing_x, origin_y, origin_x] = [f64()?, f64()?, f64()?, f64()?];
    let steps = take(4).map(|v| u64::from_le_bytes(v) as u32)?;
    let mut f32 = || take(4).map(|v| f32::from_bits(u64::from_le_bytes(v) as u32));
    let input_weights = [f32()?, f32()?, f32()?, f32()?, f32()?];

    let count = rows.checked_mul(columns)?.checked_mul(steps)? as usize;
    let gains = std::iter::from_fn(f32);
    let gains: Vec<_> = gains.take(count).collect();
    let numbers_are_finite = gains.iter().chain(&input_weights).all(|v| v.is_finite())
        && [spacing_x, spacing_y, origin_x, origin_y]
            .iter()
            .all(|v| v.is_finite());
    if count == 0 || gains.len() != count || !numbers_are_finite {
        return None;
    }
    Some(LocalGainMap {
        columns,
        rows,
        origin: [origin_x, origin_y],
        spacing: [spacing_x, spacing_y],
        steps,
        input_weights,
        gains: gains.into_iter().map(f16::from_f32).collect(),
    })
}
