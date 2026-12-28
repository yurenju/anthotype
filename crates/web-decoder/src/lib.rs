//! JavaScript bindings for the decoders. Runs in `web/src/decoder.worker.ts`.
#![cfg(target_arch = "wasm32")]

use anthotype_frame::{PhotoInfo, SampleData, Shot};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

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

/// Throws the JSON of `anthotype_frame::Error`.
#[wasm_bindgen]
pub fn decode(file: Vec<u8>) -> Result<DecodedPhoto, JsValue> {
    let frame = anthotype_photo::open(file).map_err(|e| JsValue::from_str(&e.to_json()))?;
    let (kind, info) = match &frame.info {
        PhotoInfo::Raw(info) => ("raw", serde_json::to_string(info)),
        PhotoInfo::Image(info) => ("image", serde_json::to_string(info)),
    };
    Ok(DecodedPhoto {
        kind,
        info: info.expect("info is plain data"),
        shot: serde_json::to_string(&frame.shot).expect("shot is plain data"),
        samples: Some(frame.samples),
    })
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
