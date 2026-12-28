//! JavaScript bindings for the decoder for HEIC. A file of its own, because most people
//! never need it. Runs in `web/src/decoder.worker.ts`.
#![cfg(target_arch = "wasm32")]

use anthotype_web_photo::DecodedPhoto;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

/// Throws the JSON of `anthotype_frame::Error`.
#[wasm_bindgen]
pub fn decode(file: &[u8]) -> Result<DecodedPhoto, JsValue> {
    DecodedPhoto::new(anthotype_heic::decode(file))
}
