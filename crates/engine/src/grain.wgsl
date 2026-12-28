// Last step of finding the grain, see grain.rs: the photo minus the smoothed one.

struct Uniforms {
    // Shares of the balanced camera colors in the brightness.
    luminance: vec4f,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var photo: texture_2d<f32>;
@group(0) @binding(2) var smoothed: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let at = vec2i(position.xy);
    let brightness = dot(u.luminance.rgb, textureLoad(photo, at, 0).rgb);
    return vec4f(brightness - textureLoad(smoothed, at, 0).r, 0.0, 0.0, 1.0);
}
