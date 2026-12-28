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
    shot: String,
    samples: Vec<u16>,
}

#[wasm_bindgen]
impl DecodedRaw {
    /// `RawInfo` as JSON.
    #[wasm_bindgen(getter)]
    pub fn info(&self) -> String {
        self.info.clone()
    }

    /// `Shot` as JSON. It has the place, so it must not get into reports.
    #[wasm_bindgen(getter)]
    pub fn shot(&self) -> String {
        self.shot.clone()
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
        shot: serde_json::to_string(&frame.shot).expect("shot is plain data"),
        samples: frame.samples,
    })
}

#[wasm_bindgen]
pub struct TiffPreview {
    /// Of the whole picture, the way it is shown.
    pub width: u32,
    pub height: u32,
    png: Vec<u8>,
}

#[wasm_bindgen]
impl TiffPreview {
    #[wasm_bindgen(js_name = takePng)]
    pub fn take_png(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.png)
    }
}

/// A TIFF as a small PNG, which the browser can read. Throws like `decode`.
#[wasm_bindgen(js_name = decodeTiff)]
pub fn decode_tiff(file: &[u8], long_edge: u32) -> Result<TiffPreview, JsValue> {
    let preview = anthotype_raw::tiff_preview(file, long_edge)
        .map_err(|e| JsValue::from_str(&e.to_json()))?;
    Ok(TiffPreview {
        width: preview.width,
        height: preview.height,
        png: preview.png,
    })
}
