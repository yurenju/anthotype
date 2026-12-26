//! The few things that differ between a browser and a native process.

#[cfg(target_arch = "wasm32")]
mod imp {
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
        #[wasm_bindgen(js_namespace = performance, js_name = now)]
        pub fn now_ms() -> f64;
        #[wasm_bindgen(js_name = setTimeout)]
        fn set_timeout(callback: &js_sys::Function, ms: i32);
    }

    /// Lets the browser handle events. GPU fences only signal after this.
    pub async fn yield_now() {
        let promise = js_sys::Promise::new(&mut |resolve, _| set_timeout(&resolve, 0));
        // A timer promise never rejects.
        let _ = wasm_bindgen_futures::JsFuture::from(promise).await;
    }
}

#[cfg(not(target_arch = "wasm32"))]
mod imp {
    use std::sync::LazyLock;
    use std::time::Instant;

    static START: LazyLock<Instant> = LazyLock::new(Instant::now);

    pub fn now_ms() -> f64 {
        START.elapsed().as_secs_f64() * 1000.0
    }

    pub async fn yield_now() {}
}

pub use imp::{now_ms, yield_now};
