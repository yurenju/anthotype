// Balanced camera color to the screen: color matrix, exposure, sRGB. Runs on every
// slider change, so it reads only the prepared preview.

struct Uniforms {
    // Custom white balance relative to the one in the preview.
    rebalance: vec4f,
    // Rows of the balanced camera to linear Rec.2020 matrix.
    to_rec2020: array<vec4f, 3>,
    // Rows of the linear Rec.2020 to linear sRGB matrix.
    to_srgb: array<vec4f, 3>,
    // Output pixel to preview pixel, for photo orientation.
    origin: vec2i,
    step_x: vec2i,
    step_y: vec2i,
    // 0: Rec.2020, 1: + exposure, 2: + sRGB display.
    last_stage: u32,
    exposure_gain: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
@group(0) @binding(1) var preview: texture_2d<f32>;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn transform(rows: array<vec4f, 3>, v: vec3f) -> vec3f {
    return vec3f(dot(rows[0].xyz, v), dot(rows[1].xyz, v), dot(rows[2].xyz, v));
}

fn srgb_encode(linear: vec3f) -> vec3f {
    let v = clamp(linear, vec3f(0.0), vec3f(1.0));
    return select(1.055 * pow(v, vec3f(1.0 / 2.4)) - 0.055, v * 12.92, v <= vec3f(0.0031308));
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let p = vec2i(position.xy);
    let camera = textureLoad(preview, u.origin + p.x * u.step_x + p.y * u.step_y, 0);
    // Blown areas are already neutral and have no color to correct.
    let balanced = camera.rgb * mix(u.rebalance.rgb, vec3f(1.0), camera.a);
    var color = transform(u.to_rec2020, balanced);
    if u.last_stage >= 1u {
        color *= u.exposure_gain;
    }
    if u.last_stage >= 2u {
        color = srgb_encode(transform(u.to_srgb, color));
    }
    return vec4f(color, 1.0);
}
