// Linear light in the colors of an image to linear Rec.2020, on one tile of the
// photo at a time.

struct Uniforms {
    // Rows.
    to_rec2020: array<vec4f, 3>,
    // Position in the photo of the first texel of the output and of the input.
    output_origin: vec2i,
    input_origin: vec2i,
    size: vec2i,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var light: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// Alpha 0: nothing is blown out in a way that can be recovered.
@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = clamp(vec2i(position.xy) + u.output_origin, vec2i(0), u.size - 1);
    let own = textureLoad(light, p - u.input_origin, 0).rgb;
    let m = u.to_rec2020;
    return vec4f(dot(m[0].rgb, own), dot(m[1].rgb, own), dot(m[2].rgb, own), 0.0);
}
