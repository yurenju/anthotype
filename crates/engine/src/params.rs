use anthotype_frame::{Error, ErrorCode, Result};
use serde::{Deserialize, Serialize};

pub const EXPOSURE_RANGE: std::ops::RangeInclusive<f64> = -5.0..=5.0;
pub const TEMPERATURE_RANGE: std::ops::RangeInclusive<f64> = 2000.0..=50_000.0;
pub const TINT_RANGE: std::ops::RangeInclusive<f64> = -150.0..=150.0;

/// All edits of one photo. Holds no pixels and nothing tied to a resolution.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Params {
    pub version: u32,
    /// Stops.
    pub exposure: f64,
    pub white_balance: WhiteBalance,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "mode", deny_unknown_fields)]
pub enum WhiteBalance {
    AsShot,
    /// `temperature` in kelvin. Positive `tint` makes the photo more magenta.
    Custom {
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
        }
    }
}

impl Params {
    pub fn from_json(json: &str) -> Result<Self> {
        let invalid = |message: String| Error::new(ErrorCode::ParamsInvalid, "params", message);
        let params: Self = serde_json::from_str(json).map_err(|e| invalid(e.to_string()))?;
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
        if let WhiteBalance::Custom { temperature, tint } = params.white_balance {
            check("temperature", temperature, &TEMPERATURE_RANGE)?;
            check("tint", tint, &TINT_RANGE)?;
        }
        Ok(params)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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
            })
        );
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
                r#"{"version":1,"exposure":0,"contrast":1,"whiteBalance":{"mode":"asShot"}}"#,
                "contrast",
            ),
            (
                r#"{"version":1,"exposure":0,"whiteBalance":{"mode":"custom","temperature":10,"tint":0}}"#,
                "temperature",
            ),
            (r#"{"version":1,"exposure":0}"#, "whiteBalance"),
        ] {
            let error = Params::from_json(json).unwrap_err();
            assert_eq!(error.code, ErrorCode::ParamsInvalid);
            assert!(error.message.contains(field), "{field}: {}", error.message);
        }
    }
}
