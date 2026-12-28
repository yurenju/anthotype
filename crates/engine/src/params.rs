use crate::color_mix::ColorMix;
use crate::crop::Crop;
use crate::curve::Curves;
use crate::masks::{self, Mask};
use anthotype_frame::{Error, ErrorCode, Result};
use serde::{Deserialize, Serialize};

pub const EXPOSURE_RANGE: std::ops::RangeInclusive<f64> = -5.0..=5.0;
pub const TEMPERATURE_RANGE: std::ops::RangeInclusive<f64> = 2000.0..=50_000.0;
pub const TINT_RANGE: std::ops::RangeInclusive<f64> = -150.0..=150.0;
/// For everything that has no unit.
pub const AMOUNT_RANGE: std::ops::RangeInclusive<f64> = -100.0..=100.0;
/// For what can only be added.
pub const STRENGTH_RANGE: std::ops::RangeInclusive<f64> = 0.0..=100.0;

/// All edits of one photo. Holds no pixels and nothing tied to a resolution.
/// 0 or a missing field means no change.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Params {
    pub version: u32,
    /// Stops.
    pub exposure: f64,
    pub white_balance: WhiteBalance,
    #[serde(default)]
    pub contrast: f64,
    #[serde(default)]
    pub highlights: f64,
    #[serde(default)]
    pub shadows: f64,
    #[serde(default)]
    pub whites: f64,
    #[serde(default)]
    pub blacks: f64,
    #[serde(default)]
    pub texture: f64,
    #[serde(default)]
    pub clarity: f64,
    #[serde(default)]
    pub dehaze: f64,
    #[serde(default)]
    pub sharpen: f64,
    #[serde(default)]
    pub denoise: f64,
    #[serde(default)]
    pub vibrance: f64,
    #[serde(default)]
    pub saturation: f64,
    #[serde(default)]
    pub color_mix: ColorMix,
    #[serde(default)]
    pub curve: Curves,
    /// Edits of parts of the photo.
    #[serde(default)]
    pub masks: Vec<Mask>,
    /// `None` shows the whole photo.
    #[serde(default)]
    pub crop: Option<Crop>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "mode", deny_unknown_fields)]
pub enum WhiteBalance {
    AsShot,
    /// Only for RAW. `temperature` in kelvin. Positive `tint` makes the photo more magenta.
    Custom {
        temperature: f64,
        tint: f64,
    },
    /// Only for images, whose light nobody knows. Both from -100 to 100, like in
    /// masks: positive makes the photo warmer and more magenta.
    Relative {
        temperature: f64,
        tint: f64,
    },
}

impl Default for Params {
    fn default() -> Self {
        Self {
            version: 1,
            exposure: 0.0,
            white_balance: WhiteBalance::AsShot,
            contrast: 0.0,
            highlights: 0.0,
            shadows: 0.0,
            whites: 0.0,
            blacks: 0.0,
            texture: 0.0,
            clarity: 0.0,
            dehaze: 0.0,
            sharpen: 0.0,
            denoise: 0.0,
            vibrance: 0.0,
            saturation: 0.0,
            color_mix: ColorMix::default(),
            curve: Curves::default(),
            masks: Vec::new(),
            crop: None,
        }
    }
}

