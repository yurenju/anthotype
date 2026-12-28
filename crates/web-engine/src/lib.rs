//! JavaScript bindings for the engine. Errors are thrown as the JSON of
//! `anthotype_frame::Error`; `shared/errors.ts` turns them into objects.
#![cfg(target_arch = "wasm32")]

use anthotype_engine::{
    Backend, Curve, CurvePoint, DeviceHandle, Engine, Framing, FullSize, Params, Tones, View,
};
use anthotype_export::Export;
use anthotype_frame::{Error, ErrorCode, ImageInfo, PhotoInfo, RawInfo, SampleData, Shot};
use wasm_bindgen::JsCast;
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

fn throw(error: Error) -> JsValue {
    JsValue::from_str(&error.to_json())
}

fn view(area: &[f64], size: (u32, u32)) -> Result<View, JsValue> {
    let area = area.try_into().map_err(|_| {
        let message = "an area has four numbers";
        throw(Error::new(ErrorCode::ParamsInvalid, "view", message))
    })?;
    Ok(View { area, size })
}

/// Fails when there is not enough memory, instead of ending the program.
fn copy(samples: &JsSamples) -> Result<SampleData, JsValue> {
    if let Some(samples) = samples.dyn_ref::<js_sys::Uint8Array>() {
        let mut copy = zeros(samples.length())?;
        samples.copy_to(&mut copy);
        return Ok(copy.into());
    }
    let samples: &js_sys::Uint16Array = samples.unchecked_ref();
    let mut copy = zeros(samples.length())?;
    samples.copy_to(&mut copy);
    Ok(copy.into())
}

fn zeros<T: Clone + Default>(length: u32) -> Result<Vec<T>, JsValue> {
    let mut zeros = Vec::new();
    anthotype_export::reserve(&mut zeros, length as usize).map_err(throw)?;
    zeros.resize(length as usize, T::default());
    Ok(zeros)
}

#[wasm_bindgen]
extern "C" {
    /// The samples of a photo or some rows of them, as the decoder returns them.
    #[wasm_bindgen(typescript_type = "Uint8Array | Uint16Array")]
    pub type JsSamples;
}

fn framing(whole: bool) -> Framing {
    if whole { Framing::Whole } else { Framing::Crop }
}

#[wasm_bindgen]
pub struct WebEngine {
    engine: Engine,
    export: Option<Export>,
}

/// JavaScript may not call an engine while one of its async methods runs. This
/// can be called at any time.
#[wasm_bindgen]
pub struct WebDevice(DeviceHandle);

#[wasm_bindgen]
impl WebDevice {
    /// Frees the GPU memory at once. Afterwards the device counts as lost.
    pub fn destroy(&self) {
        self.0.destroy();
    }

    #[wasm_bindgen(js_name = markLost)]
    pub fn mark_lost(&self, reason: &str) {
        self.0.mark_lost(reason);
    }
}

/// The outputs of a curve, so that the page draws what the engine applies.
/// `points` are inputs and outputs in turn.
#[wasm_bindgen(js_name = evaluateCurve)]
pub fn evaluate_curve(points: &[f64], inputs: &[f64]) -> Result<Vec<f64>, JsValue> {
    let points: &[CurvePoint] = points.as_chunks().0;
    let curve = Curve::new(points).map_err(throw)?;
    Ok(inputs.iter().map(|input| curve.at(*input)).collect())
}

#[wasm_bindgen]
pub struct Pixels {
    pub width: u32,
    pub height: u32,
    rgba8: Vec<u8>,
}

#[wasm_bindgen]
impl Pixels {
    #[wasm_bindgen(getter)]
    pub fn rgba8(&self) -> Vec<u8> {
        self.rgba8.clone()
    }
}

#[wasm_bindgen]
impl WebEngine {
    /// `backend` is "webgpu" or "webgl2". Fails instead of using the other.
    pub async fn create(
        canvas: web_sys::HtmlCanvasElement,
        backend: String,
    ) -> Result<WebEngine, JsValue> {
        Self::open(wgpu::SurfaceTarget::Canvas(canvas), backend).await
    }

    /// For a worker, which has no canvas elements. Use `readPixels` there.
    #[wasm_bindgen(js_name = createInWorker)]
    pub async fn create_in_worker(
        canvas: web_sys::OffscreenCanvas,
        backend: String,
    ) -> Result<WebEngine, JsValue> {
        Self::open(wgpu::SurfaceTarget::OffscreenCanvas(canvas), backend).await
    }

    async fn open(
        canvas: wgpu::SurfaceTarget<'static>,
        backend: String,
    ) -> Result<WebEngine, JsValue> {
        let unavailable =
            |message: String| throw(Error::new(ErrorCode::GpuUnavailable, "gpu-setup", message));
        let (wanted, backends) = match backend.as_str() {
            "webgpu" => (Backend::Webgpu, wgpu::Backends::BROWSER_WEBGPU),
            "webgl2" => (Backend::Webgl2, wgpu::Backends::GL),
            other => return Err(unavailable(format!("unknown backend {other}"))),
        };
        let instance = wgpu::Instance::new(wgpu::InstanceDescriptor {
            backends,
            ..wgpu::InstanceDescriptor::new_without_display_handle()
        });
        let surface = instance
            .create_surface(canvas)
            .map_err(|e| unavailable(e.to_string()))?;
        let engine = Engine::for_surface(&instance, surface)
            .await
            .map_err(throw)?;
        let actual = engine.info().backend;
        if actual != wanted {
            return Err(unavailable(format!("got {actual:?} instead of {backend}")));
        }
        Ok(WebEngine {
            engine,
            export: None,
        })
    }

