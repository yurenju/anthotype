// Second step of finding the grain, see grain.rs: the mean of the pixels around
// that are as bright. Runs a few times on its own result.

struct Uniforms {
    luminance: vec4f,
    // Variance of the brightness in the photo: shot * brightness + read.
    shot: f32,
    read: f32,
    // Pixels from one that is read to the next.
    stride: i32,
    // The difference that counts little, in multiples of the noise.
    different: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
// Brightness and lens shading factor.
@group(0) @binding(1) var source: texture_2d<f32>;

// Same as in grain.rs.
const COUNT: i32 = 2;
// A pixel that differs this much from those next to it, in multiples of the
// variance, is no noise but a small light or a fine line.
const NOISE: f32 = 9.0;
const NO_NOISE: f32 = 25.0;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

fn brightness_at(at: vec2i) -> f32 {
    let last = vec2i(textureDimensions(source)) - 1;
    return textureLoad(source, clamp(at, vec2i(0), last), 0).r;
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let center = vec2i(position.xy);
    let own = textureLoad(source, center, 0);
    let gain = own.g;
    // The brightness here without most of the noise, to compare the others with.
    var here = own.r;
    if u.stride == 1 {
        here = 0.0;
        for (var y = -1; y <= 1; y++) {
            for (var x = -1; x <= 1; x++) {
                let weight = f32((2 - abs(x)) * (2 - abs(y))) / 16.0;
                here += weight * brightness_at(center + vec2i(x, y));
            }
        }
    }
    let variance = u.shot * max(here, 0.0) * gain + u.read * gain * gain + 1e-12;
    let away = own.r - here;
    here += away * smoothstep(NOISE, NO_NOISE, away * away / variance);
    let scale = 1.0 / (u.different * u.different * variance);
    // Shares of a row of five pixels, close to a bell curve.
    var shares = array<f32, 3>(0.375, 0.25, 0.0625);
    // Of the own brightness, in case no other fits.
    var total = 1e-6;
    var sum = total * own.r;
    for (var y = -COUNT; y <= COUNT; y++) {
        for (var x = -COUNT; x <= COUNT; x++) {
            let other = brightness_at(center + vec2i(x, y) * u.stride);
            let difference = other - here;
            let near = shares[abs(x)] * shares[abs(y)];
            let weight = near * exp(-difference * difference * scale);
            sum += weight * other;
            total += weight;
        }
    }
    return vec4f(sum / total, gain, 0.0, 1.0);
}
