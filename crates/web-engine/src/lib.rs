//! JavaScript bindings for the engine. Errors are thrown as the JSON of
//! `anthotype_frame::Error`; `shared/errors.ts` turns them into objects.
#![cfg(target_arch = "wasm32")]

use anthotype_engine::{Backend, Curve, CurvePoint, DeviceHandle, Engine, Framing, Params, Tones};
use anthotype_frame::{Error, ErrorCode};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

fn throw(error: Error) -> JsValue {
    JsValue::from_str(&error.to_json())
}

fn framing(whole: bool) -> Framing {
    if whole { Framing::Whole } else { Framing::Crop }
}

#[wasm_bindgen]
pub struct WebEngine(Engine);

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
        Ok(WebEngine(engine))
    }

    /// Backend, device name and limits as JSON.
    pub fn info(&self) -> String {
        serde_json::to_string(self.0.info()).expect("info is plain data")
    }

    /// Throws when the device was lost or failed in the background.
    pub fn check(&self) -> Result<(), JsValue> {
        self.0.check().map_err(throw)
    }

    pub fn device(&self) -> WebDevice {
        WebDevice(self.0.device())
    }

    /// `info` is the JSON from the decoder.
    #[wasm_bindgen(js_name = loadRaw)]
    pub async fn load_raw(
        &mut self,
        info: String,
        samples: Vec<u16>,
        long_edge: u32,
    ) -> Result<(), JsValue> {
        let info = serde_json::from_str(&info)
            .map_err(|e| throw(Error::new(ErrorCode::RawCorrupt, "prepare", e.to_string())))?;
        self.0
            .load_raw(info, &samples, Some(long_edge))
            .await
            .map_err(throw)
    }

    /// `[temperature, tint]` of the shot, or nothing without a photo.
    #[wasm_bindgen(js_name = asShotLight)]
    pub fn as_shot_light(&self) -> Option<Vec<f64>> {
        let (temperature, tint) = self.0.as_shot_light()?;
        Some(vec![temperature, tint])
    }

    #[wasm_bindgen(js_name = loadChart)]
    pub fn load_chart(&mut self) -> Result<(), JsValue> {
        self.0.load_chart().map_err(throw)
    }

    /// `[width, height]` of what `present` draws.
    #[wasm_bindgen(js_name = outputSize)]
    pub fn output_size(&self, whole: bool) -> Result<Vec<u32>, JsValue> {
        let (width, height) = self.0.output_size(framing(whole)).map_err(throw)?;
        Ok(vec![width, height])
    }

    #[wasm_bindgen(js_name = startHistogram)]
    pub fn start_histogram(&mut self) -> Result<(), JsValue> {
        self.0.start_histogram().map_err(throw)
    }

    /// The bins of red, green and blue in the picture and then the inputs of the
    /// curves (all, red, green, blue), one after the other. Nothing while the
    /// GPU still works.
    #[wasm_bindgen(js_name = takeHistogram)]
    pub fn take_histogram(&mut self) -> Result<Option<Vec<u32>>, JsValue> {
        let histogram = self.0.take_histogram().map_err(throw)?;
        Ok(histogram.map(|h| {
            let Tones { all, channels } = h.curve_input;
            [h.display.as_flattened(), &all, channels.as_flattened()].concat()
        }))
    }

    /// `x` and `y` are a place on the picture, from 0 to 1.
    #[wasm_bindgen(js_name = startPick)]
    pub fn start_pick(&mut self, x: f64, y: f64) -> Result<(), JsValue> {
        self.0.start_pick(x, y).map_err(throw)
    }

    /// The inputs of the curves there (all, red, green, blue), or nothing while
    /// the GPU still works.
    #[wasm_bindgen(js_name = takePick)]
    pub fn take_pick(&mut self) -> Result<Option<Vec<f32>>, JsValue> {
        let tones = self.0.take_pick().map_err(throw)?;
        Ok(tones.map(
            |Tones {
                 all,
                 channels: [r, g, b],
             }| vec![all, r, g, b],
        ))
    }

    #[wasm_bindgen(js_name = setParams)]
    pub fn set_params(&mut self, json: &str) -> Result<(), JsValue> {
        Params::from_json(json)
            .and_then(|params| self.0.set_params(params))
            .map_err(throw)
    }

    /// `whole` leaves out the angle and frame of the crop, to choose them.
    pub fn present(&mut self, whole: bool) -> Result<(), JsValue> {
        self.0.present(framing(whole)).map_err(throw)
    }

    #[wasm_bindgen(js_name = readPixels)]
    pub async fn read_pixels(&mut self) -> Result<Pixels, JsValue> {
        let image = self.0.read_pixels().await.map_err(throw)?;
        Ok(Pixels {
            width: image.width,
            height: image.height,
            rgba8: image.pixels,
        })
    }
}
