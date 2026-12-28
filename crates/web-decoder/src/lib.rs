//! JavaScript bindings for the decoders. Runs in `web/src/decoder.worker.ts`.
#![cfg(target_arch = "wasm32")]

use anthotype_frame::Shot;
use anthotype_web_photo::DecodedPhoto;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

/// Throws the JSON of `anthotype_frame::Error`.
#[wasm_bindgen]
pub fn decode(file: Vec<u8>) -> Result<DecodedPhoto, JsValue> {
    DecodedPhoto::new(anthotype_photo::open(file))
}

/// The name of a format that is not RAW, such as "AVIF", by the start of the file.
#[wasm_bindgen(js_name = formatName)]
pub fn format_name(start: &[u8]) -> Option<String> {
    anthotype_photo::format_name(start).map(str::to_owned)
}

/// What an AVIF says besides its picture, which the browser decodes.
#[wasm_bindgen]
pub struct AvifDetails {
    shot: Shot,
}

#[wasm_bindgen]
impl AvifDetails {
    /// Like the one of `DecodedPhoto`.
    #[wasm_bindgen(getter)]
    pub fn shot(&self) -> String {
        serde_json::to_string(&self.shot).expect("shot is plain data")
    }

    /// `ImageInfo` as JSON for the picture from the browser, whose colors are Display
    /// P3 or sRGB.
    pub fn info(&self, width: u32, height: u32, is_p3: bool) -> String {
        let info = anthotype_photo::avif_info(&self.shot, width, height, is_p3);
        serde_json::to_string(&info).expect("info is plain data")
    }
}

/// Throws like `decode`, also when the picture is too large to decode it.
#[wasm_bindgen(js_name = readAvif)]
pub fn read_avif(file: &[u8]) -> Result<AvifDetails, JsValue> {
    let shot = anthotype_photo::read_avif(file).map_err(|e| JsValue::from_str(&e.to_json()))?;
    Ok(AvifDetails { shot })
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