impl Params {
    pub fn from_json(json: &str) -> Result<Self> {
        let invalid = |message: String| Error::new(ErrorCode::ParamsInvalid, "params", message);
        let mut json = serde_json::Deserializer::from_str(json);
        let params: Self = serde_path_to_error::deserialize(&mut json)
            .map_err(|e| invalid(format!("{}: {}", e.path(), e.inner())))?;
        json.end().map_err(|e| invalid(e.to_string()))?;
        let check = |name: &str, value: f64, range: &std::ops::RangeInclusive<f64>| {
            if range.contains(&value) {
                Ok(())
            } else {
                let (min, max) = (range.start(), range.end());
                Err(invalid(format!(
                    "{name} is {value}, expected {min} to {max}"
                )))
            }
        };
        if params.version != 1 {
            return Err(invalid(format!(
                "version is {}, expected 1",
                params.version
            )));
        }
        check("exposure", params.exposure, &EXPOSURE_RANGE)?;
        match params.white_balance {
            WhiteBalance::AsShot => {}
            WhiteBalance::Custom { temperature, tint } => {
                check("whiteBalance.temperature", temperature, &TEMPERATURE_RANGE)?;
                check("whiteBalance.tint", tint, &TINT_RANGE)?;
            }
            WhiteBalance::Relative { temperature, tint } => {
                check("whiteBalance.temperature", temperature, &AMOUNT_RANGE)?;
                check("whiteBalance.tint", tint, &AMOUNT_RANGE)?;
            }
        }
        for (name, amount) in [
            ("contrast", params.contrast),
            ("highlights", params.highlights),
            ("shadows", params.shadows),
            ("whites", params.whites),
            ("blacks", params.blacks),
            ("texture", params.texture),
            ("clarity", params.clarity),
            ("dehaze", params.dehaze),
            ("vibrance", params.vibrance),
            ("saturation", params.saturation),
        ] {
            check(name, amount, &AMOUNT_RANGE)?;
        }
        for (name, strength) in [("sharpen", params.sharpen), ("denoise", params.denoise)] {
            check(name, strength, &STRENGTH_RANGE)?;
        }
        params.color_mix.check()?;
        params.curve.check()?;
        masks::check(&params.masks)?;
        if let Some(crop) = &params.crop {
            crop.check()?;
        }
        Ok(params)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::crop::{Frame, Ratio};
    use crate::masks::{MaskAmounts, MaskOp, MaskShape};

    #[test]
    fn reads_both_white_balance_modes() {
        let as_shot =
            Params::from_json(r#"{"version":1,"exposure":0.0,"whiteBalance":{"mode":"asShot"}}"#);
        assert_eq!(as_shot, Ok(Params::default()));

        let custom = Params::from_json(
            r#"{"version":1,"exposure":-1.5,"whiteBalance":{"mode":"custom","temperature":5000,"tint":0}}"#,
        );
        assert_eq!(
            custom,
            Ok(Params {
                version: 1,
                exposure: -1.5,
                white_balance: WhiteBalance::Custom {
                    temperature: 5000.0,
                    tint: 0.0
                },
                ..Default::default()
            })
        );
    }

    #[test]
    fn a_color_that_is_missing_in_the_mix_is_not_changed() {
        let params = Params::from_json(
            r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"colorMix":{"green":{"hue":-30}}}"#,
        );
        let mut expected = ColorMix::default();
        expected.green.hue = -30.0;
        assert_eq!(params.unwrap().color_mix, expected);
    }

    #[test]
    fn rejects_bad_params_and_names_the_field() {
        for (json, field) in [
            (
                r#"{"version":2,"exposure":0,"whiteBalance":{"mode":"asShot"}}"#,
                "version",
            ),
            (
                r#"{"version":1,"exposure":9,"whiteBalance":{"mode":"asShot"}}"#,
                "exposure",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"sharpness":1}"#,
                "sharpness",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"clarity":-101}"#,
                "clarity",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"dehaze":100.5}"#,
                "dehaze",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"denoise":-1}"#,
                "denoise",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"sharpen":101}"#,
                "sharpen",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"texture":"x"}"#,
                "texture",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"shadows":101}"#,
                "shadows",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"curve":{"red":[[0,0]]}}"#,
                "curve.red",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"contrast":"x"}"#,
                "contrast",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"curve":{"blue":[[0,0],[1]]}}"#,
                "curve.blue[1]",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"curve":{"cyan":[]}}"#,
                "cyan",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"custom","temperature":10,"tint":0}}"#,
                "temperature",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"colorMix":{"blue":{"hue":-101}}}"#,
                "colorMix.blue.hue",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"colorMix":{"red":{"luminance":"x"}}}"#,
                "colorMix.red.luminance",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"asShot"},"colorMix":{"cyan":{}}}"#,
                "cyan",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"relative","temperature":0,"tint":101}}"#,
                "whiteBalance.tint",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"relative","temperature":-5000,"tint":0}}"#,
                "whiteBalance.temperature",
            ),
            (r#"{"version":1,"exposure":0}"#, "whiteBalance"),
        ] {
            let error = Params::from_json(json).unwrap_err();
            assert_eq!(error.code, ErrorCode::ParamsInvalid);
            assert!(error.message.contains(field), "{field}: {}", error.message);
        }
    }

    fn with_masks(masks: &str) -> Result<Params> {
        Params::from_json(&format!(
            r#"{{"version":1,"exposure":0,"whiteBalance":{{"mode":"asShot"}},"masks":{masks}}}"#
        ))
    }

    #[test]
    fn reads_masks() {
        let params = with_masks(
            r#"[{"id":"a","number":3,"shapes":[{"kind":"linear","from":[0.5,0.2],"to":[0.5,0.6]}],
                "amounts":{"exposure":-1.5,"dehaze":20}}]"#,
        );
        let expected = Mask {
            id: "a".to_owned(),
            number: 3,
            enabled: true,
            shapes: vec![MaskShape::Linear {
                op: MaskOp::Add,
                invert: false,
                from: [0.5, 0.2],
                to: [0.5, 0.6],
            }],
            amounts: MaskAmounts {
                exposure: -1.5,
                dehaze: 20.0,
                ..Default::default()
            },
        };
        assert_eq!(params.unwrap().masks, [expected]);
        let params = with_masks(
            r#"[{"id":"a","number":1,"shapes":[
                {"kind":"radial","invert":true,"center":[0.4,0.5],"radius":[0.3,0.2]}]}]"#,
        );
        let expected = MaskShape::Radial {
            op: MaskOp::Add,
            invert: true,
            center: [0.4, 0.5],
            radius: [0.3, 0.2],
            angle: 0.0,
            softness: 50.0,
        };
        assert_eq!(params.unwrap().masks[0].shapes, [expected]);
    }

    #[test]
    fn rejects_bad_masks_and_names_the_field() {
        let line = r#"{"kind":"linear","from":[0.5,0.2],"to":[0.5,0.6]}"#;
        let circle =
            r#"{"kind":"radial","center":[0.4,0.5],"radius":[0.3,0.2],"angle":45,"softness":70}"#;
        assert!(with_masks(&format!(r#"[{{"id":"a","number":1,"shapes":[{circle}]}}]"#)).is_ok());
        let mask = |shapes: &str, amounts: &str| {
            format!(r#"{{"id":"a","number":1,"shapes":[{shapes}],"amounts":{amounts}}}"#)
        };
        let subtracted = circle.replace(r#""center""#, r#""op":"subtract","center""#);
        let many = vec![subtracted.as_str(); 31].join(",");
        assert!(with_masks(&format!("[{}]", mask(&format!("{line},{many}"), "{}"))).is_ok());
        let good = mask(line, "{}");
        assert!(with_masks(&format!("[{}]", vec![good.as_str(); 16].join(","))).is_ok());
        for (masks, field) in [
            (vec![good.as_str(); 17].join(","), "masks has 17"),
            (
                format!("{good},{}", mask(line, r#"{"exposure":5.5}"#)),
                "masks[1].amounts.exposure",
            ),
            (mask(line, r#"{"tint":-101}"#), "masks[0].amounts.tint"),
            (mask(line, r#"{"vibrance":1}"#), "vibrance"),
            (mask("", "{}"), "masks[0].shapes"),
            (
                mask(&format!("{},{line}", subtracted), "{}"),
                "masks[0].shapes[0].op",
            ),
            (
                mask(&format!("{line},{}", circle.replace("70", "101")), "{}"),
                "masks[0].shapes[1].softness",
            ),
            (mask(&vec![line; 33].join(","), "{}"), "masks has 33 shapes"),
            (
                mask(&line.replace("0.6", "11"), "{}"),
                "masks[0].shapes[0].to[1]",
            ),
            (
                mask(&line.replace("0.6", "0.2"), "{}"),
                "masks[0].shapes[0].to",
            ),
            (
                mask(&circle.replace("0.3", "0"), "{}"),
                "masks[0].shapes[0].radius[0]",
            ),
            (
                mask(&circle.replace("45", "361"), "{}"),
                "masks[0].shapes[0].angle",
            ),
            (
                mask(&circle.replace("70", "101"), "{}"),
                "masks[0].shapes[0].softness",
            ),
            (
                mask(&circle.replace("0.4", "-11"), "{}"),
                "masks[0].shapes[0].center[0]",
            ),
            (mask(&circle.replace("center", "from"), "{}"), "from"),
            (mask(&line.replace("linear", "star"), "{}"), "star"),
        ] {
            let error = with_masks(&format!("[{masks}]")).unwrap_err();
            assert_eq!(error.code, ErrorCode::ParamsInvalid);
            assert!(error.message.contains(field), "{field}: {}", error.message);
        }
    }

    fn with_crop(crop: &str) -> Result<Params> {
        Params::from_json(&format!(
            r#"{{"version":1,"exposure":0,"whiteBalance":{{"mode":"asShot"}},"crop":{crop}}}"#
        ))
    }

    #[test]
    fn reads_a_crop() {
        let params = with_crop(
            r#"{"flip":true,"turns":3,"angle":-3.4,"ratio":"16:9","landscape":false,
                "frame":{"x":0.5,"y":0.4,"width":0.25,"height":0.5},
                "chosen":{"x":0.5,"y":0.4,"width":0.3,"height":0.6}}"#,
        );
        let frame = |width, height| Frame {
            x: 0.5,
            y: 0.4,
            width,
            height,
        };
        let expected = Crop {
            flip: true,
            turns: 3,
            angle: -3.4,
            ratio: Ratio::SixteenToNine,
            landscape: false,
            frame: frame(0.25, 0.5),
            chosen: frame(0.3, 0.6),
        };
        assert_eq!(params.unwrap().crop, Some(expected));
        // What is left out is as in the whole photo.
        assert_eq!(with_crop("{}").unwrap().crop, Some(Crop::default()));
        assert_eq!(with_crop("null"), Ok(Params::default()));
    }

    #[test]
    fn rejects_a_bad_crop_and_names_the_field() {
        for (crop, field) in [
            (r#"{"turns":4}"#, "crop.turns"),
            (r#"{"turns":-1}"#, "crop.turns"),
            (r#"{"angle":45.1}"#, "crop.angle"),
            (r#"{"angle":"x"}"#, "crop.angle"),
            (r#"{"flip":1}"#, "crop.flip"),
            (r#"{"ratio":"2:1"}"#, "crop.ratio"),
            (r#"{"zoom":1}"#, "zoom"),
            (
                r#"{"frame":{"x":1.5,"y":0.5,"width":0.1,"height":0.1}}"#,
                "crop.frame.x",
            ),
            (
                r#"{"frame":{"x":0.5,"y":0.5,"width":0,"height":0.1}}"#,
                "crop.frame.width",
            ),
            (r#"{"frame":{"x":0.5,"y":0.5,"width":1}}"#, "crop.frame"),
            (
                r#"{"chosen":{"x":0.5,"y":0.5,"width":1,"height":-1}}"#,
                "crop.chosen.height",
            ),
        ] {
            let error = with_crop(crop).unwrap_err();
            assert_eq!(error.code, ErrorCode::ParamsInvalid);
            assert!(error.message.contains(field), "{field}: {}", error.message);
        }
    }
}
