//! What a decoder hands to the page. Each decoder is a WebAssembly file of its own.
#![cfg(target_arch = "wasm32")]

use anthotype_frame::{PhotoFrame, PhotoInfo, SampleData};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
pub struct DecodedPhoto {
    kind: &'static str,
    info: String,
    shot: String,
    samples: Option<SampleData>,
}

#[wasm_bindgen]
impl DecodedPhoto {
    /// "raw" or "image".
    #[wasm_bindgen(getter)]
    pub fn kind(&self) -> String {
        self.kind.to_owned()
    }

    /// `RawInfo` or `ImageInfo` as JSON.
    #[wasm_bindgen(getter)]
    pub fn info(&self) -> String {
        self.info.clone()
    }

    /// `Shot` as JSON. It has the place, so it must not get into reports.
    #[wasm_bindgen(getter)]
    pub fn shot(&self) -> String {
        self.shot.clone()
    }

    /// Moves the samples out, so the large copy inside WebAssembly is freed. A
    /// `Uint8Array` or a `Uint16Array`.
    #[wasm_bindgen(js_name = takeSamples, unchecked_return_type = "Uint8Array | Uint16Array")]
    pub fn take_samples(&mut self) -> JsValue {
        match self.samples.take() {
            Some(SampleData::Eight(samples)) => js_sys::Uint8Array::from(&samples[..]).into(),
            Some(SampleData::Sixteen(samples)) => js_sys::Uint16Array::from(&samples[..]).into(),
            None => JsValue::UNDEFINED,
        }
    }
}

impl DecodedPhoto {
    /// The error is the JSON of `anthotype_frame::Error`.
    pub fn new(frame: anthotype_frame::Result<PhotoFrame>) -> Result<Self, JsValue> {
        let frame = frame.map_err(|e| JsValue::from_str(&e.to_json()))?;
        let (kind, info) = match &frame.info {
            PhotoInfo::Raw(info) => ("raw", serde_json::to_string(info)),
            PhotoInfo::Image(info) => ("image", serde_json::to_string(info)),
        };
        Ok(Self {
            kind,
            info: info.expect("info is plain data"),
            shot: serde_json::to_string(&frame.shot).expect("shot is plain data"),
            samples: Some(frame.samples),
        })
    }
}