    /// Backend, device name and limits as JSON.
    pub fn info(&self) -> String {
        serde_json::to_string(self.engine.info()).expect("info is plain data")
    }

    /// Throws when the device was lost or failed in the background.
    pub fn check(&self) -> Result<(), JsValue> {
        self.engine.check().map_err(throw)
    }

    pub fn device(&self) -> WebDevice {
        WebDevice(self.engine.device())
    }

    /// `kind` and `info`, a JSON, are from the decoder.
    #[wasm_bindgen(js_name = loadPhoto)]
    pub async fn load_photo(
        &mut self,
        kind: String,
        info: String,
        samples: JsSamples,
        long_edge: u32,
    ) -> Result<(), JsValue> {
        let info = match kind.as_str() {
            "raw" => serde_json::from_str::<RawInfo>(&info).map(PhotoInfo::from),
            "image" => serde_json::from_str::<ImageInfo>(&info).map(PhotoInfo::from),
            other => {
                let message = format!("{other:?} is no kind of photo");
                return Err(throw(Error::new(
                    ErrorCode::ParamsInvalid,
                    "prepare",
                    message,
                )));
            }
        };
        let code = match kind.as_str() {
            "raw" => ErrorCode::RawCorrupt,
            _ => ErrorCode::ImageCorrupt,
        };
        let info = info.map_err(|e| throw(Error::new(code, "prepare", e.to_string())))?;
        let samples = copy(&samples)?;
        self.engine
            .load(info, &samples, Some(long_edge))
            .await
            .map_err(throw)
    }

    /// `[temperature, tint]` of the shot, or nothing without a RAW.
    #[wasm_bindgen(js_name = asShotLight)]
    pub fn as_shot_light(&self) -> Option<Vec<f64>> {
        let (temperature, tint) = self.engine.as_shot_light()?;
        Some(vec![temperature, tint])
    }

    #[wasm_bindgen(js_name = loadChart)]
    pub fn load_chart(&mut self) -> Result<(), JsValue> {
        self.engine.load_chart().map_err(throw)
    }

    /// Paints this mask of the parameters over what the canvas shows, or none.
    #[wasm_bindgen(js_name = showMask)]
    pub fn show_mask(&mut self, index: Option<usize>) {
        self.engine.show_mask(index);
    }

    /// `[width, height]` of what `present` draws.
    #[wasm_bindgen(js_name = outputSize)]
    pub fn output_size(&self, whole: bool) -> Result<Vec<u32>, JsValue> {
        let (width, height) = self.engine.output_size(framing(whole)).map_err(throw)?;
        Ok(vec![width, height])
    }

    #[wasm_bindgen(js_name = startHistogram)]
    pub fn start_histogram(&mut self) -> Result<(), JsValue> {
        self.engine.start_histogram().map_err(throw)
    }

    /// The bins of red, green and blue in the picture and then the inputs of the
    /// curves (all, red, green, blue), one after the other. Nothing while the
    /// GPU still works.
    #[wasm_bindgen(js_name = takeHistogram)]
    pub fn take_histogram(&mut self) -> Result<Option<Vec<u32>>, JsValue> {
        let histogram = self.engine.take_histogram().map_err(throw)?;
        Ok(histogram.map(|h| {
            let Tones { all, channels } = h.curve_input;
            [h.display.as_flattened(), &all, channels.as_flattened()].concat()
        }))
    }

    /// `x` and `y` are a place on the picture, from 0 to 1.
    #[wasm_bindgen(js_name = startPick)]
    pub fn start_pick(&mut self, x: f64, y: f64) -> Result<(), JsValue> {
        self.engine.start_pick(x, y).map_err(throw)
    }

    /// The inputs of the curves there (all, red, green, blue), or nothing while
    /// the GPU still works.
    #[wasm_bindgen(js_name = takePick)]
    pub fn take_pick(&mut self) -> Result<Option<Vec<f32>>, JsValue> {
        let tones = self.engine.take_pick().map_err(throw)?;
        Ok(tones.map(
            |Tones {
                 all,
                 channels: [r, g, b],
             }| vec![all, r, g, b],
        ))
    }

    /// `width` is the side of the square to look at, as a share of the picture.
    #[wasm_bindgen(js_name = startColorPick)]
    pub fn start_color_pick(&mut self, x: f64, y: f64, width: f64) -> Result<(), JsValue> {
        self.engine.start_color_pick(x, y, width).map_err(throw)
    }

