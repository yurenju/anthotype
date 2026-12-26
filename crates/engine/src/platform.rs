//! What differs between a browser and a native process.

#[cfg(target_arch = "wasm32")]
mod imp {
    use wasm_bindgen::prelude::*;

    #[wasm_bindgen]
    extern "C" {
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
    pub async fn yield_now() {}
}

pub use imp::yield_now;
