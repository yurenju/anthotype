//! JavaScript bindings for the RAW decoder. Runs in `web/src/decoder.worker.ts`.
#![cfg(target_arch = "wasm32")]

use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

#[wasm_bindgen]
pub struct DecodedRaw {
    info: String,
    samples: Vec<u16>,
}

#[wasm_bindgen]
impl DecodedRaw {
    /// `RawInfo` as JSON.
    #[wasm_bindgen(getter)]
    pub fn info(&self) -> String {
        self.info.clone()
    }

    /// Moves the samples out, so the large copy inside WebAssembly is freed.
    #[wasm_bindgen(js_name = takeSamples)]
    pub fn take_samples(&mut self) -> Vec<u16> {
        std::mem::take(&mut self.samples)
    }
}

/// Throws the JSON of `anthotype_frame::Error`.
#[wasm_bindgen]
pub fn decode(file: Vec<u8>) -> Result<DecodedRaw, JsValue> {
    let frame = anthotype_raw::decode(file).map_err(|e| JsValue::from_str(&e.to_json()))?;
    Ok(DecodedRaw {
        info: serde_json::to_string(&frame.info).expect("info is plain data"),
        samples: frame.samples,
    })
}
