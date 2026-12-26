//! JavaScript bindings for the engine. Errors are thrown as the JSON of
//! `anthotype_frame::Error`; `web/src/errors.ts` turns them into objects.
#![cfg(target_arch = "wasm32")]

use anthotype_engine::{Backend, Engine, Params};
use anthotype_frame::{Error, ErrorCode};
use wasm_bindgen::prelude::*;

#[wasm_bindgen(start)]
fn start() {
    console_error_panic_hook::set_once();
}

fn throw(error: Error) -> JsValue {
    JsValue::from_str(&error.to_json())
}

#[wasm_bindgen]
pub struct WebEngine(Engine);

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
            .create_surface(wgpu::SurfaceTarget::Canvas(canvas))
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

    #[wasm_bindgen(js_name = simulateDeviceLoss)]
    pub fn simulate_device_loss(&self) {
        self.0.simulate_device_loss();
    }

    #[wasm_bindgen(js_name = loadChart)]
    pub fn load_chart(&mut self) -> Result<(), JsValue> {
        self.0.load_chart().map_err(throw)
    }

    #[wasm_bindgen(js_name = setParams)]
    pub fn set_params(&mut self, json: &str) -> Result<(), JsValue> {
        self.0.set_params(Params::from_json(json).map_err(throw)?);
        Ok(())
    }

    pub fn present(&mut self) -> Result<(), JsValue> {
        self.0.present().map_err(throw)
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
