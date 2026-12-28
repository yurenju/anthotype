// Last step of preparing denoising and sharpening, see fine.rs: the grain, and
// what sharpening adds to the brightness at 100.

struct Uniforms {
    luminance: vec4f,
    // Variance of the brightness in the photo: shot * brightness + read.
    shot: f32,
    read: f32,
}

@group(0) @binding(0) var<uniform> u: Uniforms;
// Brightness and lens shading factor.
@group(0) @binding(1) var photo: texture_2d<f32>;
// The same without noise.
@group(0) @binding(2) var smoothed: texture_2d<f32>;

// Same as SHARPEN_COUNT in fine.rs.
const COUNT: i32 = 2;
// How many times the difference to the blurred photo is added at 100.
const MOST: f32 = 5.0;
// Differences of this many times the noise count half. Weaker ones are mostly
// what is left of the noise.
const NOISE: f32 = 0.5;
// How far sharpening goes beyond the darkest and brightest pixel next to it, as
// a share of their difference. More would draw lines along strong edges. On
// the dark side it is also at most this share of the darkest one, which next to
// a bright place would otherwise turn black.
const BEYOND: f32 = 0.1;

@vertex
fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}

// The root, where steps look about even in dark and bright places.
fn root_at(at: vec2i) -> f32 {
    let last = vec2i(textureDimensions(smoothed)) - 1;
    return sqrt(max(textureLoad(smoothed, clamp(at, vec2i(0), last), 0).r, 0.0));
}

@fragment
fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
    let center = vec2i(position.xy);
    let own = textureLoad(smoothed, center, 0);
    let grain = textureLoad(photo, center, 0).r - own.r;

    let root = root_at(center);
    // Shares of a bell curve with a deviation of one pixel.
    var shares = array<f32, 3>(0.4026, 0.2442, 0.0545);
    var blurred = 0.0;
    var darkest = root;
    var brightest = root;
    for (var y = -COUNT; y <= COUNT; y++) {
        for (var x = -COUNT; x <= COUNT; x++) {
            let other = root_at(center + vec2i(x, y));
            blurred += shares[abs(x)] * shares[abs(y)] * other;
            if abs(x) <= 1 && abs(y) <= 1 {
                darkest = min(darkest, other);
                brightest = max(brightest, other);
            }
        }
    }
    let detail = root - blurred;
    let gain = own.g;
    // The noise of the root, whose slope is 1 / (2 * root).
    let brightness = max(own.r, 0.0);
    let variance = (u.shot * brightness * gain + u.read * gain * gain)
        / (4.0 * brightness + 1e-6) + 1e-12;
    let square = detail * detail;
    let clear = square / (square + NOISE * NOISE * variance);
    let range = brightest - darkest;
    let sharp = clamp(
        root + MOST * detail * clear,
        darkest - BEYOND * min(range, darkest),
        brightest + BEYOND * range,
    );
    return vec4f(grain, sharp * sharp - root * root, 0.0, 1.0);
}