    /// How much of the edit of each color the place gets, from red to magenta, or
    /// nothing while the GPU still works.
    #[wasm_bindgen(js_name = takeColorPick)]
    pub fn take_color_pick(&mut self) -> Result<Option<Vec<f64>>, JsValue> {
        let shares = self.engine.take_color_pick().map_err(throw)?;
        Ok(shares.map(Vec::from))
    }

    #[wasm_bindgen(js_name = setParams)]
    pub fn set_params(&mut self, json: &str) -> Result<(), JsValue> {
        Params::from_json(json)
            .and_then(|params| self.engine.set_params(params))
            .map_err(throw)
    }

    /// `whole` leaves out the angle and frame of the crop, to choose them.
    pub fn present(&mut self, whole: bool) -> Result<(), JsValue> {
        self.engine.present(framing(whole)).map_err(throw)
    }

    /// Like `present`, for a part of the finished picture. `area` is its left,
    /// top, width and height in pixels of `fullSize`. It fills a canvas of
    /// `width` x `height`, with what `computeCloseup` has.
    #[wasm_bindgen(js_name = presentView)]
    pub fn present_view(&mut self, area: &[f64], width: u32, height: u32) -> Result<(), JsValue> {
        let view = view(area, (width, height))?;
        self.engine.present_view(view).map_err(throw)
    }

    /// Prepares to compute that part from all pixels of the photo. What is there
    /// already stays.
    #[wasm_bindgen(js_name = startCloseup)]
    pub fn start_closeup(&mut self, area: &[f64], width: u32, height: u32) -> Result<(), JsValue> {
        let view = view(area, (width, height))?;
        self.engine.start_closeup(view).map_err(throw)
    }

    /// The first row of the samples that the next piece needs, and the one after
    /// the last. Both are 0 while the GPU still works. Nothing when all is done.
    #[wasm_bindgen(js_name = nextCloseup)]
    pub fn next_closeup(&mut self) -> Result<Option<Vec<u32>>, JsValue> {
        let rows = self.engine.next_closeup().map_err(throw)?;
        Ok(rows.map(|rows| vec![rows.start, rows.end]))
    }

    /// Computes a piece from the samples of these rows.
    #[wasm_bindgen(js_name = computeCloseup)]
    pub fn compute_closeup(&mut self, samples: &JsSamples) -> Result<(), JsValue> {
        let samples = copy(samples)?;
        self.engine.compute_closeup(&samples).map_err(throw)
    }

    #[wasm_bindgen(js_name = freeCloseup)]
    pub fn free_closeup(&mut self) {
        self.engine.free_closeup();
    }

    #[wasm_bindgen(js_name = readPixels)]
    pub async fn read_pixels(&mut self) -> Result<Pixels, JsValue> {
        let image = self.engine.read_pixels().await.map_err(throw)?;
        Ok(Pixels {
            width: image.width,
            height: image.height,
            rgba8: image.pixels,
        })
    }

    /// `[width, height]` of the finished picture with all pixels of the photo,
    /// or with at most `long_edge`.
    #[wasm_bindgen(js_name = fullSize)]
    pub fn full_size(&self, long_edge: Option<u32>) -> Result<Vec<u32>, JsValue> {
        let options = FullSize {
            long_edge,
            margin: 0,
        };
        let (width, height) = self.engine.full_size(options).map_err(throw)?;
        Ok(vec![width, height])
    }

    /// Starts a JPEG of the current picture. `samples` are those that the photo
    /// was loaded from. All of `shot_json`, a `Shot`, gets into the file. Then
    /// call `exportNext` until it returns nothing, and `endExport`, also after
    /// an error. Nothing else may be drawn in between.
    #[wasm_bindgen(js_name = startExport)]
    pub fn start_export(
        &mut self,
        samples: &JsSamples,
        long_edge: Option<u32>,
        shot_json: &str,
    ) -> Result<(), JsValue> {
        self.end_export();
        let shot: Shot = serde_json::from_str(shot_json).map_err(|_| {
            // The reason could quote the place.
            throw(Error::new(
                ErrorCode::ExportFailed,
                "export",
                "the shot is not readable",
            ))
        })?;
        let samples = copy(samples)?;
        self.export = Some(Export::new(&self.engine, samples, long_edge, &shot).map_err(throw)?);
        Ok(())
    }

    /// Computes the next piece. Returns the bytes of the file that are ready,
    /// which can be none, or nothing when the file is complete.
    #[wasm_bindgen(js_name = exportNext)]
    pub async fn export_next(&mut self) -> Result<Option<Vec<u8>>, JsValue> {
        let Some(export) = &mut self.export else {
            return Ok(None);
        };
        export.next(&mut self.engine).await.map_err(throw)
    }

    /// How much of the file is done, from 0 to 1.
    #[wasm_bindgen(js_name = exportProgress)]
    pub fn export_progress(&self) -> f64 {
        self.export.as_ref().map_or(0.0, Export::progress)
    }

    /// Frees the memory of the export, whether it is complete or not.
    #[wasm_bindgen(js_name = endExport)]
    pub fn end_export(&mut self) {
        self.export = None;
        self.engine.free_full_size();
    }
}
