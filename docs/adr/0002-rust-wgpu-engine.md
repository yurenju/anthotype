# 0002：引擎用 Rust 加 wgpu，介面用 TypeScript

理由是同一套著色器能跑 WebGPU 和 WebGL2，也能編成原生程式，讓 agent 不開瀏覽器就能測試。

代價是建置較複雜。因為要支援 WebGL2，也不能用運算著色器。

考慮過全部用 TypeScript 直接寫 WebGPU，但支援 WebGL2 就得另寫一套著色器。
