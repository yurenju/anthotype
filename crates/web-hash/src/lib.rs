//! SHA-256 in pieces. `crypto.subtle` wants the whole file in memory. Runs in
//! `web/src/import/save.worker.ts`.
#![cfg(target_arch = "wasm32")]

use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
#[derive(Default)]
pub struct Hasher(Sha256);

#[wasm_bindgen]
impl Hasher {
    #[wasm_bindgen(constructor)]
    pub fn new() -> Self {
        Self::default()
    }

    pub fn update(&mut self, piece: &[u8]) {
        self.0.update(piece);
    }

    /// 64 small hex digits. Starts over afterwards.
    pub fn finish(&mut self) -> String {
        let hash = self.0.finalize_reset();
        hash.iter().map(|byte| format!("{byte:02x}")).collect()
    }
}
